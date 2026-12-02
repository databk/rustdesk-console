import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { Installation } from '../contracts';
import { assert } from '../errors';
import { terminal, UpdateStore, UUID } from '../store';
import {
  DockerContainer,
  DockerCreate,
  DockerEndpoint,
  DockerEngine,
  DockerMount,
  networkEndpoint,
} from './docker-engine';
import {
  findCoveringMount,
  findDockerSocketMount,
  type ManagedRole,
  normalizePosixPath,
  parseEnvList,
  pruneRetainedBackups,
  readOptionalJson,
  reconstructWorkerMount,
  resolveBackupRetentionCount,
} from './docker-state';

function workerContainerName(jobId: string): string {
  assert(UUID.test(jobId), 'INVALID_ID', 'Invalid update job identifier.');
  return `rustdesk-console-update-${jobId}`;
}

export async function isDockerWorkerAlive(
  engine: DockerEngine,
  installationId: string,
  jobId: string,
): Promise<boolean> {
  const info = await engine.find(workerContainerName(jobId));
  if (!info) return false;
  assert(
    info.Config.Labels?.['io.rustdesk-console.update-job'] === jobId &&
      info.Config.Labels?.['io.rustdesk-console.installation'] ===
        installationId,
    'OWNERSHIP_UNCERTAIN',
    'The worker container name is occupied by an unrelated container.',
  );
  return info.State.Running;
}

function buildWorkerSpec(params: {
  installation: Installation;
  settings: NonNullable<Installation['docker']>;
  jobId: string;
  referenceControl: DockerContainer;
  workerImage: string;
  endpoints: Record<string, ReturnType<typeof networkEndpoint>>;
  hostMode: boolean;
}): DockerCreate {
  const {
    installation,
    settings,
    jobId,
    referenceControl,
    workerImage,
    endpoints,
    hostMode,
  } = params;
  const mounts = referenceControl.Mounts ?? [];
  const socketMount = findDockerSocketMount(mounts, settings.socketPath);
  assert(
    socketMount,
    'DOCKER_SOCKET_MOUNT_MISSING',
    'Cannot spawn update worker without a mounted Docker socket on the updater container.',
  );
  const dataMount = findCoveringMount(
    mounts,
    installation.dataDir,
    referenceControl.HostConfig?.Tmpfs,
  );
  assert(
    dataMount,
    'DATA_DIR_EPHEMERAL',
    'Cannot spawn update worker without a persistent data mount.',
  );
  const stateMount = findCoveringMount(
    mounts,
    installation.stateDir,
    referenceControl.HostConfig?.Tmpfs,
  );
  assert(
    stateMount && stateMount.RW,
    'DEPLOYMENT_UPDATER_STATE_UNMOUNTED',
    'Cannot spawn update worker without a shared persistent mount covering updater state.',
  );

  const workerMounts: DockerMount[] = [
    {
      Type: 'bind',
      Source: socketMount.source,
      Target: '/var/run/docker.sock',
      ReadOnly: false,
    },
    reconstructWorkerMount(referenceControl, dataMount, false),
  ];
  if (
    normalizePosixPath(stateMount.Destination) !==
    normalizePosixPath(dataMount.Destination)
  ) {
    workerMounts.push(
      reconstructWorkerMount(referenceControl, stateMount, false),
    );
  }
  const mountedTargets = new Set(
    workerMounts.map((m) => normalizePosixPath(m.Target)),
  );
  for (const extra of mounts) {
    const extraDest = normalizePosixPath(extra.Destination);
    if (mountedTargets.has(extraDest)) continue;
    if (
      (extra.Type === 'bind' && extra.Source) ||
      (extra.Type === 'volume' && (extra.Name || extra.Source))
    ) {
      mountedTargets.add(extraDest);
      workerMounts.push(
        reconstructWorkerMount(referenceControl, extra, !extra.RW),
      );
    }
  }

  const controlEnv = parseEnvList(referenceControl.Config.Env);
  const forwardedEnv: string[] = [];
  for (const key of [
    'HTTPS_PROXY',
    'https_proxy',
    'NO_PROXY',
    'no_proxy',
    'NODE_EXTRA_CA_CERTS',
    'GITHUB_TOKEN',
    'SYSTEM_UPDATE_BACKUP_RETENTION',
  ]) {
    const val = controlEnv[key] || process.env[key];
    if (val) forwardedEnv.push(`${key}=${val}`);
  }
  if (forwardedEnv.some((e) => /^https_proxy=/i.test(e))) {
    forwardedEnv.push('NODE_USE_ENV_PROXY=1');
  }
  const workerSocket =
    process.env.SYSTEM_UPDATE_SOCKET ||
    controlEnv.SYSTEM_UPDATE_SOCKET ||
    join(installation.ipcDir, 'control.sock');
  const hc = referenceControl.HostConfig;

  return {
    Image: workerImage,
    Healthcheck: { Test: ['NONE'] },
    Cmd: ['--system-update-mode=worker', `--job-id=${jobId}`],
    Env: [
      'SYSTEM_UPDATE_DEPLOYMENT=managed-compose',
      `SYSTEM_UPDATE_STATE_DIR=${installation.stateDir}`,
      `SYSTEM_UPDATE_MAINTENANCE_FILE=${installation.maintenanceFile}`,
      `SYSTEM_UPDATE_SOCKET=${workerSocket}`,
      'DOCKER_SOCKET=/var/run/docker.sock',
      `DATA_DIR=${installation.dataDir}`,
      ...forwardedEnv,
    ],
    Labels: {
      'io.rustdesk-console.update-job': jobId,
      'io.rustdesk-console.installation': installation.installationId,
    },
    HostConfig: {
      Mounts: workerMounts,
      // Use `unless-stopped` so an active worker resumes automatically even if
      // the host/Docker daemon reboots during the updater self-replacement
      // window; entrypoint disarms the policy to `no` on terminal/recovery exit.
      RestartPolicy: { Name: 'unless-stopped' },
      ...(hc?.ExtraHosts?.length
        ? { ExtraHosts: structuredClone(hc.ExtraHosts) }
        : {}),
      ...(hc?.Dns?.length ? { Dns: structuredClone(hc.Dns) } : {}),
      ...(hc?.DnsSearch?.length
        ? { DnsSearch: structuredClone(hc.DnsSearch) }
        : {}),
      ...(hc?.DnsOptions?.length
        ? { DnsOptions: structuredClone(hc.DnsOptions) }
        : {}),
      ...(hostMode ? { NetworkMode: 'host' } : {}),
    },
    ...(hostMode || Object.keys(endpoints).length === 0
      ? {}
      : { NetworkingConfig: { EndpointsConfig: endpoints } }),
  };
}

export async function startDockerWorker(params: {
  engine: DockerEngine;
  installation: Installation;
  settings: NonNullable<Installation['docker']>;
  jobId: string;
}): Promise<void> {
  const { engine, installation, settings, jobId } = params;
  assert(
    settings.updaterName,
    'DOCKER_LAYOUT_UNSUPPORTED',
    'Automatic Docker updates require a dedicated updater container.',
  );
  const name = workerContainerName(jobId);
  const record = await new UpdateStore(installation.stateDir)
    .job(jobId)
    .catch(() => null);
  const origDocker = record?.originalInstallation.docker;
  const createdIds = record
    ? await readOptionalJson<Partial<Record<ManagedRole, string>>>(
        join(
          installation.stateDir,
          `docker-created-${record.plan.view.planId.slice(0, 12)}.json`,
        ),
        {},
      )
    : {};
  const controlName = origDocker?.updaterName ?? settings.updaterName;
  const fallbackPrevName = record
    ? `${controlName}-previous-${record.plan.view.planId.slice(0, 12)}`
    : undefined;
  const allowedControlIds = new Set<string>(
    [origDocker?.updaterId, settings.updaterId, createdIds.updater].filter(
      (id): id is string => Boolean(id),
    ),
  );
  assert(
    allowedControlIds.size > 0,
    'OWNERSHIP_UNCERTAIN',
    'Cannot verify updater container identity before launching update worker.',
  );

  const liveControl = await engine.find(controlName);
  const prevControl = fallbackPrevName
    ? await engine.find(fallbackPrevName)
    : null;
  const verifiedLive =
    liveControl && allowedControlIds.has(liveControl.Id) ? liveControl : null;
  const verifiedPrev =
    prevControl && allowedControlIds.has(prevControl.Id) ? prevControl : null;
  const referenceControl = verifiedLive ?? verifiedPrev;

  const networkSources: Record<string, DockerEndpoint>[] = [
    origDocker?.updaterNetworks ??
      referenceControl?.NetworkSettings?.Networks ??
      {},
    origDocker?.backendNetworks ?? settings.backendNetworks ?? {},
  ];
  const endpoints: Record<string, ReturnType<typeof networkEndpoint>> = {};
  for (const source of networkSources) {
    for (const [netName, endpoint] of Object.entries(source)) {
      if (netName === 'host' || netName === 'none' || endpoints[netName]) {
        continue;
      }
      endpoints[netName] = {
        IPAMConfig: undefined,
        Aliases: [],
        DriverOpts: endpoint.DriverOpts ?? undefined,
      };
    }
  }

  const hostMode = referenceControl?.HostConfig?.NetworkMode === 'host';
  const ensureWorkerNetworks = async (worker: DockerContainer) => {
    if (hostMode) return;
    const attached = worker.NetworkSettings?.Networks ?? {};
    for (const [netName, endpoint] of Object.entries(endpoints)) {
      if (!attached[netName]) {
        await engine.call(
          'POST',
          `/networks/${encodeURIComponent(netName)}/connect`,
          { Container: worker.Id, EndpointConfig: endpoint },
        );
      }
    }
  };

  const existing = await engine.find(name);
  if (existing) {
    if (
      !(await isDockerWorkerAlive(engine, installation.installationId, jobId))
    ) {
      await ensureWorkerNetworks(existing);
      await engine.updateRestartPolicy(existing.Id, {
        Name: 'unless-stopped',
      });
      await engine.start(existing.Id);
    }
    return;
  }

  assert(
    referenceControl,
    'OWNERSHIP_UNCERTAIN',
    'Could not locate a verified updater or backup container to derive worker mounts.',
  );
  const workerImage =
    origDocker?.updaterImageId ||
    settings.updaterImageId ||
    verifiedPrev?.Image ||
    referenceControl.Image;

  const workerSpec = buildWorkerSpec({
    installation,
    settings,
    jobId,
    referenceControl,
    workerImage,
    endpoints,
    hostMode,
  });

  let workerId: string;
  try {
    workerId = await engine.create(name, workerSpec);
  } catch (error) {
    const raced = await engine.find(name);
    if (
      raced &&
      raced.Config.Labels?.['io.rustdesk-console.update-job'] === jobId &&
      raced.Config.Labels?.['io.rustdesk-console.installation'] ===
        installation.installationId
    ) {
      if (!raced.State.Running) {
        await ensureWorkerNetworks(raced);
        await engine.updateRestartPolicy(raced.Id, {
          Name: 'unless-stopped',
        });
        await engine.start(raced.Id);
      }
      return;
    }
    throw error;
  }
  await engine.start(workerId);
}

export async function disarmDockerWorkerRestart(
  engine: DockerEngine,
  installationId: string,
  jobId: string,
): Promise<void> {
  const worker = await engine.find(workerContainerName(jobId));
  if (!worker) return;
  if (
    worker.Config.Labels?.['io.rustdesk-console.update-job'] !== jobId ||
    worker.Config.Labels?.['io.rustdesk-console.installation'] !==
      installationId
  ) {
    return;
  }
  await engine.updateRestartPolicy(worker.Id, { Name: 'no' });
}

/**
 * Best-effort cleanup of exited ephemeral helper containers, obsolete
 * `-previous-` rollback containers, and excess retained backups once jobs
 * reach a terminal state.
 */
export async function cleanupFinishedDockerWorkers(
  engine: DockerEngine,
  store: UpdateStore,
  installationId: string,
  cleanedJobs?: Set<string>,
  options?: {
    retentionCount?: number;
    defaultRetentionCount?: number;
    log?: (line: string) => void;
  },
): Promise<void> {
  const jobs = await store.jobs();
  for (const record of jobs) {
    if (!terminal(record)) continue;
    const jobId = record.view.jobId;
    if (cleanedJobs?.has(jobId)) continue;
    let complete = true;
    const worker = await engine.find(`rustdesk-console-update-${jobId}`);
    if (worker) {
      if (
        !worker.State.Running &&
        worker.Config.Labels?.['io.rustdesk-console.installation'] ===
          installationId
      ) {
        const removed = await engine
          .remove(worker.Id)
          .then(() => true)
          .catch(() => false);
        if (!removed) complete = false;
      } else {
        complete = false;
      }
    }
    const origDocker = record.originalInstallation.docker;
    if (record.view.status === 'succeeded' && origDocker) {
      const planPrefix = record.plan.view.planId.slice(0, 12);
      const targets: readonly (readonly [string, string | undefined])[] = [
        [origDocker.backendName, origDocker.backendId],
        [origDocker.webName, origDocker.webId],
        ...(origDocker.updaterName
          ? ([[origDocker.updaterName, origDocker.updaterId]] as const)
          : []),
      ];
      for (const [base, expectedOrigId] of targets) {
        const prev = await engine.find(`${base}-previous-${planPrefix}`);
        if (!prev) continue;
        if (expectedOrigId && prev.Id !== expectedOrigId) continue;
        if (!prev.State.Running) {
          const removed = await engine
            .remove(prev.Id)
            .then(() => true)
            .catch(() => false);
          if (!removed) complete = false;
        } else {
          complete = false;
        }
      }
      for (const fileName of [
        `docker-prepared-${planPrefix}.json`,
        `docker-create-intent-${planPrefix}.json`,
        `docker-created-${planPrefix}.json`,
        `docker-tags-${planPrefix}.json`,
        `docker-override-${planPrefix}.json`,
      ]) {
        const removedFile = await fs
          .rm(join(record.originalInstallation.stateDir, fileName), {
            force: true,
          })
          .then(() => true)
          .catch(() => false);
        if (!removedFile) complete = false;
      }
    }
    if (complete) cleanedJobs?.add(jobId);
  }
  await pruneRetainedBackups({
    stateDir: store.root,
    jobs,
    retentionCount:
      options?.retentionCount ??
      resolveBackupRetentionCount(
        process.env.SYSTEM_UPDATE_BACKUP_RETENTION,
        options?.defaultRetentionCount,
      ),
    log: options?.log,
  });
}
