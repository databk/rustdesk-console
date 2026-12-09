import { ServiceUnavailableException } from '@nestjs/common';
import type { GeneralSettingsService } from '../settings/services/general-settings.service';
import { WebClientService } from './web-client.service';
import type {
  ActiveWebClientSettings,
  WebClientSettings,
  WebClientSettingsService,
} from './web-client-settings.service';

describe('网页远控配置边界', () => {
  const valid: ActiveWebClientSettings = {
    enabled: true,
    allowedOrigin: 'https://console.example.com:8443',
    idServerUrl: 'ws://hbbs:21118',
    relayServerUrl: 'ws://hbbr:21119',
    serverPublicKey: Buffer.alloc(32, 7).toString('base64'),
  };
  const service = async (
    settings: ActiveWebClientSettings,
    overrides: Partial<WebClientSettingsService> = {},
    generalSettings?: Partial<GeneralSettingsService>,
  ) => {
    const instance = new WebClientService(
      {
        getActiveConfig: () => settings,
        ...overrides,
      } as unknown as WebClientSettingsService,
      generalSettings as unknown as GeneralSettingsService,
    );
    await instance.onModuleInit();
    return instance;
  };

  it('关闭时不读取其它错误配置', async () => {
    const instance = await service({
      enabled: false,
      allowedOrigin: 'invalid-secret-origin',
      idUpstreamUrl: 'ws://user:secret@internal',
    });
    expect(instance.getConfiguration()).toEqual({ enabled: false });
    expect(() => instance.requireConfiguration()).toThrow(
      ServiceUnavailableException,
    );
    expect(() => instance.getAllowedOrigins()).toThrow(
      ServiceUnavailableException,
    );
    expect(instance.isOriginAllowed('https://console.example.com')).toBe(false);
    expect(() => instance.getUpstream('relay')).toThrow(
      ServiceUnavailableException,
    );
  });

  it('公开投影只返回公钥与网关路径，不向普通用户暴露内部上游地址', async () => {
    const instance = await service({
      ...valid,
      idServerUrl: 'ws://hbbs:21118/internal-id',
      relayServerUrl: 'wss://hbbr:21119/internal-relay',
      allowedOrigin:
        'https://console.example.com:8443/\nhttp://localhost:21114',
    });
    expect(instance.getConfiguration()).toEqual({
      enabled: true,
      serverPublicKey: valid.serverPublicKey,
      gatewayPath: '/api/web-client/socket',
      webrtcEnabled: false,
      cameraSupported: true,
    });
    expect(JSON.stringify(instance.getConfiguration())).not.toContain('hbbs');
    expect(JSON.stringify(instance.getConfiguration())).not.toContain('hbbr');
    expect([...instance.getAllowedOrigins()]).toEqual([
      'https://console.example.com:8443',
      'http://localhost:21114',
    ]);
    expect(instance.isOriginAllowed('https://console.example.com:8443')).toBe(
      true,
    );
    expect(instance.isOriginAllowed('http://localhost:21114')).toBe(true);
    expect(instance.isOriginAllowed('https://other.example.com')).toBe(false);
    expect(instance.getUpstream('rendezvous')).toBe(
      'ws://hbbs:21118/internal-id',
    );
    expect(instance.getUpstream('relay')).toBe(
      'wss://hbbr:21119/internal-relay',
    );
  });

  it('兼容旧配置中单独填写的 idUpstreamUrl / relayUpstreamUrl', async () => {
    const instance = await service({
      enabled: true,
      allowedOrigin: 'https://console.example.com',
      idServerUrl: 'wss://console.example.com/ws/id',
      relayServerUrl: 'wss://console.example.com/ws/relay',
      idUpstreamUrl: 'ws://hbbs:21118',
      relayUpstreamUrl: 'ws://hbbr:21119',
      serverPublicKey: valid.serverPublicKey,
    });
    expect(instance.getUpstream('rendezvous')).toBe('ws://hbbs:21118');
    expect(instance.getUpstream('relay')).toBe('ws://hbbr:21119');
  });

  it('留空 allowedOrigin 时自动继承通用设置的 site.frontendUrl 并在其更新时刷新', async () => {
    let fallbackSiteFrontendUrl = 'https://console.example.com/login';
    let listener: (() => void | Promise<void>) | undefined;
    const unsubscribe = jest.fn();
    const instance = await service(
      {
        ...valid,
        allowedOrigin: undefined,
      },
      {
        getActiveConfig: () =>
          Promise.resolve({
            ...valid,
            allowedOrigin: undefined,
            fallbackSiteFrontendUrl,
          }),
      },
      {
        onSettingsUpdated: (cb: () => void | Promise<void>) => {
          listener = cb;
          return unsubscribe;
        },
      },
    );
    expect([...instance.getAllowedOrigins()]).toEqual([
      'https://console.example.com',
    ]);

    fallbackSiteFrontendUrl = 'http://127.0.0.1:21114/';
    await listener?.();
    expect([...instance.getAllowedOrigins()]).toEqual([
      'http://127.0.0.1:21114',
    ]);

    instance.onModuleDestroy();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it.each([
    'https://console.example.com/',
    'https://CONSOLE.example.com:443',
    'http://localhost:21114',
    'http://app.localhost:3000',
    'http://127.0.0.1:21114',
    'http://[::1]:21114',
  ])('接受并归一化安全上下文 Origin %s', async (origin) => {
    const instance = await service({ ...valid, allowedOrigin: origin });
    expect(instance.getConfiguration().enabled).toBe(true);
    expect([...instance.getAllowedOrigins()]).toEqual([new URL(origin).origin]);
  });

  it.each([
    undefined,
    '',
    'http://console.example.com',
    'http://192.168.1.10:21114',
    'http://localhost.evil.com',
    'https://console.example.com/path',
    'https://console.example.com?secret=x',
    'https://console.example.com#secret',
    'https://user:secret@console.example.com',
    'https://@console.example.com',
    'https:\\console.example.com',
  ])('拒绝非法或非安全上下文 Origin %s', async (origin) => {
    const instance = await service({ ...valid, allowedOrigin: origin });
    expect(() => instance.getConfiguration()).toThrow(
      ServiceUnavailableException,
    );
  });

  it.each(['idServerUrl', 'relayServerUrl'] as const)(
    '%s 必须是无秘密的完整 ws:// 或 wss:// 地址',
    async (name) => {
      for (const value of [
        undefined,
        '',
        'https://public/ws',
        'file:///secret',
        'wss://user:secret@public/ws',
        'ws://@public/ws',
        'wss://public/ws?secret=x',
        'ws://public/ws#secret',
        'wss://public/with space',
        'wss:\\public\\ws',
        'wss://',
      ]) {
        const instance = await service({ ...valid, [name]: value });
        expect(() => instance.getConfiguration()).toThrow(
          ServiceUnavailableException,
        );
      }
    },
  );

  it.each(['idUpstreamUrl', 'relayUpstreamUrl'] as const)(
    '旧内部字段 %s 仍拒绝非法协议、凭据或查询',
    async (name) => {
      for (const value of [
        'https://internal',
        'file:///secret',
        'ws://user:secret@internal',
        'ws://@internal',
        'ws://internal?secret=x',
        'ws://internal#secret',
        'ws:\\internal',
      ]) {
        const instance = await service({ ...valid, [name]: value });
        expect(() => instance.getConfiguration()).toThrow(
          ServiceUnavailableException,
        );
      }
    },
  );

  it.each([
    undefined,
    '',
    Buffer.alloc(31).toString('base64'),
    Buffer.alloc(33).toString('base64'),
    valid.serverPublicKey!.slice(0, -1),
  ])('公钥必须是规范的32字节base64 %s', async (key) => {
    const instance = await service({ ...valid, serverPublicKey: key });
    expect(() => instance.getConfiguration()).toThrow(
      ServiceUnavailableException,
    );
  });

  it('公钥自动忽略首尾空白与换行', async () => {
    const instance = await service({
      ...valid,
      serverPublicKey: `  ${valid.serverPublicKey}\n`,
    });
    expect(instance.getConfiguration()).toEqual({
      enabled: true,
      serverPublicKey: valid.serverPublicKey,
      gatewayPath: '/api/web-client/socket',
      webrtcEnabled: false,
      cameraSupported: true,
    });
  });

  it('仅在 webrtcEnabled 为 true 时才下发 ICE/TURN 配置（Boundary #2）', async () => {
    const iceText =
      'stun:stun.example.com:3478\nturn:turn.example.com:3478 alice s3cr3t';
    const offInstance = await service({
      ...valid,
      webrtcEnabled: false,
      iceServers: iceText,
    });
    expect(offInstance.isWebRtcEnabled()).toBe(false);
    expect(offInstance.getConfiguration()).toEqual({
      enabled: true,
      serverPublicKey: valid.serverPublicKey,
      gatewayPath: '/api/web-client/socket',
      webrtcEnabled: false,
      cameraSupported: true,
    });
    expect(JSON.stringify(offInstance.getConfiguration())).not.toContain(
      's3cr3t',
    );

    const onInstance = await service({
      ...valid,
      webrtcEnabled: true,
      iceServers: iceText,
    });
    expect(onInstance.isWebRtcEnabled()).toBe(true);
    expect(onInstance.getConfiguration()).toEqual({
      enabled: true,
      serverPublicKey: valid.serverPublicKey,
      gatewayPath: '/api/web-client/socket',
      webrtcEnabled: true,
      cameraSupported: true,
      iceServers: [
        { urls: 'stun:stun.example.com:3478' },
        {
          urls: 'turn:turn.example.com:3478',
          username: 'alice',
          credential: 's3cr3t',
        },
      ],
    });
  });

  it('任何配置错误均返回固定503，不回显秘密或原始值', async () => {
    const instance = await service({
      ...valid,
      idServerUrl: 'ws://secret-user:secret-password@internal',
    });
    try {
      instance.getConfiguration();
      throw new Error('应拒绝错误配置');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      const exception = error as ServiceUnavailableException;
      expect(exception.getStatus()).toBe(503);
      expect(exception.getResponse()).toEqual({
        message: 'Web client configuration is unavailable',
        error: 'Service Unavailable',
        statusCode: 503,
      });
      expect(JSON.stringify(exception.getResponse())).not.toContain('secret-');
    }
  });

  it('设置更新后刷新立即生效，读取失败保留上一个快照', async () => {
    let settings: ActiveWebClientSettings = { ...valid };
    const instance = new WebClientService({
      getActiveConfig: () => settings,
    } as unknown as WebClientSettingsService);
    await instance.onModuleInit();
    expect(instance.getConfiguration().enabled).toBe(true);

    settings = { enabled: false };
    await instance.refresh();
    expect(instance.getConfiguration()).toEqual({ enabled: false });

    settings = { ...valid, allowedOrigin: 'not-a-url' };
    await instance.refresh();
    expect(() => instance.getConfiguration()).toThrow(
      ServiceUnavailableException,
    );

    const failing = new WebClientService({
      getActiveConfig: (): never => {
        throw new Error('database unavailable');
      },
    } as unknown as WebClientSettingsService);
    await failing.onModuleInit();
    expect(failing.getConfiguration()).toEqual({ enabled: false });
  });

  it('并发刷新中后续读取失败不会丢弃已在途的成功禁用刷新，且忽略非 site 变更通知', async () => {
    let resolvePendingRead: ((value: ActiveWebClientSettings) => void) | null =
      null;
    let callCount = 0;
    let listener:
      ((changedKeys?: readonly string[]) => void | Promise<void>) | undefined;
    const getActiveConfig = jest.fn(() => {
      callCount += 1;
      if (callCount === 1) return Promise.resolve({ ...valid });
      if (callCount === 2) {
        return new Promise<ActiveWebClientSettings>((resolve) => {
          resolvePendingRead = resolve;
        });
      }
      return Promise.reject(new Error('transient db blip'));
    });

    const instance = new WebClientService(
      { getActiveConfig } as unknown as WebClientSettingsService,
      {
        onSettingsUpdated: (
          cb: (changedKeys?: readonly string[]) => void | Promise<void>,
        ) => {
          listener = cb;
          return () => {};
        },
      } as unknown as GeneralSettingsService,
    );
    await instance.onModuleInit();
    expect(instance.getConfiguration().enabled).toBe(true);

    // Non-site general settings changes must not re-read web client config.
    await listener?.(['watermarkEnabled']);
    expect(getActiveConfig).toHaveBeenCalledTimes(1);

    // Refresh A (disable) starts; Refresh B (site update) queues while A is pending and fails.
    const refreshA = instance.refresh();
    const refreshB = listener?.(['site']);
    resolvePendingRead!({ enabled: false });
    await Promise.all([refreshA, refreshB]);

    // A's successful disable state must be applied and retained despite B failing.
    expect(instance.getConfiguration()).toEqual({ enabled: false });
    expect(getActiveConfig).toHaveBeenCalledTimes(3);
  });

  it('applyWebClientSettings 与 applySiteFrontendUrl 独立追踪已提交状态，避免并发旧站点覆盖、瞬时读失败与回读异常', async () => {
    let resolveStaleRead: ((value: ActiveWebClientSettings) => void) | null =
      null;
    let calls = 0;
    const getActiveConfig = jest.fn(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          ...valid,
          allowedOrigin: '',
          fallbackSiteFrontendUrl: 'https://site-a.example.com',
        });
      }
      if (calls === 2) {
        return new Promise<ActiveWebClientSettings>((resolve) => {
          resolveStaleRead = resolve;
        });
      }
      return Promise.reject(new Error('transient db outage'));
    });

    let siteListener:
      | ((
          changedKeys?: readonly string[],
          snapshot?: { site: { frontendUrl: string } },
        ) => void | Promise<void>)
      | undefined;

    const instance = new WebClientService(
      { getActiveConfig } as unknown as WebClientSettingsService,
      {
        onSettingsUpdated: (
          cb: (
            changedKeys?: readonly string[],
            snapshot?: { site: { frontendUrl: string } },
          ) => void | Promise<void>,
        ) => {
          siteListener = cb;
          return () => {};
        },
      } as unknown as GeneralSettingsService,
    );
    await instance.onModuleInit();
    expect(instance.isOriginAllowed('https://site-a.example.com')).toBe(true);
    expect(instance.isOriginAllowed('https://site-b.example.com')).toBe(false);

    // 1. Start an older refresh that still reads site A, while General Settings
    //    commits site B. Even if subsequent DB reads fail, site B applies immediately.
    const staleRefresh = instance.refresh();
    await siteListener?.(['site'], {
      site: { frontendUrl: 'https://site-b.example.com' },
    });
    expect(instance.isOriginAllowed('https://site-a.example.com')).toBe(false);
    expect(instance.isOriginAllowed('https://site-b.example.com')).toBe(true);

    // 2. Concurrent Web Client save finishes (without carrying stale site A);
    //    must keep site B active rather than reverting to A.
    instance.applyWebClientSettings({
      ...valid,
      allowedOrigin: '',
    });
    expect(instance.isOriginAllowed('https://site-a.example.com')).toBe(false);
    expect(instance.isOriginAllowed('https://site-b.example.com')).toBe(true);

    // 3. Stale in-flight read resolves later with old site A — must be ignored.
    resolveStaleRead!({
      ...valid,
      allowedOrigin: '',
      fallbackSiteFrontendUrl: 'https://site-a.example.com',
    });
    await staleRefresh;
    expect(instance.isOriginAllowed('https://site-a.example.com')).toBe(false);
    expect(instance.isOriginAllowed('https://site-b.example.com')).toBe(true);

    // 4. Disable commit applies immediately even with no follow-up DB read.
    instance.applyWebClientSettings({ enabled: false });
    expect(instance.getConfiguration()).toEqual({ enabled: false });
    expect(instance.isOriginAllowed('https://site-b.example.com')).toBe(false);
  });

  it('启动读库失败后首次保存继承来源可立即恢复，且 refresh 中可选站点查询失败不会覆写已知站点地址', async () => {
    let resolveOptionalFailedRefresh:
      ((value: ActiveWebClientSettings) => void) | null = null;
    let calls = 0;
    const getActiveConfig = jest.fn(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.reject(new Error('startup db timeout'));
      }
      return new Promise<ActiveWebClientSettings>((resolve) => {
        resolveOptionalFailedRefresh = resolve;
      });
    });

    let commitListener:
      | ((
          committed: WebClientSettings,
          siteFallback?: { frontendUrl: string },
        ) => void)
      | undefined;

    const instance = new WebClientService({
      getActiveConfig,
      onSettingsCommitted: (
        cb: (
          committed: WebClientSettings,
          siteFallback?: { frontendUrl: string },
        ) => void,
      ) => {
        commitListener = cb;
        return () => {};
      },
    } as unknown as WebClientSettingsService);

    await instance.onModuleInit();
    expect(instance.getConfiguration()).toEqual({ enabled: false });

    // First successful inherited save after startup outage must establish site URL immediately.
    commitListener?.(
      { ...valid, allowedOrigin: '' },
      { frontendUrl: 'https://recovered.example.com' },
    );
    expect(instance.getConfiguration().enabled).toBe(true);
    expect(instance.isOriginAllowed('https://recovered.example.com')).toBe(
      true,
    );

    // An overlapping refresh whose optional site lookup failed must NOT clear the known site URL.
    const pendingRefresh = instance.refresh();
    commitListener?.(
      { ...valid, allowedOrigin: '' },
      { frontendUrl: 'https://should-not-overwrite.example.com' },
    );
    resolveOptionalFailedRefresh!({
      ...valid,
      allowedOrigin: 'https://explicit.example.com',
      siteFrontendUrlFailed: true,
    });
    await pendingRefresh;

    expect(instance.getConfiguration().enabled).toBe(true);
    expect(instance.isOriginAllowed('https://recovered.example.com')).toBe(
      true,
    );
  });
});
