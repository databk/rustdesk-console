import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join, posix } from 'node:path';
import {
  Blocker,
  Component,
  DatabaseConfig,
  Installation,
  InstalledComponent,
  JobRecord,
  OFFICIAL_REPOSITORIES,
  PersistedPlan,
  Platform,
  ReleaseArtifact,
  ReleaseManifest,
} from '../contracts';
import { assert, safeError } from '../errors';
import { assertProtectedStateDir, pathsOverlap } from '../installation';
import { atomicWrite, atomicWriteText, missing, readJson } from '../io';
import { STABLE_VERSION } from '../manifest';
import { UUID } from '../store';
import {
  DockerContainer,
  type DockerEndpoint,
  DockerEngine,
  DockerMount,
  type OfficialImageSource,
} from './docker-engine';

export { pathsOverlap };

export type ManagedRole = Component | 'updater';

export interface PreparedImageEntry {
  imageId: string;
  imageRef?: string;
}

export interface CreateIntentEntry {
  installationId: string;
  planId: string;
  role: ManagedRole;
  liveName: string;
  prevName: string;
  originalId: string;
  expectedImageId: string;
  originalRestartPolicy?: { Name: string; MaximumRetryCount?: number };
  originalNetworks?: Record<string, DockerEndpoint>;
}

const DEFAULT_BACKUP_RETENTION = 3;

export function resolveBackupRetentionCount(
  raw = process.env.SYSTEM_UPDATE_BACKUP_RETENTION,
  defaultCount = DEFAULT_BACKUP_RETENTION,
): number {
  if (raw === undefined || raw.trim() === '') return defaultCount;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === '0' || trimmed === 'unlimited') return 0;
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isSafeInteger(parsed) && parsed >= 1) return parsed;
  }
  return defaultCount;
}

/**
 * Prune backup directories belonging to older terminal `succeeded` jobs beyond
 * `retentionCount`. Active jobs, failed/rolled_back/recovery_required jobs, and
 * unknown backup directories are never pruned.
 */
export async function pruneRetainedBackups(params: {
  stateDir: string;
  jobs: readonly JobRecord[];
  retentionCount?: number;
  log?: (line: string) => void;
}): Promise<string[]> {
  const {
    stateDir,
    jobs,
    retentionCount = resolveBackupRetentionCount(),
    log = (line) => process.stderr.write(`${line}\n`),
  } = params;
  if (retentionCount <= 0) return [];
  const succeeded = jobs
    .filter((job) => job.view.status === 'succeeded')
    .sort((a, b) =>
      (b.view.finishedAt ?? b.view.updatedAt ?? b.view.createdAt).localeCompare(
        a.view.finishedAt ?? a.view.updatedAt ?? a.view.createdAt,
      ),
    );
  const candidates = succeeded.slice(retentionCount);
  const pruned: string[] = [];
  for (const job of candidates) {
    const jobId = job.view.jobId;
    if (!UUID.test(jobId)) continue;
    const backupDir = join(stateDir, 'backups', jobId);
    try {
      const stat = await fs.lstat(backupDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      await fs.rm(backupDir, { recursive: true, force: true });
      pruned.push(jobId);
      log(
        `Pruned retained update backup for succeeded job ${jobId} (retention=${retentionCount}).`,
      );
    } catch (error: unknown) {
      if (!missing(error)) {
        log(`Failed to prune update backup for job ${jobId}.`);
      }
    }
  }
  return pruned;
}

export function resolveVerifiedDigestRef(
  pulled: { RepoDigests?: string[] },
  source: OfficialImageSource,
  target: InstalledComponent,
): string | undefined {
  const expectedSha =
    source.registry === 'acr'
      ? target.artifact.acrSha256
      : target.artifact.sha256;
  const repoDigests = pulled.RepoDigests ?? [];
  if (expectedSha) {
    const exact = `${source.repository}@sha256:${expectedSha}`;
    if (repoDigests.includes(exact)) return exact;
    const suffix = `@sha256:${expectedSha}`;
    if (repoDigests.some((ref) => ref.endsWith(suffix))) {
      return `${source.repository}${suffix}`;
    }
  }
  return repoDigests.find((ref) =>
    ref.startsWith(`${source.repository}@sha256:`),
  );
}

export interface TagMutation {
  repository: string;
  tag: string;
  previousId: string | null;
  nextId: string;
}

export function parseEnvList(
  entries?: string[] | null,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const item of entries ?? []) {
    const idx = item.indexOf('=');
    if (idx < 0) map[item] = '';
    else map[item.slice(0, idx)] = item.slice(idx + 1);
  }
  return map;
}

export function normalizePosixPath(value: string): string {
  const forward = value.replace(/\\/g, '/');
  // Strip Windows drive prefix (`D:/foo` -> `/foo`) only for container mount comparison.
  const withoutDrive = /^[A-Za-z]:\//.test(forward)
    ? forward.slice(2)
    : forward;
  return posix.resolve('/', withoutDrive);
}

export function stripLeadingSlash(name: string): string {
  return name.replace(/^\/+/, '');
}

export function findCoveringMount(
  mounts: DockerContainer['Mounts'] = [],
  targetPath: string,
  hostTmpfs?: Record<string, string> | null,
): DockerContainer['Mounts'][number] | undefined {
  const target = normalizePosixPath(targetPath);
  let best: DockerContainer['Mounts'][number] | undefined;
  let bestLen = 0;
  const consider = (mount: DockerContainer['Mounts'][number]) => {
    const dest = normalizePosixPath(mount.Destination);
    if (dest === '/') return;
    if (target === dest || target.startsWith(`${dest}/`)) {
      const isSupported = mount.Type === 'bind' || mount.Type === 'volume';
      const bestSupported =
        best !== undefined && (best.Type === 'bind' || best.Type === 'volume');
      if (
        dest.length > bestLen ||
        (dest.length === bestLen && !isSupported && bestSupported)
      ) {
        best = mount;
        bestLen = dest.length;
      }
    }
  };
  for (const mount of mounts) {
    consider(mount);
  }
  for (const tmpfsDest of Object.keys(hostTmpfs ?? {})) {
    if (!tmpfsDest.trim()) continue;
    consider({
      Type: 'tmpfs',
      Source: '',
      Destination: tmpfsDest,
      RW: true,
    });
  }
  if (!best || (best.Type !== 'bind' && best.Type !== 'volume')) {
    return undefined;
  }
  return best;
}

export function findDockerSocketMount(
  mounts: DockerContainer['Mounts'] = [],
  configuredSocket: string,
): { source: string } | null {
  const normalizedSocket = configuredSocket.startsWith('/')
    ? posix.normalize(configuredSocket)
    : '/var/run/docker.sock';
  const candidates = Array.from(
    new Set<string>([
      normalizedSocket,
      '/var/run/docker.sock',
      '/run/docker.sock',
    ]),
  );
  for (const target of candidates) {
    for (const m of mounts) {
      if (m.Type !== 'bind' || !m.Source) continue;
      if (normalizePosixPath(m.Destination) === target) {
        return { source: m.Source };
      }
    }
    const covering = findCoveringMount(mounts, target);
    if (covering && covering.Type === 'bind' && covering.Source) {
      const dest = normalizePosixPath(covering.Destination);
      const rel = posix.relative(dest, target);
      return {
        source: rel ? posix.join(covering.Source, rel) : covering.Source,
      };
    }
  }
  return null;
}

export function reconstructWorkerMount(
  container: DockerContainer,
  liveMount: DockerContainer['Mounts'][number],
  readOnly: boolean,
): DockerMount {
  const dest = normalizePosixPath(liveMount.Destination);
  const configured = (container.HostConfig?.Mounts ?? []).find(
    (item) => normalizePosixPath(item.Target) === dest,
  );
  if (liveMount.Type === 'volume') {
    const source = liveMount.Name ?? configured?.Source ?? liveMount.Source;
    assert(
      source,
      'DEPLOYMENT_MOUNT_UNSUPPORTED',
      'Cannot reproduce a container volume mount without a volume name.',
    );
    const volumeOptions = configured?.VolumeOptions
      ? { ...structuredClone(configured.VolumeOptions), NoCopy: true }
      : { NoCopy: true };
    return {
      Type: 'volume',
      Source: source,
      Target: liveMount.Destination,
      ReadOnly: readOnly,
      VolumeOptions: volumeOptions,
    };
  }
  assert(
    liveMount.Source,
    'DEPLOYMENT_MOUNT_UNSUPPORTED',
    'Cannot reproduce a container bind mount without a host source path.',
  );
  return {
    Type: 'bind',
    Source: liveMount.Source,
    Target: liveMount.Destination,
    ReadOnly: readOnly,
    ...(configured?.BindOptions
      ? { BindOptions: structuredClone(configured.BindOptions) }
      : {}),
  };
}

export async function readOptionalJson<T>(
  filePath: string,
  fallback: T,
): Promise<T> {
  try {
    return await readJson<T>(filePath);
  } catch (error: unknown) {
    if (missing(error)) return fallback;
    throw error;
  }
}

async function findImageByRef(
  engine: DockerEngine,
  ref: string,
): Promise<{ Id: string } | null> {
  try {
    return await engine.image(ref);
  } catch (error: unknown) {
    if (safeError(error).code === 'DOCKER_NOT_FOUND') return null;
    throw error;
  }
}

export async function restoreTagMutations(
  engine: DockerEngine,
  mutations: readonly TagMutation[],
): Promise<void> {
  // Only restore or remove `:latest` tags that THIS job actually modified,
  // and only if they still point to the image written by this job.
  for (const mutation of mutations) {
    const currentTag = await findImageByRef(
      engine,
      `${mutation.repository}:${mutation.tag}`,
    );
    if (currentTag?.Id !== mutation.nextId) continue;
    if (mutation.previousId) {
      await engine.tagImage(
        mutation.previousId,
        mutation.repository,
        mutation.tag,
      );
    } else {
      await engine.untagImage(mutation.repository, mutation.tag);
    }
  }
}

export async function syncLatestTags(params: {
  engine: DockerEngine;
  mutationsPath: string;
  targets: readonly { repository: string; imageId: string }[];
}): Promise<void> {
  const { engine, mutationsPath, targets } = params;
  const mutations = await readOptionalJson<TagMutation[]>(mutationsPath, []);
  for (const { repository, imageId } of targets) {
    const existingTag = await findImageByRef(engine, `${repository}:latest`);
    const previousId = existingTag?.Id ?? null;
    if (previousId === imageId) continue;
    if (
      !mutations.some((m) => m.repository === repository && m.tag === 'latest')
    ) {
      mutations.push({
        repository,
        tag: 'latest',
        previousId,
        nextId: imageId,
      });
      await atomicWrite(mutationsPath, mutations);
    }
    await engine.tagImage(imageId, repository, 'latest');
  }
}

export function syntheticComponent(
  component: Component,
  version: string,
  sourceCommit: string,
  platform: Platform,
): InstalledComponent {
  const safeVersion = STABLE_VERSION.test(version) ? version : '0.0.0';
  const safeCommit = /^[a-f0-9]{40}$/.test(sourceCommit)
    ? sourceCommit
    : '0'.repeat(40);
  const repository = OFFICIAL_REPOSITORIES[component];
  const sha256 = '0'.repeat(64);
  const artifact: ReleaseArtifact = {
    kind: 'oci',
    platform,
    name: `${component}-linux-${platform.arch}`,
    url: `ghcr.io/${repository}@sha256:${sha256}`,
    sha256,
    size: 1,
  };
  const manifest: ReleaseManifest = {
    schemaVersion: 1,
    repository,
    component,
    version: safeVersion,
    releaseId: 0,
    tag: safeVersion,
    sourceCommit: safeCommit,
    publishedAt: '1970-01-01T00:00:00.000Z',
    peerVersionRange: '>=0.0.0',
    updaterProtocol: 1,
    maintenanceProtocol: 1,
    bundleFormat: 1,
    artifacts: [artifact],
  };
  return { version: safeVersion, sourceCommit: safeCommit, artifact, manifest };
}

export function buildCommittedInstallation(params: {
  installation: Installation;
  settings: NonNullable<Installation['docker']>;
  plan: PersistedPlan;
  backend: DockerContainer;
  web: DockerContainer;
  updater: DockerContainer;
  tracksLatestTag: (role: ManagedRole) => boolean;
}): Installation {
  const {
    installation,
    settings,
    plan,
    backend,
    web,
    updater,
    tracksLatestTag,
  } = params;
  return {
    ...structuredClone(installation),
    current: structuredClone(plan.targets),
    docker: {
      ...settings,
      backendId: backend.Id,
      backendImage: backend.Config.Image ?? settings.backendImage,
      backendImageId: backend.Image,
      backendUsesLatest: tracksLatestTag('backend'),
      backendNetworks: structuredClone(backend.NetworkSettings?.Networks ?? {}),
      webId: web.Id,
      webImage: web.Config.Image ?? settings.webImage,
      webImageId: web.Image,
      webUsesLatest: tracksLatestTag('web'),
      webNetworks: structuredClone(web.NetworkSettings?.Networks ?? {}),
      updaterId: updater.Id,
      updaterImage: updater.Config.Image ?? settings.updaterImage,
      updaterImageId: updater.Image,
      updaterUsesLatest: tracksLatestTag('updater'),
      updaterNetworks: structuredClone(updater.NetworkSettings?.Networks ?? {}),
    },
  };
}

const ephemeralInstallationIds = new Map<string, string>();

export async function resolveFallbackInstallationId(
  stateDir: string,
  allowRead: boolean,
): Promise<string> {
  if (allowRead) {
    for (const file of ['installation-id.json', 'installation.json']) {
      try {
        const existing = await readJson<{ installationId: string }>(
          join(stateDir, file),
        );
        if (existing?.installationId && UUID.test(existing.installationId)) {
          return existing.installationId;
        }
      } catch {
        /* Try next persisted identity file or fall back to an ephemeral ID. */
      }
    }
  }
  let cached = ephemeralInstallationIds.get(stateDir);
  if (!cached) {
    cached = randomUUID();
    ephemeralInstallationIds.set(stateDir, cached);
  }
  return cached;
}

export async function ensureInstallationId(stateDir: string): Promise<string> {
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  await assertProtectedStateDir(stateDir);
  const idFile = join(stateDir, 'installation-id.json');
  try {
    const existing = await readJson<{ installationId: string }>(idFile);
    if (existing?.installationId && UUID.test(existing.installationId)) {
      return existing.installationId;
    }
  } catch (error) {
    if (!missing(error)) throw error;
  }
  let legacyId: string | null = null;
  try {
    const persisted = await readJson<{ installationId: string }>(
      join(stateDir, 'installation.json'),
    );
    if (persisted?.installationId && UUID.test(persisted.installationId)) {
      legacyId = persisted.installationId;
    }
  } catch {
    /* Ignore absent or unreadable legacy installation.json and mint a new ID. */
  }
  if (legacyId) {
    await atomicWrite(idFile, { installationId: legacyId });
    return legacyId;
  }
  const created = randomUUID();
  await atomicWrite(idFile, { installationId: created });
  return created;
}

export async function resolveDatabaseConfig(params: {
  env: Record<string, string>;
  stateDir: string;
  dataDir: string;
  canPersistState: boolean;
  discoveryBlockers: Blocker[];
}): Promise<DatabaseConfig> {
  const { env, stateDir, dataDir, canPersistState, discoveryBlockers } = params;
  const readDbEnvTrimmed = (key: string): string | undefined =>
    env[key]?.trim();

  const rawDbType = (readDbEnvTrimmed('DB_TYPE') || 'sqlite').toLowerCase();
  if (rawDbType === 'mysql' || rawDbType === 'mariadb') {
    const rawPort = (readDbEnvTrimmed('DB_PORT') || '3306').trim();
    const parsedPort = /^\d+$/.test(rawPort) ? Number(rawPort) : Number.NaN;
    const validPort =
      Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535;
    if (!validPort) {
      discoveryBlockers.push({
        code: 'MYSQL_CONFIGURATION_INVALID',
        message: 'The managed database port configuration is invalid.',
      });
    }
    const passwordFile = join(stateDir, 'mysql.password');
    const storedPassword = `${env.DB_PASSWORD ?? ''}\n`;
    if (validPort && canPersistState) {
      await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
      await assertProtectedStateDir(stateDir);
      const existing = await fs
        .readFile(passwordFile, 'utf8')
        .catch(() => null);
      if (existing !== storedPassword) {
        await atomicWriteText(passwordFile, storedPassword, 0o600);
      }
    }
    return {
      kind: 'mysql',
      host: readDbEnvTrimmed('DB_HOST') || 'localhost',
      port: validPort ? parsedPort : 3306,
      username: readDbEnvTrimmed('DB_USERNAME') || 'root',
      database: env.DB_DATABASE || 'rustdesk_console',
      passwordFile,
      exclusiveSchema: env.SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA === 'true',
    };
  }
  if (rawDbType !== 'sqlite') {
    discoveryBlockers.push({
      code: 'DATABASE_UNSUPPORTED',
      message: 'Automatic updates support SQLite, MySQL, and MariaDB only.',
    });
  }
  return { kind: 'sqlite', path: join(dataDir, 'rustdesk-console.db') };
}
