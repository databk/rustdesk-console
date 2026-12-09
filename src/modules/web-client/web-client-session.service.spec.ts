import 'reflect-metadata';
import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { WebClientService } from './web-client.service';
import type { WebClientSettingsService } from './web-client-settings.service';
import {
  WebClientAuthorizationService,
  type WebClientActor,
} from './web-client-authorization.service';
import { WebClientController } from './web-client.controller';
import { DeviceThrottlerGuard } from '../../common/guards/device-throttler.guard';
import { Reflector } from '@nestjs/core';
import { ThrottlerStorageService } from '@nestjs/throttler';
import type { ExecutionContext } from '@nestjs/common';
import { WebClientSessionService } from './web-client-session.service';
import { RbacAuditService } from '../rbac/services/rbac-audit.service';
import {
  WebClientEventDto,
  WebClientSessionDto,
  WebClientEmptyBodyPipe,
} from './dto/web-client.dto';

jest.mock('uuid', () => ({
  v4: jest.requireActual<typeof import('node:crypto')>('node:crypto')
    .randomUUID,
}));

describe('WebClientSessionService 票据、撤权和来源审计', () => {
  let service: WebClientSessionService;
  let config: WebClientService;
  let configuration: Record<string, string>;
  let authorization: { validate: jest.Mock; requireDisconnect: jest.Mock };
  let audit: { record: jest.Mock };
  const actor = { id: 'operator', jti: 'session-jti' };

  beforeEach(async () => {
    jest.useFakeTimers({ now: new Date('2026-10-10T00:00:00Z') });
    configuration = {
      WEB_CLIENT_ENABLED: 'true',
      WEB_CLIENT_ALLOWED_ORIGIN: 'https://console.example.com',
      WEB_CLIENT_ID_SERVER_URL: 'wss://console.example.com/ws/id',
      WEB_CLIENT_RELAY_SERVER_URL: 'wss://console.example.com/ws/relay',
      WEB_CLIENT_SERVER_PUBLIC_KEY: Buffer.alloc(32, 7).toString('base64'),
    };
    config = new WebClientService({
      getActiveConfig: () => ({
        enabled: configuration.WEB_CLIENT_ENABLED === 'true',
        webrtcEnabled: configuration.WEB_CLIENT_WEBRTC_ENABLED === 'true',
        iceServers: configuration.WEB_CLIENT_ICE_SERVERS || undefined,
        idServerUrl: configuration.WEB_CLIENT_ID_SERVER_URL || undefined,
        relayServerUrl: configuration.WEB_CLIENT_RELAY_SERVER_URL || undefined,
        serverPublicKey:
          configuration.WEB_CLIENT_SERVER_PUBLIC_KEY || undefined,
        allowedOrigin: configuration.WEB_CLIENT_ALLOWED_ORIGIN || undefined,
        idUpstreamUrl: configuration.WEB_CLIENT_ID_UPSTREAM_URL || undefined,
        relayUpstreamUrl:
          configuration.WEB_CLIENT_RELAY_UPSTREAM_URL || undefined,
      }),
    } as unknown as WebClientSettingsService);
    await config.onModuleInit();
    authorization = {
      validate: jest.fn().mockImplementation(() => ({
        peer: { uuid: 'peer-1' },
        expiresAt: Date.now() + 3_600_000,
      })),
      requireDisconnect: jest.fn().mockResolvedValue(undefined),
    };
    audit = { record: jest.fn().mockResolvedValue({}) };
    service = new WebClientSessionService(
      authorization as unknown as WebClientAuthorizationService,
      config,
      audit as unknown as RbacAuditService,
    );
  });
  afterEach(async () => {
    await service.onModuleDestroy();
    jest.useRealTimers();
  });

  async function open() {
    const grant = await service.create(actor, '123456789');
    const rendezvous = await service.consumeTicket(grant.tickets.rendezvous);
    expect(rendezvous).toMatchObject({
      sessionGuid: grant.sessionGuid,
      targetId: '123456789',
      kind: 'desktop',
      phase: 'rendezvous',
    });
    service.bindRelay(
      grant.sessionGuid,
      'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
    );
    await service.consumeTicket(grant.tickets.relay);
    await service.markRelayOpen(grant.sessionGuid);
    return grant;
  }

  it('连接监测仅允许当前登录自己的已建立桌面会话，并即时复验权限', async () => {
    const grant = await open();
    await expect(
      service.requireOwnedActive(actor, grant.sessionGuid),
    ).resolves.toBeUndefined();
    for (const other of [
      { ...actor, id: 'another' },
      { ...actor, jti: 'another-login' },
    ])
      await expect(
        service.requireOwnedActive(other, grant.sessionGuid),
      ).rejects.toBeInstanceOf(ForbiddenException);
    authorization.validate.mockRejectedValueOnce(
      new ForbiddenException('Revoked'),
    );
    await expect(
      service.requireOwnedActive(actor, grant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.requireOwnedActive(actor, grant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('未建立的会话无法读取连接算法', async () => {
    const grant = await service.create(actor, '123456789');
    await expect(
      service.requireOwnedActive(actor, grant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('票据先原子消费再校验，两个同时消费最多一个成功且不记录秘密', async () => {
    const grant = await service.create(actor, ' 123 456 789 ');
    const results = await Promise.allSettled([
      service.consumeTicket(grant.tickets.rendezvous),
      service.consumeTicket(grant.tickets.rendezvous),
    ]);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(
      1,
    );
    await expect(service.consumeTicket(grant.tickets.relay)).rejects.toThrow(
      'Relay has not been bound',
    );
    const serialized = JSON.stringify(audit.record.mock.calls);
    expect(serialized).not.toContain(grant.tickets.relay);
    expect(serialized).not.toContain(grant.tickets.rendezvous);
    expect(serialized).not.toContain(actor.jti);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'web_client.request_allowed',
        actorUserGuid: actor.id,
        requestId: grant.sessionGuid,
        afterState: expect.objectContaining({
          source: 'server',
          targetId: '123456789',
        }),
      }),
    );
  });

  it('60 秒票据过期，120 秒未建立中继回收，结束只记一次', async () => {
    const grant = await service.create(actor, '123456789');
    const close = jest.fn();
    service.attach(grant.sessionGuid, close);
    jest.advanceTimersByTime(60_001);
    await expect(
      service.consumeTicket(grant.tickets.rendezvous),
    ).rejects.toThrow('expired');
    jest.advanceTimersByTime(60_000);
    await service.revalidateSessions();
    await service.closeGrant(grant.sessionGuid, 'pending_expired');
    expect(close).toHaveBeenCalledTimes(1);
    expect(
      audit.record.mock.calls.filter(
        ([event]) => event.action === 'web_client.session_ended',
      ),
    ).toHaveLength(1);
  });

  it('准许日志不可用时不给可消费授权', async () => {
    audit.record.mockRejectedValue(
      new Error('database unavailable secret=not-for-log'),
    );
    await expect(service.create(actor, '123456789')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(
      (service as unknown as { sessions: Map<string, unknown> }).sessions.size,
    ).toBe(0);
  });

  it('准许日志等待期间取消应用，迟到结果不重开会话', async () => {
    let resolveAudit!: () => void;
    audit.record.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveAudit = resolve;
        }),
    );
    const creating = service.create(actor, '123456789');
    await jest.advanceTimersByTimeAsync(0);
    await service.onModuleDestroy();
    resolveAudit();
    await expect(creating).rejects.toThrow('no longer available');
  });

  it('单账号并发创建限额也计算等待 DB 的申请', async () => {
    let resolveValidation!: (value: unknown) => void;
    const validation = new Promise((resolve) => {
      resolveValidation = resolve;
    });
    authorization.validate.mockReturnValue(validation);
    const pending = Array.from({ length: 8 }, () =>
      service.create(actor, '123456789'),
    );
    await expect(service.create(actor, '123456789')).rejects.toMatchObject({
      status: 429,
    });
    resolveValidation({
      peer: { uuid: 'peer-1' },
      expiresAt: Date.now() + 3_600_000,
    });
    await Promise.all(pending);
  });

  it('消费校验等待期间 grant 关闭，迟到 claim 不能重新使用', async () => {
    const grant = await service.create(actor, '123456789');
    let resolveValidation!: (value: unknown) => void;
    authorization.validate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveValidation = resolve;
        }),
    );
    const claim = service.consumeTicket(grant.tickets.rendezvous);
    await service.closeGrant(grant.sessionGuid, 'cancelled');
    resolveValidation({
      peer: { uuid: 'peer-1' },
      expiresAt: Date.now() + 3_600_000,
    });
    await expect(claim).rejects.toBeInstanceOf(ForbiddenException);
    expect(() => service.attach(grant.sessionGuid, jest.fn())).toThrow();
  });

  it('不同账号仍共享256授权全局上限，关闭后释放额度', async () => {
    let first!: Awaited<ReturnType<typeof service.create>>;
    for (let index = 0; index < 256; index++) {
      const grant = await service.create(
        { id: `user-${Math.floor(index / 8)}`, jti: `login-${index}` },
        '123456789',
      );
      if (!index) first = grant;
    }
    await expect(
      service.create({ id: 'another-user', jti: 'another-login' }, '123456789'),
    ).rejects.toMatchObject({ status: 429 });
    await service.closeGrant(first.sessionGuid, 'cancelled');
    await expect(
      service.create({ id: 'another-user', jti: 'another-login' }, '123456789'),
    ).resolves.toMatchObject({ gatewayPath: '/api/web-client/socket' });
  });

  it('活跃授权不超过8小时，且被登录 token 的期限进一步收紧', async () => {
    authorization.validate.mockResolvedValue({
      peer: { uuid: 'peer-1' },
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    });
    const grant = await service.create(actor, '123456789');
    expect(Date.parse(grant.expiresAt) - Date.now()).toBe(8 * 60 * 60 * 1000);
    service.bindRelay(
      grant.sessionGuid,
      'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
    );
    await service.markRelayOpen(grant.sessionGuid);
    const close = jest.fn();
    service.attach(grant.sessionGuid, close);
    authorization.validate.mockResolvedValue({
      peer: { uuid: 'peer-1' },
      expiresAt: Date.now() + 1000,
    });
    await service.ensureValid(grant.sessionGuid);
    jest.advanceTimersByTime(1001);
    await service.revalidateSessions();
    expect(close).toHaveBeenCalledWith('expired');
  });

  it.each(['role', 'token', 'configuration', 'upstream', 'origin'] as const)(
    '活跃会话因 %s 变化从服务端关闭，鉴权异常 fail closed',
    async (reason) => {
      const grant = await open();
      const close = jest.fn();
      service.attach(grant.sessionGuid, close);
      if (reason === 'role')
        authorization.validate.mockRejectedValue(new ForbiddenException());
      if (reason === 'token')
        authorization.validate.mockRejectedValue(new UnauthorizedException());
      if (reason === 'configuration')
        configuration.WEB_CLIENT_ENABLED = 'false';
      if (reason === 'upstream')
        configuration.WEB_CLIENT_ID_UPSTREAM_URL = 'ws://another-hbbs:21118';
      if (reason === 'origin')
        configuration.WEB_CLIENT_ALLOWED_ORIGIN = 'https://other.example.com';
      await config.refresh();
      await service.revalidateSessions();
      expect(close).toHaveBeenCalledWith(
        reason === 'token' ? 'authentication_revoked' : 'authorization_revoked',
      );
      await expect(
        service.consumeTicket(grant.tickets.relay),
      ).rejects.toThrow();
    },
  );

  it('父桌面关闭同步结束文件子会话，不能跨操作者申请或借文件再次派生', async () => {
    const parent = await open();
    await expect(
      service.createFile(
        { id: 'someone-else', jti: 'other' },
        parent.sessionGuid,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const files = await service.createFile(actor, parent.sessionGuid);
    await expect(
      service.createFile(actor, files.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const close = jest.fn();
    service.attach(files.sessionGuid, close);
    await service.end(actor, parent.sessionGuid);
    expect(close).toHaveBeenCalledWith('parent_closed');
    await expect(
      service.consumeTicket(files.tickets.rendezvous),
    ).rejects.toThrow();
    expect(
      audit.record.mock.calls.filter(
        ([event]) => event.action === 'web_client.session_ended',
      ),
    ).toHaveLength(2);
  });

  it('摄像头会话返回 kind=camera，不能派生文件子会话，且已建立后支持 requireOwnedActive 质量观察', async () => {
    const camera = await service.create(actor, '123456789', 'camera');
    expect(camera.kind).toBe('camera');
    service.bindRelay(
      camera.sessionGuid,
      'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
    );
    await service.markRelayOpen(camera.sessionGuid);
    await expect(
      service.createFile(actor, camera.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.requireOwnedActive(actor, camera.sessionGuid),
    ).resolves.toBeUndefined();
    await service.end(actor, camera.sessionGuid);
  });

  it('慢审计不能拖延任何子文件通道的立即关闭', async () => {
    const parent = await open();
    const first = await service.createFile(actor, parent.sessionGuid);
    const second = await service.createFile(actor, parent.sessionGuid);
    const callbacks = [jest.fn(), jest.fn(), jest.fn()];
    service.attach(parent.sessionGuid, callbacks[0]);
    service.attach(first.sessionGuid, callbacks[1]);
    service.attach(second.sessionGuid, callbacks[2]);
    let resolveAudit!: () => void;
    audit.record.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveAudit = resolve;
        }),
    );
    const ending = service.end(actor, parent.sessionGuid);
    expect(callbacks[0]).toHaveBeenCalledWith('cancelled');
    expect(callbacks[1]).toHaveBeenCalledWith('parent_closed');
    expect(callbacks[2]).toHaveBeenCalledWith('parent_closed');
    await jest.advanceTimersByTimeAsync(0);
    resolveAudit();
    await ending;
  });

  it('挂起的数据库复验5秒后关闭全部通道，底层返回只解除健康门禁，不复活旧grant', async () => {
    const parent = await open();
    const child = await service.createFile(actor, parent.sessionGuid);
    const independent = await service.create(
      { id: 'another-actor', jti: 'another-login' },
      '987654321',
    );
    const closes = [jest.fn(), jest.fn(), jest.fn()];
    service.attach(parent.sessionGuid, closes[0]);
    service.attach(child.sessionGuid, closes[1]);
    service.attach(independent.sessionGuid, closes[2]);
    let resolveValidation!: (value: unknown) => void;
    authorization.validate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveValidation = resolve;
        }),
    );
    const checking = service.revalidateSessions();
    await jest.advanceTimersByTimeAsync(4999);
    expect(closes.every((close) => close.mock.calls.length === 0)).toBe(true);
    await jest.advanceTimersByTimeAsync(1);
    await checking;
    for (const close of closes)
      expect(close).toHaveBeenCalledWith('verification_timeout');
    await expect(service.create(actor, '123456789')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    resolveValidation({
      peer: { uuid: 'peer-1' },
      expiresAt: Date.now() + 3_600_000,
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(() => service.attach(parent.sessionGuid, jest.fn())).toThrow();
    await expect(service.create(actor, '123456789')).resolves.toMatchObject({
      gatewayPath: '/api/web-client/socket',
    });
  });

  it('整轮5秒总截止，多个4秒查询不能将队尾会话拖到下一轮之后', async () => {
    const first = await service.create(actor, '123456789');
    const second = await service.create(actor, '123456789');
    const third = await service.create(actor, '123456789');
    const closes = [jest.fn(), jest.fn(), jest.fn()];
    [first, second, third].forEach((grant, index) =>
      service.attach(grant.sessionGuid, closes[index]),
    );
    authorization.validate.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                peer: { uuid: 'peer-1' },
                expiresAt: Date.now() + 3_600_000,
              }),
            4000,
          ),
        ),
    );
    const checking = service.revalidateSessions();
    await jest.advanceTimersByTimeAsync(5000);
    await checking;
    for (const close of closes)
      expect(close).toHaveBeenCalledWith('verification_timeout');
    expect(authorization.validate.mock.calls.length).toBe(5); // 3次申请，仅前2条复验开始。
    await jest.advanceTimersByTimeAsync(3000);
    for (const grant of [first, second, third])
      expect(() => service.attach(grant.sessionGuid, jest.fn())).toThrow();
  });

  it('审计挂起也有5秒截止，不发新票据，全部旧连接关闭且迟到写入不能创建grant', async () => {
    const parent = await open();
    const close = jest.fn();
    service.attach(parent.sessionGuid, close);
    let resolveAudit!: () => void;
    audit.record.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveAudit = resolve;
        }),
    );
    const result = service.create(actor, '123456789').then(
      () => 'allowed',
      (error: unknown) => error,
    );
    await jest.advanceTimersByTimeAsync(5000);
    expect(await result).toBeInstanceOf(ServiceUnavailableException);
    expect(close).toHaveBeenCalledWith('verification_timeout');
    resolveAudit();
    await jest.advanceTimersByTimeAsync(0);
    expect(
      (service as unknown as { sessions: Map<string, unknown> }).sessions.size,
    ).toBe(0);
  });

  it('申请期间修改服务端公钥或上游配置，不能发与新配置不一致的旧授权', async () => {
    let resolveAudit!: () => void;
    audit.record.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveAudit = resolve;
        }),
    );
    const creating = service.create(actor, '123456789');
    await jest.advanceTimersByTimeAsync(0);
    configuration.WEB_CLIENT_SERVER_PUBLIC_KEY = Buffer.alloc(32, 8).toString(
      'base64',
    );
    await config.refresh();
    resolveAudit();
    await expect(creating).rejects.toThrow('no longer available');
    expect(
      (service as unknown as { sessions: Map<string, unknown> }).sessions.size,
    ).toBe(0);
  });

  it('浏览器报告来源不可升级为 server，白名单元数据无 body、secret 或自由错误', async () => {
    const parent = await open();
    await service.report(actor, parent.sessionGuid, {
      event: 'remote_auth_succeeded',
    });
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'web_client.remote_auth_succeeded',
        result: 'allowed',
        afterState: expect.objectContaining({
          source: 'browser',
          targetId: '123456789',
        }),
      }),
    );
    await service.report(actor, parent.sessionGuid, {
      event: 'remote_auth_failed',
    });
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'web_client.remote_auth_failed',
        result: 'denied',
        afterState: expect.objectContaining({ source: 'browser' }),
      }),
    );
    await expect(
      service.report(actor, parent.sessionGuid, {
        event: 'file_started',
        fileName: 'x',
        size: 1,
        direction: 'upload',
      }),
    ).rejects.toThrow('metadata');
    await service.end(actor, parent.sessionGuid);
    await expect(
      service.report(actor, parent.sessionGuid, {
        event: 'remote_auth_succeeded',
      }),
    ).rejects.toThrow('unavailable');
  });

  it('浏览器事件限流且文件仅登记有限 basename/大小/方向', async () => {
    const parent = await open();
    const files = await service.createFile(actor, parent.sessionGuid);
    service.bindRelay(
      files.sessionGuid,
      'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
    );
    await service.markRelayOpen(files.sessionGuid);
    for (let i = 0; i < 4; i++)
      await service.report(actor, files.sessionGuid, {
        event: 'file_started',
        fileName: 'report.txt',
        size: 123,
        direction: 'download',
      });
    await expect(
      service.report(actor, files.sessionGuid, {
        event: 'file_completed',
        fileName: 'report.txt',
        size: 123,
        direction: 'download',
      }),
    ).rejects.toMatchObject({ status: 429 });
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        afterState: expect.objectContaining({
          source: 'browser',
          fileName: 'report.txt',
          size: 123,
          direction: 'download',
        }),
      }),
    );
  });

  it('文件失败作为browser失败结果记录，不被写成allowed', async () => {
    const parent = await open();
    const files = await service.createFile(actor, parent.sessionGuid);
    service.bindRelay(
      files.sessionGuid,
      'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
    );
    await service.markRelayOpen(files.sessionGuid);
    await service.report(actor, files.sessionGuid, {
      event: 'file_failed',
      fileName: 'report.txt',
      size: 123,
      direction: 'upload',
    });
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'web_client.file_failed',
        result: 'denied',
        afterState: expect.objectContaining({ source: 'browser' }),
      }),
    );
  });

  it('管理员断开按当前目标授权，实际关闭日志记执行管理员；结束后的重复请求不伪造日志', async () => {
    const grant = await open();
    const manager = { id: 'manager', jti: 'manager-login' };
    const close = jest.fn();
    service.attach(grant.sessionGuid, close);
    authorization.requireDisconnect.mockRejectedValueOnce(
      new ForbiddenException(),
    );
    await expect(
      service.end(manager, grant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(close).not.toHaveBeenCalled();
    await service.end(manager, grant.sessionGuid);
    expect(authorization.requireDisconnect).toHaveBeenCalledWith(
      manager,
      'peer-1',
    );
    expect(close).toHaveBeenCalledWith('admin_disconnect');
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        actorUserGuid: manager.id,
        action: 'web_client.session_ended',
        afterState: expect.objectContaining({
          source: 'server',
          reason: 'admin_disconnect',
          closedBy: manager.id,
        }),
      }),
    );
    const count = audit.record.mock.calls.length;
    await service.end(manager, grant.sessionGuid);
    expect(audit.record).toHaveBeenCalledTimes(count);
  });

  it('终止日志失败仍关闭通道，未知关闭理由不会成为任意文本日志', async () => {
    const grant = await open();
    const close = jest.fn();
    service.attach(grant.sessionGuid, close);
    audit.record.mockRejectedValueOnce(new Error('secret backend error'));
    await expect(
      service.closeGrant(grant.sessionGuid, 'raw-password'),
    ).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledWith('connection_closed');
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain(
      'raw-password',
    );
  });

  it('无效 ID 不记原始输入，合法越权 ID 记录申请目标', async () => {
    await expect(
      service.create(actor, 'https://host?token=secret'),
    ).rejects.toThrow();
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain(
      'token=secret',
    );
    authorization.validate.mockRejectedValue(new ForbiddenException());
    await expect(service.create(actor, ' 123 456 789 ')).rejects.toThrow();
    expect(audit.record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        result: 'denied',
        afterState: expect.objectContaining({
          targetId: '123456789',
          source: 'server',
        }),
      }),
    );
  });

  it('WebRTC P2P 生命周期：限制仅桌面会话、防并发重复审计、吊销未用 relay 票据、超时回收僵尸会话，且禁用网关立即 403', async () => {
    configuration.WEB_CLIENT_WEBRTC_ENABLED = 'true';
    await config.refresh();

    // 1. Desktop session gets webrtcEnabled=true; child file session stays webrtcEnabled=false.
    const grant = await service.create(actor, '123456789');
    const rdvClaim = await service.consumeTicket(grant.tickets.rendezvous);
    expect(rdvClaim.webrtcEnabled).toBe(true);
    service.bindRelay(
      grant.sessionGuid,
      'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
    );
    // Cannot open WebRTC before signaling occurred.
    await expect(
      service.markWebRtcOpen(actor, grant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);

    service.markWebRtcSignaled(grant.sessionGuid);

    // 2. Concurrent markWebRtcOpen calls audit webrtc_open only once (no TOCTOU duplicate)
    //    and revoke the unused relay ticket so no parallel relay socket can be opened later.
    let resolveAudit!: () => void;
    let notifyAuditCalled!: () => void;
    const auditCalled = new Promise<void>((resolve) => {
      notifyAuditCalled = resolve;
    });
    audit.record.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAudit = () => resolve({});
          notifyAuditCalled();
        }),
    );
    const openA = service.markWebRtcOpen(actor, grant.sessionGuid);
    const openB = service.markWebRtcOpen(actor, grant.sessionGuid);
    await auditCalled;
    resolveAudit();
    await expect(Promise.all([openA, openB])).resolves.toEqual([
      { active: true },
      { active: true },
    ]);
    const webrtcOpenAudits = audit.record.mock.calls.filter(
      (call) =>
        (call[0] as { afterState?: { event?: string; source?: string } })
          ?.afterState?.event === 'webrtc_open',
    );
    expect(webrtcOpenAudits).toHaveLength(1);
    expect(
      (webrtcOpenAudits[0][0] as { afterState?: { source?: string } })
        ?.afterState?.source,
    ).toBe('browser');
    const serverTakeoverAudits = audit.record.mock.calls.filter(
      (call) =>
        (call[0] as { afterState?: { event?: string; source?: string } })
          ?.afterState?.event === 'webrtc_takeover_accepted',
    );
    expect(serverTakeoverAudits).toHaveLength(1);
    expect(
      (
        serverTakeoverAudits[0][0] as {
          afterState?: { source?: string; revokedTicketCount?: number };
        }
      )?.afterState,
    ).toMatchObject({
      source: 'server',
      revokedTicketCount: 1,
    });
    await expect(
      service.consumeTicket(grant.tickets.relay),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Late relay claim after P2P takeover returns false quietly without harming the P2P grant.
    await expect(service.markRelayOpen(grant.sessionGuid)).resolves.toBe(false);
    await expect(
      service.checkActive(actor, grant.sessionGuid),
    ).resolves.toEqual({ active: true, transport: 'webrtc' });

    // Relay closed during gateway_open audit await must NOT reopen relayState.
    const auditRaceGrant = await service.create(actor, '123456789');
    service.bindRelay(
      auditRaceGrant.sessionGuid,
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    );
    service.markWebRtcSignaled(auditRaceGrant.sessionGuid);
    let finishRelayAudit!: () => void;
    let notifyRelayAudit!: () => void;
    const relayAuditStarted = new Promise<void>((resolve) => {
      notifyRelayAudit = resolve;
    });
    audit.record.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRelayAudit = () => resolve({});
          notifyRelayAudit();
        }),
    );
    const pendingRelayOpen = service.markRelayOpen(auditRaceGrant.sessionGuid);
    await relayAuditStarted;
    service.markRelayClosed(auditRaceGrant.sessionGuid);
    finishRelayAudit();
    await expect(pendingRelayOpen).resolves.toBe(false);
    await expect(
      service.checkActive(actor, auditRaceGrant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await service.end(actor, auditRaceGrant.sessionGuid);

    // 3. File and camera sessions stay strictly on Controlled Relay even when global WebRTC is enabled.
    const fileGrant = await service.create(
      actor,
      '123456789',
      'file',
      grant.sessionGuid,
    );
    expect(fileGrant.kind).toBe('file');
    const fileClaim = await service.consumeTicket(fileGrant.tickets.rendezvous);
    expect(fileClaim.webrtcEnabled).toBe(false);
    await expect(
      service.markWebRtcOpen(actor, fileGrant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const cameraGrant = await service.create(actor, '123456789', 'camera');
    expect(cameraGrant.kind).toBe('camera');
    const cameraClaim = await service.consumeTicket(
      cameraGrant.tickets.rendezvous,
    );
    expect(cameraClaim.kind).toBe('camera');
    expect(cameraClaim.webrtcEnabled).toBe(false);
    expect(() => service.markWebRtcSignaled(cameraGrant.sessionGuid)).toThrow(
      ForbiddenException,
    );
    await expect(
      service.markWebRtcOpen(actor, cameraGrant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await service.end(actor, cameraGrant.sessionGuid);

    // 4. IDOR / JTI mismatch on checkActive & markWebRtcOpen rejected with 403.
    await expect(
      service.checkActive(
        { id: 'other', jti: 'session-jti' },
        grant.sessionGuid,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.checkActive(
        { id: 'operator', jti: 'other-jti' },
        grant.sessionGuid,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 5. Polling refreshes webrtcLastPollAt; missing polls >= 60s reaps zombie WebRTC session
    //    even if an old backup relay socket is still attached (and closes that socket).
    const attachedRelayClose = jest.fn();
    service.attach(grant.sessionGuid, attachedRelayClose);
    jest.advanceTimersByTime(45_000);
    await expect(
      service.checkActive(actor, grant.sessionGuid),
    ).resolves.toEqual({ active: true, transport: 'webrtc' });
    expect(attachedRelayClose).not.toHaveBeenCalled();
    jest.advanceTimersByTime(65_000);
    await service.revalidateSessions();
    expect(attachedRelayClose).toHaveBeenCalledWith('client_closed');
    await expect(
      service.checkActive(actor, grant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 6. Post-signaling open window (>45s) prevents late self-promotion after fallback to relay,
    //    and an orphaned grant whose relay closed early is deterministically reaped after 45s.
    const lateGrant = await service.create(actor, '123456789');
    service.bindRelay(
      lateGrant.sessionGuid,
      'cccccccc-cccc-4ccc-cccc-cccccccccccc',
    );
    service.markWebRtcSignaled(lateGrant.sessionGuid);
    expect(service.canSurviveRelayClose(lateGrant.sessionGuid)).toBe(true);
    service.markRelayClosed(lateGrant.sessionGuid);
    jest.advanceTimersByTime(50_000);
    expect(service.canSurviveRelayClose(lateGrant.sessionGuid)).toBe(false);
    await expect(
      service.markWebRtcOpen(actor, lateGrant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await service.revalidateSessions();
    await expect(
      service.checkActive(actor, lateGrant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 7. NAT-shared status polling: 32 concurrent sessions x 4 polls/min (128 req)
    //    from the same IP pass the real DeviceThrottlerGuard + checkActive without 429,
    //    while 1 abusive session hammering >20/min gets 429 without affecting siblings.
    const storage = new ThrottlerStorageService();
    const reflector = new Reflector();
    const guard = new DeviceThrottlerGuard(
      { throttlers: [{ name: 'default', ttl: 60_000, limit: 100 }] },
      storage,
      reflector,
    );
    await guard.onModuleInit();
    const makeCtx = (guid: string): ExecutionContext =>
      ({
        getHandler: () => WebClientController.prototype.checkSessionStatus,
        getClass: () => WebClientController,
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'GET',
            ip: '203.0.113.10',
            route: { path: '/api/web-client/sessions/:guid/status' },
            params: { guid },
          }),
          getResponse: () => ({ header: jest.fn() }),
        }),
      }) as unknown as ExecutionContext;
    const natSessions: Array<{ actor: WebClientActor; guid: string }> = [];
    for (let i = 0; i < 32; i += 1) {
      const a: WebClientActor = { id: `nat-user-${i}`, jti: `nat-jti-${i}` };
      const g = await service.create(a, '123456789');
      service.bindRelay(
        g.sessionGuid,
        `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
      );
      service.markWebRtcSignaled(g.sessionGuid);
      await service.markWebRtcOpen(a, g.sessionGuid);
      natSessions.push({ actor: a, guid: g.sessionGuid });
    }
    for (let round = 0; round < 4; round += 1) {
      for (const s of natSessions) {
        await expect(guard.canActivate(makeCtx(s.guid))).resolves.toBe(true);
        await expect(service.checkActive(s.actor, s.guid)).resolves.toEqual({
          active: true,
          transport: 'webrtc',
        });
      }
    }
    // Single abusive session hits 429 after 20 polls in 60s; sibling stays unaffected.
    const noisy = natSessions[0];
    const sibling = natSessions[1];
    for (let i = 4; i < 20; i += 1) {
      await expect(
        service.checkActive(noisy.actor, noisy.guid),
      ).resolves.toEqual({ active: true, transport: 'webrtc' });
    }
    await expect(
      service.checkActive(noisy.actor, noisy.guid),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      service.checkActive(sibling.actor, sibling.guid),
    ).resolves.toEqual({ active: true, transport: 'webrtc' });
    for (const s of natSessions) {
      await service.end(s.actor, s.guid);
    }
    storage.onApplicationShutdown();

    // 8. Narrow config-change revocation scope:
    //    - Updating ICE servers keeps both pure Relay and active P2P sessions alive.
    //    - Disabling WebRTC revokes active/signaled P2P sessions while keeping pure Relay alive.
    //    - Disabling master Web Client revokes all sessions with 403 on the very first poll.
    const relayOnlyGrant = await service.create(actor, '123456789');
    service.bindRelay(
      relayOnlyGrant.sessionGuid,
      'eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee',
    );
    await service.markRelayOpen(relayOnlyGrant.sessionGuid);
    const p2pGrant = await service.create(actor, '123456789');
    service.bindRelay(
      p2pGrant.sessionGuid,
      'dddddddd-dddd-4ddd-dddd-dddddddddddd',
    );
    service.markWebRtcSignaled(p2pGrant.sessionGuid);
    await service.markWebRtcOpen(actor, p2pGrant.sessionGuid);

    configuration.WEB_CLIENT_ICE_SERVERS = 'stun:stun.cloudflare.com:3478';
    await config.refresh();
    await expect(
      service.checkActive(actor, relayOnlyGrant.sessionGuid),
    ).resolves.toEqual({ active: true, transport: 'relay' });
    await expect(
      service.checkActive(actor, p2pGrant.sessionGuid),
    ).resolves.toEqual({ active: true, transport: 'webrtc' });

    configuration.WEB_CLIENT_WEBRTC_ENABLED = 'false';
    await config.refresh();
    await expect(
      service.checkActive(actor, relayOnlyGrant.sessionGuid),
    ).resolves.toEqual({ active: true, transport: 'relay' });
    await expect(
      service.checkActive(actor, p2pGrant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 9. Recheck WebRTC enablement at the post-audit takeover commit boundary:
    //    disabling WebRTC while takeover audit persistence is in flight rejects and closes the grant.
    configuration.WEB_CLIENT_ENABLED = 'true';
    configuration.WEB_CLIENT_WEBRTC_ENABLED = 'true';
    await config.refresh();
    const rollbackGrant = await service.create(actor, '123456789');
    service.bindRelay(
      rollbackGrant.sessionGuid,
      'ffffffff-ffff-4fff-8fff-ffffffffffff',
    );
    service.markWebRtcSignaled(rollbackGrant.sessionGuid);
    let releaseTakeoverAudit!: () => void;
    const takeoverAuditStarted = new Promise<void>((resolve) => {
      audit.record.mockImplementationOnce(async () => {
        resolve();
        await new Promise<void>((done) => {
          releaseTakeoverAudit = done;
        });
      });
    });
    const pendingTakeover = service.markWebRtcOpen(
      actor,
      rollbackGrant.sessionGuid,
    );
    await takeoverAuditStarted;
    configuration.WEB_CLIENT_WEBRTC_ENABLED = 'false';
    await config.refresh();
    releaseTakeoverAudit();
    await expect(pendingTakeover).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.checkActive(actor, rollbackGrant.sessionGuid),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('网页 HTTP DTO 强校验', () => {
  it('文件授权只允许没有body或空对象，数组/null/多余字段全部拒绝', () => {
    const empty = new WebClientEmptyBodyPipe();
    expect(empty.transform(undefined)).toBeUndefined();
    expect(empty.transform({})).toEqual({});
    for (const value of [
      null,
      [],
      [1],
      '',
      'body',
      1,
      false,
      { targetId: 'other' },
      { actor: 'owner' },
    ])
      expect(() => empty.transform(value)).toThrow();
  });
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  it('拒绝用户伪造 actor/source、自由错误正文和超大参数', async () => {
    for (const value of [
      { event: 'remote_auth_succeeded', source: 'server' },
      { event: 'remote_auth_failed', error: 'password' },
      {
        event: 'file_started',
        fileName: '../secret.txt',
        size: 1,
        direction: 'upload',
      },
      {
        event: 'file_started',
        fileName: 'x',
        size: 17 * 1024 ** 3,
        direction: 'upload',
      },
      { event: 'file_started', fileName: 'x', size: NaN, direction: 'upload' },
    ])
      await expect(
        pipe.transform(value, { type: 'body', metatype: WebClientEventDto }),
      ).rejects.toThrow();
    await expect(
      pipe.transform(
        { targetId: '123456789', actor: 'owner' },
        { type: 'body', metatype: WebClientSessionDto },
      ),
    ).rejects.toThrow();
    await expect(
      pipe.transform(
        { targetId: '123456789', mode: 'camera' },
        { type: 'body', metatype: WebClientSessionDto },
      ),
    ).resolves.toMatchObject({ targetId: '123456789', mode: 'camera' });
    await expect(
      pipe.transform(
        { targetId: '123456789', mode: 'terminal' },
        { type: 'body', metatype: WebClientSessionDto },
      ),
    ).rejects.toThrow();
  });
  it('接受正常 metadata 而不把字符串大小自动变数字', async () => {
    await expect(
      pipe.transform(
        {
          event: 'file_completed',
          fileName: '报告.png',
          size: 10,
          direction: 'download',
        },
        { type: 'body', metatype: WebClientEventDto },
      ),
    ).resolves.toMatchObject({ fileName: '报告.png', size: 10 });
    await expect(
      pipe.transform(
        {
          event: 'file_started',
          fileName: 'x',
          size: '10',
          direction: 'upload',
        },
        { type: 'body', metatype: WebClientEventDto },
      ),
    ).rejects.toThrow();
  });
});

describe('网关配置不可使用缺省或不可信来源', () => {
  const valid = {
    WEB_CLIENT_ENABLED: 'true',
    WEB_CLIENT_ALLOWED_ORIGIN: 'https://console.example.com',
    WEB_CLIENT_ID_SERVER_URL: 'wss://console.example.com/ws/id',
    WEB_CLIENT_RELAY_SERVER_URL: 'wss://console.example.com/ws/relay',
    WEB_CLIENT_SERVER_PUBLIC_KEY: Buffer.alloc(32, 7).toString('base64'),
  };
  const service = async (values: Record<string, string | undefined>) => {
    const instance = new WebClientService({
      getActiveConfig: () => ({
        enabled: values.WEB_CLIENT_ENABLED === 'true',
        idServerUrl: values.WEB_CLIENT_ID_SERVER_URL || undefined,
        relayServerUrl: values.WEB_CLIENT_RELAY_SERVER_URL || undefined,
        serverPublicKey: values.WEB_CLIENT_SERVER_PUBLIC_KEY || undefined,
        allowedOrigin: values.WEB_CLIENT_ALLOWED_ORIGIN || undefined,
        idUpstreamUrl: values.WEB_CLIENT_ID_UPSTREAM_URL || undefined,
        relayUpstreamUrl: values.WEB_CLIENT_RELAY_UPSTREAM_URL || undefined,
      }),
    } as unknown as WebClientSettingsService);
    await instance.onModuleInit();
    return instance;
  };
  it('默认关闭，不暴露内部上游，启用时必须有合法安全上下文 origin', async () => {
    expect((await service({})).getConfiguration()).toEqual({ enabled: false });
    const missingOrigin = await service({
      ...valid,
      WEB_CLIENT_ALLOWED_ORIGIN: undefined,
    });
    expect(() => missingOrigin.getConfiguration()).toThrow(
      ServiceUnavailableException,
    );
    const internal = await service({
      ...valid,
      WEB_CLIENT_ID_SERVER_URL: 'ws://hbbs:21118',
      WEB_CLIENT_RELAY_SERVER_URL: 'ws://hbbr:21119',
    });
    expect(internal.getUpstream('rendezvous')).toBe('ws://hbbs:21118');
    expect(JSON.stringify(internal.getConfiguration())).not.toContain(
      'hbbs:21118',
    );
    expect(JSON.stringify(internal.getConfiguration())).not.toContain(
      'hbbr:21119',
    );
  });
  it.each([
    'http://console.example.com',
    'http://192.168.1.10:21114',
    'https://console.example.com/subpath',
    'https://user@console.example.com',
    'https://console.example.com?token=x',
  ])('拒绝非法或非安全上下文 origin %s', async (origin) => {
    const instance = await service({
      ...valid,
      WEB_CLIENT_ALLOWED_ORIGIN: origin,
    });
    expect(() => instance.getConfiguration()).toThrow();
  });
  it.each([
    'https://hbbs',
    'ws://user:secret@hbbs:21118',
    'ws://hbbs:21118?token=secret',
    'ws://hbbs:21118#frag',
  ])('拒绝危险内部 URL %s', async (url) => {
    const instance = await service({
      ...valid,
      WEB_CLIENT_ID_UPSTREAM_URL: url,
    });
    expect(() => instance.getConfiguration()).toThrow();
  });
});
