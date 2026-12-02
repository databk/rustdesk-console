import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import * as installationModule from './installation';
import * as io from './io';
import * as backupModule from './backups';
import { DockerDeployment } from './adapters/docker';
import { UpdateControl } from './control';
import { updaterMain } from './entrypoint';
import { testHarness } from '../../test/system-update/helpers';

jest.mock('./adapters/docker', () => ({
  DockerDeployment: jest.fn(),
  discoverDockerInstallation: jest.fn(),
  cleanupFinishedDockerWorkers: jest.fn(() => Promise.resolve()),
}));

describe('host recover command schedules the existing supervised worker', () => {
  let context: Awaited<ReturnType<typeof testHarness>>;
  const argv = process.argv;
  const releaseLock = jest.fn(() => Promise.resolve());
  beforeEach(async () => {
    context = await testHarness();
    jest
      .mocked(DockerDeployment)
      .mockReturnValue(context.deployment as unknown as DockerDeployment);
    jest
      .spyOn(installationModule, 'loadInstallation')
      .mockResolvedValue(context.installation);
    jest.spyOn(io, 'acquireProcessLock').mockResolvedValue(releaseLock);
    jest
      .spyOn(backupModule, 'createBackupAdapter')
      .mockReturnValue(context.backup);
    releaseLock.mockClear();
  });
  afterEach(async () => {
    process.argv = argv;
    jest.restoreAllMocks();
    await context.cleanup();
  });

  async function recoveryJob() {
    const { jobId } = await context.accept();
    const record = await context.store.job(jobId);
    record.view.status = 'recovery_required';
    record.operations.switch = 'done';
    await context.store.saveJob(record);
    context.deployment.startWorker.mockClear();
    process.argv = [...argv, `--job-id=${jobId}`];
    return record;
  }

  test('persists the same job before unlocking and scheduling the immutable supervisor', async () => {
    const record = await recoveryJob();
    context.installation.current.backend.version = '1.1.0';
    context.deployment.startWorker.mockImplementation(async (jobId) => {
      expect(releaseLock).toHaveBeenCalledTimes(1);
      expect((await context.store.job(jobId)).view.status).toBe('running');
    });
    await updaterMain('recover');
    expect(io.acquireProcessLock).toHaveBeenCalledWith(
      join(context.installation.stateDir, 'execution.lock'),
    );
    expect(jest.mocked(DockerDeployment)).toHaveBeenLastCalledWith(
      record.originalInstallation,
      [],
    );
    expect(context.deployment.startWorker).toHaveBeenCalledWith(
      record.view.jobId,
    );
    expect(await context.store.jobs()).toHaveLength(1);
    expect(context.backup.restore).not.toHaveBeenCalled();
  });

  test('uncertain destructive restore remains blocked and releases the execution lock', async () => {
    const record = await recoveryJob();
    record.operations.restore_data = 'intent';
    await context.store.saveJob(record);
    await expect(updaterMain('recover')).rejects.toMatchObject({
      code: 'RESTORE_UNCERTAIN',
    });
    expect(releaseLock).toHaveBeenCalledTimes(1);
    expect(context.deployment.startWorker).not.toHaveBeenCalled();
    expect((await context.store.job(record.view.jobId)).view.status).toBe(
      'recovery_required',
    );
  });

  test.each(['commit_decided', 'restore_decided'] as const)(
    '%s recovery preserves the decision without running a foreground restore',
    async (decision) => {
      const record = await recoveryJob();
      record.decision = decision;
      record.operations.restore_data = 'intent';
      await context.store.saveJob(record);
      await updaterMain('recover');
      expect((await context.store.job(record.view.jobId)).decision).toBe(
        decision,
      );
      expect(context.deployment.startWorker).toHaveBeenCalledWith(
        record.view.jobId,
      );
      expect(context.backup.restore).not.toHaveBeenCalled();
    },
  );

  test('failed supervised launch leaves the durably requested job for control reconciliation', async () => {
    const record = await recoveryJob();
    context.deployment.startWorker.mockRejectedValueOnce(
      new Error('service unavailable'),
    );
    await expect(updaterMain('recover')).rejects.toThrow('service unavailable');
    expect((await context.store.job(record.view.jobId)).view.status).toBe(
      'running',
    );
    expect(releaseLock).toHaveBeenCalledTimes(1);
    await context.control.reconcile();
    expect(context.deployment.startWorker).toHaveBeenLastCalledWith(
      record.view.jobId,
    );
  });

  test('recover short-circuits terminal jobs and clears stale failure fields on recovery_required jobs', async () => {
    const record = await recoveryJob();
    record.view.status = 'succeeded';
    record.view.finishedAt = '2026-01-01T00:00:00.000Z';
    record.view.resultCode = 'UPDATED';
    await context.store.saveJob(record);
    await updaterMain('recover');
    expect(context.deployment.startWorker).not.toHaveBeenCalled();

    record.view.status = 'recovery_required';
    record.view.finishedAt = '2026-01-01T00:00:00.000Z';
    record.view.resultCode = 'RECOVERY_REQUIRED';
    record.view.recoveryGuidance = 'Run host recovery';
    await context.store.saveJob(record);
    await updaterMain('recover');
    const updated = await context.store.job(record.view.jobId);
    expect(updated.view.status).toBe('running');
    expect(updated.view.finishedAt).toBeNull();
    expect(updated.view.resultCode).toBeNull();
    expect(updated.view.recoveryGuidance).toBeNull();
    expect(context.deployment.startWorker).toHaveBeenCalledWith(
      record.view.jobId,
    );
  });

  test('control.reconcile skips expensive planner reload when no active job exists', async () => {
    const reload = jest.fn(() => Promise.resolve(context.planner));
    const control = new UpdateControl(context.planner, reload);
    await control.reconcile();
    expect(reload).not.toHaveBeenCalled();

    const record = await recoveryJob();
    record.view.status = 'succeeded';
    await context.store.saveJob(record);
    await control.reconcile();
    expect(reload).not.toHaveBeenCalled();

    record.view.status = 'running';
    await context.store.saveJob(record);
    await control.reconcile();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(context.deployment.startWorker).toHaveBeenCalledWith(
      record.view.jobId,
    );
  });

  test('control.reconcile uses createDeploymentForJob without calling reload so host-reboot recovery works while backend is stopped', async () => {
    const reload = jest.fn(() =>
      Promise.reject(
        new Error('live discovery should not run during active job reconcile'),
      ),
    );
    const jobDeployment = {
      ...context.deployment,
      workerAlive: jest.fn(() => Promise.resolve(false)),
      startWorker: jest.fn(() => Promise.resolve()),
    };
    const createDeploymentForJob = jest.fn(() => jobDeployment);
    const control = new UpdateControl(
      context.planner,
      reload,
      createDeploymentForJob,
    );
    const record = await recoveryJob();
    record.view.status = 'running';
    await context.store.saveJob(record);

    await control.reconcile();
    expect(reload).not.toHaveBeenCalled();
    expect(createDeploymentForJob).toHaveBeenCalledTimes(1);
    expect(createDeploymentForJob).toHaveBeenCalledWith(
      expect.objectContaining({
        view: expect.objectContaining({ jobId: record.view.jobId }),
      }),
    );
    expect(jobDeployment.workerAlive).toHaveBeenCalledWith(record.view.jobId);
    expect(jobDeployment.startWorker).toHaveBeenCalledWith(record.view.jobId);
  });

  test('control.accept rejects reusing an executed planId under a new idempotencyKey while preserving same-key replay', async () => {
    const plan = await context.planner.create();
    const firstKey = '11111111-2222-4333-8444-555555555555';
    const secondKey = '66666666-7777-4888-9999-aaaaaaaaaaaa';
    const first = await context.control.accept(
      {
        planId: plan.planId,
        idempotencyKey: firstKey,
        acknowledgeDowntime: true,
      },
      'admin-1',
    );
    // Same idempotencyKey returns the original job idempotently.
    const replay = await context.control.accept(
      {
        planId: plan.planId,
        idempotencyKey: firstKey,
        acknowledgeDowntime: true,
      },
      'admin-1',
    );
    expect(replay.jobId).toBe(first.jobId);

    // Once the first job terminates, reusing the same planId under a new idempotencyKey must be rejected.
    const record = await context.store.job(first.jobId);
    record.view.status = 'rolled_back';
    record.view.finishedAt = '2026-01-01T00:00:00.000Z';
    await context.store.saveJob(record);

    await expect(
      context.control.accept(
        {
          planId: plan.planId,
          idempotencyKey: secondKey,
          acknowledgeDowntime: true,
        },
        'admin-1',
      ),
    ).rejects.toMatchObject({ code: 'PLAN_ALREADY_USED' });
  });

  test('control.listen validates pre-existing custom parent without mutating permissions and rejects symlinks', async () => {
    const originalSocketGid = process.env.SYSTEM_UPDATE_SOCKET_GID;
    process.env.SYSTEM_UPDATE_SOCKET_GID = '1000';
    const chmodSpy = jest.spyOn(fs, 'chmod').mockResolvedValue(undefined);
    const chownSpy = jest.spyOn(fs, 'chown').mockResolvedValue(undefined);
    const lstatSpy = jest.spyOn(fs, 'lstat').mockResolvedValue({
      isDirectory: () => true,
      isSymbolicLink: () => false,
      uid: 0,
      gid: 0,
      mode: 0o041777,
    } as Awaited<ReturnType<typeof fs.lstat>>);
    const control = new UpdateControl(context.planner);
    const customSock =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\console-gid-parent-${Date.now()}`
        : join(context.root, 'control.sock');
    let server: Awaited<ReturnType<typeof control.listen>> | undefined;
    try {
      server = await control.listen(customSock);
      expect(chmodSpy).toHaveBeenCalledTimes(1);
      expect(chmodSpy).toHaveBeenCalledWith(customSock, 0o660);
      expect(chownSpy).toHaveBeenCalledTimes(1);
      expect(chownSpy).toHaveBeenCalledWith(customSock, 0, 1000);

      lstatSpy.mockResolvedValueOnce({
        isDirectory: () => true,
        isSymbolicLink: () => true,
        uid: 0,
        gid: 0,
        mode: 0o120777,
      } as Awaited<ReturnType<typeof fs.lstat>>);
      await expect(control.listen(customSock)).rejects.toMatchObject({
        code: 'IPC_PARENT_UNSAFE',
      });

      // Even a dedicated IPC directory must be rejected if pre-existing as a symlink.
      lstatSpy.mockResolvedValueOnce({
        isDirectory: () => true,
        isSymbolicLink: () => true,
        uid: 0,
        gid: 0,
        mode: 0o120777,
      } as Awaited<ReturnType<typeof fs.lstat>>);
      await expect(
        control.listen('/run/rustdesk-console-updater/control.sock'),
      ).rejects.toMatchObject({ code: 'IPC_PARENT_UNSAFE' });
    } finally {
      if (server) {
        await new Promise<void>((res) => server!.close(() => res()));
      }
      lstatSpy.mockRestore();
      chmodSpy.mockRestore();
      chownSpy.mockRestore();
      if (originalSocketGid === undefined)
        delete process.env.SYSTEM_UPDATE_SOCKET_GID;
      else process.env.SYSTEM_UPDATE_SOCKET_GID = originalSocketGid;
    }
  });
});
