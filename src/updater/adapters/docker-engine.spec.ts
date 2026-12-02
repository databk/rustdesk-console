import { createHash } from 'node:crypto';
import {
  createServer,
  IncomingMessage,
  Server,
  ServerResponse,
} from 'node:http';
import { AddressInfo } from 'node:net';
import {
  buildPullPath,
  DEFAULT_ACR_DOMAIN,
  DockerContainer,
  DockerEngine,
  type DockerVersionInfo,
  hasDynamicPublishedPorts,
  MAX_TESTED_DOCKER_API_VERSION,
  MIN_DOCKER_API_VERSION,
  negotiateDockerApiVersion,
  parseOfficialImage,
  replacementConfig,
  resolvePlatformDigestFromGhcrIndex,
  usesLatestTag,
  validateContainerApiCompatibility,
} from './docker-engine';

describe('DockerEngine API client and container replacement config', () => {
  let server: Server | null = null;
  const requests: { method: string; url: string; body: unknown }[] = [];

  async function startMockDaemon(
    handler: (req: IncomingMessage, body: unknown, res: ServerResponse) => void,
    versionInfo: DockerVersionInfo = {
      ApiVersion: '1.52',
      MinAPIVersion: '1.44',
    },
  ): Promise<DockerEngine> {
    requests.length = 0;
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed: unknown = raw ? JSON.parse(raw) : undefined;
        requests.push({
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          body: parsed,
        });
        if (req.method === 'GET' && req.url === '/version') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(versionInfo));
          return;
        }
        handler(req, parsed, res);
      });
    });
    await new Promise<void>((resolveListen) =>
      server!.listen(0, '127.0.0.1', resolveListen),
    );
    const port = (server.address() as AddressInfo).port;
    return new DockerEngine(`http://127.0.0.1:${port}`);
  }

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolveClose) =>
        server!.close(() => resolveClose()),
      );
      server = null;
    }
  });

  test('recognizes official Docker Hub, GHCR, and Alibaba Cloud ACR images while rejecting untrusted ones', () => {
    expect(
      parseOfficialImage('databk/rustdesk-console:latest', 'backend'),
    ).toEqual({
      registry: 'dockerhub',
      repository: 'databk/rustdesk-console',
    });
    expect(
      parseOfficialImage('docker.io/databk/rustdesk-console-web:1.8.0', 'web'),
    ).toEqual({
      registry: 'dockerhub',
      repository: 'databk/rustdesk-console-web',
    });
    expect(
      parseOfficialImage(
        `ghcr.io/databk/rustdesk-console@sha256:${'a'.repeat(64)}`,
        'backend',
      ),
    ).toEqual({
      registry: 'ghcr',
      repository: 'ghcr.io/databk/rustdesk-console',
    });
    expect(
      parseOfficialImage(
        `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console:1.12.0`,
        'backend',
      ),
    ).toEqual({
      registry: 'acr',
      repository: `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`,
    });
    expect(
      parseOfficialImage('evil/rustdesk-console:latest', 'backend'),
    ).toBeNull();
    expect(parseOfficialImage('rustdesk-console:local', 'backend')).toBeNull();
    expect(usesLatestTag('databk/rustdesk-console:latest')).toBe(true);
    expect(usesLatestTag('databk/rustdesk-console')).toBe(true);
    expect(usesLatestTag('databk/rustdesk-console:1.12.0')).toBe(false);
    expect(
      usesLatestTag(`databk/rustdesk-console@sha256:${'a'.repeat(64)}`),
    ).toBe(false);
  });

  test('splits fromImage and tag/digest so older Synology Docker daemons pull cleanly', () => {
    expect(buildPullPath('databk/rustdesk-console:1.12.0')).toBe(
      '/images/create?fromImage=databk%2Frustdesk-console&tag=1.12.0',
    );
    expect(
      buildPullPath(`${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web:1.8.0`),
    ).toBe(
      `/images/create?fromImage=${encodeURIComponent(`${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web`)}&tag=1.8.0`,
    );
    expect(buildPullPath('ghcr.io/databk/rustdesk-console@sha256:1234')).toBe(
      '/images/create?fromImage=ghcr.io%2Fdatabk%2Frustdesk-console&tag=sha256%3A1234',
    );
  });

  test('submits all endpoints atomically on API >= 1.44 so multi-network static MACs avoid /connect', async () => {
    const engine = await startMockDaemon((req, _body, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.includes('/containers/create')) {
        res.end(JSON.stringify({ Id: 'new-container-id' }));
      } else {
        res.end(JSON.stringify({}));
      }
    });

    const modernId = await engine.create('console-backend', {
      Image: 'databk/rustdesk-console:1.13.0',
      HostConfig: { NetworkMode: 'proj_rustdesk' },
      NetworkingConfig: {
        EndpointsConfig: {
          proj_default: {
            Aliases: ['rustdesk-console'],
            MacAddress: '02:42:ac:11:00:10',
          },
          proj_rustdesk: {
            Aliases: ['rustdesk-console'],
            MacAddress: '02:42:ac:11:00:20',
          },
        },
      },
    });

    expect(modernId).toBe('new-container-id');
    expect(requests).toHaveLength(2);
    expect(requests[0].url).toBe('/version');
    expect(requests[1].url).toBe(
      '/v1.52/containers/create?name=console-backend',
    );
    expect(requests[1].body).toMatchObject({
      HostConfig: { NetworkMode: 'proj_rustdesk' },
      NetworkingConfig: {
        EndpointsConfig: {
          proj_rustdesk: {
            Aliases: ['rustdesk-console'],
            MacAddress: '02:42:ac:11:00:20',
          },
          proj_default: {
            Aliases: ['rustdesk-console'],
            MacAddress: '02:42:ac:11:00:10',
          },
        },
      },
    });
    expect(
      Object.keys(
        (
          requests[1].body as {
            NetworkingConfig: { EndpointsConfig: Record<string, unknown> };
          }
        ).NetworkingConfig.EndpointsConfig,
      ),
    ).toEqual(['proj_rustdesk', 'proj_default']);
  });

  test('falls back to primary-only /containers/create plus /networks/<net>/connect on API < 1.44', async () => {
    const legacyEngine = await startMockDaemon(
      (req, _body, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url?.includes('/containers/create')) {
          res.end(JSON.stringify({ Id: 'legacy-container-id' }));
        } else {
          res.end(JSON.stringify({}));
        }
      },
      { Version: '24.0.2', ApiVersion: '1.43', MinAPIVersion: '1.12' },
    );

    const legacyId = await legacyEngine.create('console-backend', {
      Image: 'databk/rustdesk-console:1.13.0',
      HostConfig: { NetworkMode: 'proj_rustdesk' },
      NetworkingConfig: {
        EndpointsConfig: {
          proj_default: { Aliases: ['rustdesk-console'] },
          proj_rustdesk: { Aliases: ['rustdesk-console'] },
        },
      },
    });

    expect(legacyId).toBe('legacy-container-id');
    expect(requests).toHaveLength(3);
    expect(requests[1].url).toBe(
      '/v1.43/containers/create?name=console-backend',
    );
    expect(
      Object.keys(
        (
          requests[1].body as {
            NetworkingConfig: { EndpointsConfig: Record<string, unknown> };
          }
        ).NetworkingConfig.EndpointsConfig,
      ),
    ).toEqual(['proj_rustdesk']);
    expect(requests[2].url).toBe('/v1.43/networks/proj_default/connect');
    expect(requests[2].body).toEqual({
      Container: 'legacy-container-id',
      EndpointConfig: { Aliases: ['rustdesk-console'] },
    });
  });

  test('restoreNetworks preserves endpoint MacAddress/GwPriority on API >= 1.48 and strips them on API 1.43', async () => {
    const stoppedContainer: DockerContainer = {
      Id: 'c1',
      Name: '/console-backend',
      Image: 'sha256:old',
      Config: { Image: 'databk/rustdesk-console:1.12.0' },
      HostConfig: { NetworkMode: 'proj_default' },
      State: { Running: false },
      Mounts: [],
      NetworkSettings: { Networks: {} },
    };
    const savedNets = {
      proj_default: {
        Aliases: ['rustdesk-console'],
        MacAddress: '02:42:ac:11:00:55',
        GwPriority: 10,
      },
    };
    const restoreModern = await startMockDaemon((req, _body, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.includes('/containers/c1/json')) {
        res.end(JSON.stringify(stoppedContainer));
      } else {
        res.end(JSON.stringify({}));
      }
    });
    await restoreModern.restoreNetworks(stoppedContainer, savedNets);
    const modernConnect = requests.find((r) =>
      r.url.includes('/networks/proj_default/connect'),
    );
    expect(modernConnect?.body).toEqual({
      Container: 'c1',
      EndpointConfig: {
        Aliases: ['rustdesk-console'],
        MacAddress: '02:42:ac:11:00:55',
        GwPriority: 10,
      },
    });
  });

  test('restoreNetworks omits endpoint MacAddress and GwPriority on older daemons (API 1.43)', async () => {
    const stoppedContainer: DockerContainer = {
      Id: 'c1',
      Name: '/console-backend',
      Image: 'sha256:old',
      Config: { Image: 'databk/rustdesk-console:1.12.0' },
      HostConfig: { NetworkMode: 'proj_default' },
      State: { Running: false },
      Mounts: [],
      NetworkSettings: { Networks: {} },
    };
    const savedNets = {
      proj_default: {
        Aliases: ['rustdesk-console'],
        MacAddress: '02:42:ac:11:00:55',
        GwPriority: 10,
      },
    };
    const restoreLegacy = await startMockDaemon(
      (req, _body, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url?.includes('/containers/c1/json')) {
          res.end(JSON.stringify(stoppedContainer));
        } else {
          res.end(JSON.stringify({}));
        }
      },
      { Version: '24.0.2', ApiVersion: '1.43', MinAPIVersion: '1.12' },
    );
    await restoreLegacy.restoreNetworks(stoppedContainer, savedNets);
    const legacyConnect = requests.find((r) =>
      r.url.includes('/networks/proj_default/connect'),
    );
    expect(legacyConnect?.body).toEqual({
      Container: 'c1',
      EndpointConfig: {
        Aliases: ['rustdesk-console'],
      },
    });
  });

  test('pulls by cryptographic SHA-256 digest across Docker Hub, GHCR, and ACR and tags local version', async () => {
    const hubSha = 'b'.repeat(64);
    const acrPlatformSha = 'd'.repeat(64);
    let tamperAcrDigest = false;
    const engine = await startMockDaemon((req, _body, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url?.includes('/images/create')) {
        res.end('{"status":"Pull complete"}\n');
        return;
      }
      if (req.method === 'POST' && req.url?.includes('/tag?')) {
        res.statusCode = 201;
        res.end();
        return;
      }
      if (req.url?.includes(encodeURIComponent(DEFAULT_ACR_DOMAIN))) {
        res.end(
          JSON.stringify({
            Id: 'sha256:acr-image',
            RepoDigests: [
              `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console@sha256:${tamperAcrDigest ? 'e'.repeat(64) : acrPlatformSha}`,
            ],
            Config: {},
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          Id: 'sha256:hub-image',
          RepoDigests: [`databk/rustdesk-console@sha256:${hubSha}`],
          Config: {},
        }),
      );
    });

    const hubImg = await engine.pullAndVerify({
      source: { registry: 'dockerhub', repository: 'databk/rustdesk-console' },
      component: 'backend',
      version: '1.13.0',
      manifestSha256: hubSha,
    });
    expect(hubImg.Id).toBe('sha256:hub-image');
    expect(requests.some((r) => r.url.includes(`tag=sha256%3A${hubSha}`))).toBe(
      true,
    );
    expect(
      requests.some((r) =>
        r.url.includes(
          '/images/sha256%3Ahub-image/tag?repo=databk%2Frustdesk-console&tag=1.13.0',
        ),
      ),
    ).toBe(true);

    const acrImg = await engine.pullAndVerify({
      source: {
        registry: 'acr',
        repository: `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`,
      },
      component: 'backend',
      version: '1.13.0',
      manifestSha256: hubSha,
      arch: 'x64',
      digestResolver: () => Promise.resolve(acrPlatformSha),
    });
    expect(acrImg.Id).toBe('sha256:acr-image');

    tamperAcrDigest = true;
    await expect(
      engine.pullAndVerify({
        source: {
          registry: 'acr',
          repository: `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`,
        },
        component: 'backend',
        version: '1.13.0',
        manifestSha256: hubSha,
        acrSha256: acrPlatformSha,
      }),
    ).rejects.toMatchObject({ code: 'ARTIFACT_DIGEST_MISMATCH' });
  });

  test('replacementConfig strips legacy MacAddress and stale APP_VERSION/SOURCE_COMMIT while preserving user overrides, ports, and volumes', () => {
    const container: DockerContainer = {
      Id: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      Name: '/proj-rustdesk-console-1',
      Image: 'sha256:old',
      State: { Running: true },
      Config: {
        Hostname: 'abcdef123456',
        MacAddress: '02:42:ac:11:00:02',
        Image: 'databk/rustdesk-console:latest',
        Cmd: ['old-default-cmd'],
        Env: [
          'APP_VERSION=1.11.0',
          'SOURCE_COMMIT=stale-gui-copied-commit',
          'JWT_SECRET=my-secret',
          'LOG_LEVEL=debug',
        ],
        Labels: {
          'org.opencontainers.image.version': '1.11.0',
          'org.opencontainers.image.revision': 'stale-gui-copied-commit',
          'com.docker.compose.project': 'proj',
          'com.docker.compose.service': 'rustdesk-console',
        },
      },
      HostConfig: {
        PortBindings: {
          '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '21114' }],
        },
        Binds: ['/volume1/docker/console/data:/data'],
      },
      Mounts: [
        {
          Type: 'bind',
          Source: '/volume1/docker/console/data',
          Destination: '/data',
          RW: true,
        },
        {
          Type: 'volume',
          Name: 'anon-vol-1',
          Source: '/var/lib/docker/volumes/anon-vol-1/_data',
          Destination: '/cache',
          RW: true,
        },
      ],
      NetworkSettings: {
        Ports: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '49155' }] },
        Networks: {
          proj_default: {
            Aliases: ['rustdesk-console', 'abcdef123456'],
          },
        },
      },
    };

    const next = replacementConfig(
      container,
      {
        Cmd: ['old-default-cmd'],
        Env: ['APP_VERSION=1.12.0', 'LOG_LEVEL=log'],
        Labels: { 'org.opencontainers.image.version': '1.12.0' },
      },
      {
        Cmd: ['new-default-cmd'],
        Env: [
          'APP_VERSION=1.13.0',
          'SOURCE_COMMIT=new-commit-sha',
          'LOG_LEVEL=log',
        ],
        Labels: {
          'org.opencontainers.image.version': '1.13.0',
          'org.opencontainers.image.revision': 'new-commit-sha',
        },
      },
      'databk/rustdesk-console:1.13.0',
    );

    expect(next.Image).toBe('databk/rustdesk-console:1.13.0');
    expect(next.Hostname).toBeUndefined();
    expect(next.MacAddress).toBeUndefined();
    expect(next.Cmd).toEqual(['new-default-cmd']);
    expect(next.Env).toEqual(
      expect.arrayContaining([
        'APP_VERSION=1.13.0',
        'SOURCE_COMMIT=new-commit-sha',
        'JWT_SECRET=my-secret',
        'LOG_LEVEL=debug',
      ]),
    );
    expect(next.Env).not.toContain('APP_VERSION=1.11.0');
    expect(next.Labels).toEqual({
      'org.opencontainers.image.version': '1.13.0',
      'org.opencontainers.image.revision': 'new-commit-sha',
      'com.docker.compose.project': 'proj',
      'com.docker.compose.service': 'rustdesk-console',
    });
    expect(next.HostConfig.PortBindings).toEqual({
      '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '21114' }],
    });
    expect(next.ExposedPorts?.['3000/tcp']).toEqual({});
    expect(next.HostConfig.Mounts).toContainEqual({
      Type: 'volume',
      Source: 'anon-vol-1',
      Target: '/cache',
      ReadOnly: false,
      VolumeOptions: { NoCopy: true },
    });
    expect(next.NetworkingConfig?.EndpointsConfig.proj_default.Aliases).toEqual(
      ['rustdesk-console'],
    );
  });

  test('replacementConfig avoids duplicate mounts on trailing slashes/colon binds, normalizes Links, and omits NetworkingConfig in host mode', () => {
    const container: DockerContainer = {
      Id: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      Name: '/host-console',
      Image: 'sha256:old',
      State: { Running: true },
      Config: {
        Hostname: 'vps-host',
        Image: 'databk/rustdesk-console:latest',
      },
      HostConfig: {
        NetworkMode: 'host',
        UTSMode: 'host',
        Links: ['/db:/host-console/db-alias'],
        Binds: [
          'C:\\Users\\demo\\data:/data/:rw',
          'updater-state:/var/lib/rustdesk-console-updater/:rw',
        ],
      },
      Mounts: [
        {
          Type: 'bind',
          Source: 'C:\\Users\\demo\\data',
          Destination: '/data',
          RW: true,
        },
        {
          Type: 'volume',
          Name: 'updater-state',
          Source: '/var/lib/docker/volumes/updater-state/_data',
          Destination: '/var/lib/rustdesk-console-updater',
          RW: true,
        },
      ],
      NetworkSettings: {
        Networks: { host: {} },
      },
    };
    const next = replacementConfig(
      container,
      {},
      {},
      'databk/rustdesk-console:1.13.0',
    );
    expect(next.Hostname).toBeUndefined();
    expect(next.NetworkingConfig).toBeUndefined();
    expect(next.HostConfig.Links).toEqual(['db:db-alias']);
    expect(next.HostConfig.Mounts).toEqual([]);
  });

  test('replacementConfig keeps short custom hostname matching ID prefix and reuses allocated anonymous volume names', () => {
    const container: DockerContainer = {
      Id: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      Name: '/anon-console',
      Image: 'sha256:old',
      State: { Running: true },
      Config: {
        Hostname: 'a',
        Image: 'databk/rustdesk-console:latest',
      },
      HostConfig: {
        Binds: ['/cache'],
        Mounts: [{ Type: 'volume', Target: '/data', ReadOnly: false }],
      },
      Mounts: [
        {
          Type: 'volume',
          Name: 'allocated-data-vol',
          Source: '/var/lib/docker/volumes/allocated-data-vol/_data',
          Destination: '/data',
          RW: true,
        },
        {
          Type: 'volume',
          Name: 'allocated-cache-vol',
          Source: '/var/lib/docker/volumes/allocated-cache-vol/_data',
          Destination: '/cache',
          RW: true,
        },
      ],
      NetworkSettings: { Networks: { bridge: {} } },
    };
    const next = replacementConfig(
      container,
      {},
      {},
      'databk/rustdesk-console:1.13.0',
    );
    expect(next.Hostname).toBe('a');
    expect(next.HostConfig.Binds).toEqual([]);
    expect(next.HostConfig.Mounts).toEqual([
      {
        Type: 'volume',
        Source: 'allocated-data-vol',
        Target: '/data',
        ReadOnly: false,
        VolumeOptions: { NoCopy: true },
      },
      {
        Type: 'volume',
        Source: 'allocated-cache-vol',
        Target: '/cache',
        ReadOnly: false,
        VolumeOptions: { NoCopy: true },
      },
    ]);
  });

  test('replacementConfig handles JSON null Env, container: network mode ExposedPorts, copy/unbindable bind options, and rejects dynamic host ports', () => {
    const container: DockerContainer = {
      Id: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      Name: '/sidecar-net-console',
      Image: 'sha256:old',
      State: { Running: false, Status: 'exited' },
      Config: {
        Hostname: 'fedcba987654',
        Image: 'databk/rustdesk-console:latest',
        Env: null as unknown as string[],
        ExposedPorts: { '3000/tcp': {} },
      },
      HostConfig: {
        NetworkMode: 'container:shared-net-1',
        Binds: [
          'updater-state:/var/lib/rustdesk-console-updater:rw,copy',
          '/srv/ro-dir:/mnt/ro:ro,runbindable',
        ],
        Mounts: [],
      },
      Mounts: [
        {
          Type: 'volume',
          Name: 'updater-state',
          Source: '/var/lib/docker/volumes/updater-state/_data',
          Destination: '/var/lib/rustdesk-console-updater',
          RW: true,
        },
        {
          Type: 'bind',
          Source: '/srv/ro-dir',
          Destination: '/mnt/ro',
          RW: false,
        },
      ],
      NetworkSettings: {
        Networks: null as unknown as Record<string, never>,
        Ports: {},
      },
    };
    const next = replacementConfig(
      container,
      { Env: null as unknown as string[], ExposedPorts: { '3000/tcp': {} } },
      { Env: ['NODE_ENV=production'], ExposedPorts: { '3000/tcp': {} } },
      'databk/rustdesk-console:1.13.0',
    );
    expect(next.Env).toEqual(['NODE_ENV=production']);
    expect(next.ExposedPorts).toBeUndefined();
    expect(next.Hostname).toBeUndefined();
    // Both bind targets recognized despite copy/runbindable options -> no duplicate HostConfig.Mounts.
    expect(next.HostConfig.Mounts).toEqual([]);

    // Dynamic host port bindings (empty HostPort or PublishAllPorts) must be rejected.
    const dynamicPortContainer: DockerContainer = {
      ...container,
      HostConfig: {
        NetworkMode: 'bridge',
        PortBindings: { '3000/tcp': [{ HostIp: '0.0.0.0', HostPort: '' }] },
      },
      NetworkSettings: {
        Networks: { bridge: {} },
        Ports: {},
      },
    };
    expect(() =>
      replacementConfig(
        dynamicPortContainer,
        {},
        {},
        'databk/rustdesk-console:1.13.0',
      ),
    ).toThrow(/Dynamic host port bindings are not supported/);

    const publishAllContainer: DockerContainer = {
      ...dynamicPortContainer,
      HostConfig: {
        NetworkMode: 'bridge',
        PublishAllPorts: true,
        PortBindings: {
          '21114/tcp': [{ HostIp: '127.0.0.1', HostPort: '21114' }],
        },
      },
    };
    expect(() =>
      replacementConfig(
        publishAllContainer,
        {},
        {},
        'databk/rustdesk-console:1.13.0',
      ),
    ).toThrow(/Dynamic host port bindings are not supported/);
  });

  test('resolvePlatformDigestFromGhcrIndex verifies index SHA-256 and selects amd64/arm64 digests', async () => {
    const amd64Digest = 'a'.repeat(64);
    const arm64Digest = 'b'.repeat(64);
    const indexPayload = Buffer.from(
      JSON.stringify({
        manifests: [
          {
            digest: `sha256:${amd64Digest}`,
            platform: { os: 'linux', architecture: 'amd64' },
          },
          {
            digest: `sha256:${arm64Digest}`,
            platform: { os: 'linux', architecture: 'arm64' },
          },
        ],
      }),
      'utf8',
    );
    const indexSha = createHash('sha256').update(indexPayload).digest('hex');

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.startsWith('https://ghcr.io/token')) {
          return Promise.resolve(
            new Response(JSON.stringify({ token: 'ghcr-test-token' }), {
              status: 200,
            }),
          );
        }
        return Promise.resolve(new Response(indexPayload, { status: 200 }));
      });
    try {
      expect(
        await resolvePlatformDigestFromGhcrIndex('backend', indexSha, 'x64'),
      ).toBe(amd64Digest);
      expect(
        await resolvePlatformDigestFromGhcrIndex('backend', indexSha, 'arm64'),
      ).toBe(arm64Digest);
      await expect(
        resolvePlatformDigestFromGhcrIndex('backend', 'f'.repeat(64), 'x64'),
      ).rejects.toMatchObject({ code: 'ARTIFACT_DIGEST_MISMATCH' });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test('replacementConfig preserves endpoint Links, migrates legacy MacAddress, updates com.docker.compose.image, and attaches extraLabels', () => {
    const stopped: DockerContainer = {
      Id: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      Name: '/proj-rustdesk-console-1',
      Image: 'sha256:old',
      State: { Running: false, Status: 'exited' },
      Config: {
        Image: 'databk/rustdesk-console:latest',
        MacAddress: '02:42:ac:11:00:99',
        Labels: {
          'com.docker.compose.project': 'proj',
          'com.docker.compose.service': 'rustdesk-console',
          'com.docker.compose.image': 'sha256:old',
        },
      },
      HostConfig: {
        PortBindings: {
          '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '3000' }],
        },
      },
      Mounts: [],
      NetworkSettings: {
        Networks: {
          proj_default: {
            Aliases: ['rustdesk-console', 'abcdef123456'],
            Links: ['db:database'],
          },
        },
      },
    };
    expect(hasDynamicPublishedPorts(stopped)).toBe(false);
    expect(
      hasDynamicPublishedPorts({
        ...stopped,
        HostConfig: { PublishAllPorts: true },
      }),
    ).toBe(true);
    expect(
      hasDynamicPublishedPorts({
        ...stopped,
        HostConfig: {
          PortBindings: { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '' }] },
        },
      }),
    ).toBe(true);
    expect(
      hasDynamicPublishedPorts({
        ...stopped,
        HostConfig: {
          PortBindings: { '3000/tcp': [] },
        },
      }),
    ).toBe(true);

    const next = replacementConfig(
      stopped,
      {},
      {},
      'databk/rustdesk-console@sha256:new',
      {
        nextImageId: 'sha256:new-image-id',
        extraLabels: {
          'io.rustdesk-console.tracks-latest': 'databk/rustdesk-console',
        },
      },
    );
    expect(next.MacAddress).toBeUndefined();
    expect(next.Labels?.['com.docker.compose.image']).toBe(
      'sha256:new-image-id',
    );
    expect(next.Labels?.['io.rustdesk-console.tracks-latest']).toBe(
      'databk/rustdesk-console',
    );
    expect(next.NetworkingConfig?.EndpointsConfig.proj_default).toEqual({
      IPAMConfig: undefined,
      Links: ['db:database'],
      Aliases: ['rustdesk-console'],
      DriverOpts: undefined,
      MacAddress: '02:42:ac:11:00:99',
    });

    // Running container with auto-assigned endpoint MAC (no Config.MacAddress) must not freeze runtime MAC.
    const runningAutoMac: DockerContainer = {
      ...stopped,
      State: { Running: true },
      Config: { Image: 'databk/rustdesk-console:latest' },
      NetworkSettings: {
        Networks: {
          proj_default: {
            Aliases: ['rustdesk-console'],
            MacAddress: '02:42:ac:12:00:02',
          },
        },
      },
    };
    const nextRunning = replacementConfig(
      runningAutoMac,
      {},
      {},
      'databk/rustdesk-console@sha256:new',
    );
    expect(
      nextRunning.NetworkingConfig?.EndpointsConfig.proj_default.MacAddress,
    ).toBeUndefined();
  });

  test('streams NDJSON pull errors, maps HTTP 409 to DOCKER_CONFLICT with stderr diagnostics, and untags images idempotently', async () => {
    const stderrSpy = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    let mode: 'stream-error' | 'conflict' | 'untag-404' = 'stream-error';
    try {
      const engine = await startMockDaemon((req, _body, res) => {
        if (
          req.method === 'POST' &&
          req.url?.includes('/images/create') &&
          mode === 'stream-error'
        ) {
          res.write('{"status":"Pulling"}\n');
          res.end('{"errorDetail":{"message":"manifest unknown"}}\n');
          return;
        }
        if (mode === 'conflict') {
          res.statusCode = 409;
          res.end(
            JSON.stringify({ message: 'Conflict: port is already allocated' }),
          );
          return;
        }
        if (req.method === 'DELETE' && req.url?.includes('/images/')) {
          res.statusCode = mode === 'untag-404' ? 404 : 200;
          res.end(mode === 'untag-404' ? '' : JSON.stringify([]));
          return;
        }
        res.end(JSON.stringify({}));
      });

      await expect(
        engine.pullAndVerify({
          source: {
            registry: 'dockerhub',
            repository: 'databk/rustdesk-console',
          },
          component: 'backend',
          version: '1.13.0',
          manifestSha256: 'a'.repeat(64),
        }),
      ).rejects.toMatchObject({ code: 'IMAGE_PULL_FAILED' });

      mode = 'conflict';
      await expect(engine.start('busy-container')).rejects.toMatchObject({
        code: 'DOCKER_CONFLICT',
      });
      expect(stderrSpy).toHaveBeenCalledWith(
        expect.stringContaining('Conflict: port is already allocated'),
      );

      mode = 'untag-404';
      await expect(
        engine.untagImage('databk/rustdesk-console', 'latest'),
      ).resolves.toBeUndefined();
    } finally {
      stderrSpy.mockRestore();
    }
  });

  test('resolvePlatformDigestFromGhcrIndex prefers arm64/v8, rejects non-index payloads, and does not retry 404', async () => {
    const v8Digest = '1'.repeat(64);
    const otherDigest = '2'.repeat(64);
    const indexPayload = Buffer.from(
      JSON.stringify({
        manifests: [
          {
            digest: `sha256:${otherDigest}`,
            platform: { os: 'linux', architecture: 'arm64', variant: 'v9' },
          },
          {
            digest: `sha256:${v8Digest}`,
            platform: { os: 'linux', architecture: 'arm64', variant: 'v8' },
          },
        ],
      }),
      'utf8',
    );
    const indexSha = createHash('sha256').update(indexPayload).digest('hex');

    const singleArchPayload = Buffer.from(
      JSON.stringify({ schemaVersion: 2, config: {} }),
      'utf8',
    );
    const singleArchSha = createHash('sha256')
      .update(singleArchPayload)
      .digest('hex');

    let indexCalls = 0;
    let scenario: 'v8' | 'single' | '404' = 'v8';
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.startsWith('https://ghcr.io/token')) {
          return Promise.resolve(
            new Response(JSON.stringify({ token: 't' }), { status: 200 }),
          );
        }
        indexCalls += 1;
        if (scenario === '404') {
          return Promise.resolve(new Response('not found', { status: 404 }));
        }
        return Promise.resolve(
          new Response(scenario === 'v8' ? indexPayload : singleArchPayload, {
            status: 200,
          }),
        );
      });
    try {
      expect(
        await resolvePlatformDigestFromGhcrIndex('backend', indexSha, 'arm64'),
      ).toBe(v8Digest);

      scenario = 'single';
      await expect(
        resolvePlatformDigestFromGhcrIndex('backend', singleArchSha, 'arm64'),
      ).rejects.toMatchObject({ code: 'ARTIFACT_DIGEST_MISMATCH' });

      scenario = '404';
      indexCalls = 0;
      await expect(
        resolvePlatformDigestFromGhcrIndex('backend', indexSha, 'arm64'),
      ).rejects.toMatchObject({ code: 'RELEASE_CATALOG_UNAVAILABLE' });
      expect(indexCalls).toBe(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test('negotiates Docker Engine API version against daemon capabilities and enforces minimum contract', async () => {
    expect(MIN_DOCKER_API_VERSION).toBe('1.41');
    expect(MAX_TESTED_DOCKER_API_VERSION).toBe('1.52');
    expect(
      negotiateDockerApiVersion({ ApiVersion: '1.52', MinAPIVersion: '1.44' }),
    ).toBe('1.52');
    expect(
      negotiateDockerApiVersion({ ApiVersion: '1.56', MinAPIVersion: '1.40' }),
    ).toBe('1.52');
    expect(
      negotiateDockerApiVersion({ ApiVersion: '1.51', MinAPIVersion: '1.24' }),
    ).toBe('1.51');
    expect(
      negotiateDockerApiVersion({ ApiVersion: '1.43', MinAPIVersion: '1.12' }),
    ).toBe('1.43');
    expect(
      negotiateDockerApiVersion({ ApiVersion: '1.41', MinAPIVersion: '1.12' }),
    ).toBe('1.41');
    // Future 2.0 daemon still supporting 1.52 stays on tested 1.52; if MinAPIVersion exceeds 1.52, auto-floats.
    expect(
      negotiateDockerApiVersion({ ApiVersion: '2.0', MinAPIVersion: '1.44' }),
    ).toBe('1.52');
    expect(
      negotiateDockerApiVersion({ ApiVersion: '2.5', MinAPIVersion: '2.0' }),
    ).toBe('2.0');
    expect(() =>
      negotiateDockerApiVersion({ ApiVersion: '1.40', MinAPIVersion: '1.12' }),
    ).toThrow(/1\.41 or newer/);
    expect(() =>
      negotiateDockerApiVersion({ ApiVersion: '1.45', MinAPIVersion: '1.46' }),
    ).toThrow(/invalid Engine API version range/);
    expect(() => negotiateDockerApiVersion({})).toThrow(/supported Engine API/);

    // Older Synology-like daemon (1.41) -> caches /version once, prefixes /v1.41, and supports updateRestartPolicy.
    const legacyEngine = await startMockDaemon(
      (_req, _body, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ OSType: 'linux', Architecture: 'x86_64' }));
      },
      { ApiVersion: '1.41', MinAPIVersion: '1.12' },
    );
    await legacyEngine.info();
    await legacyEngine.updateRestartPolicy('old-console', { Name: 'no' });
    expect(requests.map((r) => r.url)).toEqual([
      '/version',
      '/v1.41/info',
      '/v1.41/containers/old-console/update',
    ]);
    expect(requests[2].body).toEqual({ RestartPolicy: { Name: 'no' } });
    await new Promise<void>((resolveClose) =>
      server!.close(() => resolveClose()),
    );
    server = null;

    // Unsupported daemon (< 1.41) rejects before sending endpoint mutations.
    const oldEngine = await startMockDaemon(
      (_req, _body, res) => res.end('{}'),
      { ApiVersion: '1.40', MinAPIVersion: '1.12' },
    );
    await expect(oldEngine.info()).rejects.toMatchObject({
      code: 'DOCKER_API_UNSUPPORTED',
    });
    expect(requests.map((r) => r.url)).toEqual(['/version']);
  });

  test('adapts MacAddress, Subpath, and GwPriority to negotiated API version (1.41-1.43 vs 1.44+ vs 1.48+)', () => {
    const multiNetMacContainer: DockerContainer = {
      Id: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      Name: '/dsm-console',
      Image: 'sha256:old',
      State: { Running: true },
      Config: {
        Image: 'databk/rustdesk-console:latest',
        MacAddress: '02:42:ac:11:00:55',
      },
      HostConfig: {
        NetworkMode: 'proj_macvlan',
      },
      Mounts: [],
      NetworkSettings: {
        Networks: {
          proj_default: { Aliases: ['rustdesk-console'] },
          proj_macvlan: {
            Aliases: ['rustdesk-console'],
            MacAddress: '02:42:ac:11:00:55',
          },
        },
      },
    };

    // On DSM 7.1/7.2 (API 1.41 / 1.43), static MAC MUST stay in top-level Config.MacAddress and NOT endpoint.
    const dsmSpec = replacementConfig(
      multiNetMacContainer,
      {},
      {},
      'databk/rustdesk-console@sha256:new',
      { apiVersion: '1.43' },
    );
    expect(dsmSpec.MacAddress).toBe('02:42:ac:11:00:55');
    expect(
      dsmSpec.NetworkingConfig?.EndpointsConfig.proj_macvlan.MacAddress,
    ).toBeUndefined();

    // On API >= 1.44 (including multi-network), legacy MAC migrates to the primary NetworkMode endpoint.
    const modernSpec = replacementConfig(
      multiNetMacContainer,
      {},
      {},
      'databk/rustdesk-console@sha256:new',
      { apiVersion: '1.52' },
    );
    expect(modernSpec.MacAddress).toBeUndefined();
    expect(
      modernSpec.NetworkingConfig?.EndpointsConfig.proj_macvlan.MacAddress,
    ).toBe('02:42:ac:11:00:55');
    expect(
      modernSpec.NetworkingConfig?.EndpointsConfig.proj_default.MacAddress,
    ).toBeUndefined();

    // Subpath requires API >= 1.45; GwPriority requires API >= 1.48.
    const subpathContainer: DockerContainer = {
      ...multiNetMacContainer,
      HostConfig: {
        ...multiNetMacContainer.HostConfig,
        Mounts: [
          {
            Type: 'volume',
            Source: 'shared-vol',
            Target: '/data',
            VolumeOptions: { Subpath: 'console' },
          },
        ],
      },
    };
    expect(validateContainerApiCompatibility(subpathContainer, '1.44')).toMatch(
      /Subpath requires Docker Engine API 1\.45/,
    );
    expect(
      validateContainerApiCompatibility(subpathContainer, '1.45'),
    ).toBeNull();

    const gwContainer: DockerContainer = {
      ...multiNetMacContainer,
      NetworkSettings: {
        Networks: {
          proj_default: { GwPriority: 10 },
          proj_macvlan: { GwPriority: 0 },
        },
      },
    };
    expect(validateContainerApiCompatibility(gwContainer, '1.47')).toMatch(
      /GwPriority requires Docker Engine API 1\.48/,
    );
    expect(validateContainerApiCompatibility(gwContainer, '1.48')).toBeNull();
    const gwSpec = replacementConfig(
      gwContainer,
      {},
      {},
      'databk/rustdesk-console@sha256:new',
      { apiVersion: '1.48' },
    );
    expect(
      gwSpec.NetworkingConfig?.EndpointsConfig.proj_default.GwPriority,
    ).toBe(10);

    // Stopped container with distinct static MACs across two networks cannot be represented below API 1.44.
    const dualMacStopped: DockerContainer = {
      ...multiNetMacContainer,
      State: { Running: false, Status: 'exited' },
      Config: { Image: 'databk/rustdesk-console:latest' },
      NetworkSettings: {
        Networks: {
          net_a: { MacAddress: '02:42:ac:11:00:11' },
          net_b: { MacAddress: '02:42:ac:11:00:22' },
        },
      },
    };
    expect(validateContainerApiCompatibility(dualMacStopped, '1.43')).toMatch(
      /multiple networks require Docker Engine API 1\.44/,
    );
    expect(
      validateContainerApiCompatibility(dualMacStopped, '1.44'),
    ).toBeNull();
  });
});
