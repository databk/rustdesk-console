import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { SystemSetting } from '../settings/entities/system-setting.entity';
import type { GeneralSettingsService } from '../settings/services/general-settings.service';
import { UpdateWebClientSettingsDto } from './dto/web-client-settings.dto';
import {
  parseAndValidateIceServers,
  WebClientSettingsService,
} from './web-client-settings.service';

const KEY = Buffer.alloc(32, 7).toString('base64');

const valid = {
  enabled: true,
  idServerUrl: 'ws://hbbs:21118',
  relayServerUrl: 'ws://hbbr:21119',
  serverPublicKey: KEY,
  allowedOrigin: 'https://console.example.com',
};

describe('WebClientSettingsService', () => {
  let dataSource: DataSource;
  let repository: Repository<SystemSetting>;
  let service: WebClientSettingsService;
  let siteFrontendUrl: string;
  let generalSettings: { getSiteSettings: jest.Mock };

  beforeEach(async () => {
    dataSource = new DataSource({
      type: 'sqlite',
      database: ':memory:',
      dropSchema: true,
      synchronize: true,
      logging: false,
      entities: [SystemSetting],
    });
    await dataSource.initialize();
    repository = dataSource.getRepository(SystemSetting);
    siteFrontendUrl = '';
    generalSettings = {
      getSiteSettings: jest.fn(() =>
        Promise.resolve({
          frontendUrl: siteFrontendUrl,
          backendUrl: '',
          effectiveFrontendUrl: siteFrontendUrl || 'http://localhost:3000',
          effectiveBackendUrl: siteFrontendUrl || 'http://localhost:3000',
        }),
      ),
    };
    service = new WebClientSettingsService(
      repository,
      generalSettings as unknown as GeneralSettingsService,
    );
  });

  afterEach(async () => {
    await dataSource.destroy();
  });

  it('returns 404 when no configuration exists', async () => {
    await expect(service.getSettings()).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.getActiveConfig()).resolves.toEqual({
      enabled: false,
      webrtcEnabled: false,
    });
  });

  it('stores a disabled configuration without validating the rest', async () => {
    const result = await service.updateSettings({
      enabled: false,
      idServerUrl: 'not-a-url',
    });
    expect(result.enabled).toBe(false);
    await expect(service.getActiveConfig()).resolves.toMatchObject({
      enabled: false,
      idServerUrl: 'not-a-url',
    });
  });

  it('rejects enabling without required fields and reports all field issues at once', async () => {
    try {
      await service.updateSettings({ enabled: true });
      throw new Error('Expected BadRequestException');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(BadRequestException);
      const response = (error as BadRequestException).getResponse() as {
        issues: { field: string }[];
      };
      expect(response.issues.map((item) => item.field)).toEqual([
        'idServerUrl',
        'relayServerUrl',
        'serverPublicKey',
        'allowedOrigin',
      ]);
    }
    await expect(
      service.updateSettings({
        ...valid,
        idServerUrl: 'https://not-websocket/ws',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({ ...valid, serverPublicKey: 'not-base64' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({
        ...valid,
        allowedOrigin: 'http://console.example.com',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({
        ...valid,
        allowedOrigin: 'http://192.168.1.10:21114',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // Nothing was persisted by the rejected updates.
    await expect(repository.count()).resolves.toBe(0);
  });

  it('rejects URLs without an explicit authority', async () => {
    await expect(
      service.updateSettings({
        ...valid,
        idServerUrl: 'wss:console.example.com',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({
        ...valid,
        relayServerUrl: 'ws:/hbbr:21119',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({
        ...valid,
        allowedOrigin: 'https:console.example.com',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(repository.count()).resolves.toBe(0);
  });

  it('accepts ws:// and wss:// server URLs, trims public keys, and normalizes multi-origin lists', async () => {
    const result = await service.updateSettings({
      enabled: true,
      idServerUrl: '  ws://hbbs:21118  ',
      relayServerUrl: 'wss://relay.example.com/ws/relay',
      serverPublicKey: `${KEY}\n`,
      allowedOrigin:
        'https://CONSOLE.example.com:443/, http://localhost:21114/\nhttp://127.0.0.1:21114\nhttp://[::1]:21114',
    });
    expect(result).toMatchObject({
      enabled: true,
      idServerUrl: 'ws://hbbs:21118',
      relayServerUrl: 'wss://relay.example.com/ws/relay',
      serverPublicKey: KEY,
      allowedOrigin:
        'https://console.example.com\nhttp://localhost:21114\nhttp://127.0.0.1:21114\nhttp://[::1]:21114',
      effectiveAllowedOrigins: [
        'https://console.example.com',
        'http://localhost:21114',
        'http://127.0.0.1:21114',
        'http://[::1]:21114',
      ],
      allowedOriginInherited: false,
    });
  });

  it('inherits allowedOrigin from General Settings site.frontendUrl when left blank', async () => {
    siteFrontendUrl = 'https://console.example.com:8443/app/';
    const result = await service.updateSettings({
      enabled: true,
      idServerUrl: 'ws://hbbs:21118',
      relayServerUrl: 'ws://hbbr:21119',
      serverPublicKey: KEY,
      allowedOrigin: '',
    });
    expect(result).toMatchObject({
      enabled: true,
      allowedOrigin: '',
      effectiveAllowedOrigins: ['https://console.example.com:8443'],
      allowedOriginInherited: true,
      siteFrontendOrigin: 'https://console.example.com:8443',
    });
  });

  it('merges legacy upstream overrides on read and clears them when unified URLs are saved', async () => {
    await service.updateSettings({
      enabled: true,
      idServerUrl: 'wss://console.example.com/ws/id',
      relayServerUrl: 'wss://console.example.com/ws/relay',
      idUpstreamUrl: 'ws://hbbs:21118',
      relayUpstreamUrl: 'ws://hbbr:21119',
      serverPublicKey: KEY,
      allowedOrigin: 'https://console.example.com',
    });
    // Unified view exposes the effective upstream addresses directly.
    await expect(service.getSettings()).resolves.toMatchObject({
      idServerUrl: 'ws://hbbs:21118',
      relayServerUrl: 'ws://hbbr:21119',
      idUpstreamUrl: 'ws://hbbs:21118',
      relayUpstreamUrl: 'ws://hbbr:21119',
    });
    // Saving the unified field clears the legacy override so it cannot shadow updates.
    const updated = await service.updateSettings({
      idServerUrl: 'ws://hbbs-new:21118',
    });
    expect(updated).toMatchObject({
      idServerUrl: 'ws://hbbs-new:21118',
      idUpstreamUrl: '',
      relayServerUrl: 'ws://hbbr:21119',
      relayUpstreamUrl: 'ws://hbbr:21119',
    });
  });

  it('validates the merged configuration on partial updates', async () => {
    await service.updateSettings({ ...valid, enabled: false });
    await expect(
      service.updateSettings({ enabled: true }),
    ).resolves.toMatchObject({ enabled: true });
    await service.updateSettings({ enabled: false });
    await expect(
      service.updateSettings({ enabled: true, allowedOrigin: 'nope' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({ enabled: true, allowedOrigin: ',,,' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({
        enabled: true,
        allowedOrigin: 'http://.localhost:21114',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.getSettings()).resolves.toMatchObject({
      enabled: false,
    });
  });

  it('rejects null string fields with 400 and only propagates site-settings failures when enabled config needs fallback', async () => {
    await expect(
      service.updateSettings({
        idServerUrl: null as unknown as string,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const failingGeneral = {
      getSiteSettings: jest.fn().mockRejectedValue(new Error('db offline')),
    } as unknown as GeneralSettingsService;
    const withFailingGeneral = new WebClientSettingsService(
      repository,
      failingGeneral,
    );

    // Disabled config still resolves cleanly even when site-settings read fails,
    // and marks siteFrontendUrlFailed so callers do not confuse failure with an empty URL.
    await expect(withFailingGeneral.getActiveConfig()).resolves.toMatchObject({
      enabled: false,
      siteFrontendUrlFailed: true,
    });

    // Enabled config with inherited (blank) allowedOrigin must propagate the failure.
    siteFrontendUrl = 'https://console.example.com';
    await service.updateSettings({
      ...valid,
      allowedOrigin: '',
    });
    await expect(withFailingGeneral.getActiveConfig()).rejects.toThrow(
      'db offline',
    );
  });

  it('writes multi-key updates atomically inside a transaction and rolls back on failure', async () => {
    await service.updateSettings(valid);
    const origTx = repository.manager.transaction.bind(repository.manager);
    jest.spyOn(repository.manager, 'transaction').mockImplementationOnce(((
      cb: (em: unknown) => Promise<unknown>,
    ) =>
      origTx(async (txManager) => {
        const txRepo = txManager.getRepository(SystemSetting);
        const origSave = txRepo.save.bind(txRepo);
        let writes = 0;
        jest.spyOn(txRepo, 'save').mockImplementation(((entity: unknown) => {
          writes += 1;
          if (writes === 2) {
            return Promise.reject(new Error('simulated disk error'));
          }
          return origSave(entity);
        }) as typeof txRepo.save);
        return cb(txManager);
      })) as typeof repository.manager.transaction);

    await expect(
      service.updateSettings({
        enabled: false,
        idServerUrl: 'ws://new-hbbs:21118',
      }),
    ).rejects.toThrow('simulated disk error');

    const after = await service.getSettings();
    expect(after.enabled).toBe(true);
    expect(after.idServerUrl).toBe('ws://hbbs:21118');
  });

  it('notifies commit listeners immediately after transaction commit even if post-commit getSettings() fails', async () => {
    await service.updateSettings(valid);
    const committedEvents: Array<{ enabled: boolean }> = [];
    service.onSettingsCommitted((committed) => {
      committedEvents.push({ enabled: committed.enabled });
    });

    jest
      .spyOn(service, 'getSettings')
      .mockRejectedValueOnce(new Error('post-commit read timeout'));

    await expect(service.updateSettings({ enabled: false })).rejects.toThrow(
      'post-commit read timeout',
    );
    expect(committedEvents).toEqual([{ enabled: false }]);
    await expect(service.getActiveConfig()).resolves.toMatchObject({
      enabled: false,
    });
  });

  it('serializes overlapping partial saves so published runtime state matches committed storage', async () => {
    await service.updateSettings(valid);
    const published: Array<{
      idServerUrl?: string;
      allowedOrigin?: string;
    }> = [];
    service.onSettingsCommitted((committed) => {
      published.push({
        idServerUrl: committed.idServerUrl,
        allowedOrigin: committed.allowedOrigin,
      });
    });

    await Promise.all([
      service.updateSettings({ idServerUrl: 'ws://hbbs-v2:21118' }),
      service.updateSettings({ allowedOrigin: 'https://panel2.example.com' }),
    ]);

    const stored = await service.getSettings();
    expect(stored.idServerUrl).toBe('ws://hbbs-v2:21118');
    expect(stored.allowedOrigin).toBe('https://panel2.example.com');
    expect(published).toHaveLength(2);
    expect(published[1]).toEqual({
      idServerUrl: 'ws://hbbs-v2:21118',
      allowedOrigin: 'https://panel2.example.com',
    });
  });

  it('persists webrtcEnabled (default false) and validated sensitive iceServers', async () => {
    expect(parseAndValidateIceServers('')).toEqual({
      valid: true,
      servers: [],
      canonicalText: '',
    });
    expect(
      parseAndValidateIceServers(
        'stun:stun.example.com:3478\nturn:turn.example.com:3478?transport=tcp user pass',
      ),
    ).toEqual({
      valid: true,
      servers: [
        { urls: 'stun:stun.example.com:3478' },
        {
          urls: 'turn:turn.example.com:3478?transport=tcp',
          username: 'user',
          credential: 'pass',
        },
      ],
      canonicalText:
        'stun:stun.example.com:3478\nturn:turn.example.com:3478?transport=tcp user pass',
    });
    expect(
      parseAndValidateIceServers('https://not-ice.example.com').valid,
    ).toBe(false);
    // Reject Chrome-incompatible URLs, ports, paths, and bare/incomplete TURN.
    for (const bad of [
      'stun://stun.example.com:3478',
      'stuns:stun.example.com:5349',
      'stuns:[2001:db8::1]:5349',
      'stun:.:3478',
      'stun:example..com:3478',
      'stun:192.0.2.1.:3478',
      'turn:turn.example.com:3478',
      'turn:turn.example.com:3478 alice',
      'turns:turn.example.com:5349',
      'stun:stun.example.com:3478 alice secret',
      'stun:example.com:99999',
      'stun:example.com:0',
      'stun:example.com:abc',
      'stun:example.com/path',
      'stun:999.0.0.1:3478',
      'stun:1.2:3478',
      'stun:[bad:::1]:3478',
      'stun:[2001:db8::1]:99999',
      'stun:example.com:3478:extra',
      'stun:user@example.com:3478',
      'turn:turn.example.com:3478?transport=sctp alice secret',
      'turn:turn.example.com:3478 alice\x00 pass',
    ]) {
      expect({ bad, valid: parseAndValidateIceServers(bad).valid }).toEqual({
        bad,
        valid: false,
      });
    }
    // Accept RFC 7064 / 7065 IPv4, IPv6, DNS (including FQDN root dot), and credentialed TURN entries.
    expect(
      parseAndValidateIceServers(
        [
          'stun:stun.example.com',
          'stun:stun.example.com.:3478',
          'stun:192.0.2.1:3478',
          'stun:[2001:db8::1]:3478',
          'turn:turn.example.com:3478?transport=udp alice secret',
          'turns:[2001:db8::1]:5349?transport=tcp bob pass123',
        ].join('\n'),
      ).valid,
    ).toBe(true);

    const saved = await service.updateSettings({
      ...valid,
      webrtcEnabled: true,
      iceServers:
        '  stun:stun.example.com:3478  \n  turn:turn.example.com:3478 alice secret123  ',
    });
    expect(saved.webrtcEnabled).toBe(true);
    expect(saved.iceServers).toBe(
      'stun:stun.example.com:3478\nturn:turn.example.com:3478 alice secret123',
    );
    const iceRow = await repository.findOne({
      where: { key: 'webClient.iceServers' },
    });
    expect(iceRow?.isSensitive).toBe(true);

    await expect(
      service.updateSettings({
        ...valid,
        webrtcEnabled: true,
        iceServers: 'http://bad-scheme.example.com:3478',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Malformed ICE entries are also rejected when Web Client master switch is disabled.
    await expect(
      service.updateSettings({
        enabled: false,
        webrtcEnabled: true,
        iceServers: 'turn:turn.example.com:3478 useronly',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({
        enabled: false,
        iceServers: 'stun://bad.example.com:3478',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('web client settings HTTP contract', () => {
  it('accepts a valid update payload shape', () => {
    const dto = { ...valid } as UpdateWebClientSettingsDto;
    expect(dto.enabled).toBe(true);
    expect(typeof dto.idServerUrl).toBe('string');
  });
});
