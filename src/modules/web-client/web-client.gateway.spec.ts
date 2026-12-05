import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

import { HttpAdapterHost } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import { RbacAuditService } from '../rbac/services/rbac-audit.service';
import { WebClientAuthorizationService } from './web-client-authorization.service';
import {
  WebClientGateway,
  WEB_CLIENT_GATEWAY_LIMITS,
} from './web-client.gateway';
import { WebClientSessionService } from './web-client-session.service';
import { ServerManagementService } from '../server-management/server-management.service';
import { unavailable } from '../../../network/tcp-observation.js';
import type { WebClientGrant } from './web-client-session.service';
import { WebClientService } from './web-client.service';
import type { WebClientSettingsService } from './web-client-settings.service';

// 数据库审计适配器在此注入替身；不加载其 uuid ESM 依赖。网关、会话生命周期和 WS 均是真实实现。
jest.mock('uuid', () => ({ v4: jest.fn() }));

const ORIGIN = 'https://console.example.test';
const KEY = Buffer.alloc(32, 4).toString('base64');
const TARGET = '123456789';
const ACTOR = { id: 'operator', jti: 'private-login-id', isAdmin: false };

function varint(value: number): Buffer {
  const bytes: number[] = [];
  do {
    bytes.push((value & 127) | (value >= 128 ? 128 : 0));
    value = Math.floor(value / 128);
  } while (value);
  return Buffer.from(bytes);
}
function text(field: number, value: string | Buffer): Buffer {
  const bytes = typeof value === 'string' ? Buffer.from(value) : value;
  return Buffer.concat([varint(field * 8 + 2), varint(bytes.length), bytes]);
}
function integer(field: number, value: number): Buffer {
  return Buffer.concat([varint(field * 8), varint(value)]);
}
function punch(target = TARGET, kind = 0): Buffer {
  return text(
    8,
    Buffer.concat([
      text(1, target),
      integer(2, 2),
      text(3, KEY),
      integer(4, kind),
      integer(8, 1),
      text(6, '1.4.9'),
    ]),
  );
}
function requestRelay(uuid: string, target = TARGET, kind = 0): Buffer {
  return text(
    18,
    Buffer.concat([
      text(1, target),
      text(2, uuid),
      text(6, KEY),
      integer(7, kind),
    ]),
  );
}
function received(
  socket: WebSocket,
): Promise<{ bytes: Buffer; binary: boolean }> {
  return new Promise((resolve, reject) => {
    const onClose = () => {
      cleanup();
      reject(new Error('Socket closed before reply'));
    };
    const onMessage = (data: RawData, binary: boolean) => {
      cleanup();
      resolve({
        bytes: Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer),
        binary,
      });
    };
    const cleanup = () => {
      socket.removeListener('close', onClose);
      socket.removeListener('message', onMessage);
    };
    socket.once('close', onClose);
    socket.once('message', onMessage);
  });
}
function closed(socket: WebSocket): Promise<number> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve(1000);
  return new Promise((resolve) =>
    socket.once('close', (code) => resolve(code)),
  );
}
async function listening(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
}
function url(server: Server): string {
  return `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('Web client gateway real WebSocket integration', () => {
  let http: Server;
  let idHttp: Server;
  let relayHttp: Server;
  let idServer: WebSocketServer;
  let relayServer: WebSocketServer;
  let gateway: WebClientGateway;
  let configuration: WebClientService;
  let activeSettings: {
    enabled: boolean;
    webrtcEnabled?: boolean;
    iceServers?: string;
    allowedOrigin?: string;
    serverPublicKey?: string;
    idServerUrl?: string;
    relayServerUrl?: string;
  };
  let sessions: WebClientSessionService;
  let allowed: boolean;
  let idReply: Buffer;
  let uuid: string;
  let idMessages: Buffer[];
  let relayMessages: Buffer[];
  let idConnections: number;
  let relayConnections: number;
  let clients: WebSocket[];
  let validate: jest.Mock;
  let record: jest.Mock;

  beforeEach(async () => {
    allowed = true;
    uuid = randomUUID();
    idReply = text(
      19,
      Buffer.concat([
        text(2, uuid),
        text(3, 'untrusted-advertisement.invalid:21117'),
        text(5, Buffer.alloc(100)),
        text(7, '1.5.0'),
      ]),
    );
    idMessages = [];
    relayMessages = [];
    idConnections = 0;
    relayConnections = 0;
    clients = [];
    http = createServer();
    idHttp = createServer();
    relayHttp = createServer();
    idServer = new WebSocketServer({ server: idHttp });
    relayServer = new WebSocketServer({ server: relayHttp });
    idServer.on('connection', (socket) => {
      idConnections++;
      socket.on('message', (bytes) => {
        idMessages.push(Buffer.from(bytes as Buffer));
        socket.send(idReply, { binary: true });
      });
    });
    relayServer.on('connection', (socket) => {
      relayConnections++;
      let first = true;
      socket.on('message', (bytes) => {
        relayMessages.push(Buffer.from(bytes as Buffer));
        // 首响应和后续数据均当作不透明原生握手/密文，网关不得改变字节。
        socket.send(first ? Buffer.from([0xde, 0xad, 0x00, 0xff]) : bytes, {
          binary: true,
        });
        first = false;
      });
    });
    await listening(idHttp);
    await listening(relayHttp);
    activeSettings = {
      enabled: true,
      allowedOrigin: `${ORIGIN}\nhttp://localhost:21114`,
      serverPublicKey: KEY,
      idServerUrl: url(idHttp),
      relayServerUrl: url(relayHttp),
    };
    configuration = new WebClientService({
      getActiveConfig: () => activeSettings,
    } as unknown as WebClientSettingsService);
    await configuration.onModuleInit();
    validate = jest.fn(() => {
      if (!allowed)
        return Promise.reject(new ForbiddenException('Authorization revoked'));
      return Promise.resolve({
        peer: { uuid: 'registered-peer', id: TARGET },
        expiresAt: Date.now() + 3600_000,
      });
    });
    record = jest.fn().mockResolvedValue(undefined);
    sessions = new WebClientSessionService(
      { validate } as unknown as WebClientAuthorizationService,
      configuration,
      { record } as unknown as RbacAuditService,
    );
    sessions.onModuleInit();
    gateway = new WebClientGateway(
      {
        httpAdapter: { getHttpServer: () => http },
      } as unknown as HttpAdapterHost,
      configuration,
      sessions,
      {
        relayConnection: jest
          .fn()
          .mockResolvedValue(
            unavailable('connection', 'namespace_unobservable'),
          ),
      } as unknown as ServerManagementService,
    );
    gateway.onModuleInit();
    await listening(http);
  });

  afterEach(async () => {
    gateway.onModuleDestroy();
    await sessions.onModuleDestroy();
    for (const socket of [
      ...clients,
      ...idServer.clients,
      ...relayServer.clients,
    ]) {
      socket.on('error', () => {});
      socket.terminate();
    }
    await new Promise<void>((resolve) => idServer.close(() => resolve()));
    await new Promise<void>((resolve) => relayServer.close(() => resolve()));
    for (const server of [http, idHttp, relayHttp])
      await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function connect(
    path = '/api/web-client/socket',
    origin: string | null = ORIGIN,
  ): Promise<WebSocket> {
    const socket = new WebSocket(
      `${url(http)}${path}`,
      origin === null ? {} : { origin },
    );
    clients.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    return socket;
  }
  async function authenticate(ticket: string): Promise<WebSocket> {
    const socket = await connect();
    const reply = received(socket);
    socket.send(JSON.stringify({ ticket }));
    expect(await reply).toEqual({
      bytes: Buffer.from('{"ready":true}'),
      binary: false,
    });
    return socket;
  }
  async function rendezvous(
    grant: WebClientGrant,
    bytes = punch(),
  ): Promise<void> {
    const socket = await authenticate(grant.tickets.rendezvous);
    const reply = received(socket);
    socket.send(bytes);
    expect(await reply).toEqual({ bytes: idReply, binary: true });
    const end = closed(socket);
    socket.close();
    await end;
  }
  async function relay(grant: WebClientGrant): Promise<WebSocket> {
    await rendezvous(grant);
    const socket = await authenticate(grant.tickets.relay);
    const reply = received(socket);
    socket.send(requestRelay(uuid));
    expect(await reply).toEqual({
      bytes: Buffer.from([0xde, 0xad, 0x00, 0xff]),
      binary: true,
    });
    return socket;
  }

  it('observes only the bound desktop relay sending direction; an internal proxy hop is never the entry algorithm', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    await relay(grant);
    const server = (gateway as unknown as { servers: ServerManagementService })
      .servers;
    const result = await gateway.observeNetwork(grant.sessionGuid);
    expect(result.entry.algorithm).toBeNull();
    expect(result.entry.reason).toBe('proxy_unobservable');
    const tuple = jest.mocked(server.relayConnection).mock.calls[0][0];
    expect(tuple.local.port).toBe(
      (relayHttp.address() as { port: number }).port,
    );
    expect(tuple.remote.port).not.toBe(tuple.local.port);
    expect((await gateway.observeNetwork('another-session')).relay.reason).toBe(
      'not_connected',
    );
    expect(server.relayConnection).toHaveBeenCalledTimes(1);
  });
  it('forwards real opaque binary both ways through fixed upstream, with normal rendezvous handoff', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await relay(grant);
    const ciphertext = Buffer.from([0xff, 0x00, 0x80, 0x19, 0x07, 0x41, 0xe7]);
    const reply = received(socket);
    socket.send(ciphertext);
    expect(await reply).toEqual({ bytes: ciphertext, binary: true });
    expect(idConnections).toBe(1);
    expect(relayConnections).toBe(1);
    expect(idMessages).toEqual([punch()]);
    expect(relayMessages).toEqual([requestRelay(uuid), ciphertext]);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'web_client.gateway_open',
        requestId: grant.sessionGuid,
      }),
    );
    const end = closed(socket);
    await sessions.closeGrant(grant.sessionGuid, 'cancelled');
    expect(await end).toBe(1000);
  });

  it.each([
    ['different Origin', '/api/web-client/socket', 'https://attacker.invalid'],
    ['missing Origin', '/api/web-client/socket', null],
    ['query secret', '/api/web-client/socket?ticket=secret', ORIGIN],
  ])(
    'rejects %s before upgrade or upstream use',
    async (_label, path, origin) => {
      await expect(connect(path, origin)).rejects.toThrow('403');
      expect(idConnections + relayConnections).toBe(0);
    },
  );

  it('does not intercept unrelated upgrade routes', async () => {
    let handled = false;
    const other = new WebSocketServer({ noServer: true });
    http.on('upgrade', (request, socket, head) => {
      if (request.url === '/other')
        other.handleUpgrade(request, socket, head, (connection) => {
          handled = true;
          connection.close();
        });
    });
    const socket = await connect('/other');
    await closed(socket);
    expect(handled).toBe(true);
    other.close();
  });

  it.each([
    [
      'duplicate ticket',
      (ticket: string) => `{"ticket":"${ticket}","ticket":"${ticket}"}`,
    ],
    [
      'extra property',
      (ticket: string) => JSON.stringify({ ticket, targetId: 'other' }),
    ],
    [
      'oversized authentication',
      (ticket: string) => `${JSON.stringify({ ticket })}${' '.repeat(4096)}`,
    ],
    ['invalid ticket', () => JSON.stringify({ ticket: 'unknown' })],
  ])('rejects %s in the first frame', async (_label, body) => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await connect();
    const end = closed(socket);
    socket.send(body(grant.tickets.rendezvous));
    await end;
    expect(idConnections + relayConnections).toBe(0);
  });

  it('rejects replayed or expired ticket and premature relay ticket', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const first = await authenticate(grant.tickets.rendezvous);
    const replay = await connect();
    let end = closed(replay);
    replay.send(JSON.stringify({ ticket: grant.tickets.rendezvous }));
    await end;
    const premature = await connect();
    end = closed(premature);
    premature.send(JSON.stringify({ ticket: grant.tickets.relay }));
    await end;
    const expired = await sessions.create(ACTOR, TARGET);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      const socket = await connect();
      end = closed(socket);
      socket.send(JSON.stringify({ ticket: expired.tickets.rendezvous }));
      await end;
    } finally {
      clock.mockRestore();
    }
    first.close();
    expect(idConnections + relayConnections).toBe(0);
  });

  it('rejects binary input before ticket authentication and text after it', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const before = await connect();
    let end = closed(before);
    before.send(punch());
    expect(await end).toBe(1008);
    const after = await authenticate(grant.tickets.rendezvous);
    end = closed(after);
    after.send('{"another":"request"}');
    expect(await end).toBe(1008);
    expect(idConnections + relayConnections).toBe(0);
  });

  it.each([
    ['different target', punch('987654321')],
    ['file purpose mismatch', punch(TARGET, 1)],
    ['PORT_FORWARD mismatch', punch(TARGET, 2)],
    [
      'different message oneof',
      requestRelay('12345678-1234-1234-1234-123456789012'),
    ],
    ['duplicate oneof', Buffer.concat([punch(), punch()])],
  ])('rejects rendezvous %s before contacting hbbs', async (_label, bytes) => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await authenticate(grant.tickets.rendezvous);
    const end = closed(socket);
    socket.send(bytes);
    await end;
    expect(idConnections).toBe(0);
  });

  it('rejects a second ID query and closes all channels for that grant', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await authenticate(grant.tickets.rendezvous);
    const reply = received(socket);
    socket.send(punch());
    await reply;
    const end = closed(socket);
    socket.send(punch('987654321'));
    await end;
    expect(idMessages).toEqual([punch()]);
    await expect(sessions.consumeTicket(grant.tickets.relay)).rejects.toThrow();
  });

  it.each(['uuid', 'target', 'kind'])(
    'rejects mismatched relay %s before contacting hbbr',
    async (changed) => {
      const grant = await sessions.create(ACTOR, TARGET);
      await rendezvous(grant);
      const socket = await authenticate(grant.tickets.relay);
      const end = closed(socket);
      socket.send(
        requestRelay(
          changed === 'uuid' ? randomUUID() : uuid,
          changed === 'target' ? '987654321' : TARGET,
          changed === 'kind' ? 1 : 0,
        ),
      );
      expect(await end).toBe(1008);
      expect(relayConnections).toBe(0);
    },
  );

  it.each([
    ['offline', text(11, integer(3, 2))],
    ['identity refused', text(11, integer(3, 3))],
    ['permission refused', text(19, text(6, 'denied'))],
  ])(
    'delivers official %s reply before graceful channel close and ends the grant',
    async (_label, replyBytes) => {
      idReply = replyBytes;
      const grant = await sessions.create(ACTOR, TARGET);
      const socket = await authenticate(grant.tickets.rendezvous);
      const reply = received(socket);
      const end = closed(socket);
      socket.send(punch());
      expect(await reply).toEqual({ bytes: replyBytes, binary: true });
      await end;
      await expect(
        sessions.consumeTicket(grant.tickets.relay),
      ).rejects.toThrow();
      expect(relayConnections).toBe(0);
    },
  );

  it('closes an active relay on service-side role revocation', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await relay(grant);
    const end = closed(socket);
    allowed = false;
    await sessions.revalidateSessions();
    expect(await end).toBe(4403);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'web_client.session_ended',
        afterState: expect.objectContaining({
          reason: 'authorization_revoked',
          source: 'server',
        }),
      }),
    );
    expect(relayMessages).toHaveLength(1);
  });

  it('does not revive a grant cancelled while ticket authorization is awaiting the database', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    let release: (() => void) | undefined;
    validate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              peer: { uuid: 'registered-peer', id: TARGET },
              expiresAt: Date.now() + 3600_000,
            });
        }),
    );
    const socket = await connect();
    const end = closed(socket);
    socket.send(JSON.stringify({ ticket: grant.tickets.rendezvous }));
    while (!release) await new Promise((resolve) => setImmediate(resolve));
    await sessions.closeGrant(grant.sessionGuid, 'cancelled');
    release();
    await end;
    expect(idConnections + relayConnections).toBe(0);
  });

  it('closes desktop and actual file channels together when the parent is ended', async () => {
    const desktop = await sessions.create(ACTOR, TARGET);
    const desktopSocket = await relay(desktop);
    uuid = randomUUID();
    idReply = text(
      19,
      Buffer.concat([
        text(2, uuid),
        text(5, Buffer.alloc(100)),
        text(7, '1.5.0'),
      ]),
    );
    const file = await sessions.createFile(ACTOR, desktop.sessionGuid);
    await rendezvous(file, punch(TARGET, 1));
    const fileSocket = await authenticate(file.tickets.relay);
    const response = received(fileSocket);
    fileSocket.send(requestRelay(uuid, TARGET, 1));
    expect(await response).toEqual({
      bytes: Buffer.from([0xde, 0xad, 0x00, 0xff]),
      binary: true,
    });
    const desktopEnd = closed(desktopSocket);
    const fileEnd = closed(fileSocket);
    await sessions.closeGrant(desktop.sessionGuid, 'cancelled');
    expect(await desktopEnd).toBe(1000);
    expect(await fileEnd).toBe(1000);
    expect(relayConnections).toBe(2);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        targetGuid: file.sessionGuid,
        afterState: expect.objectContaining({
          parentGuid: desktop.sessionGuid,
          reason: 'parent_closed',
        }),
      }),
    );
  });

  it('closes the actual relay with 4401 when its login is revoked', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await relay(grant);
    const end = closed(socket);
    validate.mockRejectedValueOnce(new UnauthorizedException('Token revoked'));
    await sessions.revalidateSessions();
    expect(await end).toBe(4401);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: expect.objectContaining({
          reason: 'authentication_revoked',
        }),
      }),
    );
  });

  it('does not revive a relay cancelled while its opening audit is pending', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    await rendezvous(grant);
    let release: (() => void) | undefined;
    record.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const socket = await authenticate(grant.tickets.relay);
    const end = closed(socket);
    socket.send(requestRelay(uuid));
    while (!release) await new Promise((resolve) => setImmediate(resolve));
    await sessions.closeGrant(grant.sessionGuid, 'cancelled');
    release();
    await end;
    expect(relayMessages).toHaveLength(0);
  });

  it('rejects a UUID reused by a different grant without closing the first relay', async () => {
    const first = await sessions.create(ACTOR, TARGET);
    const firstSocket = await relay(first);
    const second = await sessions.create(ACTOR, TARGET);
    const socket = await authenticate(second.tickets.rendezvous);
    const end = closed(socket);
    socket.send(punch());
    expect(await end).toBe(1008);
    expect(firstSocket.readyState).toBe(WebSocket.OPEN);
    expect(relayConnections).toBe(1);
  });

  it('ends the grant on an actual upstream relay close', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await relay(grant);
    const end = closed(socket);
    [...relayServer.clients][0].close();
    expect(await end).toBe(1000);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        targetGuid: grant.sessionGuid,
        afterState: expect.objectContaining({ reason: 'upstream_closed' }),
      }),
    );
  });

  it('rejects a real frame above the 8 MiB message ceiling', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await relay(grant);
    const end = closed(socket);
    socket.send(Buffer.alloc(WEB_CLIENT_GATEWAY_LIMITS.messageBytes + 1));
    expect(await end).toBe(1009);
    expect(relayMessages).toHaveLength(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: expect.objectContaining({ reason: 'overloaded' }),
      }),
    );
  });

  it('does not forward the relay handshake when the server audit cannot be stored', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    await rendezvous(grant);
    record.mockImplementation((entry: { action: string }) => {
      if (entry.action === 'web_client.gateway_open')
        return Promise.reject(new Error('audit unavailable'));
      return Promise.resolve(undefined);
    });
    const socket = await authenticate(grant.tickets.relay);
    const end = closed(socket);
    socket.send(requestRelay(uuid));
    await end;
    expect(relayMessages).toHaveLength(0);
  });

  it('bounds backpressure without queuing or forwarding the rejected frame', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await relay(grant);
    const channels = (
      gateway as unknown as {
        channels: Set<{ upstream?: WebSocket; claim?: { phase: string } }>;
      }
    ).channels;
    const upstream = [...channels].find(
      (channel) => channel.claim?.phase === 'relay',
    )!.upstream!;
    Object.defineProperty(upstream, 'bufferedAmount', {
      get: () => WEB_CLIENT_GATEWAY_LIMITS.bufferedBytes,
    });
    const end = closed(socket);
    socket.send(Buffer.from([1]));
    await end;
    expect(relayMessages).toHaveLength(1);
  });

  it('caps sockets before authentication and times out an unauthed socket', async () => {
    for (let i = 0; i < WEB_CLIENT_GATEWAY_LIMITS.unauthenticatedSockets; i++)
      await connect();
    await expect(connect()).rejects.toThrow('403');
    await closed(clients[0]);
    expect(idConnections + relayConnections).toBe(0);
  }, 8000);

  it('accepts secondary configured loopback origin for real sessions', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const socket = await connect(
      '/api/web-client/socket',
      'http://localhost:21114',
    );
    const reply = received(socket);
    socket.send(JSON.stringify({ ticket: grant.tickets.rendezvous }));
    expect(await reply).toEqual({
      bytes: Buffer.from('{"ready":true}'),
      binary: false,
    });
    const end = closed(socket);
    socket.close();
    await end;
  });

  it('allows single-use admin gateway probe even while web client is disabled and never opens upstream', async () => {
    activeSettings = { enabled: false };
    await configuration.refresh();
    await expect(connect('/api/web-client/socket', ORIGIN)).rejects.toThrow(
      '403',
    );

    const draftOrigin = 'https://draft.example.test';
    const probe = gateway.issueProbeTicket([draftOrigin]);
    const socket = await connect(probe.gatewayPath, draftOrigin);
    const reply = received(socket);
    const end = closed(socket);
    socket.send(JSON.stringify({ probe: probe.ticket }));
    const frame = await reply;
    expect(frame.binary).toBe(false);
    expect(JSON.parse(frame.bytes.toString('utf8'))).toEqual({
      probe: 'ok',
      origin: draftOrigin,
      entryDirect: false,
    });
    expect(await end).toBe(1000);
    expect(idConnections + relayConnections).toBe(0);

    // Ticket is single-use: subsequent upgrade for the draft origin is rejected.
    await expect(
      connect('/api/web-client/socket', draftOrigin),
    ).rejects.toThrow('403');
  });

  it('prevents a draft probe origin from authorizing a real session ticket', async () => {
    const grant = await sessions.create(ACTOR, TARGET);
    const draftOrigin = 'https://draft-only.example.test';
    gateway.issueProbeTicket([draftOrigin]);
    const socket = await connect('/api/web-client/socket', draftOrigin);
    const end = closed(socket);
    socket.send(JSON.stringify({ ticket: grant.tickets.rendezvous }));
    expect(await end).toBe(4403);
    expect(idConnections + relayConnections).toBe(0);
  });

  it('rejects cross-origin probe ticket use, ticket replay on an allowed origin, and malformed probe frames', async () => {
    const draftOrigin = 'https://draft-cross.example.test';
    const probe = gateway.issueProbeTicket([draftOrigin]);

    // Presenting draft-bound ticket from configured ORIGIN fails 4403 and burns the ticket.
    const draftSocket = await connect('/api/web-client/socket', draftOrigin);
    const draftEnd = closed(draftSocket);
    const wrongOriginSocket = await connect('/api/web-client/socket', ORIGIN);
    const wrongEnd = closed(wrongOriginSocket);
    wrongOriginSocket.send(JSON.stringify({ probe: probe.ticket }));
    expect(await wrongEnd).toBe(4403);

    // Presenting the burned original ticket on its allowed draftOrigin also fails 4403.
    draftSocket.send(JSON.stringify({ probe: probe.ticket }));
    expect(await draftEnd).toBe(4403);

    // Replaying a successfully redeemed ticket on the same allowed origin also fails 4403.
    const replayProbe = gateway.issueProbeTicket([ORIGIN]);
    const first = await connect('/api/web-client/socket', ORIGIN);
    const firstEnd = closed(first);
    first.send(JSON.stringify({ probe: replayProbe.ticket }));
    expect(await firstEnd).toBe(1000);

    const replay = await connect('/api/web-client/socket', ORIGIN);
    const replayEnd = closed(replay);
    replay.send(JSON.stringify({ probe: replayProbe.ticket }));
    expect(await replayEnd).toBe(4403);

    // Malformed probe frame closes with protocol error 1008.
    const badFrame = await connect('/api/web-client/socket', ORIGIN);
    const badEnd = closed(badFrame);
    badFrame.send(JSON.stringify({ probe: 12345 }));
    expect(await badEnd).toBe(1008);
    expect(idConnections + relayConnections).toBe(0);
  });

  it('enforces webrtcEnabled policy on SDP/ICE signaling, retains grant when P2P wins over relay, and revokes via checkActive when disabled', async () => {
    const sdpPunch = text(
      8,
      Buffer.concat([
        text(1, TARGET),
        integer(2, 2),
        text(3, KEY),
        integer(4, 0),
        integer(8, 1),
        text(6, '1.4.9'),
        text(12, 'v=0\r\no=- 1 2 IN IP4 127.0.0.1'),
      ]),
    );
    const browserIce = text(
      29,
      text(4, 'candidate:1 1 UDP 1 192.0.2.1 50000 typ host'),
    );
    const upstreamIce = text(
      29,
      text(4, 'candidate:2 1 UDP 1 198.51.100.2 60000 typ srflx'),
    );

    // 1. With webrtcEnabled=false (default), SDP offer is rejected (1008) before opening upstream.
    const disabledGrant = await sessions.create(ACTOR, TARGET);
    const blockedWs = await authenticate(disabledGrant.tickets.rendezvous);
    const blockedEnd = closed(blockedWs);
    blockedWs.send(sdpPunch, { binary: true });
    expect(await blockedEnd).toBe(1008);
    expect(idConnections).toBe(0);

    // 2. Enable WebRTC and configure upstream to reply with webrtc_sdp_answer + echo ICE.
    activeSettings = { ...activeSettings, webrtcEnabled: true };
    await configuration.refresh();
    idReply = text(
      19,
      Buffer.concat([
        text(2, uuid),
        text(3, 'untrusted-advertisement.invalid:21117'),
        text(5, Buffer.alloc(100)),
        text(7, '1.5.2'),
        text(12, 'v=0\r\na=setup:active'),
      ]),
    );
    idServer.removeAllListeners('connection');
    idServer.on('connection', (socket) => {
      idConnections++;
      let first = true;
      socket.on('message', (bytes) => {
        idMessages.push(Buffer.from(bytes as Buffer));
        if (first) {
          first = false;
          socket.send(idReply, { binary: true });
        } else {
          socket.send(upstreamIce, { binary: true });
        }
      });
    });

    const grant = await sessions.create(ACTOR, TARGET);
    const rdvWs = await authenticate(grant.tickets.rendezvous);
    rdvWs.send(sdpPunch, { binary: true });
    const answerFrame = await received(rdvWs);
    expect(answerFrame.bytes.equals(idReply)).toBe(true);

    // Bidirectional trickle ICE passes through rendezvous in 'ice' stage.
    rdvWs.send(browserIce, { binary: true });
    const echoedIce = await received(rdvWs);
    expect(echoedIce.bytes.equals(upstreamIce)).toBe(true);

    // Parallel relay leg opens, then browser notifies Console that P2P won BEFORE closing relay WS.
    const relayWs = await authenticate(grant.tickets.relay);
    relayWs.send(requestRelay(uuid), { binary: true });
    expect((await received(relayWs)).bytes).toEqual(
      Buffer.from([0xde, 0xad, 0x00, 0xff]),
    );
    await expect(
      sessions.markWebRtcOpen(ACTOR, grant.sessionGuid),
    ).resolves.toEqual({ active: true });
    expect(sessions.isWebRtcActive(grant.sessionGuid)).toBe(true);

    // Closing losing relay WS and finished rendezvous WS retains active P2P grant.
    const relayClosed = closed(relayWs);
    const rdvClosed = closed(rdvWs);
    relayWs.close();
    rdvWs.close();
    await Promise.all([relayClosed, rdvClosed]);
    await new Promise((r) => setTimeout(r, 30));

    await expect(
      sessions.checkActive(ACTOR, grant.sessionGuid),
    ).resolves.toEqual({ active: true, transport: 'webrtc' });

    // Non-ICE packet during 'ice' stage on a new WebRTC session is still rejected with 1008.
    const uuid2 = randomUUID();
    idReply = text(
      19,
      Buffer.concat([
        text(2, uuid2),
        text(5, Buffer.alloc(100)),
        text(7, '1.5.2'),
        text(12, 'v=0\r\na=setup:active'),
      ]),
    );
    const badIceGrant = await sessions.create(ACTOR, TARGET);
    const badRdv = await authenticate(badIceGrant.tickets.rendezvous);
    badRdv.send(sdpPunch, { binary: true });
    await received(badRdv);
    const badRdvClosed = closed(badRdv);
    badRdv.send(punch('999999999'), { binary: true });
    expect(await badRdvClosed).toBe(1008);

    // Disabling WebRTC globally revokes active P2P session on next checkActive!
    activeSettings = { ...activeSettings, webrtcEnabled: false };
    await configuration.refresh();
    await expect(
      sessions.checkActive(ACTOR, grant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 3. Live webrtcEnabled: true -> false toggle cuts off in-flight ICE signaling immediately.
    activeSettings = { ...activeSettings, webrtcEnabled: true };
    await configuration.refresh();
    const uuid3 = randomUUID();
    idReply = text(
      19,
      Buffer.concat([
        text(2, uuid3),
        text(5, Buffer.alloc(100)),
        text(7, '1.5.2'),
        text(12, 'v=0\r\na=setup:active'),
      ]),
    );
    const liveToggleGrant = await sessions.create(ACTOR, TARGET);
    const liveRdv = await authenticate(liveToggleGrant.tickets.rendezvous);
    liveRdv.send(sdpPunch, { binary: true });
    await received(liveRdv);
    activeSettings = { ...activeSettings, webrtcEnabled: false };
    await configuration.refresh();
    const liveRdvClosed = closed(liveRdv);
    liveRdv.send(browserIce, { binary: true });
    expect(await liveRdvClosed).toBe(4403);

    // 4. Early upstream relay close DURING WebRTC signaling race (before markWebRtcOpen)
    //    must only retire the relay branch so P2P takeover still succeeds!
    activeSettings = { ...activeSettings, webrtcEnabled: true };
    await configuration.refresh();
    const uuid4 = randomUUID();
    idReply = text(
      19,
      Buffer.concat([
        text(2, uuid4),
        text(5, Buffer.alloc(100)),
        text(7, '1.5.2'),
        text(12, 'v=0\r\na=setup:active'),
      ]),
    );
    const raceGrant = await sessions.create(ACTOR, TARGET);
    const raceRdv = await authenticate(raceGrant.tickets.rendezvous);
    raceRdv.send(sdpPunch, { binary: true });
    await received(raceRdv);
    const raceRelay = await authenticate(raceGrant.tickets.relay);
    raceRelay.send(requestRelay(uuid4), { binary: true });
    await received(raceRelay);
    // Simulate upstream hbbr closing BEFORE P2P calls markWebRtcOpen.
    const raceRelayEnd = closed(raceRelay);
    for (const upstreamSock of relayServer.clients) {
      upstreamSock.close();
    }
    await raceRelayEnd;
    await new Promise((r) => setTimeout(r, 30));
    // Grant must survive so the competing P2P branch can still take over.
    await expect(
      sessions.markWebRtcOpen(ACTOR, raceGrant.sessionGuid),
    ).resolves.toEqual({ active: true });
    await expect(
      sessions.checkActive(ACTOR, raceGrant.sessionGuid),
    ).resolves.toEqual({ active: true, transport: 'webrtc' });
    raceRdv.close();

    // 5. Abrupt relay teardown AFTER WebRTC takeover keeps the live P2P grant alive.
    const uuid5 = randomUUID();
    idReply = text(
      19,
      Buffer.concat([
        text(2, uuid5),
        text(5, Buffer.alloc(100)),
        text(7, '1.5.2'),
        text(12, 'v=0\r\na=setup:active'),
      ]),
    );
    const p2pGrant = await sessions.create(ACTOR, TARGET);
    const p2pRdv = await authenticate(p2pGrant.tickets.rendezvous);
    p2pRdv.send(sdpPunch, { binary: true });
    await received(p2pRdv);
    const p2pRelay = await authenticate(p2pGrant.tickets.relay);
    p2pRelay.send(requestRelay(uuid5), { binary: true });
    await received(p2pRelay);
    await sessions.markWebRtcOpen(ACTOR, p2pGrant.sessionGuid);
    const p2pRelayEnd = closed(p2pRelay);
    p2pRelay.terminate();
    await p2pRelayEnd;
    await new Promise((r) => setTimeout(r, 30));
    await expect(
      sessions.checkActive(ACTOR, p2pGrant.sessionGuid),
    ).resolves.toEqual({ active: true, transport: 'webrtc' });
    p2pRdv.close();

    // 6. Upstream IceCandidate arriving BEFORE RelayResponse must be validated
    //    and forwarded instead of terminating the rendezvous handshake.
    const uuid6 = randomUUID();
    const preIce = text(
      29,
      Buffer.concat([
        text(3, 'sha-256 pre-reply-key'),
        text(
          4,
          '{"candidate":"candidate:early 1 udp 1 10.0.0.2 5000 typ host"}',
        ),
      ]),
    );
    const lateReply = text(
      19,
      Buffer.concat([
        text(2, uuid6),
        text(5, Buffer.alloc(100)),
        text(7, '1.5.3'),
        text(12, 'webrtc://answer'),
      ]),
    );
    idReply = preIce;
    idServer.once('connection', (socket: WebSocket) => {
      socket.once('message', () => {
        socket.send(lateReply, { binary: true });
      });
    });
    const preGrant = await sessions.create(ACTOR, TARGET);
    const preRdv = await authenticate(preGrant.tickets.rendezvous);
    const receivedFrames: Buffer[] = [];
    const twoFrames = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 2000);
      preRdv.on('message', (data) => {
        receivedFrames.push(Buffer.from(data as Buffer));
        if (receivedFrames.length === 2) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    preRdv.send(sdpPunch, { binary: true });
    await twoFrames;
    expect(receivedFrames[0]).toEqual(preIce);
    expect(receivedFrames[1]).toEqual(lateReply);
    preRdv.close();
  });
});
