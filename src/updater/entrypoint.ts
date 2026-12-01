import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  assertProtectedStateDir,
  loadInstallation,
  validateInstallation,
} from './installation';
import { acquireProcessLock, missing } from './io';
import { terminal, UpdateStore, UUID } from './store';
import { Planner } from './planner';
import { OfficialCatalog } from './catalog';
import { ComposeDeployment } from './adapters/compose';
import { LinuxDeployment } from './adapters/linux';
import { createBackupAdapter } from './backups';
import { UpdateControl } from './control';
import { UpdateWorker } from './worker';
import { assert, safeError } from './errors';
import { Installation } from './contracts';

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
): Planner {
  return new Planner(
    installation,
    installation.deployment === 'managed-compose'
      ? new ComposeDeployment(installation)
      : new LinuxDeployment(installation),
    createBackupAdapter(installation.database),
    new OfficialCatalog(),
    store,
  );
}
export async function updaterMain(mode: string): Promise<void> {
  assert(
    ['updater', 'worker', 'recover'].includes(mode),
    'INVALID_MODE',
    'The updater mode is unsupported.',
  );
  let installation = await loadInstallation();
  await assertProtectedStateDir(installation.stateDir);
  const store = new UpdateStore(installation.stateDir);
  await store.initialize();
  const jobId = process.argv
    .find((value) => value.startsWith('--job-id='))
    ?.slice('--job-id='.length);
  if (mode !== 'updater') {
    assert(
      jobId && UUID.test(jobId),
      'INVALID_ID',
      'A valid update task identifier is required.',
    );
    await assertProtectedJobFile(installation.stateDir, jobId);
    const record = await store.job(jobId);
    validateInstallation(record.originalInstallation);
    assert(
      resolve(record.originalInstallation.stateDir) ===
        resolve(installation.stateDir),
      'INSTALLATION_INVALID',
      'The persisted update job state directory does not match the host installation.',
    );
    installation = record.originalInstallation;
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
    // 只持久化同一任务的恢复请求，再交给独立 supervisor；CLI 退出不终止恢复。
    if (shouldStartWorker) {
      await deployment.startWorker(jobId!);
    }
    return;
  }
  if (mode !== 'updater') {
    try {
      await new UpdateWorker(planner).run(jobId!);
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
  const server = await control.listen(
    process.env.SYSTEM_UPDATE_SOCKET ??
      join(installation.ipcDir, 'control.sock'),
  );
  let reconciling = false;
  const reconcile = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      await control.reconcile();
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
      void releaseLock().finally(() => process.exit(0));
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
