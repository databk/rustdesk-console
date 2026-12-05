import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  NotImplementedException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RbacAuditService } from '../rbac/services/rbac-audit.service';
import {
  createObserver,
  unavailable,
} from '../../../network/tcp-observation.js';
import type {
  TcpObservation,
  TcpTuple,
} from '../../../network/tcp-observation.js';
import { ServerEventsService } from './server-events.service';
import type { ServerManagementRuntimeConfig } from './server-management-settings.service';
import { ServerManagementSettingsService } from './server-management-settings.service';
import {
  RustdeskService,
  ServiceAction,
  type ServerBansDto,
  type ServerConfigDto,
} from './server-management.dto';

interface RelaySummary {
  id: string;
  address?: string | null;
  version?: string;
  uptime_seconds?: number;
  sessions_count?: number;
  last_heartbeat_age_seconds?: number;
}

/** One hbbs peer-registry entry as reported by GET /v1/peers. */
export interface HbbsPeerSnapshotEntry {
  id: string;
  /** Base64-encoded client UUID bytes; retained for matching only. */
  uuid?: string;
  address?: string;
  ip: string;
  online: boolean;
  banned: boolean;
  last_registration_age_seconds: number | null;
}

/**
 * Best-effort snapshot of the hbbs peer registry. The device inventory stays
 * heartbeat-backed; this snapshot is only used to enrich it with the address
 * the client registered from and to explain presence mismatches.
 */
export interface HbbsPeerSnapshot {
  available: boolean;
  reason?: 'not_configured' | 'upstream_error';
  checked_at: string;
  /** Lowercased hostname of the managed hbbs instance that supplied this snapshot. */
  sourceHost?: string;
  peers: HbbsPeerSnapshotEntry[];
}

type ResolvedNode = { kind: 'primary' } | { kind: 'relay'; relayId: string };
type ServiceTarget = { kind: 'direct' } | { kind: 'relay'; relayId: string };

export type DeviceBanSyncResult = {
  enforced: boolean;
  reason?: 'not_configured' | 'forbidden' | 'upstream_error';
  detail?: string;
};

const REQUEST_TIMEOUT_GET_MS = 15_000;
const REQUEST_TIMEOUT_MUTATION_MS = 30_000;
const RESPONSE_LIMIT = 8 * 1024 * 1024;
const LOG_LIMIT_MAX = 2000;
// Relays normally use their own id as the API node id. When that id collides
// with the primary node id, the relay is exposed under this prefix so it can
// still be addressed separately without shadowing the primary node.
const RELAY_NODE_PREFIX = 'relay:';
// hbbs refreshes its snapshot every two seconds. A short cache keeps a busy
// device list from re-reading the same registry for every request while still
// reflecting registration changes promptly.
const PEER_SNAPSHOT_CACHE_MS = 5_000;
// Device listings must stay responsive when hbbs is down; the full management
// timeout is only appropriate for explicit server-management operations.
const PEER_SNAPSHOT_TIMEOUT_MS = 3_000;

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function objectField(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function parseHbbsPeer(value: unknown): HbbsPeerSnapshotEntry | null {
  const peer = objectField(value);
  const id = optionalString(peer['id']);
  if (!id) return null;
  const age = Number(peer['last_registration_age_seconds']);
  return {
    id,
    uuid: optionalString(peer['uuid']),
    address: optionalString(peer['address']),
    ip: optionalString(peer['ip']) ?? '',
    online: peer['online'] === true,
    banned: peer['banned'] === true,
    last_registration_age_seconds: Number.isFinite(age) ? age : null,
  };
}

// Management API v2 client. Console talks to a single hbbs upstream: local
// services are addressed directly and relay services through the hbbs relay
// proxy endpoints, so one credential controls the whole deployment while the
// existing frontend REST contract stays intact.
@Injectable()
export class ServerManagementService {
  private readonly logger = new Logger(ServerManagementService.name);
  private readonly observer = createObserver();
  // Serializes every full ban-list replacement (manual saves and device
  // status syncs) so concurrent read-modify-write cycles cannot drop each
  // other's device ids.
  private bansQueue: Promise<unknown> = Promise.resolve();
  private peerSnapshotCache?: { at: number; snapshot: HbbsPeerSnapshot };
  private peerSnapshotInFlight?: Promise<HbbsPeerSnapshot>;

  constructor(
    private readonly settings: ServerManagementSettingsService,
    private readonly audit: RbacAuditService,
    private readonly events: ServerEventsService,
  ) {}

  // The runtime configuration lives in the database and can change at any
  // time; it is resolved per request so settings updates apply immediately.
  private async runtime(): Promise<ServerManagementRuntimeConfig> {
    return this.settings.getActiveConfig();
  }

  /**
   * Reads the hbbs peer registry without ever throwing. Callers merge the
   * snapshot into the heartbeat-backed inventory, so an unreachable server
   * must degrade to "not compared" instead of breaking device listings.
   */
  async getPeerSnapshot(): Promise<HbbsPeerSnapshot> {
    const now = Date.now();
    if (
      this.peerSnapshotCache &&
      now - this.peerSnapshotCache.at < PEER_SNAPSHOT_CACHE_MS
    )
      return this.peerSnapshotCache.snapshot;
    if (this.peerSnapshotInFlight) return this.peerSnapshotInFlight;
    const load = this.loadPeerSnapshot()
      .then((snapshot) => {
        this.peerSnapshotCache = { at: Date.now(), snapshot };
        return snapshot;
      })
      .finally(() => {
        this.peerSnapshotInFlight = undefined;
      });
    this.peerSnapshotInFlight = load;
    return load;
  }

  private async loadPeerSnapshot(): Promise<HbbsPeerSnapshot> {
    const checked_at = new Date().toISOString();
    try {
      const config = await this.runtime();
      if (!config.url)
        return {
          available: false,
          reason: 'not_configured',
          checked_at,
          peers: [],
        };
      const result = await this.fetchJson(
        config,
        '/v1/peers',
        'GET',
        undefined,
        PEER_SNAPSHOT_TIMEOUT_MS,
      );
      // A missing or non-array `data` field is a malformed registry, not an
      // empty one; treating it as empty would flag every Console device as
      // missing from hbbs. The catch path reports it as upstream_error.
      const data = result['data'];
      if (!Array.isArray(data))
        throw new Error('hbbs peer registry response is missing a data array');
      let sourceHost: string | undefined;
      try {
        sourceHost = new URL(config.url).hostname.toLowerCase();
      } catch {
        sourceHost = undefined;
      }
      return {
        available: true,
        checked_at,
        ...(sourceHost ? { sourceHost } : {}),
        peers: data
          .map(parseHbbsPeer)
          .filter((peer): peer is HbbsPeerSnapshotEntry => peer !== null),
      };
    } catch (error) {
      this.logger.warn(
        `Unable to read the hbbs peer snapshot: ${String(error)}`,
      );
      return {
        available: false,
        reason: 'upstream_error',
        checked_at,
        peers: [],
      };
    }
  }

  async list() {
    const config = await this.runtime();
    if (!config.url) return { data: [] };
    let status: Record<string, unknown> | null = null;
    try {
      status = await this.fetchJson(config, '/v1/status');
    } catch {
      status = null;
    }
    if (!status)
      return {
        data: [
          {
            id: config.nodeId,
            name: config.nodeName,
            reachable: false,
            services: [],
          },
        ],
      };
    const data: Array<Record<string, unknown>> = [
      {
        id: config.nodeId,
        name: config.nodeName,
        reachable: true,
        api_version: 1,
        node_id: config.nodeId,
        services: [this.serviceEntry('hbbs', status)],
      },
    ];
    let relays: RelaySummary[] = [];
    try {
      relays = await this.relaySummaries(config);
    } catch {
      relays = [];
    }
    for (const relay of relays) {
      // A relay may register under the primary node id (for example when
      // RD_RELAY_ID matches the Console node id). It cannot use that id as a
      // separate node without shadowing the primary, so expose it under the
      // reserved relay: node id. That also keeps its sessions out of the
      // primary aggregate when the UI queries every relay instance.
      const nodeId =
        relay.id === config.nodeId
          ? `${RELAY_NODE_PREFIX}${relay.id}`
          : relay.id;
      data.push({
        id: nodeId,
        name: relay.id,
        relay: true,
        reachable: true,
        api_version: 1,
        node_id: nodeId,
        services: [this.serviceEntry('hbbr', this.relayRuntime(relay))],
      });
    }
    return { data };
  }

  async networkSettings(nodeId?: string): Promise<TcpObservation> {
    const config = await this.runtime();
    if (!nodeId || nodeId === config.nodeId) return this.observer.system();
    const node = await this.requireNode(config, nodeId);
    // The integrated deployment shares one host network configuration; relay
    // namespaces are not observable through the v2 management API.
    return node.kind === 'relay'
      ? unavailable('system', 'namespace_unobservable')
      : this.observer.system();
  }

  async relayConnection(tuple: TcpTuple): Promise<TcpObservation> {
    // The local reverse socket must belong to hbbr, not a proxy or our sender.
    const local = await this.observer.connection(tuple, 'hbbr');
    if (local.status === 'identified') return local;
    // The v2 management API has no TCP observation endpoint, so only the
    // co-located case is observable.
    return unavailable('connection', local.reason ?? 'namespace_unobservable');
  }

  async sessions(nodeId: string) {
    const config = await this.runtime();
    const node = await this.requireNode(config, nodeId);
    if (node.kind === 'relay') {
      if (this.events.isFresh())
        return {
          data: this.events
            .getSessions()
            .filter((session) => session.relayId === node.relayId)
            .map((session) => session.info),
        };
      return this.fetchJson(
        config,
        `/v1/relays/${encodeURIComponent(node.relayId)}/sessions`,
      );
    }
    if (this.events.isFresh())
      return {
        data: this.events
          .getSessions()
          .map((session) => ({ ...session.info, relay_id: session.relayId })),
      };
    const relays = await this.relaySummaries(config);
    // Query every relay in parallel and tolerate individual failures so one
    // unresponsive relay cannot blank the whole session list.
    const batches = await Promise.all(
      relays.map(async (relay) => {
        try {
          const result = await this.fetchJson(
            config,
            `/v1/relays/${encodeURIComponent(relay.id)}/sessions`,
          );
          return asArray(result['data'])
            .filter(
              (info): info is Record<string, unknown> =>
                !!info && typeof info === 'object',
            )
            .map((info) => ({ ...info, relay_id: relay.id }));
        } catch (error) {
          this.logger.warn(
            `Unable to list sessions for relay ${relay.id}: ${String(error)}`,
          );
          return [];
        }
      }),
    );
    return { data: batches.flat() };
  }

  async disconnect(actor: string, nodeId: string, uuid: string) {
    const config = await this.runtime();
    const node = await this.requireNode(config, nodeId);
    return this.audited(
      actor,
      nodeId,
      'server.session.disconnect',
      { uuid },
      async () => {
        const relayId =
          node.kind === 'relay'
            ? node.relayId
            : await this.locateSession(config, uuid);
        if (!relayId) throw new NotFoundException('Server session not found');
        return this.fetchJson(
          config,
          `/v1/relays/${encodeURIComponent(relayId)}/sessions/${encodeURIComponent(uuid)}`,
          'DELETE',
        );
      },
    );
  }

  async logs(nodeId: string, service: RustdeskService, tail: number) {
    if (!Number.isInteger(tail) || tail < 1 || tail > LOG_LIMIT_MAX)
      throw new BadRequestException('Invalid log limit');
    const config = await this.runtime();
    const target = await this.requireService(config, nodeId, service);
    const query = `?tail=${tail}`;
    const result =
      target.kind === 'direct'
        ? await this.fetchJson(config, `/v1/logs${query}`)
        : await this.fetchJson(
            config,
            `/v1/relays/${encodeURIComponent(target.relayId)}/logs${query}`,
          );
    const lines = asArray(result['data']).filter(
      (line): line is string => typeof line === 'string',
    );
    return { text: lines.join('\n') };
  }

  async config(nodeId: string, service: RustdeskService) {
    const config = await this.runtime();
    const target = await this.requireService(config, nodeId, service);
    const result =
      target.kind === 'direct'
        ? await this.fetchJson(config, '/v1/config')
        : await this.fetchJson(
            config,
            `/v1/relays/${encodeURIComponent(target.relayId)}/config`,
          );
    return this.configView(result);
  }

  async saveConfig(
    actor: string,
    nodeId: string,
    service: RustdeskService,
    dto: ServerConfigDto,
  ) {
    const config = await this.runtime();
    const target = await this.requireService(config, nodeId, service);
    const path =
      target.kind === 'direct'
        ? '/v1/config'
        : `/v1/relays/${encodeURIComponent(target.relayId)}/config`;
    return this.audited(
      actor,
      nodeId,
      'server.service.config.update',
      { service, settings: Object.keys(dto.values) },
      async () => {
        await this.fetchJson(config, path, 'PUT', { values: dto.values });
        return this.configView(await this.fetchJson(config, path));
      },
    );
  }

  async serviceAction(
    actor: string,
    nodeId: string,
    service: RustdeskService,
    action: ServiceAction,
  ) {
    const config = await this.runtime();
    const target = await this.requireService(config, nodeId, service);
    if (action === ServiceAction.START || action === ServiceAction.STOP)
      throw new NotImplementedException(
        'Container lifecycle actions are not supported by this deployment',
      );
    if (action === ServiceAction.RESTART) {
      const path =
        target.kind === 'direct'
          ? '/v1/restart'
          : `/v1/relays/${encodeURIComponent(target.relayId)}/restart`;
      return this.audited(
        actor,
        nodeId,
        `server.service.${action}`,
        { service },
        () => this.fetchJson(config, path, 'POST'),
      );
    }
    // Apply: dynamic entries are already live; a restart is only required
    // when restart-required entries remain, mirroring the old lifecycle.
    const configPath =
      target.kind === 'direct'
        ? '/v1/config'
        : `/v1/relays/${encodeURIComponent(target.relayId)}/config`;
    return this.audited(
      actor,
      nodeId,
      `server.service.${action}`,
      { service },
      async () => {
        const current = await this.fetchJson(config, configPath);
        if (!Object.keys(objectField(current['pending_restart'])).length)
          return { state: 'applied' };
        const path =
          target.kind === 'direct'
            ? '/v1/restart'
            : `/v1/relays/${encodeURIComponent(target.relayId)}/restart`;
        return this.fetchJson(config, path, 'POST');
      },
    );
  }

  async bans(nodeId: string) {
    const config = await this.runtime();
    await this.requireNode(config, nodeId);
    return this.bansView(await this.fetchJson(config, '/v1/bans'));
  }

  async saveBans(actor: string, nodeId: string, dto: ServerBansDto) {
    const config = await this.runtime();
    await this.requireNode(config, nodeId);
    return this.enqueueBansWrite(() =>
      this.audited(
        actor,
        nodeId,
        'server.bans.update',
        { device_ids: dto.device_ids, ips: dto.ips },
        async () => {
          await this.fetchJson(config, '/v1/bans', 'PUT', {
            device_ids: dto.device_ids,
            ips: dto.ips,
          });
          return this.bansView(dto);
        },
      ),
    );
  }

  // Runs one ban-list write cycle to completion before the next one starts;
  // every caller gets its own result and one failure never breaks the chain.
  private enqueueBansWrite<T>(work: () => Promise<T>): Promise<T> {
    const run = this.bansQueue.then(work, work);
    this.bansQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  // Merges device-id ban changes into the live hbbs policy. The ban list is
  // replaced as a whole, so the read-modify-write cycle is serialized on the
  // bans queue and unknown callers can never lose concurrent edits. Callers
  // receive a best-effort result instead of an exception: the database state
  // they already committed stays authoritative even when the protocol layer
  // could not be updated.
  async syncDeviceBans(
    actor: string,
    changes: { add?: string[]; remove?: string[] },
  ): Promise<DeviceBanSyncResult> {
    const add = [...new Set(changes.add ?? [])];
    const remove = new Set(changes.remove ?? []);
    if (!add.length && !remove.size) return { enforced: true };
    return this.enqueueBansWrite(async () => {
      try {
        // Resolve the runtime config inside the best-effort path: the
        // caller already committed its database change, so even a failing
        // settings lookup must degrade to a reported result, not throw.
        const config = await this.runtime();
        if (!config.url) return { enforced: false, reason: 'not_configured' };
        const current = await this.fetchJson(config, '/v1/bans');
        const ids = new Set(
          asArray(current['device_ids']).filter(
            (id): id is string => typeof id === 'string',
          ),
        );
        for (const id of add) ids.add(id);
        for (const id of remove) ids.delete(id);
        const device_ids = [...ids];
        return await this.audited(
          actor,
          config.nodeId,
          'server.bans.update',
          { device_ids, added: add, removed: [...remove] },
          async () => {
            await this.fetchJson(config, '/v1/bans', 'PUT', {
              device_ids,
              ips: asArray(current['ips']).filter(
                (ip): ip is string => typeof ip === 'string',
              ),
            });
            return { enforced: true };
          },
        );
      } catch (error) {
        const detail = String(error);
        this.logger.warn(`Unable to sync device bans with hbbs: ${detail}`);
        return { enforced: false, reason: 'upstream_error', detail };
      }
    });
  }

  // Releases a device id from the hbbs peer registry (in-memory entry plus
  // persisted row) so a replacement machine can claim a custom id such as a
  // hostname again. Best effort like syncDeviceBans: the caller's committed
  // database state stays authoritative and the result reports why a release
  // could not be enforced.
  async releaseDeviceId(
    actor: string,
    deviceId: string,
  ): Promise<DeviceBanSyncResult> {
    if (!deviceId) return { enforced: true };
    try {
      // Same best-effort contract as the ban sync: resolve the runtime
      // config inside the try so a failing settings lookup degrades to a
      // reported upstream error instead of throwing after the caller's
      // deletion or restore already committed.
      const config = await this.runtime();
      if (!config.url) return { enforced: false, reason: 'not_configured' };
      return await this.audited(
        actor,
        config.nodeId,
        'server.peer.release',
        { device_id: deviceId },
        async () => {
          await this.fetchJson(
            config,
            `/v1/peers/${encodeURIComponent(deviceId)}`,
            'DELETE',
          );
          return { enforced: true };
        },
      );
    } catch (error) {
      const detail = String(error);
      this.logger.warn(
        `Unable to release device id ${deviceId} with hbbs: ${detail}`,
      );
      return { enforced: false, reason: 'upstream_error', detail };
    }
  }

  private bansView(bans: {
    device_ids?: unknown;
    ips?: unknown;
  }): Record<string, unknown> {
    return {
      device_ids: asArray(bans.device_ids).filter(
        (id): id is string => typeof id === 'string',
      ),
      ips: asArray(bans.ips).filter(
        (ip): ip is string => typeof ip === 'string',
      ),
      // hbbs owns the policy and pushes it to every registered relay on
      // update and registration, so both services report it active.
      synchronization: {
        hbbs: { state: 'applied' },
        hbbr: { state: 'applied' },
      },
    };
  }

  private configView(result: Record<string, unknown>) {
    const values = objectField(result['values']);
    const pending = objectField(result['pending_restart']);
    return {
      schema: asArray(result['schema']),
      values,
      effective_values: values,
      pending_restart: Object.keys(pending).length > 0,
      pending_restart_detail: pending,
      available: true,
    };
  }

  private relayRuntime(relay: RelaySummary): Record<string, unknown> {
    return {
      version: relay.version,
      uptime_seconds: relay.uptime_seconds,
      address: relay.address ?? null,
      sessions_count: relay.sessions_count,
      last_heartbeat_age_seconds: relay.last_heartbeat_age_seconds,
    };
  }

  private serviceEntry(
    service: 'hbbs' | 'hbbr',
    runtime: Record<string, unknown>,
  ) {
    const uptime = Number(runtime['uptime_seconds']);
    return {
      service,
      state: 'running',
      running: true,
      ...(Number.isFinite(uptime) && uptime >= 0
        ? {
            started_at: new Date(Date.now() - uptime * 1000).toISOString(),
          }
        : {}),
      runtime,
      available: true,
    };
  }

  private async requireNode(
    config: ServerManagementRuntimeConfig,
    nodeId: string,
  ): Promise<ResolvedNode> {
    const node = await this.resolveNode(config, nodeId);
    if (!node) throw new NotFoundException('Server node not found');
    return node;
  }

  private async resolveNode(
    config: ServerManagementRuntimeConfig,
    nodeId: string,
  ): Promise<ResolvedNode | null> {
    if (!config.url) return null;
    if (nodeId === config.nodeId) return { kind: 'primary' };
    // A colliding relay is listed as relay:<id>; resolve both the exposed
    // node id and the real relay id so live events and HTTP fallbacks agree.
    const candidates = nodeId.startsWith(RELAY_NODE_PREFIX)
      ? [nodeId, nodeId.slice(RELAY_NODE_PREFIX.length)]
      : [nodeId];
    for (const relayId of candidates)
      if (relayId && this.events.isFresh() && this.events.hasRelay(relayId))
        return { kind: 'relay', relayId };
    const relays = await this.relaySummaries(config).catch(
      () => [] as RelaySummary[],
    );
    for (const relayId of candidates)
      if (relayId && relays.some((relay) => relay.id === relayId))
        return { kind: 'relay', relayId };
    return null;
  }

  private async requireService(
    config: ServerManagementRuntimeConfig,
    nodeId: string,
    service: RustdeskService,
  ): Promise<ServiceTarget> {
    const node = await this.requireNode(config, nodeId);
    if (node.kind === 'primary') {
      if (service === RustdeskService.HBBS) return { kind: 'direct' };
      // A relay whose id equals the primary node id is listed under a
      // distinct relay: node id. Keep routing hbbr requests sent to the
      // primary node id for clients that still target the node directly,
      // but only while hbbs reports that relay as registered.
      const relays = await this.relaySummaries(config).catch(
        () => [] as RelaySummary[],
      );
      if (relays.some((relay) => relay.id === config.nodeId))
        return { kind: 'relay', relayId: config.nodeId };
      throw new NotFoundException('Service not available on this node');
    }
    if (service !== RustdeskService.HBBR)
      throw new NotFoundException('Service not available on this node');
    return { kind: 'relay', relayId: node.relayId };
  }

  private async relaySummaries(
    config: ServerManagementRuntimeConfig,
  ): Promise<RelaySummary[]> {
    const result = await this.fetchJson(config, '/v1/relays');
    return asArray(result['data']).filter(
      (relay): relay is RelaySummary =>
        !!relay &&
        typeof relay === 'object' &&
        typeof (relay as RelaySummary).id === 'string' &&
        !!(relay as RelaySummary).id,
    );
  }

  private async locateSession(
    config: ServerManagementRuntimeConfig,
    uuid: string,
  ): Promise<string | undefined> {
    if (this.events.isFresh()) return this.events.getSessionRelay(uuid);
    const relays = await this.relaySummaries(config).catch(
      () => [] as RelaySummary[],
    );
    for (const relay of relays) {
      const result = await this.fetchJson(
        config,
        `/v1/relays/${encodeURIComponent(relay.id)}/sessions`,
      ).catch(() => null);
      const found = asArray(result?.['data']).some(
        (info) =>
          !!info &&
          typeof info === 'object' &&
          (info as { uuid?: unknown }).uuid === uuid,
      );
      if (found) return relay.id;
    }
    return undefined;
  }

  private async audited<T>(
    actor: string,
    nodeId: string,
    action: string,
    details: Record<string, unknown> | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    let result: T;
    try {
      result = await work();
    } catch (error) {
      await this.audit.recordDenied({
        actorUserGuid: actor,
        targetType: 'server',
        targetGuid: nodeId,
        action,
        reason: 'Server management operation failed',
        afterState: details,
      });
      throw error;
    }
    try {
      await this.audit.record({
        actorUserGuid: actor,
        targetType: 'server',
        targetGuid: nodeId,
        action,
        result: 'allowed',
        afterState: details,
      });
    } catch {
      this.logger.warn('Unable to persist server management audit');
    }
    return result;
  }

  private async fetchJson(
    config: ServerManagementRuntimeConfig,
    path: string,
    method: 'GET' | 'PUT' | 'POST' | 'DELETE' = 'GET',
    body?: unknown,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    if (!config.url)
      throw new ServiceUnavailableException(
        'Server management is not configured',
      );
    let response: Response;
    try {
      response = await fetch(`${config.url}${path}`, {
        method,
        redirect: 'error',
        headers: {
          authorization: `Bearer ${config.token}`,
          'content-type': 'application/json',
        },
        signal: AbortSignal.timeout(
          timeoutMs ??
            (method === 'GET'
              ? REQUEST_TIMEOUT_GET_MS
              : REQUEST_TIMEOUT_MUTATION_MS),
        ),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ServiceUnavailableException('Server management unavailable');
    }
    if (!response.ok) {
      if (response.status === 400)
        throw new BadRequestException('Invalid server management request');
      if (response.status === 404)
        throw new NotFoundException('Server resource not found');
      if (response.status === 409)
        throw new BadRequestException('Server configuration conflicts');
      if (response.status === 504)
        throw new GatewayTimeoutException(
          'Server management operation timed out',
        );
      throw new BadGatewayException('Server management operation failed');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new BadGatewayException('Empty management response');
    let size = 0;
    const chunks: Buffer[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > RESPONSE_LIMIT) {
          await reader.cancel();
          throw new Error('Response too large');
        }
        chunks.push(Buffer.from(value));
      }
      const result: unknown = JSON.parse(Buffer.concat(chunks).toString());
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new Error('Invalid response');
      return result as Record<string, unknown>;
    } catch {
      throw new BadGatewayException('Invalid management response');
    } finally {
      reader.releaseLock();
    }
  }
}
