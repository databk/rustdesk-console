import { promises as fs } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { Component, Installation, PersistedPlan } from '../contracts';
import { assert, UpdateError } from '../errors';
import { atomicWrite, atomicWriteText, missing } from '../io';
import {
  DockerContainer,
  parseOfficialImage,
  targetImageReference,
} from './docker-engine';
import { normalizePosixPath, readOptionalJson } from './docker-state';

export interface OverrideBackup {
  existed: boolean;
  content: string | null;
  writtenContent?: string;
}

const LEGACY_OVERRIDE_NAMES = [
  'compose.override.yml',
  'compose.override.yaml',
  'docker-compose.override.yml',
  'docker-compose.override.yaml',
] as const;

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function isManagedImageOnlyOverride(
  filePath: string,
  requiredServices: readonly string[],
): Promise<boolean> {
  if (!(await isRegularFile(filePath))) return false;
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false;
    }
    const topKeys = Object.keys(parsed);
    if (topKeys.length !== 1 || topKeys[0] !== 'services') return false;
    const services = (parsed as { services: unknown }).services;
    if (!services || typeof services !== 'object' || Array.isArray(services)) {
      return false;
    }
    const entries = Object.entries(services as Record<string, unknown>);
    const requiredSet = new Set(requiredServices);
    if (entries.length !== requiredSet.size) return false;
    return entries.every(([svcName, svcDef]) => {
      if (!requiredSet.has(svcName)) return false;
      if (!svcDef || typeof svcDef !== 'object' || Array.isArray(svcDef)) {
        return false;
      }
      const svcKeys = Object.keys(svcDef);
      const image = (svcDef as { image?: unknown }).image;
      return (
        svcKeys.length === 1 &&
        svcKeys[0] === 'image' &&
        typeof image === 'string' &&
        image.trim().length > 0
      );
    });
  } catch {
    return false;
  }
}

export async function detectLegacyOverrideFile(
  control: DockerContainer,
  composeRoot: string,
  requiredServices: readonly string[],
  recordedOverrideFile?: string,
): Promise<string | undefined> {
  const normalizedRoot = normalizePosixPath(composeRoot);
  const matchesRecordedOwnership = (candidate: string): boolean =>
    !recordedOverrideFile ||
    resolve(candidate) === resolve(recordedOverrideFile);
  const recorded =
    control.Config.Labels?.['com.docker.compose.project.config_files'];
  if (recorded && recorded.trim().length > 0) {
    const files = recorded
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    // Compose applies config files in order; only adopt a managed override when
    // it is the final file so no subsequent Compose file can override its images.
    const lastEntry = files[files.length - 1];
    if (!lastEntry) return undefined;
    const forwardEntry = lastEntry.replace(/\\/g, '/');
    const normalizedEntry = normalizePosixPath(lastEntry);
    const base = posix.basename(normalizedEntry);
    const isAbs =
      posix.isAbsolute(forwardEntry) || /^[A-Za-z]:\//.test(forwardEntry);
    const inRoot = isAbs
      ? posix.dirname(normalizedEntry) === normalizedRoot
      : posix.dirname(posix.normalize(forwardEntry)) === '.';
    if (
      !(LEGACY_OVERRIDE_NAMES as readonly string[]).includes(base) ||
      !inRoot
    ) {
      return undefined;
    }
    const candidate = join(composeRoot, base);
    return matchesRecordedOwnership(candidate) &&
      (await isManagedImageOnlyOverride(candidate, requiredServices))
      ? candidate
      : undefined;
  }
  for (const name of LEGACY_OVERRIDE_NAMES) {
    const candidate = join(composeRoot, name);
    if (
      matchesRecordedOwnership(candidate) &&
      (await isManagedImageOnlyOverride(candidate, requiredServices))
    ) {
      return candidate;
    }
  }
  return undefined;
}

function pinnedOverrideRef(
  source: ReturnType<typeof parseOfficialImage>,
  target: PersistedPlan['targets'][Component],
): string {
  if (!source) return target.artifact.url;
  if (source.registry === 'acr') {
    return target.artifact.acrSha256
      ? `${source.repository}@sha256:${target.artifact.acrSha256}`
      : targetImageReference(source, target.version);
  }
  return `${source.repository}@sha256:${target.artifact.sha256}`;
}

function overrideImageRef(
  component: Component,
  plan: PersistedPlan,
  liveContainer: DockerContainer,
  configuredImage: string,
): string {
  const changed = plan.view.components.some(
    (c) => c.component === component && c.action === 'update',
  );
  const liveImage = liveContainer.Config.Image ?? '';
  const target = plan.targets[component];
  if (
    liveImage.includes('@sha256:') &&
    parseOfficialImage(liveImage, component)
  ) {
    return liveImage;
  }
  if (!changed) {
    if (target.manifest.releaseId > 0) {
      return pinnedOverrideRef(
        parseOfficialImage(liveImage || configuredImage, component),
        target,
      );
    }
    return liveImage || configuredImage;
  }
  return pinnedOverrideRef(
    parseOfficialImage(configuredImage, component),
    target,
  );
}

export async function syncManagedOverride(params: {
  plan: PersistedPlan;
  settings: NonNullable<Installation['docker']>;
  overrideBackupPath: string;
  backend: DockerContainer;
  web: DockerContainer;
  updater: DockerContainer;
}): Promise<void> {
  const { plan, settings, overrideBackupPath, backend, web, updater } = params;
  if (!settings.overrideFile || !settings.composeServices) return;
  const requiredServices = [
    settings.composeServices.backend,
    settings.composeServices.web,
    settings.composeServices.updater,
  ];
  const backendOverride = overrideImageRef(
    'backend',
    plan,
    backend,
    settings.backendImage,
  );
  const webOverride = overrideImageRef('web', plan, web, settings.webImage);
  const backendChanged = plan.view.components.some(
    (c) => c.component === 'backend' && c.action === 'update',
  );
  if (backendChanged && settings.updaterImage) {
    const backendSource = parseOfficialImage(settings.backendImage, 'backend');
    const updaterSource = parseOfficialImage(settings.updaterImage, 'backend');
    assert(
      !backendSource ||
        !updaterSource ||
        backendSource.repository === updaterSource.repository,
      'DEPLOYMENT_REGISTRY_MISMATCH',
      'The updater and rustdesk-console containers must use the same official image repository.',
    );
  }
  const updaterOverride = backendChanged
    ? backendOverride
    : updater.Config.Image?.includes('@sha256:')
      ? updater.Config.Image
      : backendOverride;
  const nextOverrideContent = `${JSON.stringify(
    {
      services: {
        [settings.composeServices.backend]: { image: backendOverride },
        [settings.composeServices.web]: { image: webOverride },
        [settings.composeServices.updater]: { image: updaterOverride },
      },
    },
    null,
    2,
  )}\n`;

  const existingBackup = await readOptionalJson<OverrideBackup | null>(
    overrideBackupPath,
    null,
  );
  if (!existingBackup) {
    let existed = false;
    let content: string | null = null;
    try {
      const stat = await fs.lstat(settings.overrideFile);
      assert(
        stat.isFile() && !stat.isSymbolicLink(),
        'INSTALLATION_PERMISSIONS',
        'The Compose override file must be a regular non-symlink file.',
      );
      assert(
        await isManagedImageOnlyOverride(
          settings.overrideFile,
          requiredServices,
        ),
        'CONFIGURATION_DRIFT',
        'The Compose override file contains custom non-image settings and will not be overwritten automatically.',
      );
      existed = true;
      content = await fs.readFile(settings.overrideFile, 'utf8');
    } catch (error: unknown) {
      if (!missing(error)) throw error;
    }
    await atomicWrite(overrideBackupPath, {
      existed,
      content,
      writtenContent: nextOverrideContent,
    });
  }
  await atomicWriteText(settings.overrideFile, nextOverrideContent, 0o644);
}

export async function restoreManagedOverride(
  overrideFile: string,
  overrideBackup: OverrideBackup,
): Promise<void> {
  let currentContent: string | null = null;
  try {
    const stat = await fs.lstat(overrideFile);
    assert(
      stat.isFile() && !stat.isSymbolicLink(),
      'INSTALLATION_PERMISSIONS',
      'The Compose override file must be a regular non-symlink file.',
    );
    currentContent = await fs.readFile(overrideFile, 'utf8');
  } catch (error: unknown) {
    if (!missing(error)) throw error;
  }
  if (
    overrideBackup.writtenContent !== undefined &&
    currentContent !== null &&
    currentContent !== overrideBackup.writtenContent &&
    currentContent !== overrideBackup.content
  ) {
    throw new UpdateError(
      'CONFIGURATION_DRIFT',
      'The Compose override file was modified externally after commit and will not be overwritten during rollback.',
    );
  }
  if (overrideBackup.existed && typeof overrideBackup.content === 'string') {
    await atomicWriteText(overrideFile, overrideBackup.content, 0o644);
  } else if (!overrideBackup.existed) {
    await fs.rm(overrideFile, { force: true });
  }
}
