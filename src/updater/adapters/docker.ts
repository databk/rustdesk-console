import { join } from 'node:path';
import {
  Blocker,
  Component,
  DeploymentAdapter,
  Installation,
  InstalledComponent,
  JobRecord,
  PersistedPlan,
} from '../contracts';
import { assert, safeError } from '../errors';
import { atomicWrite, digest } from '../io';
import { UpdateStore } from '../store';
import {
  canonical,
  HealthReader,
  readHealth,
  verifyHealth,
  verifyHelper,
} from './common';
import {
  containerFingerprint,
  DockerContainer,
  DockerEndpoint,
  DockerEngine,
  parseOfficialImage,
  type PlatformDigestResolver,
  targetImageReference,
  usesLatestTag,
} from './docker-engine';
import {
  claimUncertainCreatedContainer,
  type ContainerOpsContext,
  replaceManagedContainer,
  restoreManagedContainer,
} from './docker-container-ops';
import {
  type DiscoveredDockerContext,
  discoverDockerInstallation,
} from './docker-discovery';
import {
  type OverrideBackup,
  restoreManagedOverride,
  syncManagedOverride,
} from './docker-override';
import {
  buildCommittedInstallation,
  findDockerSocketMount,
  type ManagedRole,
  parseEnvList,
  type PreparedImageEntry,
  readOptionalJson,
  resolveVerifiedDigestRef,
  restoreTagMutations,
  syncLatestTags,
  type TagMutation,
} from './docker-state';
import {
  validateBusinessStorageAndFences,
  validateCrossContainerReferences,
} from './docker-mounts';
import {
  collectLatestTagTargets,
  detectSelfContainerId,
  isContainerRunning,
  resolvePeerHttpOrigin,
  validateDeploymentDefinitionSync,
  validateManagedContainerContracts,
} from './docker-topology';
import {
  cleanupFinishedDockerWorkers,
  disarmDockerWorkerRestart,
  isDockerWorkerAlive,
  startDockerWorker,
} from './docker-worker';

export {
  cleanupFinishedDockerWorkers,
  disarmDockerWorkerRestart,
  discoverDockerInstallation,
  findDockerSocketMount,
  resolvePeerHttpOrigin,
};
export type { DiscoveredDockerContext };

export class DockerDeployment implements DeploymentAdapter {
  private readonly engine: DockerEngine;
  private readonly settings: NonNullable<Installation['docker']>;

  constructor(
    private readonly installation: Installation,
    private readonly discoveryBlockers: Blocker[] = [],
    engine?: DockerEngine,
    private readonly health: HealthReader = readHealth,
    private readonly digestResolver?: PlatformDigestResolver,
    private readonly helperVerifier: (
      installation: Installation,
      expected?: InstalledComponent,
    ) => Promise<void> = verifyHelper,
  ) {
    assert(
      installation.docker,
      'DOCKER_LAYOUT_UNSUPPORTED',
      'The Docker installation metadata is missing.',
    );
    this.settings = installation.docker;
    this.engine =
      engine ??
      new DockerEngine(process.env.DOCKER_SOCKET || this.settings.socketPath);
  }

  private assertMutationAllowed(): void {
    if (this.discoveryBlockers.length > 0) {
      assert(
        false,
        this.discoveryBlockers[0].code,
        this.discoveryBlockers[0].message,
      );
    }
    assert(
      this.settings.updaterName && this.settings.updaterId,
      'DOCKER_LAYOUT_UNSUPPORTED',
      'Automatic Docker updates require a verified dedicated updater container.',
    );
  }

  private managedRoles(): ManagedRole[] {
    return ['backend', 'web', 'updater'];
  }

  private roleContainerName(role: ManagedRole): string {
    return role === 'backend'
      ? this.settings.backendName
      : role === 'web'
        ? this.settings.webName
        : this.settings.updaterName!;
  }

  private roleConfiguredImage(role: ManagedRole): string {
    return role === 'backend'
      ? this.settings.backendImage
      : role === 'web'
        ? this.settings.webImage
        : (this.settings.updaterImage ?? this.settings.backendImage);
  }

  private roleRecordedIds(
    role: ManagedRole,
    source: NonNullable<Installation['docker']> = this.settings,
  ): {
    id?: string;
    imageId?: string;
    networks?: Record<string, DockerEndpoint>;
  } {
    if (role === 'backend') {
      return {
        id: source.backendId,
        imageId: source.backendImageId,
        networks: source.backendNetworks,
      };
    }
    if (role === 'web') {
      return {
        id: source.webId,
        imageId: source.webImageId,
        networks: source.webNetworks,
      };
    }
    return {
      id: source.updaterId,
      imageId: source.updaterImageId,
      networks: source.updaterNetworks,
    };
  }

  private tracksLatestTag(role: ManagedRole): boolean {
    if (role === 'backend') {
      return (
        this.settings.backendUsesLatest ??
        usesLatestTag(this.settings.backendImage)
      );
    }
    if (role === 'web') {
      return (
        this.settings.webUsesLatest ?? usesLatestTag(this.settings.webImage)
      );
    }
    return (
      this.settings.updaterUsesLatest ??
      usesLatestTag(this.settings.updaterImage ?? '')
    );
  }

  private planStatePath(prefix: string, planId: string): string {
    return join(
      this.installation.stateDir,
      `${prefix}-${planId.slice(0, 12)}.json`,
    );
  }

  private backupContainerName(role: ManagedRole, planId: string): string {
    return `${this.roleContainerName(role)}-previous-${planId.slice(0, 12)}`;
  }

  private assertRecordedIdentity(
    role: ManagedRole,
    container: DockerContainer,
    code: 'INSTALLATION_DRIFT' | 'CONFIGURATION_DRIFT',
  ): void {
    const { id, imageId } = this.roleRecordedIds(role);
    if (id) {
      assert(
        container.Id === id,
        code,
        `The ${role} container changed after discovery. Preview the update again.`,
      );
    }
    if (imageId) {
      assert(
        container.Image === imageId,
        code,
        `The ${role} container image changed after discovery. Preview the update again.`,
      );
    }
  }

  private containerOpsContext(): ContainerOpsContext {
    return {
      engine: this.engine,
      installationId: this.installation.installationId,
      settings: this.settings,
      planStatePath: (prefix, planId) => this.planStatePath(prefix, planId),
      roleContainerName: (role) => this.roleContainerName(role),
      roleConfiguredImage: (role) => this.roleConfiguredImage(role),
      roleRecordedIds: (role, source) => this.roleRecordedIds(role, source),
      tracksLatestTag: (role) => this.tracksLatestTag(role),
      backupContainerName: (role, planId) =>
        this.backupContainerName(role, planId),
      assertRecordedIdentity: (role, container, code) =>
        this.assertRecordedIdentity(role, container, code),
    };
  }

  private replaceManagedContainer(
    params: Parameters<typeof replaceManagedContainer>[1],
  ): Promise<string> {
    return replaceManagedContainer(this.containerOpsContext(), params);
  }

  private restoreManagedContainer(
    params: Parameters<typeof restoreManagedContainer>[1],
  ): Promise<boolean> {
    return restoreManagedContainer(this.containerOpsContext(), params);
  }

  async fingerprint(): Promise<string> {
    if (this.discoveryBlockers.length > 0) {
      return digest(
        canonical({
          installationId: this.installation.installationId,
          blockers: this.discoveryBlockers,
        }),
      );
    }
    this.assertMutationAllowed();
    const payload: Record<string, unknown> = {
      installationId: this.installation.installationId,
    };
    for (const role of this.managedRoles()) {
      const container = await this.engine.inspect(this.roleContainerName(role));
      this.assertRecordedIdentity(role, container, 'INSTALLATION_DRIFT');
      payload[role] = containerFingerprint(container);
    }
    return digest(canonical(payload));
  }

  async preflight(): Promise<Blocker[]> {
    if (this.discoveryBlockers.length > 0) {
      return [...this.discoveryBlockers];
    }
    try {
      this.assertMutationAllowed();
      const apiVersion = await this.engine.apiVersion();
      const inspected: Partial<Record<ManagedRole, DockerContainer>> = {};
      for (const role of this.managedRoles()) {
        inspected[role] = await this.engine.inspect(
          this.roleContainerName(role),
        );
      }
      const blockers: Blocker[] = [];
      validateManagedContainerContracts({
        updater: inspected.updater ?? null,
        backend: inspected.backend ?? null,
        web: inspected.web ?? null,
        apiVersion,
        blockers,
        checkUpdaterRunning: true,
      });
      if (inspected.updater) {
        const updaterEnv = parseEnvList(inspected.updater.Config.Env);
        const rawUpdaterSocket = updaterEnv.SYSTEM_UPDATE_SOCKET;
        validateBusinessStorageAndFences({
          control: inspected.updater,
          backend: inspected.backend ?? null,
          web: inspected.web ?? null,
          paths: {
            socketPath: this.settings.socketPath,
            dataDir: this.installation.dataDir,
            stateDir: this.installation.stateDir,
            ipcDir: this.installation.ipcDir,
            socketFile:
              rawUpdaterSocket && !rawUpdaterSocket.startsWith('\\\\.\\pipe\\')
                ? rawUpdaterSocket
                : join(this.installation.ipcDir, 'control.sock'),
            maintenanceFile: this.installation.maintenanceFile,
          },
          discoveryBlockers: blockers,
        });
        await validateDeploymentDefinitionSync({
          engine: this.engine,
          installation: this.installation,
          control: inspected.updater,
          backend: inspected.backend ?? null,
          web: inspected.web ?? null,
          discoveryBlockers: blockers,
        });
        await validateCrossContainerReferences({
          engine: this.engine,
          control: inspected.updater,
          backend: inspected.backend ?? null,
          web: inspected.web ?? null,
          discoveryBlockers: blockers,
        });
      }
      return blockers;
    } catch (error: unknown) {
      return [safeError(error).blocker()];
    }
  }

  async prepare(plan: PersistedPlan): Promise<void> {
    this.assertMutationAllowed();
    const prepared: Partial<Record<Component, PreparedImageEntry>> = {};
    for (const change of plan.view.components.filter(
      (item) => item.action === 'update',
    )) {
      const source = parseOfficialImage(
        this.roleConfiguredImage(change.component),
        change.component,
      );
      assert(
        source,
        'UNTRUSTED_SOURCE',
        'Only official Docker Hub, GHCR, and Alibaba Cloud ACR images are supported.',
      );
      const target = plan.targets[change.component];
      const pulled = await this.engine.pullAndVerify({
        source,
        component: change.component,
        version: target.version,
        manifestSha256: target.artifact.sha256,
        acrSha256: target.artifact.acrSha256,
        arch: this.installation.platform.arch,
        digestResolver: this.digestResolver,
      });
      prepared[change.component] = {
        imageId: pulled.Id,
        imageRef: resolveVerifiedDigestRef(pulled, source, target),
      };
    }
    if (Object.keys(prepared).length > 0) {
      await atomicWrite(
        this.planStatePath('docker-prepared', plan.view.planId),
        prepared,
      );
    }
    // Re-verify live container identities right after potentially long image pulls,
    // before the worker writes the maintenance fence or stops any container.
    for (const role of this.managedRoles()) {
      const live = await this.engine.inspect(this.roleContainerName(role));
      this.assertRecordedIdentity(role, live, 'CONFIGURATION_DRIFT');
    }
  }

  async stopApplications(): Promise<void> {
    this.assertMutationAllowed();
    const activeJob = await new UpdateStore(this.installation.stateDir)
      .current()
      .catch(() => null);
    const createdIds = activeJob
      ? await readOptionalJson<Partial<Record<ManagedRole, string>>>(
          this.planStatePath('docker-created', activeJob.plan.view.planId),
          {},
        )
      : {};
    const inspected: DockerContainer[] = [];
    for (const role of ['web', 'backend', 'updater'] as const) {
      const existing = await this.engine.find(this.roleContainerName(role));
      if (!existing) continue;
      assert(
        existing.HostConfig?.AutoRemove !== true,
        'DEPLOYMENT_AUTOREMOVE_UNSUPPORTED',
        `The ${role} container has AutoRemove (--rm) enabled and will not be stopped automatically.`,
      );
      const allowedIds = new Set<string>(
        [this.roleRecordedIds(role).id, createdIds[role]].filter(
          (id): id is string => Boolean(id),
        ),
      );
      if (activeJob && !allowedIds.has(existing.Id)) {
        const claimed = await claimUncertainCreatedContainer(
          this.containerOpsContext(),
          {
            role,
            planId: activeJob.plan.view.planId,
            liveName: this.roleContainerName(role),
            origDocker: activeJob.originalInstallation.docker,
            createdIds,
            candidate: existing,
          },
        );
        if (claimed) allowedIds.add(claimed);
      }
      if (allowedIds.size > 0) {
        assert(
          allowedIds.has(existing.Id),
          'CONFIGURATION_DRIFT',
          role === 'updater'
            ? 'The updater container changed before shutdown and applications will not be stopped.'
            : `The ${role} container changed before shutdown and will not be stopped.`,
        );
      }
      if (role !== 'updater') inspected.push(existing);
    }

    for (const existing of inspected) {
      await this.engine.stop(existing.Id);
    }
  }

  private async resolvePreparedImage(
    component: Component,
    version: string,
    prepared: Partial<Record<Component, PreparedImageEntry>>,
  ): Promise<PreparedImageEntry> {
    const entry = prepared[component];
    if (entry) return entry;
    const source = parseOfficialImage(
      this.roleConfiguredImage(component),
      component,
    );
    assert(
      source,
      'UNTRUSTED_SOURCE',
      'Cannot switch an untrusted container image.',
    );
    const inspected = await this.engine.image(
      targetImageReference(source, version),
    );
    return { imageId: inspected.Id };
  }

  async switchApplications(plan: PersistedPlan): Promise<void> {
    this.assertMutationAllowed();
    const prepared = await readOptionalJson<
      Partial<Record<Component, PreparedImageEntry>>
    >(this.planStatePath('docker-prepared', plan.view.planId), {});
    const createdIds = await readOptionalJson<
      Partial<Record<ManagedRole, string>>
    >(this.planStatePath('docker-created', plan.view.planId), {});
    for (const change of plan.view.components.filter(
      (item) => item.action === 'update',
    )) {
      const target = plan.targets[change.component];
      const preparedImage = await this.resolvePreparedImage(
        change.component,
        target.version,
        prepared,
      );
      await this.replaceManagedContainer({
        role: change.component,
        planId: plan.view.planId,
        imageComponent: change.component,
        version: target.version,
        preparedImage,
        createdIds,
      });
    }
  }

  async startApplications(): Promise<void> {
    this.assertMutationAllowed();
    await this.engine.start(this.settings.backendName);
    await this.engine.start(this.settings.webName);
  }

  async verify(plan: PersistedPlan, restored = false): Promise<void> {
    const targets = restored ? this.installation.current : plan.targets;
    let backend = await this.engine.inspect(this.settings.backendName);
    let web = await this.engine.inspect(this.settings.webName);
    for (let attempt = 0; attempt < 10; attempt++) {
      if (isContainerRunning(backend) && isContainerRunning(web)) break;
      await new Promise((r) => setTimeout(r, 1_000));
      backend = await this.engine.inspect(this.settings.backendName);
      web = await this.engine.inspect(this.settings.webName);
    }
    assert(
      isContainerRunning(backend) && isContainerRunning(web),
      'DEPLOYMENT_CONTAINER_STOPPED',
      'Updated containers failed to stay running.',
    );

    if (!restored) {
      const prepared = await readOptionalJson<
        Partial<Record<Component, PreparedImageEntry>>
      >(this.planStatePath('docker-prepared', plan.view.planId), {});
      for (const change of plan.view.components.filter(
        (c) => c.action === 'update',
      )) {
        const container = change.component === 'backend' ? backend : web;
        const expected = await this.resolvePreparedImage(
          change.component,
          change.target,
          prepared,
        );
        assert(
          container.Image === expected.imageId,
          'IMAGE_IDENTITY_MISMATCH',
          'The running container does not match the verified target image.',
        );
      }
    }

    let observer = backend;
    try {
      const foundSelf = await this.engine.find(detectSelfContainerId());
      if (foundSelf && isContainerRunning(foundSelf)) observer = foundSelf;
    } catch {
      observer = backend;
    }

    const liveInstallation: Installation = {
      ...this.installation,
      backendHealthUrl: `${resolvePeerHttpOrigin(observer, backend, 3000)}/api/system-update/health`,
      webHealthUrl: `${resolvePeerHttpOrigin(observer, web, 80)}/system-update-health.json`,
    };
    let consecutiveStopped = 0;
    await verifyHealth(liveInstallation, targets, this.health, {
      checkLiveness: async (attempt) => {
        if (attempt < 2) return;
        let liveBackend: DockerContainer;
        let liveWeb: DockerContainer;
        try {
          [liveBackend, liveWeb] = await Promise.all([
            this.engine.inspect(this.settings.backendName),
            this.engine.inspect(this.settings.webName),
          ]);
        } catch {
          // Treat transient Docker inspect timeouts/errors as unknown liveness
          // so verifyHealth continues retrying instead of aborting prematurely.
          return;
        }
        if (isContainerRunning(liveBackend) && isContainerRunning(liveWeb)) {
          consecutiveStopped = 0;
          return;
        }
        consecutiveStopped += 1;
        assert(
          consecutiveStopped < 2,
          'DEPLOYMENT_CONTAINER_STOPPED',
          'Updated containers failed to stay running.',
        );
      },
    });
  }

  async updateHelper(plan: PersistedPlan): Promise<void> {
    this.assertMutationAllowed();
    const expected = plan.targets.backend;
    const backendUpdated = plan.view.components.some(
      (c) => c.component === 'backend' && c.action === 'update',
    );
    if (backendUpdated) {
      const backendSource = parseOfficialImage(
        this.roleConfiguredImage('backend'),
        'backend',
      );
      const updaterSource = parseOfficialImage(
        this.roleConfiguredImage('updater'),
        'backend',
      );
      assert(
        backendSource &&
          updaterSource &&
          backendSource.repository === updaterSource.repository,
        'DEPLOYMENT_REGISTRY_MISMATCH',
        'The updater and rustdesk-console containers must use the same official image repository.',
      );
      const prepared = await readOptionalJson<
        Partial<Record<Component, PreparedImageEntry>>
      >(this.planStatePath('docker-prepared', plan.view.planId), {});
      const createdIds = await readOptionalJson<
        Partial<Record<ManagedRole, string>>
      >(this.planStatePath('docker-created', plan.view.planId), {});
      const preparedImage = await this.resolvePreparedImage(
        'backend',
        expected.version,
        prepared,
      );
      const createdId = await this.replaceManagedContainer({
        role: 'updater',
        planId: plan.view.planId,
        imageComponent: 'backend',
        version: expected.version,
        preparedImage,
        createdIds,
        stopBeforeRename: true,
      });
      await this.engine.start(createdId);
    }
    await this.helperVerifier(this.installation, expected);
  }

  async restoreDeployment(record: JobRecord): Promise<void> {
    this.assertMutationAllowed();
    const planId = record.plan.view.planId;
    const origDocker = record.originalInstallation.docker;
    const createdIds = await readOptionalJson<
      Partial<Record<ManagedRole, string>>
    >(this.planStatePath('docker-created', planId), {});
    const tagMutations = await readOptionalJson<TagMutation[]>(
      this.planStatePath('docker-tags', planId),
      [],
    );
    const overrideBackup = await readOptionalJson<OverrideBackup | null>(
      this.planStatePath('docker-override', planId),
      null,
    );

    await restoreTagMutations(this.engine, tagMutations);

    if (overrideBackup && origDocker?.overrideFile) {
      await restoreManagedOverride(origDocker.overrideFile, overrideBackup);
    }

    for (const component of ['web', 'backend'] as const) {
      await this.restoreManagedContainer({
        role: component,
        liveName: this.roleContainerName(component),
        planId,
        origDocker,
        createdIds,
      });
    }

    // Persist original installation metadata BEFORE restarting the restored
    // updater container so it boots with the rolled-back metadata immediately.
    await atomicWrite(
      join(this.installation.stateDir, 'installation.json'),
      record.originalInstallation,
    );

    if (origDocker?.updaterName) {
      const restoredFromBackup = await this.restoreManagedContainer({
        role: 'updater',
        liveName: origDocker.updaterName,
        planId,
        origDocker,
        createdIds,
        startAfterRestore: true,
      });
      if (restoredFromBackup || Boolean(record.operations.helper)) {
        await this.helperVerifier(
          record.originalInstallation,
          record.originalInstallation.current.backend,
        );
      }
    }
  }

  async commit(plan: PersistedPlan): Promise<void> {
    this.assertMutationAllowed();
    // Keep `-previous-` rollback containers intact until `commit_decided` and
    // `status = 'succeeded'` are durably persisted; `cleanupFinishedDockerWorkers`
    // retires them safely once the job reaches terminal `succeeded`.
    const backend = await this.engine.inspect(this.settings.backendName);
    const web = await this.engine.inspect(this.settings.webName);
    const updater = await this.engine.inspect(this.settings.updaterName!);
    await syncLatestTags({
      engine: this.engine,
      mutationsPath: this.planStatePath('docker-tags', plan.view.planId),
      targets: collectLatestTagTargets({
        plan,
        backend,
        web,
        updater,
        tracksLatestTag: (role) => this.tracksLatestTag(role),
        configuredImage: (role) => this.roleConfiguredImage(role),
      }),
    });

    await syncManagedOverride({
      plan,
      settings: this.settings,
      overrideBackupPath: this.planStatePath(
        'docker-override',
        plan.view.planId,
      ),
      backend,
      web,
      updater,
    });

    const next = buildCommittedInstallation({
      installation: this.installation,
      settings: this.settings,
      plan,
      backend,
      web,
      updater,
      tracksLatestTag: (role) => this.tracksLatestTag(role),
    });
    await atomicWrite(
      join(this.installation.stateDir, 'installation.json'),
      next,
    );
  }

  async workerAlive(jobId: string): Promise<boolean> {
    return isDockerWorkerAlive(
      this.engine,
      this.installation.installationId,
      jobId,
    );
  }

  async startWorker(jobId: string): Promise<void> {
    this.assertMutationAllowed();
    await startDockerWorker({
      engine: this.engine,
      installation: this.installation,
      settings: this.settings,
      jobId,
    });
  }
}
