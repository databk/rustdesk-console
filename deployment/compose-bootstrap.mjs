import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const STABLE_VERSION =
  /^(?:[1-9]\d*\.\d+\.\d+|0\.[1-9]\d*\.\d+|0\.0\.[1-9]\d*)$/;
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'rolled_back']);
const VALID_STATUSES = new Set([
  'queued',
  'running',
  'succeeded',
  'failed',
  'rolled_back',
  'recovery_required',
]);

const HANDOVER_BLOCKER = {
  code: 'JOB_ACTIVE',
  message:
    'A legacy Compose update is finishing. Once it completes, the new updater daemon will take over automatically.',
};
const LEGACY_RECOVERY_BLOCKER = {
  code: 'RECOVERY_REQUIRED',
  message:
    'A legacy Compose update requires recovery with the original release image before handing over to the new updater daemon.',
};

export function legacyWorkerContainerName(record) {
  const projectName = record?.originalInstallation?.compose?.projectName;
  const jobId = record?.view?.jobId;
  if (
    typeof projectName !== 'string' ||
    !projectName.trim() ||
    typeof jobId !== 'string' ||
    !UUID.test(jobId)
  ) {
    return null;
  }
  return `${projectName}-update-${jobId}`;
}

function shellQuote(value) {
  if (/^[A-Za-z0-9_./:@=+-]+$/.test(value)) return value;
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function buildLegacyRecoveryCommand(record, context) {
  const compose = record?.originalInstallation?.compose;
  const jobId = record?.view?.jobId || '<JOB_UUID>';
  const workerImage =
    typeof compose?.workerImage === 'string' && compose.workerImage.trim()
      ? compose.workerImage.trim()
      : '<original-1.12-image>';
  const rawProjectDir =
    typeof compose?.projectDirectory === 'string' &&
    compose.projectDirectory.trim()
      ? compose.projectDirectory.trim()
      : context?.composeRoot || '';
  const hasConcreteProjectDir = Boolean(rawProjectDir);
  const projectDir = rawProjectDir || '${CONSOLE_INSTALL_DIR}';
  const stateDir =
    typeof record?.originalInstallation?.stateDir === 'string' &&
    record.originalInstallation.stateDir.trim()
      ? record.originalInstallation.stateDir.trim()
      : hasConcreteProjectDir
        ? posix.join(projectDir, 'updater-state')
        : '${CONSOLE_INSTALL_DIR}/updater-state';
  const installFile =
    context?.installationFile ||
    (stateDir.startsWith('/') || !hasConcreteProjectDir
      ? posix.join(stateDir, 'installation.json')
      : join(stateDir, 'installation.json'));
  const dockerSocket =
    context?.dockerSocket ||
    process.env.DOCKER_SOCKET ||
    '/var/run/docker.sock';
  const useCustomSocket =
    dockerSocket.startsWith('/') && dockerSocket !== '/var/run/docker.sock';

  const args = [
    'docker',
    'run',
    '--rm',
    '-v',
    shellQuote(`${dockerSocket}:${dockerSocket}`),
    ...(useCustomSocket
      ? ['-e', shellQuote(`DOCKER_SOCKET=${dockerSocket}`)]
      : []),
    '-v',
    hasConcreteProjectDir
      ? shellQuote(`${projectDir}:${projectDir}`)
      : '"${CONSOLE_INSTALL_DIR}:${CONSOLE_INSTALL_DIR}"',
    '-e',
    hasConcreteProjectDir || context?.installationFile
      ? shellQuote(`SYSTEM_UPDATE_INSTALLATION=${installFile}`)
      : `"SYSTEM_UPDATE_INSTALLATION=${installFile}"`,
    workerImage === '<original-1.12-image>'
      ? workerImage
      : shellQuote(workerImage),
    '--system-update-mode=recover',
    jobId === '<JOB_UUID>' ? `--job-id=${jobId}` : shellQuote(`--job-id=${jobId}`),
  ];
  return args.join(' ');
}

export function buildLegacyRecoveryBlocker(record, context, stalled = false) {
  if (!record?.view?.jobId) return LEGACY_RECOVERY_BLOCKER;
  const cmd = buildLegacyRecoveryCommand(record, context);
  return {
    code: 'RECOVERY_REQUIRED',
    message: stalled
      ? `A legacy Compose update (job ${record.view.jobId}) appears stalled because its 1.12 worker is no longer running. Recover it with the original release image: ${cmd}`
      : `A legacy Compose update (job ${record.view.jobId}) requires recovery before handover. Run: ${cmd}`,
  };
}

function dockerSocketRequest(socketPath, method, path) {
  return new Promise((resolveReq, rejectReq) => {
    const isHttpLoopback = /^http:\/\/127\.0\.0\.1:\d+$/.test(socketPath);
    const options = isHttpLoopback
      ? (() => {
          const url = new URL(path, socketPath);
          return {
            hostname: url.hostname,
            port: Number(url.port),
            path: url.pathname + url.search,
            method,
            timeout: 5_000,
          };
        })()
      : { socketPath, path, method, timeout: 5_000 };
    const req = httpRequest(options, (res) => {
      const chunks = [];
      res.on('error', rejectReq);
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null;
        if (text.trim()) {
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
        }
        resolveReq({ status: res.statusCode ?? 500, body });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', rejectReq);
    req.end();
  });
}

async function defaultInspectLegacyWorker(socketPath, name) {
  try {
    const res = await dockerSocketRequest(
      socketPath,
      'GET',
      `/containers/${encodeURIComponent(name)}/json`,
    );
    if (res.status === 404) return { status: 'missing', container: null };
    if (res.status >= 200 && res.status < 300 && res.body) {
      return { status: 'found', container: res.body };
    }
    return { status: 'unavailable', container: null };
  } catch {
    return { status: 'unavailable', container: null };
  }
}

async function defaultStartLegacyWorker(socketPath, id) {
  try {
    const res = await dockerSocketRequest(
      socketPath,
      'POST',
      `/containers/${encodeURIComponent(id)}/start`,
    );
    return res.status >= 200 && res.status < 400;
  } catch {
    return false;
  }
}

export function readBuildMetadata(
  metadataPath = fileURLToPath(
    new URL('../release-metadata.json', import.meta.url),
  ),
) {
  try {
    const parsed = JSON.parse(readFileSync(metadataPath, 'utf8'));
    if (
      typeof parsed?.version === 'string' &&
      STABLE_VERSION.test(parsed.version) &&
      typeof parsed?.sourceCommit === 'string' &&
      /^[a-f0-9]{40}$/.test(parsed.sourceCommit)
    ) {
      return {
        version: parsed.version,
        sourceCommit: parsed.sourceCommit,
        ready: true,
      };
    }
  } catch {
    /* Missing release-metadata.json in local/dev builds. */
  }
  return { version: 'unknown', sourceCommit: 'unknown', ready: false };
}

async function readJsonSafe(path) {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

async function readJsonStrict(path) {
  try {
    return { status: 'ok', value: JSON.parse(await fs.readFile(path, 'utf8')) };
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return { status: 'missing', value: null };
    }
    return { status: 'error', value: null };
  }
}

export async function inspectLegacyJobs(stateDir) {
  let entries;
  try {
    entries = await fs.readdir(join(stateDir, 'jobs'));
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      return { status: 'ok', current: null, unreadableFiles: [] };
    }
    return { status: 'unreadable', current: null, unreadableFiles: ['jobs'] };
  }
  const records = [];
  const unreadableFiles = [];
  for (const name of entries) {
    const fileId = name.endsWith('.json') ? name.slice(0, -5) : '';
    if (!fileId || !UUID.test(fileId)) {
      continue;
    }
    const res = await readJsonStrict(join(stateDir, 'jobs', name));
    if (res.status === 'missing') continue;
    const view = res.value?.view;
    const orig = res.value?.originalInstallation;
    const hasLegacyCompose = Boolean(
      orig?.compose &&
        typeof orig.compose.projectName === 'string' &&
        orig.compose.projectName.trim(),
    );
    const hasDocker = Boolean(
      orig?.docker &&
        typeof orig.docker === 'object' &&
        !Array.isArray(orig.docker),
    );
    const validCreatedAt =
      typeof view?.createdAt === 'string' &&
      !Number.isNaN(Date.parse(view.createdAt));
    if (
      res.status === 'error' ||
      view?.jobId !== fileId ||
      !validCreatedAt ||
      !VALID_STATUSES.has(view?.status) ||
      !(hasLegacyCompose || hasDocker)
    ) {
      unreadableFiles.push(name);
      continue;
    }
    records.push(res.value);
  }
  records.sort((a, b) =>
    String(b.view.createdAt).localeCompare(String(a.view.createdAt)),
  );
  const activeRecords = records.filter(
    (record) => !TERMINAL_STATUSES.has(record.view.status),
  );
  const pendingLegacy = activeRecords.find((record) =>
    isPendingLegacyComposeJob(record),
  );
  const active = pendingLegacy ?? activeRecords[0] ?? null;
  if (activeRecords.length > 1) {
    unreadableFiles.push(
      ...activeRecords.map((record) => `${record.view.jobId}.json`),
    );
  }
  if (unreadableFiles.length > 0 && !active) {
    return {
      status: 'unreadable',
      current: records[0] ?? null,
      unreadableFiles,
    };
  }
  return {
    status: unreadableFiles.length > 0 ? 'unreadable' : 'ok',
    current: active ?? records[0] ?? null,
    unreadableFiles,
  };
}

export async function loadCurrentJob(stateDir) {
  const inspected = await inspectLegacyJobs(stateDir);
  return inspected.current;
}

export function isPendingLegacyComposeJob(record) {
  return Boolean(
    record &&
      record.view &&
      !TERMINAL_STATUSES.has(record.view.status) &&
      record.originalInstallation?.compose &&
      !record.originalInstallation?.docker,
  );
}

async function resolveContext(options = {}) {
  const composeRoot =
    options.composeRoot ?? process.env.SYSTEM_UPDATE_COMPOSE_ROOT ?? '';
  const installationFile =
    options.installationFile ??
    process.env.SYSTEM_UPDATE_INSTALLATION ??
    (composeRoot
      ? join(composeRoot, 'updater-state', 'installation.json')
      : '/etc/rustdesk-console/installation.json');
  const persisted = await readJsonSafe(installationFile);
  const stateDir = resolve(
    options.stateDir ??
      process.env.SYSTEM_UPDATE_STATE_DIR ??
      (typeof persisted?.stateDir === 'string' && persisted.stateDir
        ? persisted.stateDir
        : dirname(resolve(installationFile))),
  );
  const socketPath =
    options.socketPath ??
    process.env.SYSTEM_UPDATE_SOCKET ??
    (composeRoot
      ? join(composeRoot, 'updater-ipc', 'control.sock')
      : '/run/rustdesk-console-updater/control.sock');
  const maintenanceFile =
    options.maintenanceFile ??
    process.env.SYSTEM_UPDATE_MAINTENANCE_FILE ??
    (composeRoot
      ? join(composeRoot, 'updater-maintenance', 'maintenance.json')
      : '/var/lib/rustdesk-console-maintenance/maintenance.json');
  const idRecord = await readJsonSafe(join(stateDir, 'installation-id.json'));
  const installationId =
    (typeof persisted?.installationId === 'string' &&
      UUID.test(persisted.installationId) &&
      persisted.installationId) ||
    (typeof idRecord?.installationId === 'string' &&
      UUID.test(idRecord.installationId) &&
      idRecord.installationId) ||
    options.fallbackInstallationId ||
    randomUUID();
  const database =
    persisted?.database?.kind === 'sqlite' ||
    persisted?.database?.kind === 'mysql'
      ? persisted.database.kind
      : null;
  const current =
    typeof persisted?.current?.backend?.version === 'string' &&
    typeof persisted?.current?.web?.version === 'string'
      ? {
          backend: persisted.current.backend.version,
          web: persisted.current.web.version,
        }
      : null;
  return {
    composeRoot,
    installationFile,
    installationId,
    stateDir,
    socketPath,
    maintenanceFile,
    database,
    current,
  };
}

function resolveSocketGid(options = {}) {
  const explicit =
    options.socketGid !== undefined ? String(options.socketGid).trim() : '';
  const fromEnv = (process.env.SYSTEM_UPDATE_SOCKET_GID ?? '').trim();
  const raw = explicit || fromEnv || '1000';
  return Number(raw);
}

async function dispatchCompatOperation(
  parsed,
  context,
  build,
  send,
  getStandbyBlocker,
) {
  switch (parsed?.operation) {
    case 'health': {
      const current = await loadCurrentJob(context.stateDir);
      send(200, {
        protocolVersion: 1,
        installationId: context.installationId,
        activeJobId: current?.view?.jobId ?? null,
        ...build,
      });
      return;
    }
    case 'current': {
      const current = await loadCurrentJob(context.stateDir);
      send(200, {
        installationId: context.installationId,
        job: current?.view ?? null,
      });
      return;
    }
    case 'job': {
      const id = parsed?.body?.id;
      if (typeof id !== 'string' || !UUID.test(id)) {
        send(400, {
          code: 'INVALID_REQUEST',
          message: 'The task identifier is required.',
        });
        return;
      }
      const record = await readJsonSafe(
        join(context.stateDir, 'jobs', `${id}.json`),
      );
      if (!record?.view) {
        send(404, {
          code: 'RESOURCE_NOT_FOUND',
          message: 'The update resource was not found.',
        });
        return;
      }
      send(200, record.view);
      return;
    }
    case 'capabilities': {
      const current = await loadCurrentJob(context.stateDir);
      const activeJobId =
        current && !TERMINAL_STATUSES.has(current.view?.status)
          ? current.view.jobId
          : null;
      const blocker = getStandbyBlocker
        ? getStandbyBlocker(current, context)
        : current?.view?.status === 'recovery_required'
          ? buildLegacyRecoveryBlocker(current, context, false)
          : HANDOVER_BLOCKER;
      send(200, {
        protocolVersion: 1,
        installationId: context.installationId,
        deployment: 'managed-compose',
        database: context.database,
        current: context.current,
        supported: false,
        ready: false,
        blockers: [blocker],
        activeJobId,
      });
      return;
    }
    case 'plans':
    case 'jobs': {
      const current = await loadCurrentJob(context.stateDir);
      const blocker = getStandbyBlocker
        ? getStandbyBlocker(current, context)
        : current?.view?.status === 'recovery_required'
          ? buildLegacyRecoveryBlocker(current, context, false)
          : HANDOVER_BLOCKER;
      send(409, blocker);
      return;
    }
    default:
      send(400, {
        code: 'INVALID_REQUEST',
        message: 'The updater operation is unsupported.',
      });
  }
}

export async function startLegacyCompatServer(options = {}) {
  const initialContext = await resolveContext(options);
  const socketPath = initialContext.socketPath;
  const gid = resolveSocketGid(options);
  const fallbackInstallationId = randomUUID();
  const build = options.buildInfo ?? readBuildMetadata(options.metadataPath);

  const isNamedPipe = socketPath.startsWith('\\\\.\\pipe\\');
  const isRoot =
    typeof process.getuid === 'function' && process.getuid() === 0;
  if (isRoot && (!Number.isSafeInteger(gid) || gid <= 0)) {
    throw new Error('SYSTEM_UPDATE_SOCKET_GID must be a positive integer.');
  }
  if (!isNamedPipe) {
    const parent = dirname(resolve(socketPath));
    let parentExisted = false;
    try {
      const stat = await fs.lstat(parent);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(
          'The updater socket parent directory must be a non-symlink directory.',
        );
      }
      parentExisted = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      parentExisted = false;
    }
    await fs.mkdir(parent, { recursive: true, mode: 0o750 });
    if (!parentExisted && isRoot) {
      await fs.chown(parent, 0, gid).catch(() => undefined);
      await fs.chmod(parent, 0o750).catch(() => undefined);
    }
    await fs.unlink(socketPath).catch(() => undefined);
  }

  const server = createServer((request, response) => {
    void (async () => {
      const send = (status, payload) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(payload));
      };
      try {
        if (request.method !== 'POST' || request.url !== '/') {
          send(400, {
            code: 'INVALID_REQUEST',
            message: 'The updater transport request is invalid.',
          });
          return;
        }
        let raw = '';
        for await (const chunk of request) {
          raw += chunk.toString('utf8');
          if (raw.length > 4096) {
            send(400, {
              code: 'INVALID_REQUEST',
              message: 'The updater request is too large.',
            });
            return;
          }
        }
        const parsed = JSON.parse(raw);
        const context = await resolveContext({
          ...options,
          fallbackInstallationId,
        });
        await dispatchCompatOperation(
          parsed,
          context,
          build,
          send,
          options.getStandbyBlocker,
        );
      } catch {
        send(400, {
          code: 'INVALID_REQUEST',
          message: 'The updater request could not be processed.',
        });
      }
    })();
  });
  server.requestTimeout = 30_000;
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(socketPath, resolveListen);
  });
  if (
    typeof process.getuid === 'function' &&
    process.getuid() === 0 &&
    Number.isSafeInteger(gid) &&
    gid > 0
  ) {
    try {
      await fs.chown(socketPath, 0, gid);
      await fs.chmod(socketPath, 0o660);
    } catch (error) {
      await new Promise((closeResolve) => server.close(() => closeResolve()));
      throw error;
    }
  }
  return server;
}

async function prepareRuntimeDirectories(context, gid) {
  const isRoot =
    process.platform === 'linux' &&
    typeof process.getuid === 'function' &&
    process.getuid() === 0;

  await fs.mkdir(context.stateDir, { recursive: true, mode: 0o700 });
  if (isRoot) {
    const stat = await fs.lstat(context.stateDir);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      await fs.chown(context.stateDir, 0, 0);
      await fs.chmod(context.stateDir, 0o700);
    }
  }

  const maintenanceDir = dirname(resolve(context.maintenanceFile));
  let maintExisted = false;
  try {
    await fs.lstat(maintenanceDir);
    maintExisted = true;
  } catch {
    maintExisted = false;
  }
  await fs.mkdir(maintenanceDir, { recursive: true, mode: 0o755 });
  if (
    isRoot &&
    (!maintExisted || basename(maintenanceDir) === 'updater-maintenance')
  ) {
    const stat = await fs.lstat(maintenanceDir);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      await fs.chown(maintenanceDir, 0, 0);
      await fs.chmod(maintenanceDir, 0o755);
    }
  }

  if (!context.socketPath.startsWith('\\\\.\\pipe\\')) {
    const ipcDir = dirname(resolve(context.socketPath));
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
      isRoot &&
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

export function buildDockerDaemonEnv(
  context,
  baseEnv = process.env,
  gid = 1000,
) {
  const env = { ...baseEnv };
  delete env.HTTP_PROXY;
  delete env.http_proxy;
  delete env.ALL_PROXY;
  delete env.all_proxy;
  if (env.HTTPS_PROXY || env.https_proxy) {
    env.NODE_USE_ENV_PROXY = '1';
  }
  env.SYSTEM_UPDATE_STATE_DIR = env.SYSTEM_UPDATE_STATE_DIR || context.stateDir;
  env.SYSTEM_UPDATE_IPC_DIR =
    env.SYSTEM_UPDATE_IPC_DIR || dirname(resolve(context.socketPath));
  env.SYSTEM_UPDATE_SOCKET = env.SYSTEM_UPDATE_SOCKET || context.socketPath;
  env.SYSTEM_UPDATE_MAINTENANCE_FILE =
    env.SYSTEM_UPDATE_MAINTENANCE_FILE || context.maintenanceFile;
  env.SYSTEM_UPDATE_SOCKET_GID =
    env.SYSTEM_UPDATE_SOCKET_GID?.trim() || String(gid);
  return env;
}

function defaultLaunchDaemon(env, mainPath) {
  const child = spawn(
    process.execPath,
    [mainPath, '--system-update-mode=docker-daemon'],
    { stdio: 'inherit', env },
  );
  return {
    kill: (signal) => child.kill(signal),
    done: new Promise((resolveDone, rejectDone) => {
      child.once('error', rejectDone);
      child.once('exit', (code, signal) => {
        if (signal) resolveDone(0);
        else resolveDone(code ?? 1);
      });
    }),
  };
}

async function superviseLegacyWorker(activeRecord, supervision, context, log) {
  const workerName = legacyWorkerContainerName(activeRecord);
  if (workerName) {
    const probe = await supervision.inspectWorker(workerName);
    if (probe.status === 'found' && probe.container) {
      if (probe.container.State?.Running) {
        supervision.legacyWorkerStalled = false;
      } else {
        const labels = probe.container.Config?.Labels ?? {};
        const ownsWorker =
          labels['io.rustdesk-console.update-job'] ===
            activeRecord.view.jobId &&
          (!activeRecord.originalInstallation?.installationId ||
            labels['io.rustdesk-console.installation'] ===
              activeRecord.originalInstallation.installationId);
        if (
          ownsWorker &&
          supervision.restartAttempts < supervision.maxLegacyWorkerRestarts
        ) {
          supervision.restartAttempts += 1;
          const started = await supervision.startWorker(probe.container.Id);
          if (started) {
            log(
              `Restarted stopped legacy 1.12 worker ${workerName} (attempt ${supervision.restartAttempts}/${supervision.maxLegacyWorkerRestarts}).`,
            );
          } else if (
            supervision.restartAttempts >= supervision.maxLegacyWorkerRestarts
          ) {
            supervision.legacyWorkerStalled = true;
          }
        } else {
          supervision.legacyWorkerStalled = true;
        }
      }
    } else if (
      probe.status === 'missing' &&
      Date.now() - supervision.standbyStartedAt >=
        supervision.legacyWorkerGraceMs
    ) {
      supervision.legacyWorkerStalled = true;
    }
  }
  if (supervision.legacyWorkerStalled && !supervision.stalledLogged) {
    supervision.stalledLogged = true;
    log(buildLegacyRecoveryBlocker(activeRecord, context, true).message);
  }
}

/**
 * Handover launcher for legacy 3-container Compose `updater` containers:
 * - While a legacy `.compose` update job is still active (including
 *   `recovery_required`), serve read-only Protocol v1 IPC so `1.12.x`
 *   `verifyHelper()` succeeds and legacy recovery stays undisturbed.
 * - As soon as no non-terminal legacy `.compose` job remains, close the
 *   temporary standby server and hand over to the unified `docker-daemon`
 *   control process so 3-container deployments keep one-click updating.
 */
export async function runComposeBootstrap(options = {}) {
  const context = await resolveContext(options);
  const gid = resolveSocketGid(options);
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const mainPath =
    options.mainPath ??
    fileURLToPath(new URL('../dist/main.js', import.meta.url));
  const launchDaemon = options.launchDaemon ?? defaultLaunchDaemon;
  const signalSource = options.signalSource ?? process;
  const log =
    options.log ?? ((line) => process.stdout.write(`${line}\n`));

  let stopRequested = false;
  let activeServer = null;
  let activeChild = null;
  let wakeWaiter = null;

  const onSignal = (signal) => {
    stopRequested = true;
    if (wakeWaiter) {
      const wake = wakeWaiter;
      wakeWaiter = null;
      wake();
    }
    if (activeChild) {
      activeChild.kill(signal);
    } else if (activeServer) {
      activeServer.close();
    }
  };
  const onTerm = () => onSignal('SIGTERM');
  const onInt = () => onSignal('SIGINT');
  signalSource.once('SIGTERM', onTerm);
  signalSource.once('SIGINT', onInt);

  try {
    const dockerSocket =
      options.dockerSocket ?? process.env.DOCKER_SOCKET ?? '/var/run/docker.sock';
    const supervision = {
      inspectWorker:
        options.inspectWorker ??
        ((name) => defaultInspectLegacyWorker(dockerSocket, name)),
      startWorker:
        options.startWorker ??
        ((id) => defaultStartLegacyWorker(dockerSocket, id)),
      maxLegacyWorkerRestarts: options.maxLegacyWorkerRestarts ?? 3,
      legacyWorkerGraceMs: options.legacyWorkerGraceMs ?? 15_000,
      standbyStartedAt: Date.now(),
      restartAttempts: 0,
      legacyWorkerStalled: false,
      stalledLogged: false,
    };

    let latestState = await inspectLegacyJobs(context.stateDir);
    const shouldStayInStandby = (state) =>
      state.status === 'unreadable' || isPendingLegacyComposeJob(state.current);
    if (shouldStayInStandby(latestState)) {
      activeServer = await startLegacyCompatServer({
        ...options,
        socketPath: context.socketPath,
        stateDir: context.stateDir,
        installationFile: context.installationFile,
        getStandbyBlocker: (current, ctx) => {
          if (
            latestState.status === 'unreadable' &&
            !isPendingLegacyComposeJob(current)
          ) {
            const files = latestState.unreadableFiles?.length
              ? ` (${latestState.unreadableFiles.join(', ')})`
              : '';
            return {
              code: 'STATE_UNREADABLE',
              message: `One or more updater job records in updater-state/jobs are unreadable${files}. Inspect or fix the corrupt file before handing over to the new updater daemon.`,
            };
          }
          if (current?.view?.status === 'recovery_required') {
            return buildLegacyRecoveryBlocker(current, ctx, false);
          }
          if (supervision.legacyWorkerStalled && current) {
            return buildLegacyRecoveryBlocker(current, ctx, true);
          }
          return HANDOVER_BLOCKER;
        },
      });
      log(
        latestState.status === 'unreadable'
          ? `Legacy Compose updater standby active; unreadable job record(s): ${(latestState.unreadableFiles ?? []).join(', ')}.`
          : latestState.current?.view?.status === 'recovery_required'
            ? buildLegacyRecoveryBlocker(latestState.current, context, false)
                .message
            : 'Legacy Compose updater handover standby active; waiting for active legacy job to finish.',
      );
      while (!stopRequested) {
        const currentState = await inspectLegacyJobs(context.stateDir);
        latestState = currentState;
        if (!shouldStayInStandby(currentState)) break;
        const activeRecord = currentState.current;
        if (
          activeRecord &&
          isPendingLegacyComposeJob(activeRecord) &&
          activeRecord.view.status !== 'recovery_required'
        ) {
          await superviseLegacyWorker(activeRecord, supervision, context, log);
        }
        await new Promise((resolveWait) => {
          const timer = setTimeout(() => {
            if (wakeWaiter === onWake) wakeWaiter = null;
            resolveWait();
          }, pollIntervalMs);
          const onWake = () => {
            clearTimeout(timer);
            resolveWait();
          };
          wakeWaiter = onWake;
        });
      }
      const serverToClose = activeServer;
      activeServer = null;
      if (serverToClose) {
        await new Promise((resolveClose) =>
          serverToClose.close(() => resolveClose()),
        );
      }
      if (stopRequested) return 0;
      log('Legacy Compose job finished; handing over to docker-daemon.');
    }

    await prepareRuntimeDirectories(context, gid);
    if (stopRequested) return 0;

    const daemonEnv = buildDockerDaemonEnv(context, options.baseEnv, gid);
    activeChild = launchDaemon(daemonEnv, mainPath);
    const exitCode = await activeChild.done;
    activeChild = null;
    return exitCode;
  } finally {
    signalSource.off?.('SIGTERM', onTerm);
    signalSource.off?.('SIGINT', onInt);
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  runComposeBootstrap()
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      process.stderr.write(
        `Legacy updater bootstrap failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exit(1);
    });
}
