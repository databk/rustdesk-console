import { posix, resolve } from 'node:path';
import { Blocker } from '../contracts';
import { safeError } from '../errors';
import { DockerContainer, DockerEngine } from './docker-engine';
import {
  findCoveringMount,
  findDockerSocketMount,
  normalizePosixPath,
  parseEnvList,
  stripLeadingSlash,
} from './docker-state';

export type StorageLocation =
  | {
      kind: 'bind';
      path: string;
      readOnly: boolean;
      mountDest: string;
    }
  | {
      kind: 'volume';
      volume: string;
      path: string;
      readOnly: boolean;
      mountDest: string;
    };

function resolveVolumeSubpath(
  container: DockerContainer,
  destination: string,
): string {
  const normDest = normalizePosixPath(destination);
  const configured = (container.HostConfig?.Mounts ?? []).find(
    (item) => normalizePosixPath(item.Target) === normDest,
  );
  const raw = configured?.VolumeOptions?.Subpath ?? '';
  if (!raw) return '';
  return posix.normalize(raw).replace(/^\/+/, '');
}

function normalizeBindSourceForCompare(value: string): string {
  const forward = value.replace(/\\/g, '/');
  const winDrive = /^([A-Za-z]):\/(.*)$/.exec(forward);
  if (winDrive) {
    return posix.resolve(
      '/',
      `__drive_${winDrive[1].toLowerCase()}__`,
      winDrive[2],
    );
  }
  const desktopMount =
    /^\/(?:run\/desktop\/mnt\/host|host_mnt)\/([A-Za-z])(?:\/(.*))?$/.exec(
      forward,
    );
  if (desktopMount) {
    return posix.resolve(
      '/',
      `__drive_${desktopMount[1].toLowerCase()}__`,
      desktopMount[2] ?? '',
    );
  }
  return normalizePosixPath(value);
}

function isAbsoluteContainerPath(value: string | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  return trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed);
}

function posixPathsOverlap(left: string, right: string): boolean {
  const a = posix.resolve('/', left);
  const b = posix.resolve('/', right);
  if (a === '/' || b === '/') return true;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function storageLocationEquals(
  left: StorageLocation,
  right: StorageLocation,
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'bind' && right.kind === 'bind') {
    return left.path === right.path;
  }
  if (left.kind === 'volume' && right.kind === 'volume') {
    return left.volume === right.volume && left.path === right.path;
  }
  return false;
}

export function storageLocationsOverlap(
  left: StorageLocation,
  right: StorageLocation,
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'bind' && right.kind === 'bind') {
    return posixPathsOverlap(left.path, right.path);
  }
  if (left.kind === 'volume' && right.kind === 'volume') {
    return (
      left.volume === right.volume && posixPathsOverlap(left.path, right.path)
    );
  }
  return false;
}

function mountToStorageLocation(
  container: DockerContainer,
  mount: DockerContainer['Mounts'][number],
  subRel = '',
): StorageLocation | null {
  const mountDest = normalizePosixPath(mount.Destination);
  if (mount.Type === 'bind' && mount.Source) {
    const base = normalizeBindSourceForCompare(mount.Source);
    const fullPath = subRel ? posix.join(base, subRel) : base;
    return {
      kind: 'bind',
      path: posix.resolve('/', fullPath),
      readOnly: !mount.RW,
      mountDest,
    };
  }
  if (mount.Type === 'volume') {
    const volume = mount.Name || mount.Source;
    if (!volume) return null;
    const subpath = resolveVolumeSubpath(container, mount.Destination);
    const fullPath = posix.resolve('/', subpath || '.', subRel || '.');
    return {
      kind: 'volume',
      volume,
      path: fullPath,
      readOnly: !mount.RW,
      mountDest,
    };
  }
  return null;
}

export function resolveContainerPathStorage(
  container: DockerContainer,
  targetPath: string,
): StorageLocation | null {
  if (!isAbsoluteContainerPath(targetPath)) return null;
  const covering = findCoveringMount(
    container.Mounts ?? [],
    targetPath,
    container.HostConfig?.Tmpfs,
  );
  if (!covering) return null;
  const subRel = posix.relative(
    normalizePosixPath(covering.Destination),
    normalizePosixPath(targetPath),
  );
  return mountToStorageLocation(container, covering, subRel);
}

function listContainerStorageMounts(
  container: DockerContainer,
): StorageLocation[] {
  const locations: StorageLocation[] = [];
  for (const mount of container.Mounts ?? []) {
    const loc = mountToStorageLocation(container, mount);
    if (loc) locations.push(loc);
  }
  return locations;
}

export function resolveDataDirInControl(
  control: DockerContainer,
  backend: DockerContainer,
  backendDataDir: string,
  composeRoot?: string,
): string | null {
  const backendMount = findCoveringMount(
    backend.Mounts ?? [],
    backendDataDir,
    backend.HostConfig?.Tmpfs,
  );
  const backendLoc = resolveContainerPathStorage(backend, backendDataDir);
  if (!backendMount || !backendMount.RW || !backendLoc) return null;
  const ensureUnshadowedInControl = (candidate: string): string | null => {
    const controlLoc = resolveContainerPathStorage(control, candidate);
    return controlLoc &&
      !controlLoc.readOnly &&
      storageLocationEquals(backendLoc, controlLoc)
      ? candidate
      : null;
  };
  const subRel = posix.relative(
    normalizePosixPath(backendMount.Destination),
    normalizePosixPath(backendDataDir),
  );
  if (backendMount.Type === 'bind' && backendMount.Source) {
    const backendSource = normalizeBindSourceForCompare(backendMount.Source);
    const hostDataPath = subRel
      ? posix.join(backendSource, subRel)
      : backendSource;
    const normalizedRoot = composeRoot
      ? normalizePosixPath(composeRoot)
      : normalizePosixPath(backendDataDir);
    const candidates: {
      mount: DockerContainer['Mounts'][number];
      preferred: boolean;
      srcLen: number;
    }[] = [];
    for (const mount of control.Mounts ?? []) {
      if (mount.Type !== 'bind' || !mount.RW || !mount.Source) continue;
      const src = normalizeBindSourceForCompare(mount.Source);
      if (
        src !== '/' &&
        hostDataPath !== src &&
        !hostDataPath.startsWith(`${src}/`)
      ) {
        continue;
      }
      const dest = normalizePosixPath(mount.Destination);
      const preferred =
        dest === normalizedRoot || dest.startsWith(`${normalizedRoot}/`);
      candidates.push({ mount, preferred, srcLen: src.length });
    }
    candidates.sort(
      (a, b) =>
        Number(b.preferred) - Number(a.preferred) || b.srcLen - a.srcLen,
    );
    for (const { mount } of candidates) {
      const controlRel = posix.relative(
        normalizeBindSourceForCompare(mount.Source),
        hostDataPath,
      );
      const mapped = ensureUnshadowedInControl(
        controlRel
          ? resolve(mount.Destination, ...controlRel.split('/'))
          : resolve(mount.Destination),
      );
      if (mapped) return mapped;
    }
    return null;
  }
  if (backendMount.Type === 'volume' && backendMount.Name) {
    const backendSubpath = resolveVolumeSubpath(
      backend,
      backendMount.Destination,
    );
    const backendVolPath = posix.resolve('/', backendSubpath, subRel || '.');
    for (const mount of control.Mounts ?? []) {
      if (
        mount.Type !== 'volume' ||
        !mount.RW ||
        mount.Name !== backendMount.Name
      ) {
        continue;
      }
      const controlSubpath = resolveVolumeSubpath(control, mount.Destination);
      const controlVolRoot = posix.resolve('/', controlSubpath || '.');
      if (
        backendVolPath !== controlVolRoot &&
        !backendVolPath.startsWith(
          controlVolRoot === '/' ? '/' : `${controlVolRoot}/`,
        )
      ) {
        continue;
      }
      const relFromControl = posix.relative(controlVolRoot, backendVolPath);
      const mapped = ensureUnshadowedInControl(
        relFromControl
          ? resolve(mount.Destination, ...relFromControl.split('/'))
          : resolve(mount.Destination),
      );
      if (mapped) return mapped;
    }
  }
  return null;
}

function findNestedDataMounts(
  container: DockerContainer,
  dataDir: string,
): string[] {
  const normData = normalizePosixPath(dataDir);
  if (normData === '/') return [];
  const excludedPrefixes = [
    `${normData}/server`,
    `${normData}/server-relay`,
    `${normData}/management`,
  ];
  const nested: string[] = [];
  const destinations = [
    ...(container.Mounts ?? []).map((mount) => mount.Destination),
    ...Object.keys(container.HostConfig?.Tmpfs ?? {}).filter((dest) =>
      dest.trim(),
    ),
  ];
  for (const rawDest of destinations) {
    const dest = normalizePosixPath(rawDest);
    if (dest === normData || !dest.startsWith(`${normData}/`)) continue;
    if (
      excludedPrefixes.some(
        (prefix) => dest === prefix || dest.startsWith(`${prefix}/`),
      )
    ) {
      continue;
    }
    if (!nested.includes(dest)) nested.push(dest);
  }
  return nested;
}

function pushUniqueBlocker(blockers: Blocker[], blocker: Blocker): void {
  if (!blockers.some((existing) => existing.code === blocker.code)) {
    blockers.push(blocker);
  }
}

function validateBusinessMountIsolation(params: {
  container: DockerContainer;
  label: 'backend' | 'web';
  socketPath: string;
  updaterDockerSocketLoc: StorageLocation | null;
  updaterState: StorageLocation | null;
  updaterMaint: StorageLocation | null;
  updaterIpcDir: StorageLocation | null;
  discoveryBlockers: Blocker[];
}): void {
  const {
    container,
    label,
    socketPath,
    updaterDockerSocketLoc,
    updaterState,
    updaterMaint,
    updaterIpcDir,
    discoveryBlockers,
  } = params;
  const containerMounts = listContainerStorageMounts(container);
  const hasDockerSock =
    Boolean(findDockerSocketMount(container.Mounts ?? [], socketPath)) ||
    Boolean(
      updaterDockerSocketLoc &&
      containerMounts.some((mount) =>
        storageLocationsOverlap(mount, updaterDockerSocketLoc),
      ),
    );
  if (hasDockerSock) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'BUSINESS_DOCKER_SOCKET_MOUNTED',
      message: `The ${label} container must not mount the Docker socket.`,
    });
  }
  if (
    updaterState &&
    containerMounts.some((mount) =>
      storageLocationsOverlap(mount, updaterState),
    )
  ) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'STATE_NOT_ISOLATED',
      message: `The ${label} container must not mount updater private state storage.`,
    });
  }
  if (
    updaterMaint &&
    containerMounts.some(
      (mount) =>
        !mount.readOnly && storageLocationsOverlap(mount, updaterMaint),
    )
  ) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'DEPLOYMENT_MAINTENANCE_MOUNT_UNSAFE',
      message: `The ${label} container must mount updater maintenance storage read-only.`,
    });
  }
  if (
    updaterIpcDir &&
    containerMounts.some(
      (mount) =>
        !mount.readOnly && storageLocationsOverlap(mount, updaterIpcDir),
    )
  ) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'DEPLOYMENT_IPC_MOUNT_UNSAFE',
      message: `The ${label} container must mount updater IPC storage read-only.`,
    });
  }
}

function validateBackendSharedFences(params: {
  control: DockerContainer;
  backend: DockerContainer;
  controlDataDir: string;
  updaterMaint: StorageLocation | null;
  updaterIpcSocket: StorageLocation | null;
  discoveryBlockers: Blocker[];
}): void {
  const {
    control,
    backend,
    controlDataDir,
    updaterMaint,
    updaterIpcSocket,
    discoveryBlockers,
  } = params;
  const backendEnv = parseEnvList(backend.Config.Env);
  const backendDataDir = backendEnv.DATA_DIR || '/data';
  const allNested = Array.from(
    new Set([
      ...findNestedDataMounts(backend, backendDataDir),
      ...findNestedDataMounts(control, controlDataDir),
    ]),
  );
  if (allNested.length > 0) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'DEPLOYMENT_NESTED_DATA_MOUNT_UNSUPPORTED',
      message: `Additional nested mounts inside DATA_DIR (${allNested.join(', ')}) are not supported for automatic backup and rollback. Consolidate business data under a single shared DATA_DIR mount or update manually.`,
    });
  }
  const backendMaintFile = backendEnv.SYSTEM_UPDATE_MAINTENANCE_FILE?.trim();
  const backendMaint = backendMaintFile
    ? resolveContainerPathStorage(backend, backendMaintFile)
    : null;
  if (
    !backendMaintFile ||
    !backendMaint ||
    !updaterMaint ||
    !storageLocationEquals(updaterMaint, backendMaint)
  ) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'DEPLOYMENT_MAINTENANCE_FENCE_UNSHARED',
      message:
        'Configure SYSTEM_UPDATE_MAINTENANCE_FILE on rustdesk-console and mount the same updater maintenance storage read-only as updater before updating.',
    });
  } else if (!backendMaint.readOnly) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'DEPLOYMENT_MAINTENANCE_MOUNT_UNSAFE',
      message:
        'The backend container must mount updater maintenance storage read-only.',
    });
  }

  const backendSocketFile =
    backendEnv.SYSTEM_UPDATE_SOCKET?.trim() ||
    '/run/rustdesk-console-updater/control.sock';
  const backendIpc = resolveContainerPathStorage(backend, backendSocketFile);
  if (
    !backendIpc ||
    !updaterIpcSocket ||
    !storageLocationEquals(updaterIpcSocket, backendIpc)
  ) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'DEPLOYMENT_IPC_UNSHARED',
      message:
        'Mount the same updater IPC storage read-only on rustdesk-console (matching SYSTEM_UPDATE_SOCKET) as updater before updating.',
    });
  } else if (!backendIpc.readOnly) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'DEPLOYMENT_IPC_MOUNT_UNSAFE',
      message:
        'The backend container must mount updater IPC storage read-only.',
    });
  }
}

export function validateBusinessStorageAndFences(params: {
  control: DockerContainer;
  backend: DockerContainer | null;
  web: DockerContainer | null;
  paths: {
    socketPath: string;
    dataDir: string;
    stateDir: string;
    ipcDir: string;
    socketFile: string;
    maintenanceFile: string;
  };
  discoveryBlockers: Blocker[];
}): void {
  const { control, backend, web, paths, discoveryBlockers } = params;
  const updaterState = resolveContainerPathStorage(control, paths.stateDir);
  const updaterMaint = resolveContainerPathStorage(
    control,
    paths.maintenanceFile,
  );
  const updaterIpcDir = resolveContainerPathStorage(control, paths.ipcDir);
  const updaterIpcSocket = resolveContainerPathStorage(
    control,
    paths.socketFile,
  );
  const updaterData = resolveContainerPathStorage(control, paths.dataDir);
  const updaterDockerSocket = findDockerSocketMount(
    control.Mounts ?? [],
    paths.socketPath,
  );
  const updaterDockerSocketLoc: StorageLocation | null = updaterDockerSocket
    ? {
        kind: 'bind',
        path: normalizeBindSourceForCompare(updaterDockerSocket.source),
        readOnly: false,
        mountDest: paths.socketPath,
      }
    : null;

  if (
    updaterData &&
    updaterState &&
    storageLocationsOverlap(updaterData, updaterState)
  ) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'STATE_NOT_ISOLATED',
      message: 'Updater state storage overlaps the business data mount.',
    });
  }
  if (
    updaterData &&
    updaterMaint &&
    storageLocationsOverlap(updaterData, updaterMaint)
  ) {
    pushUniqueBlocker(discoveryBlockers, {
      code: 'STATE_NOT_ISOLATED',
      message: 'Updater maintenance storage overlaps the business data mount.',
    });
  }

  for (const [container, label] of [
    [backend, 'backend'],
    [web, 'web'],
  ] as const) {
    if (!container) continue;
    validateBusinessMountIsolation({
      container,
      label,
      socketPath: paths.socketPath,
      updaterDockerSocketLoc,
      updaterState,
      updaterMaint,
      updaterIpcDir,
      discoveryBlockers,
    });
  }

  if (backend) {
    validateBackendSharedFences({
      control,
      backend,
      controlDataDir: paths.dataDir,
      updaterMaint,
      updaterIpcSocket,
      discoveryBlockers,
    });
  }
}

function collectCrossContainerRefs(
  container: DockerContainer,
): { kind: string; target: string }[] {
  const refs: { kind: string; target: string }[] = [];
  const hc = container.HostConfig;
  if (hc?.NetworkMode?.startsWith('container:')) {
    const target = hc.NetworkMode.slice('container:'.length).trim();
    if (target) refs.push({ kind: 'network_mode', target });
  }
  if (hc?.IpcMode?.startsWith('container:')) {
    const target = hc.IpcMode.slice('container:'.length).trim();
    if (target) refs.push({ kind: 'ipc', target });
  }
  if (hc?.PidMode?.startsWith('container:')) {
    const target = hc.PidMode.slice('container:'.length).trim();
    if (target) refs.push({ kind: 'pid', target });
  }
  for (const entry of hc?.VolumesFrom ?? []) {
    const target = entry.split(':')[0]?.trim();
    if (target) refs.push({ kind: 'volumes_from', target });
  }
  return refs;
}

function isHelperOrBackupSummary(
  labels: Record<string, string> | null | undefined,
  names?: string[] | null,
): boolean {
  if (labels?.['io.rustdesk-console.update-job']) return true;
  if (labels?.['com.docker.compose.oneoff'] === 'True') return true;
  return (names ?? []).some((n) => /-previous-[0-9a-f-]{8,}$/i.test(n));
}

export async function validateCrossContainerReferences(params: {
  engine: DockerEngine;
  control: DockerContainer;
  backend: DockerContainer | null;
  web: DockerContainer | null;
  discoveryBlockers: Blocker[];
}): Promise<void> {
  const { engine, control, backend, web, discoveryBlockers } = params;
  const managed: {
    container: DockerContainer;
    role: string;
    name: string;
  }[] = [];
  for (const [container, role] of [
    [control, 'updater'],
    [backend, 'backend'],
    [web, 'web'],
  ] as const) {
    if (!container) continue;
    managed.push({
      container,
      role,
      name: stripLeadingSlash(container.Name),
    });
  }
  if (managed.length === 0) return;

  const matchManagedTarget = (
    rawTarget: string,
  ): (typeof managed)[number] | undefined => {
    const clean = rawTarget.replace(/^\/+/, '');
    if (!clean) return undefined;
    return managed.find(
      (entry) =>
        entry.name === clean ||
        entry.container.Id === clean ||
        (/^[a-f0-9]{12,64}$/i.test(clean) &&
          entry.container.Id.startsWith(clean)),
    );
  };

  for (const entry of managed) {
    for (const ref of collectCrossContainerRefs(entry.container)) {
      const target = matchManagedTarget(ref.target);
      if (target) {
        pushUniqueBlocker(discoveryBlockers, {
          code: 'DEPLOYMENT_CONTAINER_REF_UNSUPPORTED',
          message: `The ${entry.role} container references ${target.role} via ${ref.kind} (${ref.target}), which breaks when containers are recreated. Remove the cross-container reference or update manually.`,
        });
        return;
      }
    }
  }

  const managedIds = new Set(managed.map((entry) => entry.container.Id));
  const ownProject =
    backend?.Config.Labels?.['com.docker.compose.project'] ??
    control.Config.Labels?.['com.docker.compose.project'];

  try {
    const all = await engine.list(true);
    for (const item of all) {
      if (managedIds.has(item.Id)) continue;
      if (isHelperOrBackupSummary(item.Labels, item.Names)) continue;
      const inOwnProject = Boolean(
        ownProject &&
        item.Labels?.['com.docker.compose.project'] === ownProject,
      );
      if (item.State !== 'running' && !inOwnProject) continue;
      const inspected = await engine.find(item.Id);
      if (!inspected) continue;
      for (const ref of collectCrossContainerRefs(inspected)) {
        const target = matchManagedTarget(ref.target);
        if (target) {
          const refName =
            stripLeadingSlash(inspected.Name) || inspected.Id.slice(0, 12);
          pushUniqueBlocker(discoveryBlockers, {
            code: 'DEPLOYMENT_CONTAINER_REF_UNSUPPORTED',
            message: `Container ${refName} references the managed ${target.role} container via ${ref.kind}, which breaks when ${target.role} is recreated. Remove the cross-container reference or update manually.`,
          });
          return;
        }
      }
    }
  } catch (error) {
    discoveryBlockers.push(safeError(error).blocker());
  }
}
