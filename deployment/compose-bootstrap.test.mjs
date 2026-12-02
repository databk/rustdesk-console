import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildLegacyRecoveryCommand,
  isPendingLegacyComposeJob,
  runComposeBootstrap,
  startLegacyCompatServer,
} from './compose-bootstrap.mjs';

function postUnix(socketPath, payload) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { socketPath, method: 'POST', path: '/', timeout: 3000 },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk.toString('utf8');
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: JSON.parse(raw),
          });
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end(JSON.stringify(payload));
  });
}

function testSocketPath(root, label) {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\console-legacy-${label}-${randomUUID()}`
    : join(root, `${label}.sock`);
}

test('legacy compose-bootstrap hands over to docker-daemon once active 1.12.x job finishes', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'console-legacy-handover-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const stateDir = join(root, 'updater-state');
  const jobsDir = join(stateDir, 'jobs');
  await fs.mkdir(jobsDir, { recursive: true });
  const installationId = randomUUID();
  const jobId = randomUUID();
  const installFile = join(stateDir, 'installation.json');
  await fs.writeFile(
    installFile,
    JSON.stringify({
      installationId,
      stateDir,
      database: { kind: 'sqlite', path: join(root, 'data/rustdesk-console.db') },
      current: {
        backend: { version: '1.12.0' },
        web: { version: '1.8.0' },
      },
    }),
  );
  const jobFile = join(jobsDir, `${jobId}.json`);
  const record = {
    view: {
      protocolVersion: 1,
      installationId,
      jobId,
      planId: randomUUID(),
      status: 'running',
      phase: 'updating_helper',
      components: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:01.000Z',
      finishedAt: null,
      resultCode: null,
      safeMessage: 'Verifying helper.',
      recoveryGuidance: null,
    },
    originalInstallation: {
      installationId,
      compose: { projectName: 'legacy-console' },
    },
  };
  await fs.writeFile(jobFile, JSON.stringify(record));
  const metaFile = join(root, 'release-metadata.json');
  const sourceCommit = 'a'.repeat(40);
  await fs.writeFile(
    metaFile,
    JSON.stringify({ version: '1.13.0', sourceCommit }),
  );

  const socketPath = testSocketPath(root, 'handover');
  const maintenanceFile = join(root, 'updater-maintenance', 'maintenance.json');
  let launchedEnv = null;
  let resolveChild;
  const childLaunched = new Promise((resolve) => {
    resolveChild = resolve;
  });

  const signalSource = new EventEmitter();
  const bootstrapPromise = runComposeBootstrap({
    composeRoot: root,
    installationFile: installFile,
    stateDir,
    socketPath,
    maintenanceFile,
    metadataPath: metaFile,
    pollIntervalMs: 25,
    signalSource,
    log: () => {},
    baseEnv: {
      SYSTEM_UPDATE_ROLE: 'updater',
      SYSTEM_UPDATE_COMPOSE_ROOT: root,
      SYSTEM_UPDATE_SOCKET_GID: '1000',
      HTTP_PROXY: 'http://bad-proxy:8080',
      ALL_PROXY: 'socks5://bad-proxy:1080',
      HTTPS_PROXY: 'http://corp-proxy:8443',
    },
    launchDaemon: (env) => {
      launchedEnv = env;
      resolveChild();
      return {
        kill: () => {},
        done: Promise.resolve(0),
      };
    },
  });
  t.after(async () => {
    signalSource.emit('SIGTERM');
    await Promise.race([
      bootstrapPromise.catch(() => undefined),
      new Promise((r) => setTimeout(r, 1_000)),
    ]);
  });

  // Wait for standby server to come up and verify 1.12.x verifyHelper() contract.
  let health;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      health = await postUnix(socketPath, { operation: 'health', body: {} });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, {
    protocolVersion: 1,
    installationId,
    activeJobId: jobId,
    version: '1.13.0',
    sourceCommit,
    ready: true,
  });

  const current = await postUnix(socketPath, { operation: 'current', body: {} });
  assert.equal(current.status, 200);
  assert.equal(current.body.installationId, installationId);
  assert.equal(current.body.job.jobId, jobId);

  const job = await postUnix(socketPath, {
    operation: 'job',
    body: { id: jobId },
  });
  assert.equal(job.status, 200);
  assert.equal(job.body.phase, 'updating_helper');

  const capabilities = await postUnix(socketPath, {
    operation: 'capabilities',
    body: {},
  });
  assert.equal(capabilities.status, 200);
  assert.equal(capabilities.body.supported, false);
  assert.equal(capabilities.body.database, 'sqlite');
  assert.deepEqual(capabilities.body.current, { backend: '1.12.0', web: '1.8.0' });
  assert.equal(capabilities.body.blockers[0].code, 'JOB_ACTIVE');
  assert.equal(launchedEnv, null);

  const plan = await postUnix(socketPath, { operation: 'plans', body: {} });
  assert.equal(plan.status, 409);
  assert.equal(plan.body.code, 'JOB_ACTIVE');

  // Legacy 1.12.x worker completes and persists status=succeeded -> handover triggers!
  record.view.status = 'succeeded';
  record.view.finishedAt = '2026-12-01T00:01:00.000Z';
  await fs.writeFile(jobFile, JSON.stringify(record));

  let launchTimeout;
  try {
    await Promise.race([
      childLaunched,
      new Promise((_, reject) => {
        launchTimeout = setTimeout(
          () => reject(new Error('Timed out waiting for handover launch')),
          5_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(launchTimeout);
  }
  const exitCode = await bootstrapPromise;
  assert.equal(exitCode, 0);
  assert.ok(launchedEnv);
  assert.equal(launchedEnv.SYSTEM_UPDATE_STATE_DIR, stateDir);
  assert.equal(launchedEnv.SYSTEM_UPDATE_SOCKET, socketPath);
  assert.equal(launchedEnv.SYSTEM_UPDATE_MAINTENANCE_FILE, maintenanceFile);
  assert.equal(launchedEnv.HTTP_PROXY, undefined);
  assert.equal(launchedEnv.ALL_PROXY, undefined);
  assert.equal(launchedEnv.HTTPS_PROXY, 'http://corp-proxy:8443');
  assert.equal(launchedEnv.NODE_USE_ENV_PROXY, '1');
});

test('compose-bootstrap launches docker-daemon immediately when idle or during new docker-engine jobs', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'console-legacy-immediate-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const stateDir = join(root, 'updater-state');
  const jobsDir = join(stateDir, 'jobs');
  await fs.mkdir(jobsDir, { recursive: true });
  const jobId = randomUUID();
  const dockerJob = {
    view: {
      protocolVersion: 1,
      installationId: randomUUID(),
      jobId,
      planId: randomUUID(),
      status: 'running',
      phase: 'updating_helper',
      components: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:01.000Z',
      finishedAt: null,
      resultCode: null,
      safeMessage: 'Updating helper.',
      recoveryGuidance: null,
    },
    originalInstallation: {
      docker: { updaterName: 'legacy-updater-1' },
    },
  };
  await fs.writeFile(join(jobsDir, `${jobId}.json`), JSON.stringify(dockerJob));
  assert.equal(isPendingLegacyComposeJob(dockerJob), false);

  let launched = 0;
  let launchedEnv = null;
  const code = await runComposeBootstrap({
    composeRoot: root,
    stateDir,
    socketPath: testSocketPath(root, 'immediate'),
    maintenanceFile: join(root, 'updater-maintenance', 'maintenance.json'),
    signalSource: new EventEmitter(),
    log: () => {},
    baseEnv: {
      SYSTEM_UPDATE_ROLE: 'updater',
      SYSTEM_UPDATE_COMPOSE_ROOT: root,
      SYSTEM_UPDATE_SOCKET_GID: '',
    },
    launchDaemon: (env) => {
      launched += 1;
      launchedEnv = env;
      return { kill: () => {}, done: Promise.resolve(0) };
    },
  });
  assert.equal(code, 0);
  assert.equal(launched, 1);
  assert.equal(launchedEnv.SYSTEM_UPDATE_SOCKET_GID, '1000');
});

test('compose-bootstrap keeps legacy recovery_required jobs in read-only standby without launching docker-daemon', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'console-legacy-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const stateDir = join(root, 'updater-state');
  const jobsDir = join(stateDir, 'jobs');
  await fs.mkdir(jobsDir, { recursive: true });
  const installationId = randomUUID();
  const jobId = randomUUID();
  await fs.writeFile(
    join(stateDir, 'installation.json'),
    JSON.stringify({ installationId, stateDir }),
  );
  await fs.writeFile(
    join(jobsDir, `${jobId}.json`),
    JSON.stringify({
      view: {
        protocolVersion: 1,
        installationId,
        jobId,
        planId: randomUUID(),
        status: 'recovery_required',
        phase: 'restoring',
        components: [],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:01.000Z',
        finishedAt: '2026-12-01T00:00:02.000Z',
        resultCode: 'RECOVERY_REQUIRED',
        safeMessage: 'Manual recovery needed.',
        recoveryGuidance: 'Use original 1.12.x image.',
      },
      originalInstallation: {
        installationId,
        compose: { projectName: 'legacy-console' },
      },
    }),
  );

  const socketPath = testSocketPath(root, 'recovery');
  const signals = new EventEmitter();
  let launched = 0;
  const bootstrapPromise = runComposeBootstrap({
    composeRoot: root,
    installationFile: join(stateDir, 'installation.json'),
    stateDir,
    socketPath,
    maintenanceFile: join(root, 'updater-maintenance', 'maintenance.json'),
    pollIntervalMs: 25,
    signalSource: signals,
    log: () => {},
    launchDaemon: () => {
      launched += 1;
      return { kill: () => {}, done: Promise.resolve(0) };
    },
  });

  let capabilities;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      capabilities = await postUnix(socketPath, {
        operation: 'capabilities',
        body: {},
      });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  assert.equal(capabilities.status, 200);
  assert.equal(capabilities.body.blockers[0].code, 'RECOVERY_REQUIRED');
  assert.match(capabilities.body.blockers[0].message, new RegExp(jobId));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(launched, 0);

  signals.emit('SIGTERM');
  const exitCode = await bootstrapPromise;
  assert.equal(exitCode, 0);
  assert.equal(launched, 0);
});

test('compose-bootstrap restarts a stopped legacy 1.12 worker and surfaces concrete recovery guidance if worker is missing', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'console-legacy-stalled-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const stateDir = join(root, 'updater-state');
  const jobsDir = join(stateDir, 'jobs');
  await fs.mkdir(jobsDir, { recursive: true });
  const installationId = randomUUID();
  const jobId = randomUUID();
  const workerImage = `ghcr.io/databk/rustdesk-console@sha256:${'a'.repeat(64)}`;
  const jobFile = join(jobsDir, `${jobId}.json`);
  const record = {
    view: {
      protocolVersion: 1,
      installationId,
      jobId,
      planId: randomUUID(),
      status: 'running',
      phase: 'committing',
      components: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:01.000Z',
      finishedAt: null,
      resultCode: null,
      safeMessage: 'Committing.',
      recoveryGuidance: null,
    },
    originalInstallation: {
      installationId,
      stateDir,
      compose: {
        projectName: 'legacy-console',
        projectDirectory: '/opt/rustdesk-console-compose',
        workerImage,
      },
    },
  };
  await fs.writeFile(jobFile, JSON.stringify(record));

  // 1. Stopped legacy 1.12 worker container -> restarted automatically and hands over when done.
  const startedIds = [];
  let workerRunning = false;
  const socket1 = testSocketPath(root, 'restart');
  const p1 = runComposeBootstrap({
    composeRoot: root,
    stateDir,
    socketPath: socket1,
    maintenanceFile: join(root, 'updater-maintenance', 'maintenance.json'),
    pollIntervalMs: 20,
    signalSource: new EventEmitter(),
    log: () => {},
    inspectWorker: async (name) => {
      assert.equal(name, `legacy-console-update-${jobId}`);
      return {
        status: 'found',
        container: {
          Id: 'legacy-worker-id',
          State: { Running: workerRunning },
          Config: {
            Labels: {
              'io.rustdesk-console.update-job': jobId,
              'io.rustdesk-console.installation': installationId,
            },
          },
        },
      };
    },
    startWorker: async (id) => {
      startedIds.push(id);
      workerRunning = true;
      record.view.status = 'succeeded';
      record.view.finishedAt = '2026-12-01T00:02:00.000Z';
      await fs.writeFile(jobFile, JSON.stringify(record));
      return true;
    },
    launchDaemon: () => ({ kill: () => {}, done: Promise.resolve(0) }),
  });
  assert.equal(await p1, 0);
  assert.deepEqual(startedIds, ['legacy-worker-id']);

  // 2. Missing legacy 1.12 worker container -> after grace window, switches blocker from JOB_ACTIVE to actionable RECOVERY_REQUIRED.
  record.view.status = 'running';
  record.view.finishedAt = null;
  await fs.writeFile(jobFile, JSON.stringify(record));
  const socket2 = testSocketPath(root, 'missing');
  const signals = new EventEmitter();
  const logs = [];
  const p2 = runComposeBootstrap({
    composeRoot: root,
    stateDir,
    socketPath: socket2,
    maintenanceFile: join(root, 'updater-maintenance', 'maintenance.json'),
    pollIntervalMs: 20,
    legacyWorkerGraceMs: 10,
    signalSource: signals,
    log: (line) => logs.push(line),
    inspectWorker: async () => ({ status: 'missing', container: null }),
    launchDaemon: () => ({ kill: () => {}, done: Promise.resolve(0) }),
  });
  let caps;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      caps = await postUnix(socket2, { operation: 'capabilities', body: {} });
      if (caps.body.blockers?.[0]?.code === 'RECOVERY_REQUIRED') break;
    } catch {
      /* Wait for server. */
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(caps?.body.blockers[0].code, 'RECOVERY_REQUIRED');
  assert.ok(caps?.body.blockers[0].message.includes(jobId));
  assert.ok(caps?.body.blockers[0].message.includes(workerImage));
  assert.ok(
    caps?.body.blockers[0].message.includes('--system-update-mode=recover'),
  );
  assert.ok(logs.some((line) => line.includes(workerImage)));
  signals.emit('SIGTERM');
  assert.equal(await p2, 0);
});

test('startLegacyCompatServer serves read-only IPC directly and clears activeJobId for terminal jobs', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'console-legacy-direct-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateDir = join(root, 'state');
  const jobsDir = join(stateDir, 'jobs');
  await fs.mkdir(jobsDir, { recursive: true });
  const jobId = randomUUID();
  await fs.writeFile(
    join(jobsDir, `${jobId}.json`),
    JSON.stringify({
      view: {
        protocolVersion: 1,
        installationId: randomUUID(),
        jobId,
        planId: randomUUID(),
        status: 'succeeded',
        phase: 'committing',
        components: [],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:01:00.000Z',
        finishedAt: '2026-12-01T00:01:00.000Z',
        resultCode: 'UPDATED',
        safeMessage: 'Done.',
        recoveryGuidance: null,
      },
    }),
  );
  const socketPath = testSocketPath(root, 'direct');
  const server = await startLegacyCompatServer({
    socketPath,
    stateDir,
    installationFile: join(stateDir, 'installation.json'),
    buildInfo: { version: '1.13.0', sourceCommit: 'b'.repeat(40), ready: true },
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const health = await postUnix(socketPath, { operation: 'health', body: {} });
  assert.equal(health.status, 200);
  assert.equal(health.body.version, '1.13.0');
  assert.equal(health.body.ready, true);

  const caps = await postUnix(socketPath, {
    operation: 'capabilities',
    body: {},
  });
  assert.equal(caps.status, 200);
  assert.equal(caps.body.activeJobId, null);
});

test('compose-bootstrap stays in standby while a job file is unreadable and hands over only after it becomes readable and terminal', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'console-legacy-unreadable-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const stateDir = join(root, 'updater-state');
  const jobsDir = join(stateDir, 'jobs');
  await fs.mkdir(jobsDir, { recursive: true });
  const jobId = randomUUID();
  const jobFile = join(jobsDir, `${jobId}.json`);
  // Corrupt / unreadable JSON must NOT trigger premature handover!
  await fs.writeFile(jobFile, '{corrupt json', 'utf8');

  let launched = 0;
  let resolveLaunch;
  const launchedPromise = new Promise((r) => {
    resolveLaunch = r;
  });
  const socketPath = testSocketPath(root, 'unreadable');
  const signalSource = new EventEmitter();
  const bootstrapPromise = runComposeBootstrap({
    composeRoot: root,
    stateDir,
    socketPath,
    maintenanceFile: join(root, 'updater-maintenance', 'maintenance.json'),
    pollIntervalMs: 25,
    signalSource,
    log: () => {},
    launchDaemon: () => {
      launched += 1;
      resolveLaunch();
      return { kill: () => {}, done: Promise.resolve(0) };
    },
  });
  t.after(async () => {
    signalSource.emit('SIGTERM');
    await Promise.race([
      bootstrapPromise.catch(() => undefined),
      new Promise((r) => setTimeout(r, 1_000)),
    ]);
  });

  // Wait for compatibility standby server to become ready, proving bootstrap inspected the corrupt record.
  let health;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      health = await postUnix(socketPath, { operation: 'health', body: {} });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  assert.equal(health?.status, 200);
  const unreadableCaps = await postUnix(socketPath, {
    operation: 'capabilities',
    body: {},
  });
  assert.equal(unreadableCaps.status, 200);
  assert.equal(unreadableCaps.body.blockers?.[0]?.code, 'STATE_UNREADABLE');
  assert.ok(
    unreadableCaps.body.blockers?.[0]?.message.includes(`${jobId}.json`),
  );
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(launched, 0);

  // Once the job record is readable and terminal, handover proceeds cleanly.
  await fs.writeFile(
    jobFile,
    JSON.stringify({
      view: {
        protocolVersion: 1,
        installationId: randomUUID(),
        jobId,
        planId: randomUUID(),
        status: 'succeeded',
        phase: 'committing',
        components: [],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:01:00.000Z',
        finishedAt: '2026-12-01T00:01:00.000Z',
        resultCode: 'UPDATED',
        safeMessage: 'Done.',
        recoveryGuidance: null,
      },
      originalInstallation: { compose: { projectName: 'legacy' } },
    }),
  );
  let launchTimeout;
  try {
    await Promise.race([
      launchedPromise,
      new Promise((_, reject) => {
        launchTimeout = setTimeout(
          () => reject(new Error('Timed out waiting for handover launch')),
          5_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(launchTimeout);
  }
  assert.equal(await bootstrapPromise, 0);
  assert.equal(launched, 1);
});

test('buildLegacyRecoveryCommand POSIX-quotes spaces and special characters and preserves custom Docker socket', () => {
  const jobId = randomUUID();
  const cmd = buildLegacyRecoveryCommand(
    {
      view: { jobId },
      originalInstallation: {
        stateDir: "/opt/my console's $dir/updater-state",
        compose: {
          projectDirectory: "/opt/my console's $dir",
          workerImage: `databk/rustdesk-console@sha256:${'a'.repeat(64)}`,
        },
      },
    },
    { dockerSocket: '/var/packages/Container Manager/docker.sock' },
  );
  assert.ok(
    cmd.includes(
      "-v '/var/packages/Container Manager/docker.sock:/var/packages/Container Manager/docker.sock'",
    ),
  );
  assert.ok(
    cmd.includes(
      "-e 'DOCKER_SOCKET=/var/packages/Container Manager/docker.sock'",
    ),
  );
  assert.ok(
    cmd.includes(
      "-v '/opt/my console'\\''s $dir:/opt/my console'\\''s $dir'",
    ),
  );
  assert.ok(
    cmd.includes(
      "-e 'SYSTEM_UPDATE_INSTALLATION=/opt/my console'\\''s $dir/updater-state/installation.json'",
    ),
  );
  assert.ok(cmd.includes(`--job-id=${jobId}`));
});
