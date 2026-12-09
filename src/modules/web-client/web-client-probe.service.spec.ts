import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Repository } from 'typeorm';
import { WebSocketServer } from 'ws';
import { Peer, PeerStatus } from '../../common/entities/peer.entity';
import type { DevicePresenceService } from '../device-group/device-presence.service';
import type { RbacAuthorizationService } from '../rbac/services/rbac-authorization.service';
import {
  classifyProbeError,
  discoverLocalWebClientServer,
  WebClientProbeService,
} from './web-client-probe.service';
import type {
  ActiveWebClientSettings,
  WebClientSettingsService,
} from './web-client-settings.service';
import type { GatewayProbeGrant, WebClientGateway } from './web-client.gateway';

jest.mock('uuid', () => ({ v4: jest.fn() }));

const KEY = Buffer.alloc(32, 9).toString('base64');

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

describe('WebClientProbeService', () => {
  let wsHttp: Server;
  let wsServer: WebSocketServer;
  let plainHttp: Server;
  let wsPort: number;
  let plainPort: number;
  let closedPort: number;
  let stored: ActiveWebClientSettings;
  let issueProbeTicket: jest.Mock<GatewayProbeGrant, [string[]]>;
  let service: WebClientProbeService;

  beforeEach(async () => {
    wsHttp = createServer();
    wsServer = new WebSocketServer({ server: wsHttp });
    plainHttp = createServer((_req, res) => {
      res.writeHead(404);
      res.end('Not found');
    });
    const ephemeral = createServer();
    wsPort = await listen(wsHttp);
    plainPort = await listen(plainHttp);
    closedPort = await listen(ephemeral);
    await new Promise<void>((resolve) => ephemeral.close(() => resolve()));

    stored = {
      enabled: false,
      idServerUrl: `ws://127.0.0.1:${wsPort}`,
      relayServerUrl: `ws://127.0.0.1:${wsPort}`,
      serverPublicKey: KEY,
      allowedOrigin: 'https://console.example.com',
    };
    issueProbeTicket = jest.fn((origins: string[]) => ({
      gatewayPath: '/api/web-client/socket' as const,
      ticket: `probe-ticket-for-${origins.length}`,
      expiresAt: '2026-12-03T00:00:15.000Z',
    }));
    service = new WebClientProbeService(
      {
        getActiveConfig: () => Promise.resolve(stored),
      } as unknown as WebClientSettingsService,
      { issueProbeTicket } as unknown as WebClientGateway,
    );
  });

  afterEach(async () => {
    for (const client of wsServer.clients) {
      client.on('error', () => {});
      client.terminate();
    }
    await new Promise<void>((resolve) => wsServer.close(() => resolve()));
    await new Promise<void>((resolve) => wsHttp.close(() => resolve()));
    await new Promise<void>((resolve) => plainHttp.close(() => resolve()));
  });

  it('probes reachable WebSocket endpoints, validates key/origin, and issues a gateway probe ticket', async () => {
    const result = await service.probe();
    expect(result.origin).toEqual({
      status: 'ok',
      effectiveOrigins: ['https://console.example.com'],
      inherited: false,
      siteFrontendOrigin: '',
    });
    expect(result.publicKey).toEqual({ status: 'ok' });
    expect(result.idServer).toMatchObject({
      status: 'ok',
      code: 'ok',
      url: `ws://127.0.0.1:${wsPort}`,
    });
    expect(typeof result.idServer.latencyMs).toBe('number');
    expect(result.relayServer).toMatchObject({
      status: 'ok',
      code: 'ok',
      url: `ws://127.0.0.1:${wsPort}`,
    });
    expect(result.gatewayProbe).toEqual({
      gatewayPath: '/api/web-client/socket',
      ticket: 'probe-ticket-for-1',
      expiresAt: '2026-12-03T00:00:15.000Z',
    });
    expect(issueProbeTicket).toHaveBeenCalledWith([
      'https://console.example.com',
    ]);
  });

  it('supports draft overrides and reports structured error codes without echoing credentials', async () => {
    const result = await service.probe({
      idServerUrl: `ws://127.0.0.1:${plainPort}`,
      relayServerUrl: `ws://127.0.0.1:${closedPort}`,
      serverPublicKey: 'bad-key',
      allowedOrigin: 'http://console.example.com',
    });
    expect(result.origin).toEqual({
      status: 'invalid',
      effectiveOrigins: [],
      inherited: false,
      siteFrontendOrigin: '',
    });
    expect(result.publicKey).toEqual({ status: 'invalid' });
    expect(result.idServer).toEqual({
      status: 'error',
      code: 'http_rejected',
      url: `ws://127.0.0.1:${plainPort}`,
      latencyMs: null,
      httpStatus: 404,
    });
    expect(result.relayServer).toEqual({
      status: 'error',
      code: 'connection_refused',
      url: `ws://127.0.0.1:${closedPort}`,
      latencyMs: null,
    });
    expect(result.gatewayProbe).toBeNull();
    expect(issueProbeTicket).not.toHaveBeenCalled();

    const secretDraft = await service.probe({
      idServerUrl: 'ws://user:top-secret@hbbs:21118',
      relayServerUrl: '',
    });
    expect(secretDraft.idServer).toEqual({
      status: 'invalid',
      code: 'invalid_url',
      url: '',
      latencyMs: null,
    });
    expect(JSON.stringify(secretDraft)).not.toContain('top-secret');
    expect(secretDraft.relayServer).toEqual({
      status: 'unconfigured',
      code: 'unconfigured',
      url: '',
      latencyMs: null,
    });
  });

  it('inherits General Settings site.frontendUrl when allowedOrigin is empty', async () => {
    stored = {
      enabled: false,
      fallbackSiteFrontendUrl: 'https://console.example.com:8443/app',
    };
    const result = await service.probe({});
    expect(result.origin).toEqual({
      status: 'ok',
      effectiveOrigins: ['https://console.example.com:8443'],
      inherited: true,
      siteFrontendOrigin: 'https://console.example.com:8443',
    });
    expect(result.publicKey).toEqual({ status: 'unconfigured' });
    expect(result.idServer.status).toBe('unconfigured');
    expect(result.relayServer.status).toBe('unconfigured');
    expect(issueProbeTicket).toHaveBeenCalledWith([
      'https://console.example.com:8443',
    ]);
  });

  it('auto-discovers local hbbs/hbbr servers and reads id_ed25519.pub safely', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rdc-local-probe-'));
    try {
      const keyFile = join(dir, 'id_ed25519.pub');
      await writeFile(keyFile, `${KEY}\n`, 'utf8');

      const found = await discoverLocalWebClientServer(
        [
          {
            source: 'docker',
            idServerUrl: `ws://127.0.0.1:${closedPort}`,
            relayServerUrl: `ws://127.0.0.1:${closedPort}`,
          },
          {
            source: 'loopback',
            idServerUrl: `ws://127.0.0.1:${wsPort}`,
            relayServerUrl: `ws://127.0.0.1:${wsPort}`,
          },
        ],
        1500,
        keyFile,
      );
      expect(found).toMatchObject({
        available: true,
        source: 'loopback',
        idServerUrl: `ws://127.0.0.1:${wsPort}`,
        relayServerUrl: `ws://127.0.0.1:${wsPort}`,
        publicKeyReadable: true,
        serverPublicKey: KEY,
      });

      const missingKey = await discoverLocalWebClientServer(
        [
          {
            source: 'loopback',
            idServerUrl: `ws://127.0.0.1:${wsPort}`,
            relayServerUrl: `ws://127.0.0.1:${wsPort}`,
          },
        ],
        1500,
        join(dir, 'missing.pub'),
      );
      expect(missingKey).toMatchObject({
        available: true,
        source: 'loopback',
        publicKeyReadable: false,
      });
      expect(missingKey.serverPublicKey).toBeUndefined();

      const unreachable = await discoverLocalWebClientServer(
        [
          {
            source: 'loopback',
            idServerUrl: `ws://127.0.0.1:${wsPort}`,
            relayServerUrl: `ws://127.0.0.1:${closedPort}`,
          },
        ],
        1500,
        keyFile,
      );
      expect(unreachable).toEqual({
        available: false,
        source: 'none',
        idServerUrl: '',
        relayServerUrl: '',
        idLatencyMs: null,
        relayLatencyMs: null,
        publicKeyReadable: false,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reports viewer permissions and multi-factor target device readiness', async () => {
    const peer: Partial<Peer> = {
      uuid: 'peer-uuid-1',
      id: '842910331',
      deviceGroupGuid: 'grp-1',
      status: PeerStatus.ACTIVE,
      ver: 1_005_020, // 1.5.2
      lastHeartbeat: new Date(),
    };
    const peerRepo = {
      findOne: jest.fn().mockResolvedValue(peer),
      count: jest.fn().mockResolvedValue(1),
    } as unknown as Repository<Peer>;
    const rbac = {
      getCurrentUser: jest.fn().mockResolvedValue({ isAdmin: false }),
      getPermissionScope: jest
        .fn()
        .mockImplementation((_actor: string, code: string) => {
          if (code === 'web_client.connect')
            return Promise.resolve({
              global: false,
              deviceGroupGuids: new Set(['grp-1']),
            });
          return Promise.resolve({
            global: false,
            deviceGroupGuids: new Set<string>(),
          });
        }),
    } as unknown as RbacAuthorizationService;
    const presence = {
      enrich: jest.fn().mockResolvedValue({
        available: true,
        checked_at: '2026-12-04T00:00:00.000Z',
        sourceHost: '127.0.0.1',
        byUuid: new Map([
          [
            'peer-uuid-1',
            {
              registered: true,
              online: true,
              ip: '1.2.3.4',
              address: null,
              last_registration_age_seconds: 5,
              banned: false,
              anomaly: null,
            },
          ],
        ]),
      }),
    } as unknown as DevicePresenceService;

    const fullService = new WebClientProbeService(
      {
        getActiveConfig: () => Promise.resolve(stored),
      } as unknown as WebClientSettingsService,
      { issueProbeTicket } as unknown as WebClientGateway,
      peerRepo,
      rbac,
      presence,
    );

    const okResult = await fullService.probe(
      { deviceUuid: 'peer-uuid-1' },
      'actor-1',
    );
    expect(okResult.viewer).toEqual({
      canConnect: true,
      canFileTransfer: false,
      canViewCamera: false,
      canManageRoles: false,
    });
    expect(okResult.device).toMatchObject({
      found: true,
      uuid: 'peer-uuid-1',
      id: '842910331',
      authorized: true,
      deviceStatus: 'ACTIVE',
      consoleOnline: true,
      hbbsStatus: 'online',
      hbbsStatusSource: 'matched',
      version: '1.5.2',
      webrtcCapable: true,
    });

    (peerRepo.count as jest.Mock).mockResolvedValueOnce(2);
    (presence.enrich as jest.Mock).mockResolvedValueOnce({
      available: true,
      checked_at: '2026-12-04T00:00:00.000Z',
      sourceHost: 'localhost',
      byUuid: new Map([
        [
          'peer-uuid-1',
          {
            registered: true,
            online: false,
            ip: '',
            address: null,
            last_registration_age_seconds: null,
            banned: true,
            anomaly: null,
          },
        ],
      ]),
    });
    peer.ver = 1_003_090; // 1.3.9
    peer.lastHeartbeat = new Date(Date.now() - 120_000);

    const degraded = await fullService.probe(
      { deviceUuid: 'peer-uuid-1' },
      'actor-1',
    );
    expect(degraded.device).toMatchObject({
      found: true,
      deviceStatus: 'DUPLICATE',
      consoleOnline: false,
      hbbsStatus: 'banned',
      hbbsStatusSource: 'matched',
      version: '1.3.9',
      webrtcCapable: false,
    });

    // When Server Management points to hbbs A while draft probes hbbs B,
    // do not attribute A's presence/ban status to B.
    (peerRepo.count as jest.Mock).mockResolvedValueOnce(1);
    (presence.enrich as jest.Mock).mockResolvedValueOnce({
      available: true,
      checked_at: '2026-12-04T00:00:00.000Z',
      sourceHost: 'hbbs-server-a.internal',
      byUuid: new Map([
        [
          'peer-uuid-1',
          {
            registered: true,
            online: true,
            ip: '1.2.3.4',
            address: null,
            last_registration_age_seconds: 5,
            banned: false,
            anomaly: null,
          },
        ],
      ]),
    });
    const mismatched = await fullService.probe(
      {
        idServerUrl: `ws://127.0.0.1:${wsPort}`,
        deviceUuid: 'peer-uuid-1',
      },
      'actor-1',
    );
    expect(mismatched.device).toMatchObject({
      found: true,
      hbbsStatus: 'unavailable',
      hbbsStatusSource: 'mismatched',
    });
  });

  it('classifies Node 24 Happy Eyeballs AggregateError and musl DNS codes accurately', () => {
    const ipv6Unrouted = Object.assign(new Error('connect EADDRNOTAVAIL ::1'), {
      code: 'EADDRNOTAVAIL',
    });
    const ipv4Refused = Object.assign(
      new Error('connect ECONNREFUSED 127.0.0.1:21118'),
      { code: 'ECONNREFUSED' },
    );
    const agg = new AggregateError([ipv6Unrouted, ipv4Refused], '');
    expect(classifyProbeError(agg)).toBe('connection_refused');
    expect(
      classifyProbeError(
        Object.assign(new Error('dns'), { code: 'EAI_NONAME' }),
      ),
    ).toBe('dns_not_found');
    expect(
      classifyProbeError(
        Object.assign(new Error('dns'), { code: 'EAI_NODATA' }),
      ),
    ).toBe('dns_not_found');
    expect(
      classifyProbeError(
        Object.assign(new Error('tls'), {
          code: 'ERR_TLS_CERT_ALTNAME_INVALID',
        }),
      ),
    ).toBe('tls_error');
  });

  it('rejects a 64-byte private key file during local discovery', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wc-privkey-'));
    try {
      const privKeyPath = join(dir, 'id_ed25519.pub');
      await writeFile(privKeyPath, Buffer.alloc(64, 3).toString('base64'));
      const discovered = await discoverLocalWebClientServer(
        [
          {
            source: 'loopback',
            idServerUrl: `ws://127.0.0.1:${wsPort}`,
            relayServerUrl: `ws://127.0.0.1:${wsPort}`,
          },
        ],
        2000,
        privKeyPath,
      );
      expect(discovered.available).toBe(true);
      expect(discovered.publicKeyReadable).toBe(false);
      expect(discovered.serverPublicKey).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('normalizes deviceUuid, redacts unauthorized device details, and trims blank upstream overrides', async () => {
    const peer = {
      uuid: '12345678-1234-1234-1234-123456789abc',
      id: '998877665',
      status: PeerStatus.ACTIVE,
      deviceGroupGuid: 'group-secret',
      lastHeartbeat: new Date(),
      ver: 1_005_020,
    } as Peer;
    const findOne = jest.fn().mockResolvedValue(peer);
    const count = jest.fn().mockResolvedValue(1);
    const enrich = jest.fn();
    const rbac = {
      getCurrentUser: jest.fn().mockResolvedValue({ isAdmin: false }),
      getPermissionScope: jest.fn().mockResolvedValue({
        global: false,
        deviceGroupGuids: new Set(['group-other']),
      }),
    } as unknown as RbacAuthorizationService;

    const guardedService = new WebClientProbeService(
      {
        getActiveConfig: () => Promise.resolve(stored),
      } as unknown as WebClientSettingsService,
      { issueProbeTicket } as unknown as WebClientGateway,
      { findOne, count } as unknown as Repository<Peer>,
      rbac,
      { enrich } as unknown as DevicePresenceService,
    );

    const res = await guardedService.probe(
      {
        idServerUrl: `ws://127.0.0.1:${wsPort}`,
        idUpstreamUrl: '   ',
        deviceUuid: '12345678-1234-1234-1234-123456789ABC',
      },
      'actor-2',
    );
    expect(findOne).toHaveBeenCalledWith({
      where: { uuid: '12345678-1234-1234-1234-123456789abc' },
    });
    expect(count).not.toHaveBeenCalled();
    expect(enrich).not.toHaveBeenCalled();
    expect(res.idServer.status).toBe('ok');
    expect(res.device).toMatchObject({
      found: true,
      authorized: false,
      id: '',
      consoleOnline: false,
      hbbsStatus: 'unavailable',
      version: '',
      webrtcCapable: false,
    });
  });

  it('reports invalid unified URL even when legacy upstream is valid, and keeps connectivity results when device DB lookup fails', async () => {
    const failingPeerRepo = {
      findOne: jest.fn().mockRejectedValue(new Error('db timeout')),
      count: jest.fn(),
    } as unknown as Repository<Peer>;
    const tolerantService = new WebClientProbeService(
      {
        getActiveConfig: () =>
          Promise.resolve({
            ...stored,
            idUpstreamUrl: `ws://127.0.0.1:${wsPort}`,
            relayUpstreamUrl: `ws://127.0.0.1:${wsPort}`,
          }),
      } as unknown as WebClientSettingsService,
      { issueProbeTicket } as unknown as WebClientGateway,
      failingPeerRepo,
    );

    const res = await tolerantService.probe({
      idServerUrl: 'https://invalid-scheme.example.test/ws',
      idUpstreamUrl: `ws://127.0.0.1:${wsPort}`,
      relayServerUrl: `ws://127.0.0.1:${wsPort}`,
      deviceUuid: '12345678-1234-1234-1234-123456789abc',
    });

    expect(res.idServer.status).toBe('invalid');
    expect(res.relayServer.status).toBe('ok');
    expect(res.gatewayProbe).toEqual(issueProbeTicket.mock.results[0]?.value);
    expect(res.device).toBeUndefined();
  });
});
