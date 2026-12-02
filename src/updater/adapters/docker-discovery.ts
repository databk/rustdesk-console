import { dirname, join, resolve } from 'node:path';
import {
  Blocker,
  Component,
  DatabaseConfig,
  Installation,
  InstalledComponent,
  Platform,
} from '../contracts';
import { readBuildInfo } from '../build-info';
import { safeError, UpdateError } from '../errors';
import { validateInstallation } from '../installation';
import { readJson } from '../io';
import { STABLE_VERSION } from '../manifest';
import { HealthReader, readHealth } from './common';
import { DockerContainer, DockerEngine } from './docker-engine';
import { detectLegacyOverrideFile } from './docker-override';
import {
  ensureInstallationId,
  findCoveringMount,
  findDockerSocketMount,
  parseEnvList,
  pathsOverlap,
  resolveDatabaseConfig,
  resolveFallbackInstallationId,
  stripLeadingSlash,
  syntheticComponent,
} from './docker-state';
import {
  resolveContainerPathStorage,
  resolveDataDirInControl,
  storageLocationsOverlap,
  validateBusinessStorageAndFences,
  validateCrossContainerReferences,
} from './docker-mounts';
import {
  detectSelfContainerId,
  findPairedBackendContainer,
  findPairedWebContainer,
  resolvePeerHttpOrigin,
  tracksContainerLatestTag,
  validateDeploymentDefinitionSync,
  validateManagedContainerContracts,
} from './docker-topology';

export interface DiscoveredDockerContext {
  installation: Installation;
  discoveryBlockers: Blocker[];
}

export interface DiscoverDockerOptions {
  socketPath?: string;
  stateDir?: string;
  ipcDir?: string;
  maintenanceFile?: string;
  selfContainerId?: string;
  composeRoot?: string;
  healthReader?: HealthReader;
}

type PersistedDockerInstallation = Installation & {
  compose?: { overrideFile?: string };
};

interface ResolvedDockerPaths {
  socketPath: string;
  dataDir: string;
  stateDir: string;
  ipcDir: string;
  socketFile: string;
  maintenanceFile: string;
  stateIsolated: boolean;
}

function mapDockerArch(daemonArch: string | undefined): 'x64' | 'arm64' {
  const normalized = (daemonArch || process.arch).toLowerCase();
  if (normalized === 'x86_64' || normalized === 'amd64' || normalized === 'x64')
    return 'x64';
  if (normalized === 'aarch64' || normalized === 'arm64') return 'arm64';
  throw new UpdateError(
    'PLATFORM_UNSUPPORTED',
    'Automatic Docker updates support x64 and arm64 Linux hosts.',
  );
}

function resolveDockerPaths(params: {
  options?: DiscoverDockerOptions;
  selfEnv?: Record<string, string>;
  composeRoot?: string;
}): ResolvedDockerPaths {
  const { options, selfEnv = {}, composeRoot } = params;
  const readVar = (key: string): string | undefined =>
    process.env[key] ?? selfEnv[key];
  const socketPath =
    options?.socketPath ?? process.env.DOCKER_SOCKET ?? '/var/run/docker.sock';
  const dataDir = resolve(
    composeRoot ? join(composeRoot, 'data') : process.env.DATA_DIR || '/data',
  );
  const updateRoot = resolve(
    readVar('SYSTEM_UPDATE_ROOT') ?? '/var/lib/rustdesk-console-updater',
  );
  const installFile = readVar('SYSTEM_UPDATE_INSTALLATION');
  const rawEnvSocket = readVar('SYSTEM_UPDATE_SOCKET');
  const usableUnixSocket =
    rawEnvSocket && !rawEnvSocket.startsWith('\\\\.\\pipe\\')
      ? rawEnvSocket
      : undefined;
  const rawSocketFile =
    usableUnixSocket ??
    (composeRoot
      ? join(composeRoot, 'updater-ipc', 'control.sock')
      : '/run/rustdesk-console-updater/control.sock');
  const stateDir = resolve(
    options?.stateDir ??
      readVar('SYSTEM_UPDATE_STATE_DIR') ??
      (composeRoot
        ? installFile
          ? dirname(resolve(installFile))
          : join(composeRoot, 'updater-state')
        : join(updateRoot, 'state')),
  );
  const ipcDir = resolve(
    options?.ipcDir ??
      readVar('SYSTEM_UPDATE_IPC_DIR') ??
      dirname(resolve(rawSocketFile)),
  );
  const socketFile = resolve(usableUnixSocket ?? join(ipcDir, 'control.sock'));
  const maintenanceFile = resolve(
    options?.maintenanceFile ??
      readVar('SYSTEM_UPDATE_MAINTENANCE_FILE') ??
      (composeRoot
        ? join(composeRoot, 'updater-maintenance', 'maintenance.json')
        : '/var/lib/rustdesk-console-maintenance/maintenance.json'),
  );
  return {
    socketPath,
    dataDir,
    stateDir,
    ipcDir,
    socketFile,
    maintenanceFile,
    stateIsolated:
      !pathsOverlap(stateDir, dataDir) &&
      !pathsOverlap(maintenanceFile, dataDir),
  };
}

async function resolveUpdaterPathsAndBackend(params: {
  engine: DockerEngine;
  control: DockerContainer;
  selfEnv: Record<string, string>;
  composeRoot: string | undefined;
  options: DiscoverDockerOptions | undefined;
  discoveryBlockers: Blocker[];
}): Promise<{ paths: ResolvedDockerPaths; backend: DockerContainer | null }> {
  const { engine, control, selfEnv, composeRoot, options, discoveryBlockers } =
    params;
  const basePaths = resolveDockerPaths({ options, selfEnv, composeRoot });

  let backend: DockerContainer | null = null;
  try {
    backend = await findPairedBackendContainer(
      engine,
      control,
      process.env.SYSTEM_UPDATE_BACKEND_CONTAINER ??
        selfEnv.SYSTEM_UPDATE_BACKEND_CONTAINER,
    );
  } catch (error) {
    discoveryBlockers.push(safeError(error).blocker());
  }

  let dataDir = basePaths.dataDir;
  if (backend) {
    const backendDataDir = parseEnvList(backend.Config.Env).DATA_DIR || '/data';
    const mapped = resolveDataDirInControl(
      control,
      backend,
      backendDataDir,
      composeRoot,
    );
    if (mapped) {
      dataDir = mapped;
    } else {
      discoveryBlockers.push({
        code: 'DATA_DIR_EPHEMERAL',
        message:
          'Mount the same writable persistent business data directory or volume on both rustdesk-console and updater (for example ./data:/data) before updating.',
      });
    }
  }

  const controlDataStorage = resolveContainerPathStorage(control, dataDir);
  const controlStateStorage = resolveContainerPathStorage(
    control,
    basePaths.stateDir,
  );
  const controlMaintStorage = resolveContainerPathStorage(
    control,
    basePaths.maintenanceFile,
  );
  const storageIsolated =
    !(
      controlDataStorage &&
      controlStateStorage &&
      storageLocationsOverlap(controlDataStorage, controlStateStorage)
    ) &&
    !(
      controlDataStorage &&
      controlMaintStorage &&
      storageLocationsOverlap(controlDataStorage, controlMaintStorage)
    );

  return {
    backend,
    paths: {
      ...basePaths,
      dataDir,
      stateIsolated:
        storageIsolated &&
        !pathsOverlap(basePaths.stateDir, dataDir) &&
        !pathsOverlap(basePaths.maintenanceFile, dataDir),
    },
  };
}

function validateControlMounts(params: {
  control: DockerContainer;
  paths: ResolvedDockerPaths;
  isLegacyComposeRoot: boolean;
  discoveryBlockers: Blocker[];
}): boolean {
  const { control, paths, isLegacyComposeRoot, discoveryBlockers } = params;
  const mounts = control.Mounts ?? [];
  if (!findDockerSocketMount(mounts, paths.socketPath)) {
    discoveryBlockers.push({
      code: 'DOCKER_SOCKET_MOUNT_MISSING',
      message:
        'Mount the host Docker socket (e.g. /var/run/docker.sock:/var/run/docker.sock) on updater before updating.',
    });
  }
  const stateWritableMount = Boolean(
    findCoveringMount(mounts, paths.stateDir, control.HostConfig?.Tmpfs)?.RW &&
    findCoveringMount(mounts, paths.maintenanceFile, control.HostConfig?.Tmpfs)
      ?.RW &&
    findCoveringMount(mounts, paths.ipcDir, control.HostConfig?.Tmpfs)?.RW,
  );
  if (!stateWritableMount) {
    discoveryBlockers.push({
      code: 'DEPLOYMENT_UPDATER_STATE_UNMOUNTED',
      message: isLegacyComposeRoot
        ? 'Mount the Compose project directory read-write on updater so updater-state, updater-ipc, and updater-maintenance are persistent.'
        : 'Mount writable persistent volumes for updater-state, updater-ipc, and updater-maintenance on updater before updating.',
    });
  }
  return stateWritableMount;
}

async function probeDiscoveredVersions(params: {
  control: DockerContainer;
  backend: DockerContainer | null;
  web: DockerContainer | null;
  healthReader: HealthReader;
  discoveryBlockers: Blocker[];
}): Promise<{
  backendVersion: string;
  backendCommit: string;
  backendHealthUrl: string;
  webVersion: string;
  webCommit: string;
  webHealthUrl: string;
}> {
  const { control, backend, web, healthReader, discoveryBlockers } = params;
  let backendVersion = '0.0.0';
  let backendCommit = '0'.repeat(40);
  let backendHealthUrl =
    'http://rustdesk-console:3000/api/system-update/health';
  let backendHealthFailed = false;

  if (backend?.State.Running) {
    try {
      backendHealthUrl = `${resolvePeerHttpOrigin(control, backend, 3000)}/api/system-update/health`;
      const backendHealth = await healthReader(backendHealthUrl);
      if (
        backendHealth.component !== 'backend' ||
        backendHealth.maintenanceProtocol !== 1
      ) {
        backendHealthFailed = true;
        discoveryBlockers.push({
          code: 'HEALTH_VERSION_MISMATCH',
          message:
            'The running backend health endpoint did not report a compatible maintenance protocol.',
        });
      } else {
        backendVersion = backendHealth.version;
        backendCommit = backendHealth.sourceCommit;
      }
    } catch (error) {
      backendHealthFailed = true;
      discoveryBlockers.push(safeError(error).blocker());
    }
  }

  let webVersion = '0.0.0';
  let webCommit = '0'.repeat(40);
  let webHealthUrl = 'http://rustdesk-console-web/system-update-health.json';
  let webHealthFailed = false;
  if (web?.State.Running) {
    try {
      webHealthUrl = `${resolvePeerHttpOrigin(control, web, 80)}/system-update-health.json`;
      const webHealth = await healthReader(webHealthUrl);
      if (
        webHealth.component !== 'web' ||
        webHealth.maintenanceProtocol !== 1
      ) {
        webHealthFailed = true;
        discoveryBlockers.push({
          code: 'HEALTH_VERSION_MISMATCH',
          message:
            'The running web health endpoint did not report a compatible maintenance protocol.',
        });
      } else {
        webVersion = webHealth.version;
        webCommit = webHealth.sourceCommit;
      }
    } catch (error) {
      webHealthFailed = true;
      discoveryBlockers.push(safeError(error).blocker());
    }
  }

  const validRelease = (v: string, c: string) =>
    v !== '0.0.0' &&
    c !== '0'.repeat(40) &&
    STABLE_VERSION.test(v) &&
    /^[a-f0-9]{40}$/.test(c);

  if (
    backend?.State.Running &&
    !backendHealthFailed &&
    !validRelease(backendVersion, backendCommit)
  ) {
    discoveryBlockers.push({
      code: 'INSTALLATION_VERSION_UNSUPPORTED',
      message:
        'Automatic updates require an official stable backend release (not nightly or dev).',
    });
  } else if (
    web?.State.Running &&
    !webHealthFailed &&
    !validRelease(webVersion, webCommit)
  ) {
    discoveryBlockers.push({
      code: 'INSTALLATION_VERSION_UNSUPPORTED',
      message:
        'Automatic updates require an official stable web release (not nightly or dev).',
    });
  }

  const updaterBuild = readBuildInfo();
  if (
    !updaterBuild.ready ||
    !validRelease(updaterBuild.version, updaterBuild.sourceCommit)
  ) {
    discoveryBlockers.push({
      code: 'INSTALLATION_VERSION_UNSUPPORTED',
      message:
        'Automatic updates require an official stable updater release (not nightly or dev).',
    });
  } else if (
    backend?.State.Running &&
    !backendHealthFailed &&
    validRelease(backendVersion, backendCommit) &&
    (updaterBuild.version !== backendVersion ||
      updaterBuild.sourceCommit !== backendCommit)
  ) {
    discoveryBlockers.push({
      code: 'INSTALLATION_DRIFT',
      message:
        'The updater container release differs from the running rustdesk-console backend. Align both containers to the same release before updating.',
    });
  }

  return {
    backendVersion,
    backendCommit,
    backendHealthUrl,
    webVersion,
    webCommit,
    webHealthUrl,
  };
}

function persistedRoleState(
  docker: Installation['docker'] | undefined,
  role: 'backend' | 'web' | 'updater',
) {
  return {
    id: docker?.[`${role}Id`],
    image: docker?.[`${role}Image`],
    imageId: docker?.[`${role}ImageId`],
    usesLatest: docker?.[`${role}UsesLatest`],
  };
}

async function buildUpdaterDockerFields(params: {
  control: DockerContainer;
  backend: DockerContainer | null;
  web: DockerContainer | null;
  composeRoot: string | undefined;
  persisted: PersistedDockerInstallation | null;
}): Promise<Partial<NonNullable<Installation['docker']>>> {
  const { control, backend, web, composeRoot, persisted } = params;
  const updaterImage = control.Config.Image ?? '';
  const composeServices =
    backend && web
      ? {
          backend:
            backend.Config.Labels?.['com.docker.compose.service'] ||
            'rustdesk-console',
          web:
            web.Config.Labels?.['com.docker.compose.service'] ||
            'rustdesk-console-web',
          updater:
            control.Config.Labels?.['com.docker.compose.service'] || 'updater',
        }
      : undefined;
  let overrideFile: string | undefined;
  if (composeRoot) {
    const requiredServices = composeServices
      ? [composeServices.backend, composeServices.web, composeServices.updater]
      : ['rustdesk-console', 'rustdesk-console-web', 'updater'];
    overrideFile = await detectLegacyOverrideFile(
      control,
      composeRoot,
      requiredServices,
      persisted?.docker?.overrideFile ?? persisted?.compose?.overrideFile,
    );
  }
  return {
    updaterId: control.Id,
    updaterName: stripLeadingSlash(control.Name),
    updaterImage,
    updaterImageId: control.Image,
    updaterUsesLatest: tracksContainerLatestTag(
      control,
      'backend',
      persistedRoleState(persisted?.docker, 'updater'),
    ),
    updaterNetworks: structuredClone(control.NetworkSettings?.Networks ?? {}),
    ...(composeRoot ? { legacyComposeRoot: true } : {}),
    ...(overrideFile ? { overrideFile } : {}),
    ...(composeServices ? { composeServices } : {}),
  };
}

function buildFallbackContext(
  error: unknown,
  installationId: string,
  platform: Platform,
  paths: ResolvedDockerPaths,
  legacyComposeRoot = false,
): DiscoveredDockerContext {
  const build = readBuildInfo();
  return {
    discoveryBlockers: [safeError(error).blocker()],
    installation: {
      schemaVersion: 1,
      installationId,
      deployment: 'managed-compose',
      platform,
      stateDir: paths.stateDir,
      ipcDir: paths.ipcDir,
      maintenanceFile: paths.maintenanceFile,
      dataDir: paths.dataDir,
      backendHealthUrl: 'http://rustdesk-console:3000/api/system-update/health',
      webHealthUrl: 'http://rustdesk-console-web/system-update-health.json',
      current: {
        backend: syntheticComponent(
          'backend',
          build.version,
          build.sourceCommit,
          platform,
        ),
        web: syntheticComponent('web', '0.0.0', '0'.repeat(40), platform),
      },
      database: {
        kind: 'sqlite',
        path: join(paths.dataDir, 'rustdesk-console.db'),
      },
      docker: {
        socketPath: paths.socketPath,
        backendId: '',
        backendName: 'rustdesk-console',
        backendImage: '',
        webId: '',
        webName: 'rustdesk-console-web',
        webImage: '',
        updaterId: '',
        updaterName: 'updater',
        updaterImage: '',
        ...(legacyComposeRoot ? { legacyComposeRoot: true } : {}),
      },
    },
  };
}

function assembleDiscoveredInstallation(params: {
  installationId: string;
  platform: Platform;
  paths: ResolvedDockerPaths;
  backend: DockerContainer | null;
  web: DockerContainer | null;
  health: Awaited<ReturnType<typeof probeDiscoveredVersions>>;
  database: DatabaseConfig;
  persisted: PersistedDockerInstallation | null;
  updaterDockerFields: Partial<NonNullable<Installation['docker']>>;
}): Installation {
  const {
    installationId,
    platform,
    paths,
    backend,
    web,
    health,
    database,
    persisted,
    updaterDockerFields,
  } = params;
  const buildCurrent = (
    component: Component,
    version: string,
    commit: string,
  ): InstalledComponent => {
    const prev = persisted?.current?.[component];
    return prev &&
      prev.version === version &&
      prev.sourceCommit === commit &&
      prev.manifest?.releaseId > 0
      ? prev
      : syntheticComponent(component, version, commit, platform);
  };
  const backendImage = backend?.Config.Image ?? '';
  const webImage = web?.Config.Image ?? '';
  return {
    schemaVersion: 1,
    installationId,
    deployment: 'managed-compose',
    platform,
    stateDir: paths.stateDir,
    ipcDir: paths.ipcDir,
    maintenanceFile: paths.maintenanceFile,
    dataDir: paths.dataDir,
    backendHealthUrl: health.backendHealthUrl,
    webHealthUrl: health.webHealthUrl,
    current: {
      backend: buildCurrent(
        'backend',
        health.backendVersion,
        health.backendCommit,
      ),
      web: buildCurrent('web', health.webVersion, health.webCommit),
    },
    database,
    docker: {
      socketPath: paths.socketPath,
      backendId: backend?.Id ?? '',
      backendName: backend
        ? stripLeadingSlash(backend.Name)
        : 'rustdesk-console',
      backendImage,
      backendImageId: backend?.Image ?? '',
      backendUsesLatest: tracksContainerLatestTag(
        backend,
        'backend',
        persistedRoleState(persisted?.docker, 'backend'),
      ),
      backendNetworks: structuredClone(
        backend?.NetworkSettings?.Networks ?? {},
      ),
      webId: web?.Id ?? '',
      webName: web ? stripLeadingSlash(web.Name) : 'rustdesk-console-web',
      webImage,
      webImageId: web?.Image ?? '',
      webUsesLatest: tracksContainerLatestTag(
        web,
        'web',
        persistedRoleState(persisted?.docker, 'web'),
      ),
      webNetworks: structuredClone(web?.NetworkSettings?.Networks ?? {}),
      ...updaterDockerFields,
    },
  };
}

function resolveDaemonPlatform(
  daemonInfo: { OSType: string; Architecture?: string },
  fallbackArch: 'x64' | 'arm64',
  discoveryBlockers: Blocker[],
): Platform {
  if (daemonInfo.OSType && daemonInfo.OSType.toLowerCase() !== 'linux') {
    discoveryBlockers.push({
      code: 'DOCKER_UNSUPPORTED',
      message: 'Automatic Docker updates require a Linux Docker daemon.',
    });
  }
  let arch: 'x64' | 'arm64' = fallbackArch;
  try {
    arch = mapDockerArch(daemonInfo.Architecture);
  } catch (error) {
    discoveryBlockers.push(safeError(error).blocker());
  }
  return { os: 'linux', arch, libc: 'musl' };
}

async function finalizeDiscoveredInstallation(params: {
  engine: DockerEngine;
  control: DockerContainer;
  backend: DockerContainer | null;
  web: DockerContainer | null;
  platform: Platform;
  paths: ResolvedDockerPaths;
  composeRoot?: string;
  stateWritableMount: boolean;
  healthReader: HealthReader;
  discoveryBlockers: Blocker[];
}): Promise<Installation> {
  const {
    engine,
    control,
    backend,
    web,
    platform,
    paths,
    composeRoot,
    discoveryBlockers,
  } = params;
  const canPersistState =
    paths.stateIsolated &&
    params.stateWritableMount &&
    !discoveryBlockers.some((b) => b.code === 'STATE_NOT_ISOLATED');
  let installationId: string;
  try {
    installationId = canPersistState
      ? await ensureInstallationId(paths.stateDir)
      : await resolveFallbackInstallationId(
          paths.stateDir,
          paths.stateIsolated,
        );
  } catch (error) {
    discoveryBlockers.push(safeError(error).blocker());
    installationId = await resolveFallbackInstallationId(
      paths.stateDir,
      paths.stateIsolated,
    );
  }

  const health = await probeDiscoveredVersions({
    control,
    backend,
    web,
    healthReader: params.healthReader,
    discoveryBlockers,
  });

  let database: DatabaseConfig = {
    kind: 'sqlite',
    path: join(paths.dataDir, 'rustdesk-console.db'),
  };
  try {
    database = await resolveDatabaseConfig({
      env: backend ? parseEnvList(backend.Config.Env) : {},
      stateDir: paths.stateDir,
      dataDir: paths.dataDir,
      canPersistState,
      discoveryBlockers,
    });
  } catch (error) {
    discoveryBlockers.push(safeError(error).blocker());
  }

  const persisted = paths.stateIsolated
    ? await readJson<PersistedDockerInstallation>(
        join(paths.stateDir, 'installation.json'),
      ).catch(() => null)
    : null;
  const updaterDockerFields = await buildUpdaterDockerFields({
    control,
    backend,
    web,
    composeRoot,
    persisted,
  });
  const installation = assembleDiscoveredInstallation({
    installationId,
    platform,
    paths,
    backend,
    web,
    health,
    database,
    persisted,
    updaterDockerFields,
  });
  await validateDeploymentDefinitionSync({
    engine,
    installation,
    control,
    backend,
    web,
    discoveryBlockers,
  });
  await validateCrossContainerReferences({
    engine,
    control,
    backend,
    web,
    discoveryBlockers,
  });
  try {
    validateInstallation(installation);
  } catch (error) {
    const blocker = safeError(error).blocker();
    if (!discoveryBlockers.some((b) => b.code === blocker.code)) {
      discoveryBlockers.push(blocker);
    }
  }
  return installation;
}

/**
 * Inspect live Docker containers from the dedicated `updater` container via
 * `/var/run/docker.sock`. Supports both the zero-config `updater` Compose
 * profile (named volumes, no CONSOLE_INSTALL_DIR/override) and legacy 1.12
 * Compose layouts that set `SYSTEM_UPDATE_COMPOSE_ROOT`.
 */
export async function discoverDockerInstallation(
  options?: DiscoverDockerOptions,
): Promise<DiscoveredDockerContext> {
  const initialComposeRoot =
    options?.composeRoot ?? process.env.SYSTEM_UPDATE_COMPOSE_ROOT;
  let paths = resolveDockerPaths({
    options,
    composeRoot: initialComposeRoot ? resolve(initialComposeRoot) : undefined,
  });
  const engine = new DockerEngine(paths.socketPath);
  const discoveryBlockers: Blocker[] = [];
  const fallbackPlatform: Platform = {
    os: 'linux',
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    libc: 'musl',
  };
  const fallbackContext = async (error: unknown, plat: Platform) =>
    buildFallbackContext(
      error,
      await resolveFallbackInstallationId(paths.stateDir, paths.stateIsolated),
      plat,
      paths,
      Boolean(initialComposeRoot),
    );

  let daemonInfo: { OSType: string; Architecture?: string };
  let self: DockerContainer;
  let apiVersion: string;
  try {
    apiVersion = await engine.apiVersion();
    daemonInfo = await engine.info();
    self = await engine.inspect(
      options?.selfContainerId ?? detectSelfContainerId(),
    );
  } catch (error) {
    return fallbackContext(error, fallbackPlatform);
  }

  const platform = resolveDaemonPlatform(
    daemonInfo,
    fallbackPlatform.arch,
    discoveryBlockers,
  );
  const selfEnv = parseEnvList(self.Config.Env);
  const isDedicatedUpdater = Boolean(
    process.env.SYSTEM_UPDATE_ROLE === 'updater' ||
    selfEnv.SYSTEM_UPDATE_ROLE === 'updater' ||
    self.Config.Labels?.['com.docker.compose.service'] === 'updater',
  );
  if (!isDedicatedUpdater) {
    return fallbackContext(
      new UpdateError(
        'DOCKER_LAYOUT_UNSUPPORTED',
        'Automatic Docker updates require the dedicated updater container (enable COMPOSE_PROFILES=updater).',
      ),
      platform,
    );
  }

  const composeRootRaw =
    options?.composeRoot ??
    process.env.SYSTEM_UPDATE_COMPOSE_ROOT ??
    selfEnv.SYSTEM_UPDATE_COMPOSE_ROOT;
  const composeRoot = composeRootRaw ? resolve(composeRootRaw) : undefined;
  const control = self;

  const resolved = await resolveUpdaterPathsAndBackend({
    engine,
    control,
    selfEnv,
    composeRoot,
    options,
    discoveryBlockers,
  });
  paths = resolved.paths;
  const backend = resolved.backend;

  const stateWritableMount = validateControlMounts({
    control,
    paths,
    isLegacyComposeRoot: Boolean(composeRoot),
    discoveryBlockers,
  });

  let web: DockerContainer | null = null;
  if (backend) {
    try {
      web = await findPairedWebContainer(
        engine,
        backend,
        process.env.SYSTEM_UPDATE_WEB_CONTAINER ??
          selfEnv.SYSTEM_UPDATE_WEB_CONTAINER,
      );
    } catch (error) {
      discoveryBlockers.push(safeError(error).blocker());
    }
  }

  validateBusinessStorageAndFences({
    control,
    backend,
    web,
    paths,
    discoveryBlockers,
  });
  validateManagedContainerContracts({
    updater: control,
    backend,
    web,
    apiVersion,
    blockers: discoveryBlockers,
  });

  const installation = await finalizeDiscoveredInstallation({
    engine,
    control,
    backend,
    web,
    platform,
    paths,
    composeRoot,
    stateWritableMount,
    healthReader: options?.healthReader ?? readHealth,
    discoveryBlockers,
  });
  return { installation, discoveryBlockers };
}
