import { readFileSync } from 'node:fs';
import { Blocker, Component, Installation, PersistedPlan } from '../contracts';
import { assert, safeError, UpdateError } from '../errors';
import {
  DockerContainer,
  DockerEngine,
  hasDynamicPublishedPorts,
  parseOfficialImage,
  usesLatestTag,
  validateContainerApiCompatibility,
} from './docker-engine';
import {
  type ManagedRole,
  parseEnvList,
  stripLeadingSlash,
} from './docker-state';
export { resolveDataDirInControl } from './docker-mounts';

/**
 * Docker Engine API reports `State.Running: true` even while a crash-looping
 * container is in restart backoff (`State.Status === 'restarting'`). Treat
 * restarting containers as not actively running.
 */
export function isContainerRunning(container: DockerContainer): boolean {
  return (
    container.State.Running &&
    container.State.Status !== 'restarting' &&
    (container.State as { Restarting?: boolean }).Restarting !== true
  );
}

export function detectSelfContainerId(
  mountinfoReader: () => string = () =>
    readFileSync('/proc/self/mountinfo', 'utf8'),
  cgroupReader: () => string = () => readFileSync('/proc/self/cgroup', 'utf8'),
): string {
  if (process.env.DOCKER_CONTAINER_ID?.trim()) {
    return process.env.DOCKER_CONTAINER_ID.trim();
  }
  try {
    for (const line of mountinfoReader().split('\n')) {
      const mountPoint = line.trim().split(' ')[4];
      if (
        mountPoint === '/etc/hostname' ||
        mountPoint === '/etc/hosts' ||
        mountPoint === '/etc/resolv.conf'
      ) {
        const match = /\/([a-f0-9]{64})(?:\/|$)/.exec(line);
        if (match) return match[1];
      }
    }
  } catch {
    /* Fall through to cgroup / HOSTNAME check. */
  }
  try {
    const match = /([a-f0-9]{64})(?:\.scope)?$/m.exec(cgroupReader());
    if (match) return match[1];
  } catch {
    /* Fall through to HOSTNAME check. */
  }
  const host = process.env.HOSTNAME?.trim();
  assert(
    host && /^[a-f0-9]{12,64}$/.test(host),
    'DEPLOYMENT_SELF_UNKNOWN',
    'Could not determine the running container identity.',
  );
  return host;
}

function formatHostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function inferContainerPort(
  container: DockerContainer,
  fallbackPort: number,
): number {
  const env = parseEnvList(container.Config.Env);
  if (env.PORT && /^\d+$/.test(env.PORT.trim())) {
    const parsed = Number(env.PORT.trim());
    if (parsed >= 1 && parsed <= 65535) return parsed;
  }
  const exposed = Object.keys(container.Config.ExposedPorts ?? {});
  if (exposed.some((key) => key.toLowerCase() === `${fallbackPort}/tcp`)) {
    return fallbackPort;
  }
  for (const key of exposed) {
    const match = /^(\d+)\/tcp$/i.exec(key);
    if (match) {
      const parsed = Number(match[1]);
      if (parsed >= 1 && parsed <= 65535) return parsed;
    }
  }
  return fallbackPort;
}

/**
 * Resolve an internal HTTP base URL from `observer` (control, backend, or worker)
 * to `target` over a shared Docker network or host network.
 */
export function resolvePeerHttpOrigin(
  observer: DockerContainer,
  target: DockerContainer,
  defaultPort: number,
): string {
  const port = inferContainerPort(target, defaultPort);
  if (
    observer.HostConfig?.NetworkMode === 'host' &&
    target.HostConfig?.NetworkMode === 'host'
  ) {
    return `http://127.0.0.1:${port}`;
  }
  const observerNets = observer.NetworkSettings?.Networks ?? {};
  const targetNets = target.NetworkSettings?.Networks ?? {};
  for (const [netName, targetEndpoint] of Object.entries(targetNets)) {
    if (!observerNets[netName]) continue;
    const ip = targetEndpoint?.IPAddress || targetEndpoint?.GlobalIPv6Address;
    if (ip) return `http://${formatHostForUrl(ip)}:${port}`;
    if (netName !== 'bridge') {
      return `http://${stripLeadingSlash(target.Name)}:${port}`;
    }
  }
  if (observer.HostConfig?.NetworkMode === 'host') {
    for (const targetEndpoint of Object.values(targetNets)) {
      const ip = targetEndpoint?.IPAddress || targetEndpoint?.GlobalIPv6Address;
      if (ip) return `http://${formatHostForUrl(ip)}:${port}`;
    }
  }
  throw new UpdateError(
    'DEPLOYMENT_NETWORK_ISOLATED',
    'The backend and web containers do not share a reachable Docker network.',
  );
}

export const TRACKS_LATEST_LABEL = 'io.rustdesk-console.tracks-latest';
export const INSTALLATION_LABEL = 'io.rustdesk-console.installation';
export const UPDATE_PLAN_LABEL = 'io.rustdesk-console.update-plan';
export const MANAGED_ROLE_LABEL = 'io.rustdesk-console.managed-role';

export function detectUnsupportedOrchestrator(
  container: DockerContainer,
): string | null {
  const keys = Object.keys(container.Config.Labels ?? {});
  if (keys.some((key) => key.startsWith('com.docker.swarm.'))) {
    return 'Docker Swarm';
  }
  if (keys.some((key) => key.startsWith('io.kubernetes.'))) {
    return 'Kubernetes';
  }
  if (keys.some((key) => key.startsWith('com.hashicorp.nomad.'))) {
    return 'Nomad';
  }
  return null;
}

function isHelperOrBackupContainer(
  labels: Record<string, string> | null | undefined,
  names?: string[] | null,
): boolean {
  if (labels?.['io.rustdesk-console.update-job']) return true;
  if (labels?.['com.docker.compose.oneoff'] === 'True') return true;
  return (names ?? []).some((n) => /-previous-[0-9a-f-]{8,}$/i.test(n));
}

function selectUniqueContainerMatch(
  matches: DockerContainer[],
  ambiguousCode: string,
  ambiguousMessage: string,
): DockerContainer | null {
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];
  const running = matches.filter((c) => c.State.Running);
  if (running.length === 1) return running[0];
  throw new UpdateError(ambiguousCode, ambiguousMessage);
}

async function findPairedContainer(
  engine: DockerEngine,
  anchor: DockerContainer,
  role: Component,
  explicitTarget?: string,
): Promise<DockerContainer> {
  const isWeb = role === 'web';
  const serviceName = isWeb ? 'rustdesk-console-web' : 'rustdesk-console';
  const envHint = isWeb
    ? 'SYSTEM_UPDATE_WEB_CONTAINER'
    : 'SYSTEM_UPDATE_BACKEND_CONTAINER';
  const notFoundCode = isWeb
    ? 'DEPLOYMENT_WEB_NOT_FOUND'
    : 'DEPLOYMENT_BACKEND_NOT_FOUND';
  const ambiguousCode = isWeb
    ? 'DEPLOYMENT_WEB_AMBIGUOUS'
    : 'DEPLOYMENT_BACKEND_AMBIGUOUS';

  const safeInspect = async (id: string): Promise<DockerContainer | null> => {
    try {
      return await engine.inspect(id);
    } catch (error) {
      if (safeError(error).code === 'DOCKER_NOT_FOUND') return null;
      throw error;
    }
  };

  const trimmedTarget = explicitTarget?.trim();
  if (trimmedTarget) {
    const explicit = await safeInspect(trimmedTarget);
    assert(
      explicit &&
        explicit.Id !== anchor.Id &&
        !isHelperOrBackupContainer(explicit.Config.Labels, [explicit.Name]),
      notFoundCode,
      `Could not locate the configured ${serviceName} container (${trimmedTarget}).`,
    );
    assert(
      isWeb ||
        explicit.Config.Labels?.['com.docker.compose.service'] !== 'updater',
      notFoundCode,
      `The configured ${envHint} container cannot be the updater container.`,
    );
    assert(
      parseOfficialImage(explicit.Config.Image ?? '', role),
      'UNTRUSTED_SOURCE',
      `The configured ${serviceName} container does not use an official image.`,
    );
    return explicit;
  }

  const all = await engine.list(true);
  const candidates = all.filter(
    (item) =>
      item.Id !== anchor.Id &&
      !isHelperOrBackupContainer(item.Labels, item.Names),
  );

  const project = anchor.Config.Labels?.['com.docker.compose.project'];
  if (project) {
    const inProject: DockerContainer[] = [];
    for (const item of candidates) {
      if (item.Labels?.['com.docker.compose.project'] !== project) continue;
      const inspected = await safeInspect(item.Id);
      if (!inspected) continue;
      const svc = inspected.Config.Labels?.['com.docker.compose.service'];
      const matchesRole = isWeb
        ? svc === serviceName ||
          Boolean(parseOfficialImage(inspected.Config.Image ?? '', 'web'))
        : svc === serviceName ||
          (svc !== 'updater' &&
            Boolean(
              parseOfficialImage(inspected.Config.Image ?? '', 'backend'),
            ));
      if (matchesRole) inProject.push(inspected);
    }
    const selected = selectUniqueContainerMatch(
      inProject,
      ambiguousCode,
      `Multiple ${role} containers were found in the same Compose project.`,
    );
    assert(
      selected,
      notFoundCode,
      `Could not locate the paired ${serviceName} container in this Compose project.`,
    );
    return selected;
  }

  // Non-Compose deployments must share a dedicated user-defined network (never
  // default `bridge` or `host`) and never match containers owned by another
  // Compose project. Otherwise require explicit container naming via env var.
  const anchorCustomNets = new Set(
    Object.keys(anchor.NetworkSettings?.Networks ?? {}).filter(
      (net) => net !== 'bridge' && net !== 'host' && net !== 'none',
    ),
  );
  const sharedMatches: DockerContainer[] = [];
  if (anchorCustomNets.size > 0) {
    for (const item of candidates) {
      if (item.Labels?.['com.docker.compose.project']) continue;
      const inspected = await safeInspect(item.Id);
      if (!inspected) continue;
      if (inspected.Config.Labels?.['com.docker.compose.project']) continue;
      if (
        !isWeb &&
        inspected.Config.Labels?.['com.docker.compose.service'] === 'updater'
      ) {
        continue;
      }
      if (!parseOfficialImage(inspected.Config.Image ?? '', role)) continue;
      const targetNets = Object.keys(inspected.NetworkSettings?.Networks ?? {});
      if (targetNets.some((net) => anchorCustomNets.has(net))) {
        sharedMatches.push(inspected);
      }
    }
  }
  const selected = selectUniqueContainerMatch(
    sharedMatches,
    ambiguousCode,
    `Multiple ${serviceName} containers share the custom network; deploy with Docker Compose or set ${envHint}.`,
  );
  assert(
    selected,
    notFoundCode,
    `Could not uniquely locate the paired ${serviceName} container. Deploy with Docker Compose on a shared project, or set ${envHint} on a dedicated user-defined network.`,
  );
  return selected;
}

export function findPairedBackendContainer(
  engine: DockerEngine,
  control: DockerContainer,
  explicitTarget?: string,
): Promise<DockerContainer> {
  return findPairedContainer(engine, control, 'backend', explicitTarget);
}

export function findPairedWebContainer(
  engine: DockerEngine,
  backend: DockerContainer,
  explicitTarget?: string,
): Promise<DockerContainer> {
  return findPairedContainer(engine, backend, 'web', explicitTarget);
}

export function tracksContainerLatestTag(
  container: DockerContainer | null,
  component: Component,
  persisted: {
    id?: string;
    image?: string;
    imageId?: string;
    usesLatest?: boolean;
  },
): boolean {
  const liveImage = container?.Config.Image ?? '';
  if (usesLatestTag(liveImage)) return true;
  if (!container) return false;
  const labelRepo = container.Config.Labels?.[TRACKS_LATEST_LABEL];
  if (labelRepo) {
    const source = parseOfficialImage(liveImage, component);
    if (source && source.repository === labelRepo) return true;
  }
  if (!persisted.usesLatest || !persisted.image) return false;
  if (persisted.image !== liveImage) return false;
  if (persisted.id && persisted.id !== container.Id) return false;
  if (persisted.imageId && persisted.imageId !== container.Image) return false;
  return true;
}

async function findSharedLatestConflict(params: {
  engine: DockerEngine;
  managedIds: ReadonlySet<string>;
  ownProject: string | undefined;
  trackedRepos: readonly { component: Component; repository: string }[];
}): Promise<{ repository: string; containerName: string } | null> {
  const { engine, managedIds, ownProject, trackedRepos } = params;
  if (trackedRepos.length === 0) return null;
  const matchesTrackedLatest = (
    imageRef: string,
    labels: Record<string, string> | undefined,
  ): string | null => {
    const trackedLabel = labels?.[TRACKS_LATEST_LABEL];
    for (const { component, repository } of trackedRepos) {
      if (parseOfficialImage(imageRef, component)?.repository !== repository) {
        continue;
      }
      if (usesLatestTag(imageRef) || trackedLabel === repository) {
        return repository;
      }
    }
    return null;
  };
  const all = await engine.list(true);
  for (const item of all) {
    if (managedIds.has(item.Id)) continue;
    if (isHelperOrBackupContainer(item.Labels, item.Names)) continue;
    const otherProject = item.Labels?.['com.docker.compose.project'];
    const isRunning = item.State === 'running';
    const isOtherProject = Boolean(otherProject && otherProject !== ownProject);
    if (!isRunning && !isOtherProject) continue;

    const itemName =
      stripLeadingSlash(item.Names?.[0] ?? '') || item.Id.slice(0, 12);
    const imageRef = item.Image ?? '';
    const directMatch = matchesTrackedLatest(imageRef, item.Labels);
    if (directMatch) {
      return { repository: directMatch, containerName: itemName };
    }

    const svc = item.Labels?.['com.docker.compose.service'];
    const looksRelated =
      imageRef.startsWith('sha256:') ||
      Boolean(item.Labels?.[TRACKS_LATEST_LABEL]) ||
      svc === 'rustdesk-console' ||
      svc === 'rustdesk-console-web' ||
      svc === 'updater';
    if (looksRelated) {
      const inspected = await engine.find(item.Id);
      if (!inspected) continue;
      const inspectedMatch = matchesTrackedLatest(
        inspected.Config.Image ?? '',
        inspected.Config.Labels,
      );
      if (inspectedMatch) {
        return {
          repository: inspectedMatch,
          containerName: stripLeadingSlash(inspected.Name) || itemName,
        };
      }
    }
  }
  return null;
}

function hasComposeOverrideConfigFile(container: DockerContainer): boolean {
  const raw =
    container.Config.Labels?.['com.docker.compose.project.config_files'] ?? '';
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .some((entry) =>
      /(?:^|[/\\])(?:docker-)?compose\.override\.ya?ml$/i.test(entry),
    );
}

export async function validateDeploymentDefinitionSync(params: {
  engine: DockerEngine;
  installation: Installation;
  control: DockerContainer;
  backend: DockerContainer | null;
  web: DockerContainer | null;
  discoveryBlockers: Blocker[];
}): Promise<void> {
  const { engine, installation, control, backend, web, discoveryBlockers } =
    params;
  const docker = installation.docker;
  if (!docker || docker.overrideFile) return;

  const roles: readonly [
    ManagedRole,
    Component,
    DockerContainer | null,
    boolean,
  ][] = [
    [
      'backend',
      'backend',
      backend,
      docker.backendUsesLatest ?? usesLatestTag(backend?.Config.Image ?? ''),
    ],
    [
      'web',
      'web',
      web,
      docker.webUsesLatest ?? usesLatestTag(web?.Config.Image ?? ''),
    ],
    [
      'updater',
      'backend',
      control,
      docker.updaterUsesLatest ?? usesLatestTag(control.Config.Image ?? ''),
    ],
  ];

  const managedIds = new Set<string>();
  const trackedRepos: { component: Component; repository: string }[] = [];
  for (const [role, component, container, usesLatest] of roles) {
    if (!container) continue;
    managedIds.add(container.Id);
    const image = container.Config.Image ?? '';
    const source = parseOfficialImage(image, component);
    if (!source) continue;
    if (!usesLatest) {
      const staleOverrideHint = hasComposeOverrideConfigFile(container)
        ? ' A Compose override file is loaded; if you migrated from a legacy 1.12.x layout, remove the stale docker-compose.override.yml file and recreate with --pull never.'
        : '';
      discoveryBlockers.push({
        code: 'DEPLOYMENT_IMAGE_PINNED',
        message: `The ${role} container uses a pinned image (${image}) without a managed Compose override file. Switch it to :latest for automatic updates, or update pinned versions manually in your Compose/orchestrator definition.${staleOverrideHint}`,
      });
      continue;
    }
    if (
      !trackedRepos.some(
        (entry) =>
          entry.component === component &&
          entry.repository === source.repository,
      )
    ) {
      trackedRepos.push({ component, repository: source.repository });
    }
  }

  if (trackedRepos.length === 0) return;
  const ownProject =
    backend?.Config.Labels?.['com.docker.compose.project'] ??
    control.Config.Labels?.['com.docker.compose.project'];
  try {
    const conflict = await findSharedLatestConflict({
      engine,
      managedIds,
      ownProject,
      trackedRepos,
    });
    if (conflict) {
      discoveryBlockers.push({
        code: 'DEPLOYMENT_SHARED_LATEST_CONFLICT',
        message: `Another rustdesk-console container (${conflict.containerName}) on this Docker host uses ${conflict.repository}. Automatic :latest tag updates are disabled when multiple stacks share a host without per-project Compose override files.`,
      });
    }
  } catch (error) {
    discoveryBlockers.push(safeError(error).blocker());
  }
}

export function collectLatestTagTargets(params: {
  plan: PersistedPlan;
  backend: DockerContainer;
  web: DockerContainer;
  updater: DockerContainer | null;
  tracksLatestTag: (role: ManagedRole) => boolean;
  configuredImage: (role: ManagedRole) => string;
}): { repository: string; imageId: string }[] {
  const { plan, backend, web, updater, tracksLatestTag, configuredImage } =
    params;
  const isUpdated = (component: Component): boolean =>
    plan.view.components.some(
      (c) => c.component === component && c.action === 'update',
    );
  const backendUpdated = isUpdated('backend');
  const candidates: readonly [
    ManagedRole,
    Component,
    DockerContainer | null,
    boolean,
  ][] = [
    ['backend', 'backend', backend, backendUpdated],
    ['web', 'web', web, isUpdated('web')],
    ['updater', 'backend', updater, backendUpdated],
  ];
  const targets: { repository: string; imageId: string }[] = [];
  for (const [role, component, live, updated] of candidates) {
    if (!live || !updated || !tracksLatestTag(role)) continue;
    const source = parseOfficialImage(configuredImage(role), component);
    if (
      source &&
      !targets.some(
        (entry) =>
          entry.repository === source.repository &&
          entry.imageId === live.Image,
      )
    ) {
      targets.push({ repository: source.repository, imageId: live.Image });
    }
  }
  return targets;
}

export function validateManagedContainerContracts(params: {
  updater: DockerContainer | null;
  backend: DockerContainer | null;
  web: DockerContainer | null;
  apiVersion: string;
  blockers: Blocker[];
  checkUpdaterRunning?: boolean;
}): void {
  const { updater, backend, web, apiVersion, blockers, checkUpdaterRunning } =
    params;
  const managed: readonly [DockerContainer | null, Component, string][] = [
    [updater, 'backend', 'updater'],
    [backend, 'backend', 'backend'],
    [web, 'web', 'web'],
  ];
  for (const [container, role, label] of managed) {
    if (!container) continue;
    const apiIncompat = validateContainerApiCompatibility(
      container,
      apiVersion,
    );
    if (apiIncompat) {
      blockers.push({
        code: 'DOCKER_API_FEATURE_UNSUPPORTED',
        message: `The ${label} container configuration is incompatible with the host Docker daemon: ${apiIncompat}`,
      });
    }
    const orchestrator = detectUnsupportedOrchestrator(container);
    if (orchestrator) {
      blockers.push({
        code: 'DEPLOYMENT_ORCHESTRATOR_UNSUPPORTED',
        message: `Automatic updates are not supported for ${orchestrator}-managed containers; update through your orchestrator instead.`,
      });
    }
    if (container.HostConfig?.AutoRemove === true) {
      blockers.push({
        code: 'DEPLOYMENT_AUTOREMOVE_UNSUPPORTED',
        message: `The ${label} container has AutoRemove (--rm) enabled and cannot be stopped or rolled back safely. Recreate it without --rm before updating.`,
      });
    }
    if (hasDynamicPublishedPorts(container)) {
      blockers.push({
        code: 'DEPLOYMENT_DYNAMIC_PORTS_UNSUPPORTED',
        message: `The ${label} container uses dynamically allocated host ports. Switch to fixed host port bindings before using automatic updates.`,
      });
    }
    if (!parseOfficialImage(container.Config.Image ?? '', role)) {
      blockers.push({
        code: 'UNTRUSTED_SOURCE',
        message: `The ${label} container does not use an official Docker Hub, GHCR, or ACR image.`,
      });
    }
  }
  if (updater && backend) {
    const backendSource = parseOfficialImage(
      backend.Config.Image ?? '',
      'backend',
    );
    const updaterSource = parseOfficialImage(
      updater.Config.Image ?? '',
      'backend',
    );
    if (
      backendSource &&
      updaterSource &&
      backendSource.repository !== updaterSource.repository
    ) {
      blockers.push({
        code: 'DEPLOYMENT_REGISTRY_MISMATCH',
        message: `The updater and rustdesk-console containers use different official image repositories (${updaterSource.repository} vs ${backendSource.repository}). Align both containers to the same official registry before updating.`,
      });
    }
  }
  if (checkUpdaterRunning && updater && !isContainerRunning(updater)) {
    blockers.push({
      code: 'DEPLOYMENT_CONTAINER_STOPPED',
      message:
        'The updater container must be running before starting an update.',
    });
  }
  if (backend && !isContainerRunning(backend)) {
    blockers.push({
      code: 'DEPLOYMENT_CONTAINER_STOPPED',
      message: 'Start the rustdesk-console container before updating.',
    });
  }
  if (web && !isContainerRunning(web)) {
    blockers.push({
      code: 'DEPLOYMENT_WEB_STOPPED',
      message: 'Start the rustdesk-console-web container before updating.',
    });
  }
}
