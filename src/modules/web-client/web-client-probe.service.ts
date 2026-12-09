import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Repository } from 'typeorm';
import { WebSocket } from 'ws';
import { Peer, PeerStatus } from '../../common/entities/peer.entity';
import { getDataDir } from '../../common/utils/data-dir.util';
import { normalizeDeviceUuid } from '../../common/utils/device-uuid.util';
import { DevicePresenceService } from '../device-group/device-presence.service';
import { RbacAuthorizationService } from '../rbac/services/rbac-authorization.service';
import { ProbeWebClientSettingsDto } from './dto/web-client-settings.dto';
import {
  normalizeAllowedOriginEntry,
  normalizeServerPublicKey,
  normalizeWebSocketUrl,
  resolveAllowedOrigins,
  WebClientSettingsService,
} from './web-client-settings.service';
import { GatewayProbeGrant, WebClientGateway } from './web-client.gateway';

export type WebClientEndpointProbeCode =
  | 'ok'
  | 'unconfigured'
  | 'invalid_url'
  | 'dns_not_found'
  | 'connection_refused'
  | 'timeout'
  | 'tls_error'
  | 'http_rejected'
  | 'network_unreachable'
  | 'upstream_error';

export interface WebClientEndpointProbeResult {
  status: 'ok' | 'unconfigured' | 'invalid' | 'error';
  code: WebClientEndpointProbeCode;
  url: string;
  latencyMs: number | null;
  httpStatus?: number;
}

export interface WebClientLocalServerDiscovery {
  available: boolean;
  source: 'docker' | 'loopback' | 'none';
  idServerUrl: string;
  relayServerUrl: string;
  idLatencyMs: number | null;
  relayLatencyMs: number | null;
  publicKeyReadable: boolean;
  serverPublicKey?: string;
}

export interface WebClientViewerPermissions {
  canConnect: boolean;
  canFileTransfer: boolean;
  canViewCamera: boolean;
  canManageRoles: boolean;
}

export interface WebClientDeviceReadiness {
  found: boolean;
  uuid: string;
  id: string;
  authorized: boolean;
  deviceStatus: 'ACTIVE' | 'DISABLED' | 'DUPLICATE' | 'NOT_FOUND';
  consoleOnline: boolean;
  lastOnline: string | null;
  hbbsStatus: 'online' | 'offline' | 'banned' | 'unavailable';
  hbbsStatusSource?: 'matched' | 'mismatched' | 'unavailable';
  version: string;
  webrtcCapable: boolean;
}

export interface WebClientProbeResult {
  checkedAt: string;
  origin: {
    status: 'ok' | 'unconfigured' | 'invalid';
    effectiveOrigins: string[];
    inherited: boolean;
    siteFrontendOrigin: string;
  };
  publicKey: {
    status: 'ok' | 'unconfigured' | 'invalid';
  };
  idServer: WebClientEndpointProbeResult;
  relayServer: WebClientEndpointProbeResult;
  gatewayProbe: GatewayProbeGrant | null;
  localServer?: WebClientLocalServerDiscovery;
  viewer?: WebClientViewerPermissions;
  device?: WebClientDeviceReadiness;
}

export interface LocalDiscoveryCandidate {
  source: 'docker' | 'loopback';
  idServerUrl: string;
  relayServerUrl: string;
}

export const WEB_CLIENT_PROBE_TIMEOUT_MS = 4000;
const LOCAL_DISCOVERY_TIMEOUT_MS = 1500;
const MAX_PUBLIC_KEY_FILE_BYTES = 4096;
const ONLINE_HEARTBEAT_WINDOW_MS = 60_000;

export const DEFAULT_LOCAL_DISCOVERY_CANDIDATES: readonly LocalDiscoveryCandidate[] =
  [
    {
      source: 'docker',
      idServerUrl: 'ws://hbbs:21118',
      relayServerUrl: 'ws://hbbr:21119',
    },
    {
      source: 'loopback',
      idServerUrl: 'ws://127.0.0.1:21118',
      relayServerUrl: 'ws://127.0.0.1:21119',
    },
  ];

function normalizeComparableHost(raw: string): string {
  const host = raw
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return '__loopback__';
  }
  return host;
}

function hostsReferToSameServer(
  draftIdUrl: string | undefined,
  managedHost: string | undefined,
): boolean {
  if (!draftIdUrl || !managedHost) return false;
  try {
    const parsed = new URL(draftIdUrl);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return false;
    return (
      normalizeComparableHost(parsed.hostname) ===
      normalizeComparableHost(managedHost)
    );
  } catch {
    return false;
  }
}

function formatPeerVersion(version: number): {
  version: string;
  webrtcCapable: boolean;
} {
  if (!Number.isFinite(version) || version <= 0) {
    return { version: '', webrtcCapable: false };
  }
  const major = Math.floor(version / 1_000_000);
  const minor = Math.floor((version % 1_000_000) / 1_000);
  const patch = Math.floor((version % 1_000) / 10);
  const suffix = version % 10;
  return {
    version: `${major}.${minor}.${patch}${suffix ? `-${suffix}` : ''}`,
    webrtcCapable: major > 1 || (major === 1 && minor >= 5),
  };
}

async function readLocalServerPublicKey(
  keyPath = join(getDataDir(), 'server', 'id_ed25519.pub'),
  logger?: Logger,
): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(keyPath, 'r');
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.size <= 0 ||
      info.size > MAX_PUBLIC_KEY_FILE_BYTES
    ) {
      return undefined;
    }
    const content = await handle.readFile({ encoding: 'utf8' });
    return normalizeServerPublicKey(content) ?? undefined;
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== 'ENOENT') {
      logger?.warn(
        `Unable to read local RustDesk server public key (${typeof code === 'string' ? code : 'read_error'})`,
      );
    }
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Best-effort detection of co-located Docker or loopback hbbs/hbbr services
 * and the public key file `<DATA_DIR>/server/id_ed25519.pub` (never touches
 * private keys).
 */
export async function discoverLocalWebClientServer(
  candidates: readonly LocalDiscoveryCandidate[] = DEFAULT_LOCAL_DISCOVERY_CANDIDATES,
  timeoutMs = LOCAL_DISCOVERY_TIMEOUT_MS,
  keyPath?: string,
  logger?: Logger,
): Promise<WebClientLocalServerDiscovery> {
  const results = await Promise.all(
    candidates.map(async (candidate) => {
      const [idProbe, relayProbe] = await Promise.all([
        probeWebSocketEndpoint(candidate.idServerUrl, timeoutMs),
        probeWebSocketEndpoint(candidate.relayServerUrl, timeoutMs),
      ]);
      return { candidate, idProbe, relayProbe };
    }),
  );

  const matched = results.find(
    (entry) =>
      entry.idProbe.status === 'ok' && entry.relayProbe.status === 'ok',
  );
  if (!matched) {
    return {
      available: false,
      source: 'none',
      idServerUrl: '',
      relayServerUrl: '',
      idLatencyMs: null,
      relayLatencyMs: null,
      publicKeyReadable: false,
    };
  }

  const serverPublicKey = await readLocalServerPublicKey(keyPath, logger);
  return {
    available: true,
    source: matched.candidate.source,
    idServerUrl: matched.candidate.idServerUrl,
    relayServerUrl: matched.candidate.relayServerUrl,
    idLatencyMs: matched.idProbe.latencyMs,
    relayLatencyMs: matched.relayProbe.latencyMs,
    publicKeyReadable: Boolean(serverPublicKey),
    ...(serverPublicKey ? { serverPublicKey } : {}),
  };
}

const PROBE_ERROR_PRIORITY: ReadonlyArray<WebClientEndpointProbeCode> = [
  'tls_error',
  'connection_refused',
  'timeout',
  'dns_not_found',
  'network_unreachable',
  'upstream_error',
];

function classifySingleProbeError(error: unknown): WebClientEndpointProbeCode {
  const rawCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  const code = typeof rawCode === 'string' ? rawCode : '';
  const message = error instanceof Error ? error.message : String(error);

  if (
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'EAI_NONAME' ||
    code === 'EAI_NODATA'
  ) {
    return 'dns_not_found';
  }
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (
    code === 'ETIMEDOUT' ||
    /timed?\s*out/i.test(message) ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  ) {
    return 'timeout';
  }
  if (
    code.startsWith('CERT_') ||
    code.startsWith('ERR_TLS_') ||
    code.startsWith('ERR_SSL_') ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
    code === 'HOSTNAME_MISMATCH' ||
    /certificate|tls|ssl/i.test(message)
  ) {
    return 'tls_error';
  }
  if (
    code === 'ENETUNREACH' ||
    code === 'EHOSTUNREACH' ||
    code === 'EADDRNOTAVAIL' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE'
  ) {
    return 'network_unreachable';
  }
  return 'upstream_error';
}

export function classifyProbeError(error: unknown): WebClientEndpointProbeCode {
  const nested =
    typeof error === 'object' && error !== null && 'errors' in error
      ? (error as { errors?: unknown }).errors
      : undefined;
  if (Array.isArray(nested) && nested.length > 0) {
    const codes = nested.map((sub) => classifyProbeError(sub));
    for (const candidate of PROBE_ERROR_PRIORITY) {
      if (codes.includes(candidate)) return candidate;
    }
    return 'upstream_error';
  }
  return classifySingleProbeError(error);
}

/**
 * Perform a bounded WebSocket handshake probe against an administrator-supplied
 * hbbs/hbbr endpoint, returning structured diagnostics without exposing raw
 * internal error strings or secrets.
 */
export async function probeWebSocketEndpoint(
  rawUrl: string | undefined,
  timeoutMs = WEB_CLIENT_PROBE_TIMEOUT_MS,
): Promise<WebClientEndpointProbeResult> {
  const trimmed = rawUrl?.trim() ?? '';
  if (!trimmed) {
    return {
      status: 'unconfigured',
      code: 'unconfigured',
      url: '',
      latencyMs: null,
    };
  }
  const normalizedUrl = normalizeWebSocketUrl(trimmed);
  if (!normalizedUrl) {
    return {
      status: 'invalid',
      code: 'invalid_url',
      url: '',
      latencyMs: null,
    };
  }

  const startedAt = performance.now();
  return new Promise<WebClientEndpointProbeResult>((resolve) => {
    let settled = false;
    let socket: WebSocket | undefined;
    let guardTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: WebClientEndpointProbeResult) => {
      if (settled) return;
      settled = true;
      if (guardTimer) clearTimeout(guardTimer);
      guardTimer = undefined;
      if (socket) {
        const closingSocket = socket;
        closingSocket.removeAllListeners();
        closingSocket.on('error', () => {});
        try {
          if (closingSocket.readyState === WebSocket.OPEN) {
            closingSocket.close(1000, 'Probe complete');
            const terminateTimer = setTimeout(() => {
              closingSocket.terminate();
            }, 250);
            terminateTimer.unref();
            closingSocket.once('close', () => clearTimeout(terminateTimer));
          } else {
            closingSocket.terminate();
          }
        } catch {
          // Ignore teardown errors during probe cleanup.
        }
      }
      resolve(result);
    };

    try {
      socket = new WebSocket(normalizedUrl, {
        perMessageDeflate: false,
        handshakeTimeout: timeoutMs,
        followRedirects: false,
        maxPayload: 64 * 1024,
      });
    } catch (error: unknown) {
      finish({
        status: 'error',
        code: classifyProbeError(error),
        url: normalizedUrl,
        latencyMs: null,
      });
      return;
    }

    guardTimer = setTimeout(() => {
      finish({
        status: 'error',
        code: 'timeout',
        url: normalizedUrl,
        latencyMs: null,
      });
    }, timeoutMs + 500);
    guardTimer.unref();

    socket.once('open', () => {
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      finish({
        status: 'ok',
        code: 'ok',
        url: normalizedUrl,
        latencyMs,
      });
    });

    socket.once('unexpected-response', (_request, response) => {
      const httpStatus = response.statusCode;
      response.resume();
      finish({
        status: 'error',
        code: 'http_rejected',
        url: normalizedUrl,
        latencyMs: null,
        ...(typeof httpStatus === 'number' ? { httpStatus } : {}),
      });
    });

    socket.once('error', (error: unknown) => {
      finish({
        status: 'error',
        code: classifyProbeError(error),
        url: normalizedUrl,
        latencyMs: null,
      });
    });

    socket.once('close', () => {
      finish({
        status: 'error',
        code: 'upstream_error',
        url: normalizedUrl,
        latencyMs: null,
      });
    });
  });
}

@Injectable()
export class WebClientProbeService {
  private readonly logger = new Logger(WebClientProbeService.name);

  constructor(
    private readonly settings: WebClientSettingsService,
    private readonly gateway: WebClientGateway,
    @Optional()
    @InjectRepository(Peer)
    private readonly peerRepository?: Repository<Peer>,
    @Optional()
    private readonly rbac?: RbacAuthorizationService,
    @Optional()
    private readonly devicePresence?: DevicePresenceService,
  ) {}

  private async inspectViewerAndDevice(
    actorGuid: string | undefined,
    deviceUuid: string | undefined,
    targetIdServerUrl: string | undefined,
  ): Promise<{
    viewer?: WebClientViewerPermissions;
    device?: WebClientDeviceReadiness;
  }> {
    let viewer: WebClientViewerPermissions | undefined;
    let connectScope:
      { global: boolean; deviceGroupGuids: ReadonlySet<string> } | undefined;

    if (actorGuid && this.rbac) {
      try {
        const [user, webConnect, webFile, webCamera] = await Promise.all([
          this.rbac.getCurrentUser(actorGuid),
          this.rbac.getPermissionScope(actorGuid, 'web_client.connect'),
          this.rbac.getPermissionScope(actorGuid, 'web_client.file_transfer'),
          this.rbac.getPermissionScope(actorGuid, 'web_client.view_camera'),
        ]);
        connectScope = webConnect;
        const canConnect =
          webConnect.global || webConnect.deviceGroupGuids.size > 0;
        const canFileTransfer =
          canConnect && (webFile.global || webFile.deviceGroupGuids.size > 0);
        const canViewCamera =
          canConnect &&
          (webCamera.global || webCamera.deviceGroupGuids.size > 0);
        const canManageRoles = user.isAdmin === true;
        viewer = {
          canConnect,
          canFileTransfer,
          canViewCamera,
          canManageRoles,
        };
      } catch (error: unknown) {
        this.logger.warn(
          `Failed to evaluate viewer RBAC for web client probe: ${error instanceof Error ? error.message : 'unknown_error'}`,
        );
        viewer = {
          canConnect: false,
          canFileTransfer: false,
          canViewCamera: false,
          canManageRoles: false,
        };
      }
    }

    const trimmedUuid = deviceUuid?.trim();
    let device: WebClientDeviceReadiness | undefined;
    if (trimmedUuid && this.peerRepository) {
      try {
        const normalizedUuid = normalizeDeviceUuid(trimmedUuid);
        const peer = await this.peerRepository.findOne({
          where: { uuid: normalizedUuid },
        });
        if (!peer) {
          device = {
            found: false,
            uuid: normalizedUuid,
            id: '',
            authorized: false,
            deviceStatus: 'NOT_FOUND',
            consoleOnline: false,
            lastOnline: null,
            hbbsStatus: 'unavailable',
            version: '',
            webrtcCapable: false,
          };
        } else {
          const authorized = Boolean(
            viewer?.canConnect &&
            connectScope &&
            (connectScope.global ||
              (peer.deviceGroupGuid &&
                connectScope.deviceGroupGuids.has(peer.deviceGroupGuid))),
          );
          if (!authorized) {
            device = {
              found: true,
              uuid: peer.uuid,
              id: '',
              authorized: false,
              deviceStatus: 'ACTIVE',
              consoleOnline: false,
              lastOnline: null,
              hbbsStatus: 'unavailable',
              version: '',
              webrtcCapable: false,
            };
          } else {
            const onlineAfter = new Date(
              Date.now() - ONLINE_HEARTBEAT_WINDOW_MS,
            );
            const [sameIdCount, enrichment] = await Promise.all([
              this.peerRepository.count({ where: { id: peer.id } }),
              this.devicePresence
                ? this.devicePresence
                    .enrich([peer], onlineAfter, false)
                    .catch((error: unknown) => {
                      this.logger.warn(
                        `Failed to enrich hbbs presence during web client probe: ${error instanceof Error ? error.message : 'unknown_error'}`,
                      );
                      return null;
                    })
                : Promise.resolve(null),
            ]);
            const duplicate = sameIdCount > 1;
            const deviceStatus: WebClientDeviceReadiness['deviceStatus'] =
              duplicate
                ? 'DUPLICATE'
                : peer.status === PeerStatus.ACTIVE
                  ? 'ACTIVE'
                  : 'DISABLED';
            const consoleOnline = Boolean(
              peer.lastHeartbeat && peer.lastHeartbeat > onlineAfter,
            );
            let hbbsStatus: WebClientDeviceReadiness['hbbsStatus'] =
              'unavailable';
            let hbbsStatusSource: WebClientDeviceReadiness['hbbsStatusSource'] =
              'unavailable';
            if (enrichment?.available) {
              if (
                hostsReferToSameServer(targetIdServerUrl, enrichment.sourceHost)
              ) {
                hbbsStatusSource = 'matched';
                const view = enrichment.byUuid.get(peer.uuid);
                if (view?.banned) hbbsStatus = 'banned';
                else if (view?.online) hbbsStatus = 'online';
                else hbbsStatus = 'offline';
              } else {
                hbbsStatus = 'unavailable';
                hbbsStatusSource = 'mismatched';
              }
            }
            const { version, webrtcCapable } = formatPeerVersion(peer.ver);
            device = {
              found: true,
              uuid: peer.uuid,
              id: peer.id,
              authorized: true,
              deviceStatus,
              consoleOnline,
              lastOnline: peer.lastHeartbeat?.toISOString() ?? null,
              hbbsStatus,
              hbbsStatusSource,
              version,
              webrtcCapable,
            };
          }
        }
      } catch (error) {
        this.logger.warn(
          `Failed to inspect target device during web client probe: ${error instanceof Error ? error.message : 'unknown_error'}`,
        );
      }
    }

    return {
      ...(viewer ? { viewer } : {}),
      ...(device ? { device } : {}),
    };
  }

  async probe(
    dto: ProbeWebClientSettingsDto = {},
    actorGuid?: string,
    timeoutMs = WEB_CLIENT_PROBE_TIMEOUT_MS,
  ): Promise<WebClientProbeResult> {
    const stored = await this.settings.getActiveConfig({
      requireSiteFallback: false,
    });

    const clearLegacyId =
      dto.idServerUrl !== undefined && dto.idUpstreamUrl === undefined;
    const clearLegacyRelay =
      dto.relayServerUrl !== undefined && dto.relayUpstreamUrl === undefined;

    const rawIdPrimary = (
      dto.idServerUrl !== undefined ? dto.idServerUrl : stored.idServerUrl
    )?.trim();
    const rawIdUpstream = (
      dto.idUpstreamUrl !== undefined
        ? dto.idUpstreamUrl
        : clearLegacyId
          ? undefined
          : stored.idUpstreamUrl
    )?.trim();
    const invalidIdRaw =
      (rawIdUpstream && !normalizeWebSocketUrl(rawIdUpstream)
        ? rawIdUpstream
        : undefined) ??
      (rawIdPrimary && !normalizeWebSocketUrl(rawIdPrimary)
        ? rawIdPrimary
        : undefined);
    const effectiveIdRaw = invalidIdRaw ?? (rawIdUpstream || rawIdPrimary);

    const rawRelayPrimary = (
      dto.relayServerUrl !== undefined
        ? dto.relayServerUrl
        : stored.relayServerUrl
    )?.trim();
    const rawRelayUpstream = (
      dto.relayUpstreamUrl !== undefined
        ? dto.relayUpstreamUrl
        : clearLegacyRelay
          ? undefined
          : stored.relayUpstreamUrl
    )?.trim();
    const invalidRelayRaw =
      (rawRelayUpstream && !normalizeWebSocketUrl(rawRelayUpstream)
        ? rawRelayUpstream
        : undefined) ??
      (rawRelayPrimary && !normalizeWebSocketUrl(rawRelayPrimary)
        ? rawRelayPrimary
        : undefined);
    const effectiveRelayRaw =
      invalidRelayRaw ?? (rawRelayUpstream || rawRelayPrimary);

    const effectivePublicKeyRaw =
      dto.serverPublicKey !== undefined
        ? dto.serverPublicKey
        : stored.serverPublicKey;

    const effectiveAllowedOriginRaw =
      dto.allowedOrigin !== undefined
        ? dto.allowedOrigin
        : stored.allowedOrigin;

    const siteFrontendOrigin =
      normalizeAllowedOriginEntry(stored.fallbackSiteFrontendUrl, true) ?? '';
    const originResolution = resolveAllowedOrigins(
      effectiveAllowedOriginRaw,
      stored.fallbackSiteFrontendUrl,
    );
    const hasExplicitOrigin = Boolean(effectiveAllowedOriginRaw?.trim());
    const hasSiteFallback = Boolean(stored.fallbackSiteFrontendUrl?.trim());
    const originStatus: WebClientProbeResult['origin']['status'] =
      originResolution.valid && originResolution.origins.length > 0
        ? 'ok'
        : !hasExplicitOrigin && !hasSiteFallback
          ? 'unconfigured'
          : 'invalid';

    const publicKeyStatus: WebClientProbeResult['publicKey']['status'] =
      !effectivePublicKeyRaw?.trim()
        ? 'unconfigured'
        : normalizeServerPublicKey(effectivePublicKeyRaw)
          ? 'ok'
          : 'invalid';

    const [idServer, relayServer, localServer, diagnostics] = await Promise.all(
      [
        probeWebSocketEndpoint(effectiveIdRaw, timeoutMs),
        probeWebSocketEndpoint(effectiveRelayRaw, timeoutMs),
        dto.discoverLocal
          ? discoverLocalWebClientServer(
              DEFAULT_LOCAL_DISCOVERY_CANDIDATES,
              Math.min(timeoutMs, LOCAL_DISCOVERY_TIMEOUT_MS),
              undefined,
              this.logger,
            )
          : Promise.resolve(undefined),
        this.inspectViewerAndDevice(actorGuid, dto.deviceUuid, effectiveIdRaw),
      ],
    );

    const gatewayProbe =
      originStatus === 'ok'
        ? this.gateway.issueProbeTicket(originResolution.origins)
        : null;

    return {
      checkedAt: new Date().toISOString(),
      origin: {
        status: originStatus,
        effectiveOrigins: originResolution.origins,
        inherited: originResolution.inherited,
        siteFrontendOrigin,
      },
      publicKey: {
        status: publicKeyStatus,
      },
      idServer,
      relayServer,
      gatewayProbe,
      ...(localServer ? { localServer } : {}),
      ...(diagnostics.viewer ? { viewer: diagnostics.viewer } : {}),
      ...(diagnostics.device ? { device: diagnostics.device } : {}),
    };
  }
}
