import { Component, Installation } from '../contracts';
import { assert } from '../errors';
import { atomicWrite } from '../io';
import {
  DockerContainer,
  DockerEndpoint,
  DockerEngine,
  parseOfficialImage,
  replacementConfig,
  targetImageReference,
} from './docker-engine';
import {
  type CreateIntentEntry,
  type ManagedRole,
  type PreparedImageEntry,
  readOptionalJson,
} from './docker-state';
import {
  INSTALLATION_LABEL,
  MANAGED_ROLE_LABEL,
  TRACKS_LATEST_LABEL,
  UPDATE_PLAN_LABEL,
} from './docker-topology';

export interface ContainerOpsContext {
  engine: DockerEngine;
  installationId: string;
  settings: NonNullable<Installation['docker']>;
  planStatePath: (prefix: string, planId: string) => string;
  roleContainerName: (role: ManagedRole) => string;
  roleConfiguredImage: (role: ManagedRole) => string;
  roleRecordedIds: (
    role: ManagedRole,
    source?: NonNullable<Installation['docker']>,
  ) => {
    id?: string;
    imageId?: string;
    networks?: Record<string, DockerEndpoint>;
  };
  tracksLatestTag: (role: ManagedRole) => boolean;
  backupContainerName: (role: ManagedRole, planId: string) => string;
  assertRecordedIdentity: (
    role: ManagedRole,
    container: DockerContainer,
    code: 'INSTALLATION_DRIFT' | 'CONFIGURATION_DRIFT',
  ) => void;
}

export async function claimUncertainCreatedContainer(
  ctx: ContainerOpsContext,
  params: {
    role: ManagedRole;
    planId: string;
    liveName: string;
    origDocker?: NonNullable<Installation['docker']>;
    createdIds: Partial<Record<ManagedRole, string>>;
    candidate?: DockerContainer | null;
  },
): Promise<string | undefined> {
  const { role, planId, liveName, origDocker, createdIds, candidate } = params;
  const intents = await readOptionalJson<
    Partial<Record<ManagedRole, CreateIntentEntry>>
  >(ctx.planStatePath('docker-create-intent', planId), {});
  const intent = intents[role];
  if (
    !intent ||
    intent.installationId !== ctx.installationId ||
    intent.planId !== planId ||
    intent.role !== role ||
    intent.liveName !== liveName
  ) {
    return undefined;
  }
  const recordedOrigId = ctx.roleRecordedIds(
    role,
    origDocker ?? ctx.settings,
  ).id;
  if (recordedOrigId && intent.originalId !== recordedOrigId) {
    return undefined;
  }
  const previous = await ctx.engine.find(intent.prevName);
  if (!previous || previous.Id !== intent.originalId) {
    return undefined;
  }
  const live = candidate ?? (await ctx.engine.find(liveName));
  if (!live || live.Id === previous.Id) {
    return undefined;
  }
  const labels = live.Config.Labels ?? {};
  if (
    labels[INSTALLATION_LABEL] !== intent.installationId ||
    labels[UPDATE_PLAN_LABEL] !== intent.planId ||
    labels[MANAGED_ROLE_LABEL] !== role ||
    live.Image !== intent.expectedImageId
  ) {
    return undefined;
  }
  createdIds[role] = live.Id;
  await atomicWrite(ctx.planStatePath('docker-created', planId), createdIds);
  return live.Id;
}

export async function replaceManagedContainer(
  ctx: ContainerOpsContext,
  params: {
    role: ManagedRole;
    planId: string;
    imageComponent: Component;
    version: string;
    preparedImage: PreparedImageEntry;
    createdIds: Partial<Record<ManagedRole, string>>;
    stopBeforeRename?: boolean;
  },
): Promise<string> {
  const {
    role,
    planId,
    imageComponent,
    version,
    preparedImage,
    createdIds,
    stopBeforeRename = false,
  } = params;
  const liveName = ctx.roleContainerName(role);
  const prevName = ctx.backupContainerName(role, planId);
  const source = parseOfficialImage(
    ctx.roleConfiguredImage(role),
    imageComponent,
  );
  assert(
    source,
    'UNTRUSTED_SOURCE',
    `Cannot switch an untrusted ${role} container image.`,
  );
  const verifiedImageId = preparedImage.imageId;
  const nextImage = await ctx.engine.image(verifiedImageId);
  let nextImageRef = preparedImage.imageRef;
  if (!nextImageRef) {
    nextImageRef = targetImageReference(source, version);
    await ctx.engine.tagImage(verifiedImageId, source.repository, version);
  }

  let current = await ctx.engine.inspect(liveName);
  ctx.assertRecordedIdentity(role, current, 'CONFIGURATION_DRIFT');
  const apiVersion = await ctx.engine.apiVersion();
  const oldImage = await ctx.engine.image(current.Image);

  const stalePrev = await ctx.engine.find(prevName);
  if (stalePrev) {
    assert(
      stalePrev.Id === current.Id,
      'OWNERSHIP_UNCERTAIN',
      `The backup ${role} container name is already occupied by an unrelated container.`,
    );
  }
  // Persist creation intent (including original RestartPolicy and networks)
  // BEFORE mutating/renaming so response loss or a crash remains recoverable.
  const createIntents = await readOptionalJson<
    Partial<Record<ManagedRole, CreateIntentEntry>>
  >(ctx.planStatePath('docker-create-intent', planId), {});
  const originalRestartPolicy = current.HostConfig?.RestartPolicy
    ? structuredClone(current.HostConfig.RestartPolicy)
    : undefined;
  createIntents[role] = {
    installationId: ctx.installationId,
    planId,
    role,
    liveName,
    prevName,
    originalId: current.Id,
    expectedImageId: verifiedImageId,
    ...(originalRestartPolicy ? { originalRestartPolicy } : {}),
    originalNetworks: structuredClone(current.NetworkSettings?.Networks ?? {}),
  };
  await atomicWrite(
    ctx.planStatePath('docker-create-intent', planId),
    createIntents,
  );
  if (stopBeforeRename) {
    await ctx.engine.stop(current.Id);
    // Re-inspect after stop so endpoint-only static MACs (which remain set
    // on stopped containers while ephemeral MACs are cleared) are preserved
    // in both replacementConfig() and rollback originalNetworks.
    current = await ctx.engine.inspect(current.Id);
    createIntents[role].originalNetworks = structuredClone(
      current.NetworkSettings?.Networks ?? {},
    );
    await atomicWrite(
      ctx.planStatePath('docker-create-intent', planId),
      createIntents,
    );
  }
  const createSpec = replacementConfig(
    current,
    oldImage.Config ?? {},
    nextImage.Config ?? {},
    nextImageRef,
    {
      nextImageId: verifiedImageId,
      apiVersion,
      extraLabels: {
        [INSTALLATION_LABEL]: ctx.installationId,
        [UPDATE_PLAN_LABEL]: planId,
        [MANAGED_ROLE_LABEL]: role,
        ...(!ctx.settings.overrideFile && ctx.tracksLatestTag(role)
          ? { [TRACKS_LATEST_LABEL]: source.repository }
          : {}),
      },
    },
  );
  // Disable automatic restart on the retained `-previous-` container so a
  // daemon or host reboot cannot revive `restart: always` containers alongside
  // the new deployment; rollback restores `originalRestartPolicy`.
  if (originalRestartPolicy?.Name && originalRestartPolicy.Name !== 'no') {
    await ctx.engine.updateRestartPolicy(current.Id, { Name: 'no' });
  }
  // Rename BEFORE detaching networks so `restoreDeployment` always finds `prevName`.
  await ctx.engine.rename(current.Id, prevName);
  await ctx.engine.detachNetworks(current);
  let createdId: string;
  try {
    createdId = await ctx.engine.create(liveName, createSpec);
  } catch (createError) {
    await claimUncertainCreatedContainer(ctx, {
      role,
      planId,
      liveName,
      createdIds,
    }).catch(() => undefined);
    throw createError;
  }
  createdIds[role] = createdId;
  await atomicWrite(ctx.planStatePath('docker-created', planId), createdIds);
  const created = await ctx.engine.inspect(createdId);
  assert(
    created.Image === verifiedImageId,
    'IMAGE_IDENTITY_MISMATCH',
    `The created ${role} container did not match the verified target image.`,
  );
  return createdId;
}

export async function restoreManagedContainer(
  ctx: ContainerOpsContext,
  params: {
    role: ManagedRole;
    liveName: string;
    planId: string;
    origDocker: NonNullable<Installation['docker']> | undefined;
    createdIds: Partial<Record<ManagedRole, string>>;
    startAfterRestore?: boolean;
  },
): Promise<boolean> {
  const {
    role,
    liveName,
    planId,
    origDocker,
    createdIds,
    startAfterRestore = false,
  } = params;
  const prevName = `${liveName}-previous-${planId.slice(0, 12)}`;
  const recorded = origDocker ? ctx.roleRecordedIds(role, origDocker) : {};
  const intents = await readOptionalJson<
    Partial<Record<ManagedRole, CreateIntentEntry>>
  >(ctx.planStatePath('docker-create-intent', planId), {});
  const intent = intents[role];
  const restoreRestartPolicyIfNeeded = async (
    containerId: string,
  ): Promise<void> => {
    if (
      intent?.originalRestartPolicy?.Name &&
      intent.originalRestartPolicy.Name !== 'no'
    ) {
      await ctx.engine.updateRestartPolicy(
        containerId,
        intent.originalRestartPolicy,
      );
    }
  };
  const previous = await ctx.engine.find(prevName);
  if (previous) {
    if (recorded.id) {
      assert(
        previous.Id === recorded.id,
        'OWNERSHIP_UNCERTAIN',
        `The backup ${role} container does not match the original container identity.`,
      );
    }
    const current = await ctx.engine.find(liveName);
    if (current) {
      let verifiedCreatedId = createdIds[role];
      if (verifiedCreatedId !== current.Id) {
        verifiedCreatedId = await claimUncertainCreatedContainer(ctx, {
          role,
          planId,
          liveName,
          origDocker,
          createdIds,
          candidate: current,
        });
      }
      assert(
        verifiedCreatedId === current.Id,
        'OWNERSHIP_UNCERTAIN',
        `The live ${role} container was not created by this update job and will not be removed.`,
      );
      await ctx.engine.stop(current.Id).catch(() => undefined);
      await ctx.engine.remove(current.Id);
    }
    await ctx.engine.rename(previous.Id, liveName);
    await restoreRestartPolicyIfNeeded(previous.Id);
    await ctx.engine.restoreNetworks(
      previous,
      recorded.networks ??
        intent?.originalNetworks ??
        previous.NetworkSettings?.Networks,
    );
    if (startAfterRestore) await ctx.engine.start(previous.Id);
    return true;
  }

  const current = await ctx.engine.find(liveName);
  assert(
    current,
    'DOCKER_NOT_FOUND',
    `The original ${role} container is missing and cannot be restored automatically.`,
  );
  if (recorded.id) {
    assert(
      current.Id === recorded.id,
      'OWNERSHIP_UNCERTAIN',
      `The live ${role} container does not match the original container identity.`,
    );
  }
  if (recorded.imageId) {
    assert(
      current.Image === recorded.imageId,
      'IMAGE_IDENTITY_MISMATCH',
      `Cannot restore previous data against a ${role} container running a different image.`,
    );
  }
  await restoreRestartPolicyIfNeeded(current.Id);
  await ctx.engine.restoreNetworks(
    current,
    recorded.networks ??
      intent?.originalNetworks ??
      current.NetworkSettings?.Networks,
  );
  if (startAfterRestore && !current.State.Running) {
    await ctx.engine.start(current.Id);
  }
  return false;
}
