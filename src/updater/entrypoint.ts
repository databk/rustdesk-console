import { promises as fs } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  assertProtectedStateDir,
  loadInstallation,
  pathsOverlap,
  validateInstallation,
} from './installation';
import { acquireProcessLock, missing } from './io';
import { terminal, UpdateStore, UUID } from './store';
import { Planner } from './planner';
import { OfficialCatalog } from './catalog';
import {
  cleanupFinishedDockerWorkers,
  disarmDockerWorkerRestart,
  discoverDockerInstallation,
  DockerDeployment,
} from './adapters/docker';
import { DockerEngine } from './adapters/docker-engine';
import { LinuxDeployment } from './adapters/linux';
import { createBackupAdapter } from './backups';
import { UpdateControl } from './control';
import { UpdateWorker } from './worker';
import { assert, safeError } from './errors';
import { Blocker, Installation } from './contracts';

async function assertProtectedJobFile(
  stateDir: string,
  jobId: string,
): Promise<void> {
  if (
    process.platform === 'linux' &&
    typeof process.getuid === 'function' &&
    process.getuid() === 0
  ) {
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(join(stateDir, 'jobs', `${jobId}.json`));
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    assert(
      stat.isFile() &&
        !stat.isSymbolicLink() &&
        stat.uid === 0 &&
        (stat.mode & 0o022) === 0,
      'INSTALLATION_PERMISSIONS',
      'The persisted update job record must be root-owned and protected.',
    );
  }
}

function createPlanner(
  installation: Installation,
  store: UpdateStore,
  discoveryBlockers: Blocker[] = [],
): Planner {
  return new Planner(
    installation,
    installation.deployment === 'managed-compose'
      ? new DockerDeployment(installation, discoveryBlockers)
      : new LinuxDeployment(installation),
    createBackupAdapter(installation.database),
    new OfficialCatalog(),
    store,
  );
}

async function acquireProcessLockWithRetry(
  lockPath: string,
  retries = 10,
  delayMs = 500,
): Promise<() => Promise<void>> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await acquireProcessLock(lockPath);
    } catch (error) {
      lastError = error;
      if (
        safeError(error).code !== 'CONCURRENT_EXECUTION' ||
        attempt === retries
      ) {
        throw error;
      }
      await new Promise((resolveSleep) => setTimeout(resolveSleep, delayMs));
    }
  }
  throw lastError;
}

async function serveControlLoop(params: {
  control: UpdateControl;
  socketPath: string;
  releaseLock: () => Promise<void>;
  afterReconcile?: () => Promise<void>;
}): Promise<void> {
  const { control, socketPath, releaseLock, afterReconcile } = params;
  let server: Awaited<ReturnType<UpdateControl['listen']>>;
  try {
    server = await control.listen(socketPath);
  } catch (error) {
    await releaseLock().catch(() => undefined);
    throw error;
  }
  let reconciling = false;
  const reconcile = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      await control.reconcile();
      if (afterReconcile) await afterReconcile();
    } catch (error) {
      process.stderr.write(`${safeError(error).code}\n`);
    } finally {
      reconciling = false;
    }
  };
  await reconcile();
  const timer = setInterval(() => void reconcile(), 10_000);
  const shutdown = () => {
    clearInterval(timer);
    server.close(() => {
      const unlinkSocket = socketPath.startsWith('\\\\.\\pipe\\')
        ? Promise.resolve()
        : fs.unlink(socketPath).catch(() => undefined);
      void unlinkSocket
        .then(() => releaseLock())
        .finally(() => process.exit(0));
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

async function prepareDockerDaemonDirectories(params: {
  stateDir: string;
  maintenanceFile: string;
  socketPath: string;
  gid: number;
}): Promise<void> {
  const { stateDir, maintenanceFile, socketPath, gid } = params;
  const isRootLinux =
    process.platform === 'linux' &&
    typeof process.getuid === 'function' &&
    process.getuid() === 0;

  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  if (isRootLinux) {
    const stat = await fs.lstat(stateDir);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      await fs.chown(stateDir, 0, 0);
      await fs.chmod(stateDir, 0o700);
    }
  }

  const maintenanceDir = dirname(resolve(maintenanceFile));
  const isDedicatedMaintDir =
    maintenanceDir === '/var/lib/rustdesk-console-maintenance' ||
    basename(maintenanceDir) === 'updater-maintenance';
  let maintExisted = false;
  try {
    await fs.lstat(maintenanceDir);
    maintExisted = true;
  } catch {
    maintExisted = false;
  }
  await fs.mkdir(maintenanceDir, { recursive: true, mode: 0o755 });
  if (isRootLinux && (!maintExisted || isDedicatedMaintDir)) {
    const stat = await fs.lstat(maintenanceDir);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      await fs.chown(maintenanceDir, 0, 0);
      await fs.chmod(maintenanceDir, 0o755);
    }
  }

  if (!socketPath.startsWith('\\\\.\\pipe\\')) {
    const ipcDir = dirname(resolve(socketPath));
    const isDedicatedIpcDir =
      ipcDir === '/run/rustdesk-console-updater' ||
      basename(ipcDir) === 'updater-ipc';
    let ipcExisted = false;
    try {
      await fs.lstat(ipcDir);
      ipcExisted = true;
    } catch {
      ipcExisted = false;
    }
    await fs.mkdir(ipcDir, { recursive: true, mode: 0o750 });
    if (
      isRootLinux &&
      (!ipcExisted || isDedicatedIpcDir) &&
      Number.isSafeInteger(gid) &&
      gid > 0
    ) {
      const stat = await fs.lstat(ipcDir);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        await fs.chown(ipcDir, 0, gid);
        await fs.chmod(ipcDir, 0o750);
      }
    }
  }
}

async function runDockerDaemon(): Promise<void> {
  if (!process.env.SYSTEM_UPDATE_SOCKET_GID?.trim()) {
    process.env.SYSTEM_UPDATE_SOCKET_GID = '1000';
  }
  const socketGid = Number(process.env.SYSTEM_UPDATE_SOCKET_GID);
  const initial = await discoverDockerInstallation();
  const initialStateDir = resolve(initial.installation.stateDir);
  const socketPath =
    process.env.SYSTEM_UPDATE_SOCKET ??
    join(initial.installation.ipcDir, 'control.sock');
  assert(
    !pathsOverlap(initialStateDir, initial.installation.dataDir) &&
      !initial.discoveryBlockers.some((b) => b.code === 'STATE_NOT_ISOLATED'),
    'STATE_NOT_ISOLATED',
    'Updater state directory must be outside the business data directory.',
  );
  await prepareDockerDaemonDirectories({
    stateDir: initialStateDir,
    maintenanceFile: initial.installation.maintenanceFile,
    socketPath,
    gid: socketGid,
  });
  await assertProtectedStateDir(initialStateDir);
  const store = new UpdateStore(initialStateDir);
  await store.initialize();
  const releaseLock = await acquireProcessLockWithRetry(
    join(initialStateDir, 'control.lock'),
  );
  let activeInstallationId = initial.installation.installationId;
  const control = new UpdateControl(
    createPlanner(initial.installation, store, initial.discoveryBlockers),
    async () => {
      const fresh = await discoverDockerInstallation();
      const freshStateDir = resolve(fresh.installation.stateDir);
      assert(
        freshStateDir === initialStateDir,
        'INSTALLATION_DRIFT',
        'The updater state directory changed after startup.',
      );
      await assertProtectedStateDir(freshStateDir);
      activeInstallationId = fresh.installation.installationId;
      return createPlanner(fresh.installation, store, fresh.discoveryBlockers);
    },
    (record) => new DockerDeployment(record.originalInstallation),
  );
  const engine = new DockerEngine(
    process.env.DOCKER_SOCKET ??
      initial.installation.docker?.socketPath ??
      '/var/run/docker.sock',
  );
  const cleanedDockerJobs = new Set<string>();
  const defaultRetentionCount =
    initial.installation.docker?.legacyComposeRoot ||
    Boolean(process.env.SYSTEM_UPDATE_COMPOSE_ROOT?.trim())
      ? 0
      : undefined;
  await serveControlLoop({
    control,
    socketPath,
    releaseLock,
    afterReconcile: () =>
      cleanupFinishedDockerWorkers(
        engine,
        store,
        activeInstallationId,
        cleanedDockerJobs,
        { defaultRetentionCount },
      ),
  });
}

async function loadJobInstallation(
  store: UpdateStore,
  expectedStateDir: string,
  jobId: string | undefined,
  mismatchMessage: string,
): Promise<Installation> {
  assert(
    jobId && UUID.test(jobId),
    'INVALID_ID',
    'A valid update task identifier is required.',
  );
  await assertProtectedJobFile(expectedStateDir, jobId);
  const record = await store.job(jobId);
  validateInstallation(record.originalInstallation);
  assert(
    resolve(record.originalInstallation.stateDir) === resolve(expectedStateDir),
    'INSTALLATION_INVALID',
    mismatchMessage,
  );
  return record.originalInstallation;
}

export async function updaterMain(mode: string): Promise<void> {
  assert(
    ['updater', 'docker-daemon', 'worker', 'recover'].includes(mode),
    'INVALID_MODE',
    'The updater mode is unsupported.',
  );

  if (mode === 'docker-daemon') {
    await runDockerDaemon();
    return;
  }

  const jobId = process.argv
    .find((value) => value.startsWith('--job-id='))
    ?.slice('--job-id='.length);

  let installation: Installation;
  let store: UpdateStore;

  if (mode !== 'updater' && process.env.SYSTEM_UPDATE_STATE_DIR) {
    const stateDir = resolve(process.env.SYSTEM_UPDATE_STATE_DIR);
    await assertProtectedStateDir(stateDir);
    store = new UpdateStore(stateDir);
    await store.initialize();
    installation = await loadJobInstallation(
      store,
      stateDir,
      jobId,
      'The persisted update job state directory does not match this worker.',
    );
  } else {
    installation = await loadInstallation();
    await assertProtectedStateDir(installation.stateDir);
    store = new UpdateStore(installation.stateDir);
    await store.initialize();
    if (mode !== 'updater') {
      installation = await loadJobInstallation(
        store,
        installation.stateDir,
        jobId,
        'The persisted update job state directory does not match the host installation.',
      );
    }
  }

  const releaseLock = await acquireProcessLock(
    join(
      installation.stateDir,
      mode === 'updater' ? 'control.lock' : 'execution.lock',
    ),
  );
  const planner = createPlanner(installation, store);
  const { deployment } = planner;
  if (mode === 'recover') {
    let shouldStartWorker = false;
    try {
      const record = await store.job(jobId!);
      if (terminal(record)) return;
      assert(
        record.decision || record.operations.restore_data !== 'intent',
        'RESTORE_UNCERTAIN',
        'An interrupted database restoration needs manual verification. Preserve the recovery set and consult the host recovery guide.',
      );
      if (record.view.status === 'recovery_required') {
        record.view.status = 'running';
        record.view.finishedAt = null;
        record.view.resultCode = null;
        record.view.recoveryGuidance = null;
        await store.saveJob(record);
      }
      shouldStartWorker = true;
    } finally {
      await releaseLock();
    }
    if (shouldStartWorker) {
      await deployment.startWorker(jobId!);
    }
    return;
  }
  if (mode !== 'updater') {
    try {
      await new UpdateWorker(planner).run(jobId!);
      if (
        installation.deployment === 'managed-compose' &&
        installation.docker
      ) {
        const engine = new DockerEngine(
          process.env.DOCKER_SOCKET ?? installation.docker.socketPath,
        );
        const finalRecord = await store.job(jobId!).catch(() => null);
        if (
          finalRecord &&
          (terminal(finalRecord) ||
            finalRecord.view.status === 'recovery_required')
        ) {
          await disarmDockerWorkerRestart(
            engine,
            installation.installationId,
            jobId!,
          ).catch(() => undefined);
        }
        await cleanupFinishedDockerWorkers(
          engine,
          store,
          installation.installationId,
          undefined,
          {
            defaultRetentionCount: installation.docker.legacyComposeRoot
              ? 0
              : undefined,
          },
        ).catch(() => undefined);
      }
    } finally {
      await releaseLock();
    }
    return;
  }
  const control = new UpdateControl(planner, async () => {
    const current = await loadInstallation();
    assert(
      current.installationId === installation.installationId &&
        current.stateDir === installation.stateDir,
      'INSTALLATION_DRIFT',
      'The managed installation identity changed.',
    );
    return createPlanner(current, store);
  });
  await serveControlLoop({
    control,
    socketPath:
      process.env.SYSTEM_UPDATE_SOCKET ??
      join(installation.ipcDir, 'control.sock'),
    releaseLock,
  });
}
