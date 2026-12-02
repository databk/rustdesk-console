import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sqlite3 from 'sqlite3';
import * as buildInfoModule from '../build-info';
import { Catalog } from '../catalog';
import { UpdateControl } from '../control';
import { validateInstallation } from '../installation';
import { Planner } from '../planner';
import { UpdateStore } from '../store';
import { UpdateWorker } from '../worker';
import { createBackupAdapter } from '../backups';
import { testRelease } from '../../../test/system-update/helpers';
import {
  DEFAULT_ACR_DOMAIN,
  DockerContainer,
  DockerCreate,
  DockerEngine,
  DockerImage,
} from './docker-engine';
import { Health } from './common';
import {
  cleanupFinishedDockerWorkers,
  disarmDockerWorkerRestart,
  discoverDockerInstallation,
  DockerDeployment,
  findDockerSocketMount,
  resolvePeerHttpOrigin,
} from './docker';
import { resolveBackupRetentionCount } from './docker-state';

function execSql(file: string, sql: string): Promise<void> {
  return new Promise((resolveExec, rejectExec) => {
    const db = new sqlite3.Database(file, (err) => {
      if (err) return rejectExec(err);
      db.exec(sql, (err2) => {
        db.close((err3) => {
          if (err2) rejectExec(err2);
          else if (err3) rejectExec(err3);
          else resolveExec();
        });
      });
    });
  });
}

function queryVal(file: string, sql: string): Promise<string> {
  return new Promise((resolveQ, rejectQ) => {
    const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (err) => {
      if (err) return rejectQ(err);
      db.get<{ v: string }>(sql, (err2, row) => {
        db.close((err3) => {
          if (err2) rejectQ(err2);
          else if (err3) rejectQ(err3);
          else resolveQ(row?.v ?? '');
        });
      });
    });
  });
}

describe('DockerDeployment end-to-end discovery, ACR update, and rollback', () => {
  let root: string;
  let dataDir: string;
  let updaterRoot: string;
  let ipcDir: string;
  let maintDir: string;
  let daemonServer: Server | null = null;
  let appServer: Server | null = null;
  let appPort = 0;
  let failNewHealth = false;
  let daemonArch = 'x86_64';
  let daemonApiVersion = '1.52';
  let dropCreateResponseForName: string | null = null;
  const savedEnv = { ...process.env };

  const containers = new Map<string, DockerContainer>();
  const images = new Map<string, DockerImage>();
  const latestTags = new Map<string, string>();
  const helperVerifierSpy = jest.fn(() => Promise.resolve());

  function findByRef(ref: string): DockerContainer | undefined {
    const clean = decodeURIComponent(ref).replace(/^\/+/, '');
    for (const c of containers.values()) {
      if (c.Id === clean || c.Name.replace(/^\/+/, '') === clean) return c;
    }
    return undefined;
  }

  const commitV1 = 'a'.repeat(40);
  const commitV2 = 'f'.repeat(40);
  const shaV2 = 'b'.repeat(64);
  const acrPlatformShaBackend = '8'.repeat(64);
  const acrPlatformShaWeb = '9'.repeat(64);

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'console-docker-updater-'));
    dataDir = join(root, 'data');
    updaterRoot = join(root, 'updater-vol');
    ipcDir = join(root, 'updater-ipc');
    maintDir = join(root, 'updater-maint');
    await fs.mkdir(dataDir, { recursive: true, mode: 0o755 });
    await fs.mkdir(join(updaterRoot, 'state'), {
      recursive: true,
      mode: 0o700,
    });
    await fs.mkdir(ipcDir, { recursive: true, mode: 0o750 });
    await fs.mkdir(maintDir, { recursive: true, mode: 0o755 });
    await fs.mkdir(join(dataDir, 'avatars'), { recursive: true, mode: 0o750 });
    await fs.writeFile(join(dataDir, 'avatars', 'logo.png'), 'logo-v1', {
      mode: 0o640,
    });
    await execSql(
      join(dataDir, 'rustdesk-console.db'),
      "PRAGMA journal_mode=WAL; CREATE TABLE kv(k TEXT PRIMARY KEY, v TEXT); INSERT INTO kv VALUES ('state', 'v1.0.0');",
    );

    failNewHealth = false;
    daemonArch = 'x86_64';
    daemonApiVersion = '1.52';
    dropCreateResponseForName = null;
    containers.clear();
    images.clear();
    latestTags.clear();
    helperVerifierSpy.mockClear();

    images.set('sha256:backend-1.0.0', {
      Id: 'sha256:backend-1.0.0',
      Config: {
        Env: ['APP_VERSION=1.0.0', 'LOG_LEVEL=log'],
        Labels: { 'org.opencontainers.image.revision': commitV1 },
      },
      RepoDigests: [],
    });
    images.set('sha256:web-1.0.0', {
      Id: 'sha256:web-1.0.0',
      Config: {
        Labels: { 'org.opencontainers.image.revision': commitV1 },
      },
      RepoDigests: [],
    });
    const backendV2Img: DockerImage = {
      Id: 'sha256:backend-1.1.0',
      Config: {
        Env: [
          'APP_VERSION=1.1.0',
          `SOURCE_COMMIT=${commitV2}`,
          'LOG_LEVEL=log',
        ],
        Labels: { 'org.opencontainers.image.revision': commitV2 },
      },
      RepoDigests: [
        `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console@sha256:${acrPlatformShaBackend}`,
      ],
    };
    const webV2Img: DockerImage = {
      Id: 'sha256:web-1.1.0',
      Config: {
        Labels: { 'org.opencontainers.image.revision': commitV2 },
      },
      RepoDigests: [
        `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web@sha256:${acrPlatformShaWeb}`,
      ],
    };
    images.set(
      `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console@sha256:${acrPlatformShaBackend}`,
      backendV2Img,
    );
    images.set(
      `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web@sha256:${acrPlatformShaWeb}`,
      webV2Img,
    );
    latestTags.set(
      `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`,
      'sha256:backend-1.0.0',
    );
    latestTags.set(
      `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web`,
      'sha256:web-1.0.0',
    );

    appServer = createServer((req, res) => {
      const backendNow = findByRef('synology-rustdesk-console-1');
      const webNow = findByRef('synology-rustdesk-console-web-1');
      const backendVer =
        backendNow?.Image === 'sha256:backend-1.1.0' ? '1.1.0' : '1.0.0';
      const backendSha = backendVer === '1.1.0' ? commitV2 : commitV1;
      const webVer = webNow?.Image === 'sha256:web-1.1.0' ? '1.1.0' : '1.0.0';
      const webSha = webVer === '1.1.0' ? commitV2 : commitV1;

      if (req.url === '/api/system-update/health') {
        if (failNewHealth && backendVer === '1.1.0') {
          res.statusCode = 500;
          res.end('broken migration');
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            component: 'backend',
            version: backendVer,
            sourceCommit: backendSha,
            ready: Boolean(backendNow?.State.Running),
            maintenanceProtocol: 1,
          }),
        );
        return;
      }
      if (req.url === '/system-update-health.json') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            component: 'web',
            version: webVer,
            sourceCommit: webSha,
            ready: Boolean(webNow?.State.Running),
            maintenanceProtocol: 1,
          }),
        );
        return;
      }
      if (req.url === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          '<html><head><script src="/umi.12345678.js"></script></head></html>',
        );
        return;
      }
      if (req.url === '/umi.12345678.js') {
        res.statusCode = 200;
        res.end('');
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => appServer!.listen(0, '127.0.0.1', r));
    appPort = (appServer.address() as AddressInfo).port;

    const backendId = '1'.repeat(64);
    const webId = '2'.repeat(64);
    const updaterId = '3'.repeat(64);
    containers.set(backendId, {
      Id: backendId,
      Name: '/synology-rustdesk-console-1',
      Image: 'sha256:backend-1.0.0',
      State: { Running: true },
      Config: {
        Hostname: backendId.slice(0, 12),
        Image: `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console:latest`,
        Env: [
          `PORT=${appPort}`,
          `DATA_DIR=${dataDir}`,
          'DB_TYPE=sqlite',
          'JWT_SECRET=synology-secret',
          `SYSTEM_UPDATE_SOCKET=${join(ipcDir, 'control.sock')}`,
          `SYSTEM_UPDATE_MAINTENANCE_FILE=${join(maintDir, 'maintenance.json')}`,
        ],
        ExposedPorts: { [`${appPort}/tcp`]: {} },
        Labels: {
          'com.docker.compose.project': 'synology',
          'com.docker.compose.service': 'rustdesk-console',
          'com.docker.compose.image': 'sha256:backend-1.0.0',
        },
      },
      HostConfig: {
        Binds: [`/volume1/docker/console/data:${dataDir}`],
      },
      Mounts: [
        {
          Type: 'bind',
          Source: '/volume1/docker/console/data',
          Destination: dataDir,
          RW: true,
        },
        {
          Type: 'volume',
          Name: 'synology_updater-ipc',
          Source: '/var/lib/docker/volumes/synology_updater-ipc/_data',
          Destination: ipcDir,
          RW: false,
        },
        {
          Type: 'volume',
          Name: 'synology_updater-maintenance',
          Source: '/var/lib/docker/volumes/synology_updater-maintenance/_data',
          Destination: maintDir,
          RW: false,
        },
      ],
      NetworkSettings: {
        Networks: {
          synology_default: {
            IPAddress: '127.0.0.1',
            Aliases: ['rustdesk-console', backendId.slice(0, 12)],
          },
          synology_rustdesk: {
            IPAddress: '127.0.0.1',
            Aliases: ['rustdesk-console', backendId.slice(0, 12)],
          },
        },
      },
    });

    containers.set(webId, {
      Id: webId,
      Name: '/synology-rustdesk-console-web-1',
      Image: 'sha256:web-1.0.0',
      State: { Running: true },
      Config: {
        Hostname: webId.slice(0, 12),
        Image: `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web:latest`,
        Env: [`PORT=${appPort}`],
        ExposedPorts: { [`${appPort}/tcp`]: {} },
        Labels: {
          'com.docker.compose.project': 'synology',
          'com.docker.compose.service': 'rustdesk-console-web',
          'com.docker.compose.image': 'sha256:web-1.0.0',
        },
      },
      HostConfig: {
        PortBindings: {
          [`${appPort}/tcp`]: [{ HostIp: '0.0.0.0', HostPort: '21114' }],
        },
      },
      Mounts: [],
      NetworkSettings: {
        Ports: {
          [`${appPort}/tcp`]: [{ HostIp: '0.0.0.0', HostPort: '21114' }],
        },
        Networks: {
          synology_default: {
            IPAddress: '127.0.0.1',
            Aliases: ['rustdesk-console-web', webId.slice(0, 12)],
          },
        },
      },
    });

    containers.set(updaterId, {
      Id: updaterId,
      Name: '/synology-updater-1',
      Image: 'sha256:backend-1.0.0',
      State: { Running: true },
      Config: {
        Hostname: updaterId.slice(0, 12),
        Image: `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console:latest`,
        Cmd: ['--system-update-mode=docker-daemon'],
        Env: [
          'SYSTEM_UPDATE_ROLE=updater',
          `SYSTEM_UPDATE_STATE_DIR=${join(updaterRoot, 'state')}`,
          `SYSTEM_UPDATE_IPC_DIR=${ipcDir}`,
          `SYSTEM_UPDATE_MAINTENANCE_FILE=${join(maintDir, 'maintenance.json')}`,
          'SYSTEM_UPDATE_SOCKET_GID=1000',
        ],
        Labels: {
          'com.docker.compose.project': 'synology',
          'com.docker.compose.service': 'updater',
          'com.docker.compose.image': 'sha256:backend-1.0.0',
        },
      },
      HostConfig: {
        RestartPolicy: { Name: 'unless-stopped' },
        Binds: [
          `/volume1/docker/console/data:${dataDir}`,
          '/var/packages/ContainerManager/var/run/docker.sock:/var/run/docker.sock',
        ],
      },
      Mounts: [
        {
          Type: 'bind',
          Source: '/volume1/docker/console/data',
          Destination: dataDir,
          RW: true,
        },
        {
          Type: 'volume',
          Name: 'synology_updater-state',
          Source: '/var/lib/docker/volumes/synology_updater-state/_data',
          Destination: updaterRoot,
          RW: true,
        },
        {
          Type: 'volume',
          Name: 'synology_updater-ipc',
          Source: '/var/lib/docker/volumes/synology_updater-ipc/_data',
          Destination: ipcDir,
          RW: true,
        },
        {
          Type: 'volume',
          Name: 'synology_updater-maintenance',
          Source: '/var/lib/docker/volumes/synology_updater-maintenance/_data',
          Destination: maintDir,
          RW: true,
        },
        {
          Type: 'bind',
          Source: '/var/packages/ContainerManager/var/run/docker.sock',
          Destination: '/var/run/docker.sock',
          RW: true,
        },
      ],
      NetworkSettings: {
        Networks: {
          synology_default: {
            IPAddress: '127.0.0.1',
            Aliases: ['updater', updaterId.slice(0, 12)],
          },
        },
      },
    });

    daemonServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        (() => {
          res.setHeader('Content-Type', 'application/json');
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          const pathname =
            url.pathname.replace(/^\/v\d+\.\d+(?=\/|$)/, '') || '/';
          const rawBuf = Buffer.concat(chunks);
          const contentType = req.headers['content-type'] ?? '';
          const bodyRaw = contentType.includes('application/x-tar')
            ? ''
            : rawBuf.toString('utf8');
          const body = bodyRaw
            ? (JSON.parse(bodyRaw) as Record<string, unknown>)
            : {};

          if (req.method === 'GET' && pathname === '/version') {
            res.end(
              JSON.stringify({
                ApiVersion: daemonApiVersion,
                MinAPIVersion: '1.12',
                Os: 'linux',
                Arch: daemonArch,
              }),
            );
            return;
          }
          if (req.method === 'GET' && pathname === '/info') {
            res.end(
              JSON.stringify({ OSType: 'linux', Architecture: daemonArch }),
            );
            return;
          }
          if (req.method === 'POST' && pathname === '/volumes/create') {
            res.statusCode = 201;
            res.end(JSON.stringify({ Name: body.Name }));
            return;
          }
          const archiveMatch = /^\/containers\/([^/]+)\/archive$/.exec(
            pathname,
          );
          if (archiveMatch && req.method === 'GET') {
            res.setHeader('Content-Type', 'application/x-tar');
            res.end(Buffer.from('mock-tar-archive'));
            return;
          }
          if (archiveMatch && req.method === 'PUT') {
            res.statusCode = 200;
            res.end();
            return;
          }
          if (req.method === 'GET' && pathname === '/containers/json') {
            const list = [...containers.values()].map((c) => ({
              Id: c.Id,
              Names: [c.Name],
              Image: c.Config.Image ?? '',
              ImageID: c.Image,
              State: c.State.Running ? 'running' : 'exited',
              Labels: c.Config.Labels ?? {},
            }));
            res.end(JSON.stringify(list));
            return;
          }
          const inspectMatch = /^\/containers\/([^/]+)\/json$/.exec(pathname);
          if (req.method === 'GET' && inspectMatch) {
            const found = findByRef(inspectMatch[1]);
            if (!found) {
              res.statusCode = 404;
              res.end(JSON.stringify({ message: 'No such container' }));
              return;
            }
            res.end(JSON.stringify(found));
            return;
          }
          const imgTagMatch = /^\/images\/([^/]+)\/tag$/.exec(pathname);
          if (req.method === 'POST' && imgTagMatch) {
            const imageId = decodeURIComponent(imgTagMatch[1]);
            const repo = url.searchParams.get('repo') ?? '';
            const tag = url.searchParams.get('tag') ?? '';
            const found = [...images.values()].find((i) => i.Id === imageId);
            if (found && repo && tag) {
              images.set(`${repo}:${tag}`, found);
              if (tag === 'latest') latestTags.set(repo, found.Id);
            }
            res.statusCode = 201;
            res.end();
            return;
          }
          const imgDeleteMatch = /^\/images\/([^/]+)$/.exec(pathname);
          if (req.method === 'DELETE' && imgDeleteMatch) {
            const ref = decodeURIComponent(imgDeleteMatch[1]);
            images.delete(ref);
            if (ref.endsWith(':latest')) {
              latestTags.delete(ref.slice(0, -':latest'.length));
            }
            res.statusCode = 200;
            res.end(JSON.stringify([{ Untagged: ref }]));
            return;
          }
          const imgMatch = /^\/images\/([^/]+)\/json$/.exec(pathname);
          if (req.method === 'GET' && imgMatch) {
            const imgKey = decodeURIComponent(imgMatch[1]);
            const found =
              images.get(imgKey) ??
              [...images.values()].find((i) => i.Id === imgKey);
            if (!found) {
              res.statusCode = 404;
              res.end(JSON.stringify({ message: 'No such image' }));
              return;
            }
            res.end(JSON.stringify(found));
            return;
          }
          if (req.method === 'POST' && pathname === '/images/create') {
            res.end('{"status":"Pull complete"}\n');
            return;
          }
          const stopMatch = /^\/containers\/([^/]+)\/stop$/.exec(pathname);
          if (req.method === 'POST' && stopMatch) {
            const found = findByRef(stopMatch[1]);
            if (found) {
              found.State.Running = false;
              if (found.HostConfig.AutoRemove) {
                containers.delete(found.Id);
              }
            }
            res.statusCode = 204;
            res.end();
            return;
          }
          const startMatch = /^\/containers\/([^/]+)\/start$/.exec(pathname);
          if (req.method === 'POST' && startMatch) {
            const found = findByRef(startMatch[1]);
            if (found) found.State.Running = true;
            res.statusCode = 204;
            res.end();
            return;
          }
          const renameMatch = /^\/containers\/([^/]+)\/rename$/.exec(pathname);
          if (req.method === 'POST' && renameMatch) {
            const found = findByRef(renameMatch[1]);
            const nextName = url.searchParams.get('name') ?? '';
            if (found) found.Name = `/${nextName.replace(/^\/+/, '')}`;
            res.statusCode = 204;
            res.end();
            return;
          }
          const updateMatch = /^\/containers\/([^/]+)\/update$/.exec(pathname);
          if (req.method === 'POST' && updateMatch) {
            const found = findByRef(updateMatch[1]);
            if (found && body.RestartPolicy) {
              found.HostConfig.RestartPolicy = body.RestartPolicy as {
                Name: string;
                MaximumRetryCount?: number;
              };
            }
            res.statusCode = 200;
            res.end(JSON.stringify({ Warnings: null }));
            return;
          }
          const delMatch = /^\/containers\/([^/]+)$/.exec(pathname);
          if (req.method === 'DELETE' && delMatch) {
            const found = findByRef(delMatch[1]);
            if (found) containers.delete(found.Id);
            res.statusCode = 204;
            res.end();
            return;
          }
          if (req.method === 'POST' && pathname === '/containers/create') {
            const name = url.searchParams.get('name') ?? randomUUID();
            const createBody = body as unknown as DockerCreate;
            const newId = randomUUID().replace(/-/g, '').repeat(2);
            const resolvedImg =
              images.get(createBody.Image ?? '') ??
              [...images.values()].find((i) => i.Id === createBody.Image);
            const nets: DockerContainer['NetworkSettings']['Networks'] = {};
            for (const [netName, ep] of Object.entries(
              createBody.NetworkingConfig?.EndpointsConfig ?? {},
            )) {
              nets[netName] = { ...ep, IPAddress: '127.0.0.1' };
            }
            const mounts = (createBody.HostConfig?.Mounts ?? []).map((m) => ({
              Type: m.Type,
              Name: m.Type === 'volume' ? m.Source : undefined,
              Source: m.Source ?? '',
              Destination: m.Target,
              RW: !m.ReadOnly,
            }));
            containers.set(newId, {
              Id: newId,
              Name: `/${name.replace(/^\/+/, '')}`,
              Image: resolvedImg?.Id ?? String(createBody.Image),
              State: { Running: false },
              Config: {
                ...createBody,
                Image: createBody.Image,
              },
              HostConfig: createBody.HostConfig ?? {},
              Mounts: mounts,
              NetworkSettings: { Networks: nets },
            });
            if (dropCreateResponseForName === name) {
              dropCreateResponseForName = null;
              req.socket.destroy();
              return;
            }
            res.statusCode = 201;
            res.end(JSON.stringify({ Id: newId }));
            return;
          }
          const netMatch = /^\/networks\/([^/]+)\/(connect|disconnect)$/.exec(
            pathname,
          );
          if (req.method === 'POST' && netMatch) {
            const netName = decodeURIComponent(netMatch[1]);
            const action = netMatch[2];
            const containerId =
              typeof body.Container === 'string' ? body.Container : '';
            const target = findByRef(containerId);
            if (target) {
              if (action === 'disconnect') {
                delete target.NetworkSettings.Networks[netName];
              } else {
                target.NetworkSettings.Networks[netName] = {
                  ...(body.EndpointConfig as object),
                  IPAddress: '127.0.0.1',
                };
              }
            }
            res.statusCode = 200;
            res.end(JSON.stringify({}));
            return;
          }
          res.statusCode = 404;
          res.end(
            JSON.stringify({ message: `Unhandled ${req.method} ${req.url}` }),
          );
        })();
      });
    });
    await new Promise<void>((r) => daemonServer!.listen(0, '127.0.0.1', r));
    const daemonPort = (daemonServer.address() as AddressInfo).port;

    process.env.DOCKER_SOCKET = `http://127.0.0.1:${daemonPort}`;
    process.env.DATA_DIR = dataDir;
    process.env.SYSTEM_UPDATE_ROOT = updaterRoot;
    process.env.SYSTEM_UPDATE_IPC_DIR = ipcDir;
    process.env.SYSTEM_UPDATE_MAINTENANCE_FILE = join(
      maintDir,
      'maintenance.json',
    );
    process.env.DOCKER_CONTAINER_ID = updaterId;
    jest.spyOn(buildInfoModule, 'readBuildInfo').mockReturnValue({
      version: '1.0.0',
      sourceCommit: commitV1,
      ready: true,
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    process.env = { ...savedEnv };
    for (const srv of [daemonServer, appServer]) {
      if (srv) {
        await new Promise<void>((r) => srv.close(() => r()));
      }
    }
    daemonServer = null;
    appServer = null;
    await fs.rm(root, { recursive: true, force: true });
  });

  function mockCatalog(arch: 'x64' | 'arm64' = 'x64'): Catalog {
    const mk = (component: 'backend' | 'web', version: string) => {
      const rel = testRelease(component, version);
      rel.sourceCommit = version === '1.1.0' ? commitV2 : commitV1;
      rel.manifest.sourceCommit = rel.sourceCommit;
      rel.manifest.artifacts[0].platform.arch = arch;
      rel.manifest.artifacts[0].name = `${component}-linux-${arch}`;
      if (version === '1.1.0') {
        rel.manifest.artifacts[0].sha256 = shaV2;
        rel.manifest.artifacts[0].url = `ghcr.io/${rel.manifest.repository}@sha256:${shaV2}`;
      }
      return rel.manifest;
    };
    return {
      latest: jest.fn((c) => Promise.resolve(mk(c, '1.1.0'))),
      exact: jest.fn((c, id) =>
        Promise.resolve(mk(c, id === 1 ? '1.0.0' : '1.1.0')),
      ),
    };
  }

  test('completes full ACR update on Synology custom socket path without override files, verifies helper, updates :latest and compose labels, and cleans up worker', async () => {
    const discovered = await discoverDockerInstallation();
    expect(discovered.discoveryBlockers).toEqual([]);
    expect(discovered.installation.deployment).toBe('managed-compose');
    expect(discovered.installation.docker?.updaterName).toBe(
      'synology-updater-1',
    );
    expect(discovered.installation.docker?.legacyComposeRoot).toBeUndefined();
    expect(() => validateInstallation(discovered.installation)).not.toThrow();

    const store = new UpdateStore(discovered.installation.stateDir);
    await store.initialize();

    const deployment = new DockerDeployment(
      discovered.installation,
      discovered.discoveryBlockers,
      undefined,
      undefined,
      (component) =>
        Promise.resolve(
          component === 'backend' ? acrPlatformShaBackend : acrPlatformShaWeb,
        ),
      helperVerifierSpy,
    );
    const planner = new Planner(
      discovered.installation,
      deployment,
      createBackupAdapter(discovered.installation.database),
      mockCatalog(),
      store,
    );
    const control = new UpdateControl(planner);

    const caps = await planner.capabilities();
    expect(caps.supported).toBe(true);
    expect(caps.ready).toBe(true);
    expect(caps.blockers).toEqual([]);
    // Zero-config updater profile must NOT show legacy 1.12 compatibility notice.
    expect(caps.notices).toBeUndefined();

    const plan = await planner.create();
    expect(plan.executable).toBe(true);

    const accepted = await control.accept(
      {
        planId: plan.planId,
        idempotencyKey: randomUUID(),
        acknowledgeDowntime: true,
      },
      'admin-1',
    );

    const workerContainer = findByRef(
      `rustdesk-console-update-${accepted.jobId}`,
    );
    expect(workerContainer).toBeDefined();
    expect(workerContainer!.State.Running).toBe(true);
    expect(workerContainer!.Image).toBe('sha256:backend-1.0.0');
    expect(workerContainer!.Config.Healthcheck).toEqual({ Test: ['NONE'] });
    expect(workerContainer!.Mounts).toContainEqual(
      expect.objectContaining({
        Type: 'bind',
        Source: '/var/packages/ContainerManager/var/run/docker.sock',
        Destination: '/var/run/docker.sock',
      }),
    );

    process.env.DOCKER_CONTAINER_ID = workerContainer!.Id;
    await new UpdateWorker(planner).run(accepted.jobId);
    workerContainer!.State.Running = false;

    const finished = await store.job(accepted.jobId);
    expect(finished.view.status).toBe('succeeded');
    expect(helperVerifierSpy).toHaveBeenCalledTimes(1);

    const updatedBackend = findByRef('synology-rustdesk-console-1')!;
    const updatedWeb = findByRef('synology-rustdesk-console-web-1')!;
    const updatedUpdater = findByRef('synology-updater-1')!;
    expect(updatedBackend.Image).toBe('sha256:backend-1.1.0');
    expect(updatedWeb.Image).toBe('sha256:web-1.1.0');
    expect(updatedUpdater.Image).toBe('sha256:backend-1.1.0');
    // Compose image label updated so next `docker compose up -d` does not trigger unnecessary recreation.
    expect(updatedBackend.Config.Labels?.['com.docker.compose.image']).toBe(
      'sha256:backend-1.1.0',
    );
    expect(updatedWeb.Config.Labels?.['com.docker.compose.image']).toBe(
      'sha256:web-1.1.0',
    );
    expect(updatedUpdater.Config.Labels?.['com.docker.compose.image']).toBe(
      'sha256:backend-1.1.0',
    );
    expect(
      updatedBackend.Config.Labels?.['io.rustdesk-console.tracks-latest'],
    ).toBe(`${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`);
    expect(
      updatedWeb.Config.Labels?.['io.rustdesk-console.tracks-latest'],
    ).toBe(`${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web`);
    // Local `:latest` tags were updated so future `docker compose up -d` never downgrades!
    expect(
      latestTags.get(`${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`),
    ).toBe('sha256:backend-1.1.0');
    expect(
      latestTags.get(`${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web`),
    ).toBe('sha256:web-1.1.0');
    // Recreated updater container preserves the isolated updater-state named volume!
    expect(
      updatedUpdater.Mounts.some(
        (m) => m.Type === 'volume' && m.Name === 'synology_updater-state',
      ),
    ).toBe(true);
    expect(Object.keys(updatedBackend.NetworkSettings.Networks).sort()).toEqual(
      ['synology_default', 'synology_rustdesk'],
    );
    // Rollback `-previous-` containers stay intact until terminal `succeeded` cleanup runs.
    expect(
      [...containers.values()].some((c) => c.Name.includes('-previous-')),
    ).toBe(true);

    await cleanupFinishedDockerWorkers(
      new DockerEngine(process.env.DOCKER_SOCKET!),
      store,
      discovered.installation.installationId,
    );
    expect(
      findByRef(`rustdesk-console-update-${accepted.jobId}`),
    ).toBeUndefined();
    expect(
      [...containers.values()].some((c) => c.Name.includes('-previous-')),
    ).toBe(false);

    // Next discovery preserves `usesLatest` via container label even if installation.json is removed!
    await fs.rm(join(discovered.installation.stateDir, 'installation.json'), {
      force: true,
    });
    jest.spyOn(buildInfoModule, 'readBuildInfo').mockReturnValue({
      version: '1.1.0',
      sourceCommit: commitV2,
      ready: true,
    });
    process.env.DOCKER_CONTAINER_ID = updatedUpdater.Id;
    const rediscovered = await discoverDockerInstallation();
    expect(rediscovered.discoveryBlockers.map((b) => b.code)).not.toContain(
      'DEPLOYMENT_IMAGE_PINNED',
    );
    expect(rediscovered.discoveryBlockers.map((b) => b.code)).not.toContain(
      'DEPLOYMENT_SHARED_LATEST_CONFLICT',
    );
    expect(rediscovered.installation.docker?.backendImage).toBe(
      `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console@sha256:${acrPlatformShaBackend}`,
    );
    expect(rediscovered.installation.docker?.webImage).toBe(
      `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web@sha256:${acrPlatformShaWeb}`,
    );
    expect(rediscovered.installation.docker?.backendUsesLatest).toBe(true);
    expect(rediscovered.installation.docker?.webUsesLatest).toBe(true);
    expect(rediscovered.installation.docker?.updaterUsesLatest).toBe(true);

    // If an operator subsequently recreates the container with a pinned tag/digest
    // (without tracks-latest label), `usesLatest` is false and discovery blocks!
    const pinnedBackendId = '7'.repeat(64);
    const pinnedLabels = { ...(updatedBackend.Config.Labels ?? {}) };
    delete pinnedLabels['io.rustdesk-console.tracks-latest'];
    containers.delete(updatedBackend.Id);
    containers.set(pinnedBackendId, {
      ...updatedBackend,
      Id: pinnedBackendId,
      Config: {
        ...updatedBackend.Config,
        Labels: pinnedLabels,
      },
    });
    const pinnedRecreated = await discoverDockerInstallation();
    expect(pinnedRecreated.installation.docker?.backendUsesLatest).toBe(false);
    expect(pinnedRecreated.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_IMAGE_PINNED',
    );
  });

  test('rolls back containers, networks, :latest tags, SQLite DB, and files when updated container fails health verification', async () => {
    failNewHealth = true;
    const discovered = await discoverDockerInstallation();
    const store = new UpdateStore(discovered.installation.stateDir);
    await store.initialize();

    const fastDeployment = new DockerDeployment(
      discovered.installation,
      discovered.discoveryBlockers,
      undefined,
      async (url) => {
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error('500 broken');
        }
        return (await res.json()) as Health;
      },
      (component) =>
        Promise.resolve(
          component === 'backend' ? acrPlatformShaBackend : acrPlatformShaWeb,
        ),
      helperVerifierSpy,
    );
    const realSetTimeout = global.setTimeout;
    jest
      .spyOn(global, 'setTimeout')
      .mockImplementation((fn: (...args: unknown[]) => void, ms?: number) => {
        return realSetTimeout(fn, ms === 2000 ? 5 : ms);
      });

    const planner = new Planner(
      discovered.installation,
      fastDeployment,
      createBackupAdapter(discovered.installation.database),
      mockCatalog(),
      store,
    );
    const control = new UpdateControl(planner);
    const plan = await planner.create();
    const accepted = await control.accept(
      {
        planId: plan.planId,
        idempotencyKey: randomUUID(),
        acknowledgeDowntime: true,
      },
      'admin-1',
    );

    const origSwitch = fastDeployment.switchApplications.bind(fastDeployment);
    jest
      .spyOn(fastDeployment, 'switchApplications')
      .mockImplementation(async (p) => {
        await origSwitch(p);
        await execSql(
          join(dataDir, 'rustdesk-console.db'),
          "UPDATE kv SET v = 'corrupted-by-1.1.0' WHERE k = 'state';",
        );
        await fs.writeFile(join(dataDir, 'avatars', 'logo.png'), 'corrupted');
      });

    const rollbackWorker = findByRef(
      `rustdesk-console-update-${accepted.jobId}`,
    );
    if (rollbackWorker) process.env.DOCKER_CONTAINER_ID = rollbackWorker.Id;
    await new UpdateWorker(planner).run(accepted.jobId);

    const rolledBack = await store.job(accepted.jobId);
    expect(rolledBack.view.status).toBe('rolled_back');

    const restoredBackend = findByRef('synology-rustdesk-console-1')!;
    const restoredWeb = findByRef('synology-rustdesk-console-web-1')!;
    expect(restoredBackend.Image).toBe('sha256:backend-1.0.0');
    expect(restoredBackend.State.Running).toBe(true);
    expect(
      Object.keys(restoredBackend.NetworkSettings.Networks).sort(),
    ).toEqual(['synology_default', 'synology_rustdesk']);
    expect(restoredWeb.Image).toBe('sha256:web-1.0.0');
    expect(restoredWeb.State.Running).toBe(true);
    expect(
      latestTags.get(`${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`),
    ).toBe('sha256:backend-1.0.0');

    expect(
      await queryVal(
        join(dataDir, 'rustdesk-console.db'),
        "SELECT v FROM kv WHERE k = 'state'",
      ),
    ).toBe('v1.0.0');
    expect(
      await fs.readFile(join(dataDir, 'avatars', 'logo.png'), 'utf8'),
    ).toBe('logo-v1');
  });

  test('reports INSTALLATION_VERSION_UNSUPPORTED blocker on :nightly and DEPLOYMENT_NETWORK_ISOLATED on disjoint bridge networks', async () => {
    jest.spyOn(buildInfoModule, 'readBuildInfo').mockReturnValue({
      version: '0.0.0-nightly.20261130',
      sourceCommit: commitV1,
      ready: true,
    });
    const discovered = await discoverDockerInstallation();
    expect(discovered.discoveryBlockers).toContainEqual(
      expect.objectContaining({ code: 'INSTALLATION_VERSION_UNSUPPORTED' }),
    );

    const backend = findByRef('synology-rustdesk-console-1')!;
    const isolatedWeb: DockerContainer = {
      ...findByRef('synology-rustdesk-console-web-1')!,
      HostConfig: { NetworkMode: 'other_net' },
      NetworkSettings: {
        Networks: { other_net: { IPAddress: '172.30.0.9' } },
      },
    };
    expect(() => resolvePeerHttpOrigin(backend, isolatedWeb, 80)).toThrow(
      expect.objectContaining({ code: 'DEPLOYMENT_NETWORK_ISOLATED' }),
    );
  });

  test('writes raw MySQL password without JSON quotes, preserves VolumeOptions.Subpath and missing worker networks, and blocks dynamic ports', async () => {
    const backend = findByRef('synology-rustdesk-console-1')!;
    const updater = findByRef('synology-updater-1')!;
    const web = findByRef('synology-rustdesk-console-web-1')!;
    backend.Config.Env = [
      `PORT=${appPort}`,
      `DATA_DIR=${dataDir}`,
      `SYSTEM_UPDATE_SOCKET=${join(ipcDir, 'control.sock')}`,
      `SYSTEM_UPDATE_MAINTENANCE_FILE=${join(maintDir, 'maintenance.json')}`,
      'DB_TYPE=mysql',
      'DB_HOST=mysql-host',
      'DB_USERNAME=console',
      'DB_PASSWORD=p@ss"word',
      'DB_DATABASE=console_db',
      'SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true',
    ];
    updater.Config.Env = [
      ...(updater.Config.Env ?? []),
      'NODE_EXTRA_CA_CERTS=/etc/ssl/corp-ca.pem',
    ];
    updater.HostConfig.Mounts = [
      {
        Type: 'volume',
        Source: 'synology_updater-state',
        Target: updaterRoot,
        ReadOnly: false,
        VolumeOptions: { Subpath: 'prod-state' },
      },
    ];

    const discovered = await discoverDockerInstallation();
    expect(discovered.discoveryBlockers).toEqual([]);
    expect(discovered.installation.database.kind).toBe('mysql');
    if (discovered.installation.database.kind === 'mysql') {
      expect(
        await fs.readFile(
          discovered.installation.database.passwordFile,
          'utf8',
        ),
      ).toBe('p@ss"word\n');
    }

    const deployment = new DockerDeployment(
      discovered.installation,
      discovered.discoveryBlockers,
    );
    // Start worker and verify Subpath + unioned backend networks are preserved;
    // then simulate partial-create stopped worker missing a network.
    const jobId = randomUUID();
    await deployment.startWorker(jobId);
    const worker = findByRef(`rustdesk-console-update-${jobId}`)!;
    expect(worker.Config.Env).toContain(
      'NODE_EXTRA_CA_CERTS=/etc/ssl/corp-ca.pem',
    );
    expect(worker.HostConfig.Mounts).toContainEqual(
      expect.objectContaining({
        Type: 'volume',
        Source: 'synology_updater-state',
        Target: updaterRoot,
        VolumeOptions: expect.objectContaining({
          Subpath: 'prod-state',
          NoCopy: true,
        }),
      }),
    );
    expect(worker.NetworkSettings.Networks.synology_rustdesk).toBeDefined();
    worker.State.Running = false;
    delete worker.NetworkSettings.Networks.synology_rustdesk;
    await deployment.startWorker(jobId);
    expect(worker.State.Running).toBe(true);
    expect(worker.NetworkSettings.Networks.synology_rustdesk).toBeDefined();

    // Dynamic published host ports must be blocked in both discovery and preflight.
    web.HostConfig.PortBindings = {
      [`${appPort}/tcp`]: [{ HostIp: '0.0.0.0', HostPort: '0' }],
    };
    const dynDisc = await discoverDockerInstallation();
    expect(dynDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_DYNAMIC_PORTS_UNSUPPORTED',
    );
    const dynPreflight = await deployment.preflight();
    expect(dynPreflight.map((b) => b.code)).toContain(
      'DEPLOYMENT_DYNAMIC_PORTS_UNSUPPORTED',
    );
  });

  test('blocks unsupported DB_TYPE and overlapping maintenance path at discovery, while accepting /run/docker.sock', async () => {
    const backend = findByRef('synology-rustdesk-console-1')!;
    const updater = findByRef('synology-updater-1')!;
    updater.Mounts = updater.Mounts.map((m) =>
      m.Destination === '/var/run/docker.sock'
        ? { ...m, Destination: '/run/docker.sock', Source: '/run/docker.sock' }
        : m,
    );
    const okRunSock = await discoverDockerInstallation();
    expect(okRunSock.discoveryBlockers).toEqual([]);

    // Configured DOCKER_SOCKET covered by a directory bind must win over a co-mounted default /var/run/docker.sock.
    const resolvedSocket = findDockerSocketMount(
      [
        {
          Type: 'bind',
          Source: '/var/run/docker.sock',
          Destination: '/var/run/docker.sock',
          RW: true,
        },
        {
          Type: 'bind',
          Source: '/srv/custom-docker-run',
          Destination: '/custom/run',
          RW: true,
        },
      ],
      '/custom/run/docker.sock',
    );
    expect(resolvedSocket?.source).toBe('/srv/custom-docker-run/docker.sock');

    // Leading spaces in DB_DATABASE must be preserved so discovery never diverges from TypeORM.
    backend.Config.Env = [
      `PORT=${appPort}`,
      `DATA_DIR=${dataDir}`,
      'DB_TYPE=mysql',
      'DB_HOST=mysql-host',
      'DB_USERNAME=console',
      'DB_DATABASE= tenant',
      'SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true',
    ];
    const spacedDb = await discoverDockerInstallation();
    expect(spacedDb.installation.database).toMatchObject({
      kind: 'mysql',
      database: ' tenant',
    });

    backend.Config.Env = [
      `PORT=${appPort}`,
      `DATA_DIR=${dataDir}`,
      'DB_TYPE=postgres',
    ];
    const badDb = await discoverDockerInstallation({
      maintenanceFile: join(dataDir, 'maintenance.json'),
    });
    expect(badDb.discoveryBlockers.map((b) => b.code)).toEqual(
      expect.arrayContaining(['DATABASE_UNSUPPORTED', 'STATE_NOT_ISOLATED']),
    );

    // Overlapping stateDir inside dataDir (including dot-prefixed `..updater`) must NEVER write installation-id.json or mysql.password into dataDir.
    const nestedStateDir = join(dataDir, '..updater-state');
    backend.Config.Env = [
      `PORT=${appPort}`,
      `DATA_DIR=${dataDir}`,
      'DB_TYPE=mysql',
      'DB_HOST=host.docker.internal',
      'DB_USERNAME=console',
      'DB_PASSWORD=top-secret-password',
      'DB_DATABASE=rustdesk_console',
      'SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true',
    ];
    const webContainer = findByRef('synology-rustdesk-console-web-1')!;
    webContainer.Config.Env = null as unknown as string[];
    const unisolated = await discoverDockerInstallation({
      stateDir: nestedStateDir,
    });
    expect(unisolated.discoveryBlockers.map((b) => b.code)).toContain(
      'STATE_NOT_ISOLATED',
    );
    await expect(
      fs.stat(join(nestedStateDir, 'installation-id.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      fs.stat(join(nestedStateDir, 'mysql.password')),
    ).rejects.toMatchObject({ code: 'ENOENT' });

    // Compose-labeled backend must NEVER fall back to a web container belonging to a different Compose project on a shared network.
    const originalWebProject =
      webContainer.Config.Labels?.['com.docker.compose.project'];
    webContainer.Config.Labels = {
      ...(webContainer.Config.Labels ?? {}),
      'com.docker.compose.project': 'other-stack',
    };
    const crossProject = await discoverDockerInstallation();
    expect(crossProject.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_WEB_NOT_FOUND',
    );
    webContainer.Config.Labels['com.docker.compose.project'] =
      originalWebProject!;

    // Worker container must inherit ExtraHosts / DNS settings from updater for host-MySQL / custom DNS.
    backend.Config.Env = [
      `PORT=${appPort}`,
      `DATA_DIR=${dataDir}`,
      `SYSTEM_UPDATE_SOCKET=${join(ipcDir, 'control.sock')}`,
      `SYSTEM_UPDATE_MAINTENANCE_FILE=${join(maintDir, 'maintenance.json')}`,
    ];
    updater.HostConfig.ExtraHosts = ['host.docker.internal:host-gateway'];
    updater.HostConfig.Dns = ['10.0.0.53'];
    updater.HostConfig.DnsSearch = ['corp.internal'];
    updater.HostConfig.DnsOptions = ['ndots:2'];
    const dnsDiscovered = await discoverDockerInstallation();
    expect(dnsDiscovered.discoveryBlockers).toEqual([]);
    const dnsDeployment = new DockerDeployment(dnsDiscovered.installation);
    const workerJobId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await dnsDeployment.startWorker(workerJobId);
    const workerContainer = findByRef(
      `rustdesk-console-update-${workerJobId}`,
    )!;
    expect(workerContainer.HostConfig.ExtraHosts).toEqual([
      'host.docker.internal:host-gateway',
    ]);
    expect(workerContainer.HostConfig.Dns).toEqual(['10.0.0.53']);
    expect(workerContainer.HostConfig.DnsSearch).toEqual(['corp.internal']);
    expect(workerContainer.HostConfig.DnsOptions).toEqual(['ndots:2']);
    expect(workerContainer.HostConfig.RestartPolicy).toEqual({
      Name: 'unless-stopped',
    });
  });

  test('guards pre-shutdown identity, snapshot-consistent fingerprinting, and only restores :latest tags mutated by this job', async () => {
    // 1. Fingerprint must reject if container ID/image changed after discovery (prevents old-version + new-fingerprint plans).
    const discovered = await discoverDockerInstallation();
    const deployment = new DockerDeployment(discovered.installation);
    const liveWeb = findByRef('synology-rustdesk-console-web-1')!;
    const origWebId = liveWeb.Id;
    containers.delete(origWebId);
    const recreatedWeb: DockerContainer = {
      ...structuredClone(liveWeb),
      Id: '9'.repeat(64),
      Image: 'sha256:web-2.0.0',
    };
    containers.set(recreatedWeb.Id, recreatedWeb);
    await expect(deployment.fingerprint()).rejects.toMatchObject({
      code: 'INSTALLATION_DRIFT',
    });

    // 2. stopApplications must verify BOTH container IDs before stopping EITHER container.
    const liveBackend = findByRef('synology-rustdesk-console-1')!;
    await expect(deployment.stopApplications()).rejects.toMatchObject({
      code: 'CONFIGURATION_DRIFT',
    });
    expect(liveBackend.State.Running).toBe(true);
    expect(recreatedWeb.State.Running).toBe(true);

    // Restore original web container for rollback :latest preservation test.
    containers.delete(recreatedWeb.Id);
    containers.set(origWebId, liveWeb);

    // 3. Admin pre-pulled `:latest -> sha256:admin-prepulled` BEFORE an update that fails prior to commit().
    //    Rollback must NOT overwrite the untouched `:latest` tag!
    const backendRepo = `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`;
    const prepulledImg: DockerImage = {
      Id: 'sha256:admin-prepulled',
      RepoTags: [`${backendRepo}:latest`],
      RepoDigests: [],
      Config: {},
    };
    images.set('sha256:admin-prepulled', prepulledImg);
    images.set(`${backendRepo}:latest`, prepulledImg);
    latestTags.set(backendRepo, 'sha256:admin-prepulled');

    failNewHealth = true;
    const store = new UpdateStore(discovered.installation.stateDir);
    await store.initialize();
    const fastDeployment = new DockerDeployment(
      discovered.installation,
      discovered.discoveryBlockers,
      undefined,
      async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error('500 broken');
        return (await res.json()) as Health;
      },
      (component) =>
        Promise.resolve(
          component === 'backend' ? acrPlatformShaBackend : acrPlatformShaWeb,
        ),
      helperVerifierSpy,
    );
    const realSetTimeout = global.setTimeout;
    jest
      .spyOn(global, 'setTimeout')
      .mockImplementation((fn: (...args: unknown[]) => void, ms?: number) => {
        return realSetTimeout(fn, ms === 2000 ? 5 : ms);
      });
    const planner = new Planner(
      discovered.installation,
      fastDeployment,
      createBackupAdapter(discovered.installation.database),
      mockCatalog(),
      store,
    );
    const control = new UpdateControl(planner);
    const planView = await planner.create();
    const accepted = await control.accept(
      {
        planId: planView.planId,
        idempotencyKey: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
        acknowledgeDowntime: true,
      },
      'admin',
    );
    await new UpdateWorker(planner).run(accepted.jobId);
    const rolledBack = await store.job(accepted.jobId);
    expect(rolledBack.view.status).toBe('rolled_back');
    // Untouched admin pre-pulled `:latest` was preserved!
    expect(latestTags.get(backendRepo)).toBe('sha256:admin-prepulled');

    // 4. When commit() DOES mutate `:latest` from pre-pulled -> 1.1.0, rollback restores the true previous binding (pre-pulled),
    //    NOT origImageId (1.0.0); and if an operator moves `:latest` afterward, rollback preserves the operator's move!
    failNewHealth = false;
    const preCommitPlan = await store.plan(planView.planId);
    // Simulate commit() mutating backend :latest from admin-prepulled -> backend-1.1.0 (while live container is updated).
    const backendLive = findByRef('synology-rustdesk-console-1')!;
    const updaterLive = findByRef('synology-updater-1')!;
    const savedImg = backendLive.Image;
    backendLive.Image = 'sha256:backend-1.1.0';
    updaterLive.Image = 'sha256:backend-1.1.0';
    await fastDeployment.commit(preCommitPlan);
    expect(latestTags.get(backendRepo)).toBe('sha256:backend-1.1.0');
    backendLive.Image = savedImg;
    updaterLive.Image = savedImg;

    // Restoring while `:latest` still points to backend-1.1.0 reverts it back to admin-prepulled (NOT backend-1.0.0)!
    await fastDeployment.restoreDeployment(rolledBack);
    expect(latestTags.get(backendRepo)).toBe('sha256:admin-prepulled');

    // Now re-run commit() on backend (writing backend-1.1.0 to the tag journal) and have an operator move
    // backend `:latest` to sha256:operator-custom; restoreDeployment must preserve the operator's tag!
    backendLive.Image = 'sha256:backend-1.1.0';
    updaterLive.Image = 'sha256:backend-1.1.0';
    await fastDeployment.commit(preCommitPlan);
    expect(latestTags.get(backendRepo)).toBe('sha256:backend-1.1.0');
    backendLive.Image = savedImg;
    updaterLive.Image = savedImg;

    const customImg: DockerImage = {
      Id: 'sha256:operator-custom',
      RepoTags: [`${backendRepo}:latest`],
      RepoDigests: [],
      Config: {},
    };
    images.set('sha256:operator-custom', customImg);
    images.set(`${backendRepo}:latest`, customImg);
    latestTags.set(backendRepo, 'sha256:operator-custom');
    await fastDeployment.restoreDeployment(rolledBack);
    expect(latestTags.get(backendRepo)).toBe('sha256:operator-custom');
  });

  async function setupLegacyThreeContainerFixture(opts: {
    dirName: string;
    updaterId: string;
    arch?: 'x64' | 'arm64';
    withSqlite?: boolean;
    withHelperServer?: boolean;
    overrideContent?: string;
    includeInstallMount?: boolean;
  }) {
    // Remove default updater-profile container and clear default env overrides so legacy fixture controls all paths.
    containers.delete('3'.repeat(64));
    delete process.env.SYSTEM_UPDATE_IPC_DIR;
    delete process.env.SYSTEM_UPDATE_MAINTENANCE_FILE;
    delete process.env.SYSTEM_UPDATE_STATE_DIR;
    if (opts.arch) {
      daemonArch = opts.arch === 'arm64' ? 'aarch64' : 'x86_64';
    }
    const projectDir = join(root, opts.dirName);
    const legacyDataDir = join(projectDir, 'data');
    const legacyStateDir = join(projectDir, 'updater-state');
    const legacyIpcDir = join(projectDir, 'updater-ipc');
    const legacyMaintDir = join(projectDir, 'updater-maintenance');
    await fs.mkdir(join(legacyDataDir, 'avatars'), { recursive: true });
    await fs.mkdir(legacyStateDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(legacyIpcDir, { recursive: true });
    await fs.mkdir(legacyMaintDir, { recursive: true });
    if (opts.withSqlite) {
      await fs.writeFile(
        join(legacyDataDir, 'avatars', 'logo.png'),
        'legacy-v1',
      );
      await execSql(
        join(legacyDataDir, 'rustdesk-console.db'),
        "PRAGMA journal_mode=WAL; CREATE TABLE kv(k TEXT PRIMARY KEY, v TEXT); INSERT INTO kv VALUES ('state', 'v1.0.0');",
      );
    }

    const legacyInstallationId = randomUUID();
    await fs.writeFile(
      join(legacyStateDir, 'installation.json'),
      JSON.stringify({
        schemaVersion: 1,
        installationId: legacyInstallationId,
        stateDir: legacyStateDir,
      }),
    );
    const overrideFile = join(projectDir, 'docker-compose.override.yml');
    const initialOverride =
      opts.overrideContent ??
      JSON.stringify(
        {
          services: {
            'rustdesk-console': {
              image: `ghcr.io/databk/rustdesk-console@sha256:${'1'.repeat(64)}`,
            },
            'rustdesk-console-web': {
              image: `ghcr.io/databk/rustdesk-console-web@sha256:${'2'.repeat(64)}`,
            },
            updater: {
              image: `ghcr.io/databk/rustdesk-console@sha256:${'1'.repeat(64)}`,
            },
          },
        },
        null,
        2,
      );
    await fs.writeFile(overrideFile, initialOverride, 'utf8');

    images.set(`ghcr.io/databk/rustdesk-console@sha256:${shaV2}`, {
      Id: 'sha256:backend-1.1.0',
      Config: {
        Env: ['APP_VERSION=1.1.0', `SOURCE_COMMIT=${commitV2}`],
        Labels: { 'org.opencontainers.image.revision': commitV2 },
      },
      RepoDigests: [`ghcr.io/databk/rustdesk-console@sha256:${shaV2}`],
    });
    images.set(`ghcr.io/databk/rustdesk-console-web@sha256:${shaV2}`, {
      Id: 'sha256:web-1.1.0',
      Config: { Labels: { 'org.opencontainers.image.revision': commitV2 } },
      RepoDigests: [`ghcr.io/databk/rustdesk-console-web@sha256:${shaV2}`],
    });

    const backend = findByRef('synology-rustdesk-console-1')!;
    const web = findByRef('synology-rustdesk-console-web-1')!;
    backend.Config.Image = `ghcr.io/databk/rustdesk-console@sha256:${'1'.repeat(64)}`;
    backend.Config.Env = [
      `PORT=${appPort}`,
      'DATA_DIR=/data',
      'DB_TYPE=sqlite',
      'SYSTEM_UPDATE_SOCKET=/run/rustdesk-console-updater/control.sock',
      'SYSTEM_UPDATE_MAINTENANCE_FILE=/var/lib/rustdesk-console-maintenance/maintenance.json',
    ];
    backend.Mounts = [
      { Type: 'bind', Source: legacyDataDir, Destination: '/data', RW: true },
      {
        Type: 'bind',
        Source: legacyIpcDir,
        Destination: '/run/rustdesk-console-updater',
        RW: false,
      },
      {
        Type: 'bind',
        Source: legacyMaintDir,
        Destination: '/var/lib/rustdesk-console-maintenance',
        RW: false,
      },
    ];
    web.Config.Image = `ghcr.io/databk/rustdesk-console-web@sha256:${'2'.repeat(64)}`;

    const helperSocketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\console-3c-${randomUUID()}`
        : join(legacyIpcDir, 'control.sock');
    const updaterContainer: DockerContainer = {
      Id: opts.updaterId,
      Name: '/synology-updater-1',
      Image: 'sha256:backend-1.0.0',
      State: { Running: true },
      Config: {
        Hostname: opts.updaterId.slice(0, 12),
        Image: `ghcr.io/databk/rustdesk-console@sha256:${'1'.repeat(64)}`,
        Cmd: ['node', '/app/deployment/compose-bootstrap.mjs'],
        Env: [
          'SYSTEM_UPDATE_ROLE=updater',
          `SYSTEM_UPDATE_COMPOSE_ROOT=${projectDir}`,
          `SYSTEM_UPDATE_INSTALLATION=${join(legacyStateDir, 'installation.json')}`,
          `SYSTEM_UPDATE_SOCKET=${helperSocketPath}`,
          `SYSTEM_UPDATE_MAINTENANCE_FILE=${join(legacyMaintDir, 'maintenance.json')}`,
          'SYSTEM_UPDATE_SOCKET_GID=1000',
        ],
        Labels: {
          'com.docker.compose.project': 'synology',
          'com.docker.compose.service': 'updater',
          'com.docker.compose.project.working_dir': projectDir,
          'com.docker.compose.project.config_files': `${join(projectDir, 'docker-compose.yml')},${overrideFile}`,
        },
      },
      HostConfig: { RestartPolicy: { Name: 'unless-stopped' } },
      Mounts: [
        {
          Type: 'bind',
          Source: '/var/run/docker.sock',
          Destination: '/var/run/docker.sock',
          RW: true,
        },
        ...(opts.includeInstallMount
          ? [
              {
                Type: 'bind',
                Source: projectDir,
                Destination: '/install',
                RW: true,
              },
            ]
          : []),
        { Type: 'bind', Source: projectDir, Destination: projectDir, RW: true },
      ],
      NetworkSettings: {
        Networks: {
          synology_default: {
            IPAddress: '127.0.0.1',
            Aliases: ['updater', opts.updaterId.slice(0, 12)],
          },
        },
      },
    };
    containers.set(opts.updaterId, updaterContainer);

    let activeJobIdRef: string | null = null;
    let helperServer: ReturnType<typeof createServer> | null = null;
    if (opts.withHelperServer) {
      helperServer = createServer((req, res) => {
        req.resume();
        req.on('end', () => {
          const liveUpdater = findByRef('synology-updater-1');
          const ver =
            liveUpdater?.Image === 'sha256:backend-1.1.0' ? '1.1.0' : '1.0.0';
          const sha = ver === '1.1.0' ? commitV2 : commitV1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              protocolVersion: 1,
              installationId: legacyInstallationId,
              activeJobId: activeJobIdRef,
              version: ver,
              sourceCommit: sha,
              ready: Boolean(liveUpdater?.State.Running),
            }),
          );
        });
      });
      await new Promise<void>((r) => helperServer!.listen(helperSocketPath, r));
    }

    process.env.DOCKER_CONTAINER_ID = opts.updaterId;
    process.env.SYSTEM_UPDATE_ROLE = 'updater';
    process.env.SYSTEM_UPDATE_COMPOSE_ROOT = projectDir;
    if (opts.withHelperServer) {
      process.env.SYSTEM_UPDATE_SOCKET = helperSocketPath;
    }
    delete process.env.SYSTEM_UPDATE_ROOT;
    delete process.env.DATA_DIR;

    return {
      projectDir,
      legacyDataDir,
      legacyStateDir,
      legacyIpcDir,
      legacyInstallationId,
      overrideFile,
      initialOverride,
      helperSocketPath,
      origBackendId: backend.Id,
      origWebId: web.Id,
      updaterContainer,
      setActiveJobId: (id: string | null) => {
        activeJobIdRef = id;
      },
      close: async () => {
        if (helperServer) {
          await new Promise<void>((r) => helperServer.close(() => r()));
        }
      },
    };
  }

  test.each(['x64', 'arm64'] as const)(
    'legacy 3-container Compose deployment (%s): discovers control vs backend, preserves installationId, emits LEGACY_UPDATER_CONTAINER notice, updates all 3 containers + override, and cleans up',
    async (arch) => {
      const fx = await setupLegacyThreeContainerFixture({
        dirName: `legacy-stack-${arch}`,
        updaterId: '3'.repeat(64),
        arch,
        withSqlite: true,
        withHelperServer: true,
        includeInstallMount: true,
      });
      try {
        const discovered = await discoverDockerInstallation({
          ipcDir: fx.legacyIpcDir,
        });
        expect(discovered.discoveryBlockers).toEqual([]);
        expect(discovered.installation.installationId).toBe(
          fx.legacyInstallationId,
        );
        expect(discovered.installation.platform.arch).toBe(arch);
        expect(discovered.installation.dataDir).toBe(fx.legacyDataDir);
        expect(discovered.installation.stateDir).toBe(fx.legacyStateDir);
        expect(discovered.installation.docker?.updaterName).toBe(
          'synology-updater-1',
        );
        expect(discovered.installation.docker?.overrideFile).toBe(
          fx.overrideFile,
        );
        expect(discovered.installation.docker?.composeServices).toEqual({
          backend: 'rustdesk-console',
          web: 'rustdesk-console-web',
          updater: 'updater',
        });
        expect(() =>
          validateInstallation(discovered.installation),
        ).not.toThrow();

        const store = new UpdateStore(discovered.installation.stateDir);
        await store.initialize();
        const deployment = new DockerDeployment(
          discovered.installation,
          discovered.discoveryBlockers,
        );
        const planner = new Planner(
          discovered.installation,
          deployment,
          createBackupAdapter(discovered.installation.database),
          mockCatalog(arch),
          store,
        );
        const caps = await planner.capabilities();
        expect(caps.supported).toBe(true);
        expect(caps.ready).toBe(true);
        expect(caps.notices).toEqual([
          expect.objectContaining({ code: 'LEGACY_UPDATER_CONTAINER' }),
        ]);

        const control = new UpdateControl(planner);
        const plan = await planner.create();
        expect(plan.executable).toBe(true);
        const accepted = await control.accept(
          {
            planId: plan.planId,
            idempotencyKey: randomUUID(),
            acknowledgeDowntime: true,
          },
          'admin-legacy',
        );
        fx.setActiveJobId(accepted.jobId);

        const worker = findByRef(`rustdesk-console-update-${accepted.jobId}`)!;
        expect(worker).toBeDefined();
        expect(worker.Image).toBe('sha256:backend-1.0.0');
        expect(worker.Config.Env).toContain(
          `SYSTEM_UPDATE_SOCKET=${fx.helperSocketPath}`,
        );
        expect(worker.Config.Env).toContain(`DATA_DIR=${fx.legacyDataDir}`);
        expect(worker.HostConfig.Mounts).toContainEqual(
          expect.objectContaining({
            Type: 'bind',
            Source: fx.projectDir,
            Target: fx.projectDir,
            ReadOnly: false,
          }),
        );

        process.env.DOCKER_CONTAINER_ID = worker.Id;
        await new UpdateWorker(planner).run(accepted.jobId);

        const done = await store.job(accepted.jobId);
        expect(done.view.status).toBe('succeeded');

        // All 3 containers upgraded to verified 1.1.0 image!
        expect(findByRef('synology-rustdesk-console-1')?.Image).toBe(
          'sha256:backend-1.1.0',
        );
        expect(findByRef('synology-rustdesk-console-web-1')?.Image).toBe(
          'sha256:web-1.1.0',
        );
        expect(findByRef('synology-updater-1')?.Image).toBe(
          'sha256:backend-1.1.0',
        );
        expect(findByRef('synology-updater-1')?.State.Running).toBe(true);

        // docker-compose.override.yml updated with verified digests for all 3 services so `docker compose up -d` never downgrades!
        const updatedOverride = JSON.parse(
          await fs.readFile(fx.overrideFile, 'utf8'),
        ) as { services: Record<string, { image: string }> };
        expect(updatedOverride).toEqual({
          services: {
            'rustdesk-console': {
              image: `ghcr.io/databk/rustdesk-console@sha256:${shaV2}`,
            },
            'rustdesk-console-web': {
              image: `ghcr.io/databk/rustdesk-console-web@sha256:${shaV2}`,
            },
            updater: {
              image: `ghcr.io/databk/rustdesk-console@sha256:${shaV2}`,
            },
          },
        });

        // Cleanup removes worker, all 3 `-previous-` containers, and override backup journal!
        worker.State.Running = false;
        const planPrefix = plan.planId.slice(0, 12);
        expect(
          findByRef(`synology-updater-1-previous-${planPrefix}`),
        ).toBeDefined();
        const cleaned = new Set<string>();
        await cleanupFinishedDockerWorkers(
          new DockerEngine(process.env.DOCKER_SOCKET!),
          store,
          fx.legacyInstallationId,
          cleaned,
        );
        expect(cleaned.has(accepted.jobId)).toBe(true);
        expect(
          findByRef(`rustdesk-console-update-${accepted.jobId}`),
        ).toBeUndefined();
        expect(
          findByRef(`synology-rustdesk-console-1-previous-${planPrefix}`),
        ).toBeUndefined();
        expect(
          findByRef(`synology-rustdesk-console-web-1-previous-${planPrefix}`),
        ).toBeUndefined();
        expect(
          findByRef(`synology-updater-1-previous-${planPrefix}`),
        ).toBeUndefined();
        await expect(
          fs.stat(
            join(fx.legacyStateDir, `docker-override-${planPrefix}.json`),
          ),
        ).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await fx.close();
      }
    },
  );

  test('legacy 3-container Compose deployment rolls back backend, web, updater, data, and docker-compose.override.yml on failure after helper/override update', async () => {
    const updaterId = '4'.repeat(64);
    const fx = await setupLegacyThreeContainerFixture({
      dirName: 'legacy-rollback',
      updaterId,
      withSqlite: true,
      withHelperServer: true,
    });
    try {
      const discovered = await discoverDockerInstallation({
        ipcDir: fx.legacyIpcDir,
      });
      expect(discovered.discoveryBlockers).toEqual([]);

      const store = new UpdateStore(discovered.installation.stateDir);
      await store.initialize();
      const deployment = new DockerDeployment(
        discovered.installation,
        discovered.discoveryBlockers,
      );
      // Simulate failure right after commit() writes docker-compose.override.yml (before commit_decided).
      const origCommit = deployment.commit.bind(deployment);
      let overrideAfterCommit = '';
      jest.spyOn(deployment, 'commit').mockImplementation(async (p) => {
        await origCommit(p);
        overrideAfterCommit = await fs.readFile(fx.overrideFile, 'utf8');
        await execSql(
          join(fx.legacyDataDir, 'rustdesk-console.db'),
          "UPDATE kv SET v = 'mutated-by-1.1.0' WHERE k = 'state';",
        );
        throw new Error('simulated failure before commit_decided');
      });

      const planner = new Planner(
        discovered.installation,
        deployment,
        createBackupAdapter(discovered.installation.database),
        mockCatalog('x64'),
        store,
      );
      const control = new UpdateControl(planner);
      const plan = await planner.create();
      const accepted = await control.accept(
        {
          planId: plan.planId,
          idempotencyKey: randomUUID(),
          acknowledgeDowntime: true,
        },
        'admin-legacy',
      );
      fx.setActiveJobId(accepted.jobId);

      const worker = findByRef(`rustdesk-console-update-${accepted.jobId}`)!;
      process.env.DOCKER_CONTAINER_ID = worker.Id;
      await new UpdateWorker(planner).run(accepted.jobId);

      const done = await store.job(accepted.jobId);
      expect(done.view.status).toBe('rolled_back');
      expect(overrideAfterCommit).toContain(
        `ghcr.io/databk/rustdesk-console@sha256:${shaV2}`,
      );
      expect(overrideAfterCommit).toContain(
        `ghcr.io/databk/rustdesk-console-web@sha256:${shaV2}`,
      );

      // All 3 original containers restored & running!
      expect(findByRef('synology-rustdesk-console-1')?.Id).toBe(
        fx.origBackendId,
      );
      expect(findByRef('synology-rustdesk-console-1')?.Image).toBe(
        'sha256:backend-1.0.0',
      );
      expect(findByRef('synology-rustdesk-console-web-1')?.Id).toBe(
        fx.origWebId,
      );
      expect(findByRef('synology-rustdesk-console-web-1')?.Image).toBe(
        'sha256:web-1.0.0',
      );
      expect(findByRef('synology-updater-1')?.Id).toBe(updaterId);
      expect(findByRef('synology-updater-1')?.Image).toBe(
        'sha256:backend-1.0.0',
      );
      expect(findByRef('synology-updater-1')?.State.Running).toBe(true);

      // Database and docker-compose.override.yml restored byte-for-byte!
      expect(
        await queryVal(
          join(fx.legacyDataDir, 'rustdesk-console.db'),
          "SELECT v FROM kv WHERE k = 'state'",
        ),
      ).toBe('v1.0.0');
      expect(await fs.readFile(fx.overrideFile, 'utf8')).toBe(
        fx.initialOverride,
      );
    } finally {
      await fx.close();
    }
  });

  test('legacy 3-container discovery blocks diverged/nightly updater builds and refuses to overwrite user-authored or unlisted override files', async () => {
    const fx = await setupLegacyThreeContainerFixture({
      dirName: 'legacy-guards',
      updaterId: '5'.repeat(64),
      overrideContent: JSON.stringify({
        services: {
          'rustdesk-console-web': {
            image: `ghcr.io/databk/rustdesk-console-web@sha256:${'2'.repeat(64)}`,
            ports: ['8080:80'],
          },
        },
      }),
    });

    // 1. User-authored override with extra keys is NOT adopted (`overrideFile === undefined`),
    // and because the containers run pinned digests without a managed override, discovery blocks
    // with `DEPLOYMENT_IMAGE_PINNED` (preventing silent downgrade on `docker compose up -d`).
    const userOverrideDisc = await discoverDockerInstallation({
      ipcDir: fx.legacyIpcDir,
    });
    expect(userOverrideDisc.installation.docker?.overrideFile).toBeUndefined();
    expect(userOverrideDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_IMAGE_PINNED',
    );

    // Switching those containers to `:latest` passes discovery while still leaving the
    // user-authored override untouched (`overrideFile === undefined`).
    const legacyBackend = findByRef('synology-rustdesk-console-1')!;
    const legacyWeb = findByRef('synology-rustdesk-console-web-1')!;
    const origImages = {
      backend: legacyBackend.Config.Image,
      web: legacyWeb.Config.Image,
      updater: fx.updaterContainer.Config.Image,
    };
    legacyBackend.Config.Image = 'ghcr.io/databk/rustdesk-console:latest';
    legacyWeb.Config.Image = 'ghcr.io/databk/rustdesk-console-web:latest';
    fx.updaterContainer.Config.Image = 'ghcr.io/databk/rustdesk-console:latest';
    const latestWithUserOverride = await discoverDockerInstallation({
      ipcDir: fx.legacyIpcDir,
    });
    expect(latestWithUserOverride.discoveryBlockers).toEqual([]);
    expect(
      latestWithUserOverride.installation.docker?.overrideFile,
    ).toBeUndefined();
    legacyBackend.Config.Image = origImages.backend;
    legacyWeb.Config.Image = origImages.web;
    fx.updaterContainer.Config.Image = origImages.updater;

    // 2. Managed image-only override NOT listed in explicit config_files is also NOT adopted.
    await fs.writeFile(
      fx.overrideFile,
      JSON.stringify({
        services: {
          'rustdesk-console': {
            image: `ghcr.io/databk/rustdesk-console@sha256:${'1'.repeat(64)}`,
          },
          'rustdesk-console-web': {
            image: `ghcr.io/databk/rustdesk-console-web@sha256:${'2'.repeat(64)}`,
          },
          updater: {
            image: `ghcr.io/databk/rustdesk-console@sha256:${'1'.repeat(64)}`,
          },
        },
      }),
      'utf8',
    );
    fx.updaterContainer.Config.Labels![
      'com.docker.compose.project.config_files'
    ] = join(fx.projectDir, 'docker-compose.yml');
    const unlistedDisc = await discoverDockerInstallation({
      ipcDir: fx.legacyIpcDir,
    });
    expect(unlistedDisc.installation.docker?.overrideFile).toBeUndefined();

    // 3. Diverged updater release (1.0.1 vs backend 1.0.0) blocks with INSTALLATION_DRIFT.
    jest.spyOn(buildInfoModule, 'readBuildInfo').mockReturnValue({
      version: '1.0.1',
      sourceCommit: commitV2,
      ready: true,
    });
    const diverged = await discoverDockerInstallation({
      ipcDir: fx.legacyIpcDir,
    });
    expect(diverged.discoveryBlockers.map((b) => b.code)).toContain(
      'INSTALLATION_DRIFT',
    );

    // 4. Nightly/dev updater build blocks with INSTALLATION_VERSION_UNSUPPORTED.
    jest.spyOn(buildInfoModule, 'readBuildInfo').mockReturnValue({
      version: '0.0.0-nightly.20261201',
      sourceCommit: commitV1,
      ready: false,
    });
    const nightly = await discoverDockerInstallation({
      ipcDir: fx.legacyIpcDir,
    });
    expect(nightly.discoveryBlockers.map((b) => b.code)).toContain(
      'INSTALLATION_VERSION_UNSUPPORTED',
    );
  });

  test('blocks pinned tags/digests, enforces accurate multi-stack :latest conflicts, and untags newly created :latest on rollback', async () => {
    const backend = findByRef('synology-rustdesk-console-1')!;
    const web = findByRef('synology-rustdesk-console-web-1')!;
    const updater = findByRef('synology-updater-1')!;

    // 1. Pinned version tag (`:1.0.0`) without a managed override must block.
    backend.Config.Image = 'databk/rustdesk-console:1.0.0';
    web.Config.Image = 'databk/rustdesk-console-web:1.0.0';
    updater.Config.Image = 'databk/rustdesk-console:1.0.0';
    const pinnedTagDisc = await discoverDockerInstallation();
    expect(pinnedTagDisc.discoveryBlockers.map((b) => b.code)).toEqual([
      'DEPLOYMENT_IMAGE_PINNED',
      'DEPLOYMENT_IMAGE_PINNED',
      'DEPLOYMENT_IMAGE_PINNED',
    ]);
    const pinnedTagPreflight = await new DockerDeployment(
      pinnedTagDisc.installation,
    ).preflight();
    expect(pinnedTagPreflight.map((b) => b.code)).toEqual([
      'DEPLOYMENT_IMAGE_PINNED',
      'DEPLOYMENT_IMAGE_PINNED',
      'DEPLOYMENT_IMAGE_PINNED',
    ]);

    // 2. Pinned digest (`@sha256:...`) without persisted `:latest` lineage must block.
    backend.Config.Image = `ghcr.io/databk/rustdesk-console@sha256:${'1'.repeat(64)}`;
    web.Config.Image = 'ghcr.io/databk/rustdesk-console-web:latest';
    updater.Config.Image = 'ghcr.io/databk/rustdesk-console:latest';
    const pinnedDigestDisc = await discoverDockerInstallation();
    expect(pinnedDigestDisc.discoveryBlockers.map((b) => b.code)).toEqual([
      'DEPLOYMENT_IMAGE_PINNED',
    ]);

    // 3. A co-located sibling stack pinned to a fixed tag (`:1.0.0`) must NOT trigger
    //    false-positive DEPLOYMENT_SHARED_LATEST_CONFLICT!
    backend.Config.Image = `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console:latest`;
    web.Config.Image = `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console-web:latest`;
    updater.Config.Image = `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console:latest`;
    const siblingId = '9'.repeat(64);
    containers.set(siblingId, {
      ...structuredClone(backend),
      Id: siblingId,
      Name: '/staging-rustdesk-console-1',
      Config: {
        ...structuredClone(backend.Config),
        Image: `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console:1.0.0`,
        Labels: {
          'com.docker.compose.project': 'staging',
          'com.docker.compose.service': 'rustdesk-console',
        },
      },
    });
    const pinnedSiblingDisc = await discoverDockerInstallation();
    expect(pinnedSiblingDisc.discoveryBlockers).toEqual([]);

    // 4. Sibling stack tracking `:latest` (or upgraded to digest with tracks-latest label) MUST block!
    const sibling = containers.get(siblingId)!;
    sibling.Config.Image = `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console@sha256:${'c'.repeat(64)}`;
    sibling.Config.Labels!['io.rustdesk-console.tracks-latest'] =
      `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`;
    const sharedConflictDisc = await discoverDockerInstallation();
    expect(sharedConflictDisc.discoveryBlockers.map((b) => b.code)).toEqual([
      'DEPLOYMENT_SHARED_LATEST_CONFLICT',
    ]);
    const sharedConflictPreflight = await new DockerDeployment(
      sharedConflictDisc.installation,
    ).preflight();
    expect(sharedConflictPreflight.map((b) => b.code)).toEqual([
      'DEPLOYMENT_SHARED_LATEST_CONFLICT',
    ]);
    containers.delete(siblingId);

    // 5. Rollback when `:latest` did NOT exist prior to commit() must untag `:latest`
    //    so subsequent `docker compose up -d` cannot re-adopt the rolled-back image.
    const backendRepo = `${DEFAULT_ACR_DOMAIN}/databk/rustdesk-console`;
    latestTags.delete(backendRepo);
    images.delete(`${backendRepo}:latest`);
    const cleanDisc = await discoverDockerInstallation();
    expect(cleanDisc.discoveryBlockers).toEqual([]);
    const store = new UpdateStore(cleanDisc.installation.stateDir);
    await store.initialize();
    const deployment = new DockerDeployment(
      cleanDisc.installation,
      [],
      undefined,
      undefined,
      (component) =>
        Promise.resolve(
          component === 'backend' ? acrPlatformShaBackend : acrPlatformShaWeb,
        ),
      helperVerifierSpy,
    );
    const planner = new Planner(
      cleanDisc.installation,
      deployment,
      createBackupAdapter(cleanDisc.installation.database),
      mockCatalog(),
      store,
    );
    const planView = await planner.create();
    const persistedPlan = await store.plan(planView.planId);
    backend.Image = 'sha256:backend-1.1.0';
    updater.Image = 'sha256:backend-1.1.0';
    await deployment.commit(persistedPlan);
    expect(latestTags.get(backendRepo)).toBe('sha256:backend-1.1.0');
    backend.Image = 'sha256:backend-1.0.0';
    updater.Image = 'sha256:backend-1.0.0';
    await deployment.restoreDeployment({
      view: {
        protocolVersion: 1,
        installationId: cleanDisc.installation.installationId,
        jobId: randomUUID(),
        planId: planView.planId,
        status: 'running',
        phase: 'committing',
        components: planView.components,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        finishedAt: null,
        resultCode: null,
        safeMessage: '',
        recoveryGuidance: null,
      },
      idempotencyKey: randomUUID(),
      requestDigest: 'd',
      actorId: 'admin',
      plan: persistedPlan,
      originalInstallation: cleanDisc.installation,
      operations: {},
    });
    expect(latestTags.has(backendRepo)).toBe(false);
  });

  test('blocks AutoRemove (--rm), Swarm/Kubernetes orchestrators, non-updater containers, and unsafe non-Compose pairing', async () => {
    const backend = findByRef('synology-rustdesk-console-1')!;
    const web = findByRef('synology-rustdesk-console-web-1')!;
    const updater = findByRef('synology-updater-1')!;

    // 1. AutoRemove (--rm) must be blocked in discovery, preflight, and stopApplications before stopping any container!
    web.HostConfig.AutoRemove = true;
    const autoRmDisc = await discoverDockerInstallation();
    expect(autoRmDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_AUTOREMOVE_UNSUPPORTED',
    );
    const cleanInst = {
      ...autoRmDisc.installation,
      docker: { ...autoRmDisc.installation.docker! },
    };
    const dep = new DockerDeployment(cleanInst);
    expect((await dep.preflight()).map((b) => b.code)).toContain(
      'DEPLOYMENT_AUTOREMOVE_UNSUPPORTED',
    );
    await expect(dep.stopApplications()).rejects.toMatchObject({
      code: 'DEPLOYMENT_AUTOREMOVE_UNSUPPORTED',
    });
    // Web container must NOT have been stopped or auto-deleted!
    expect(findByRef('synology-rustdesk-console-web-1')?.State.Running).toBe(
      true,
    );
    web.HostConfig.AutoRemove = false;

    // 2. Swarm / Kubernetes labels must be blocked.
    backend.Config.Labels!['com.docker.swarm.service.id'] = 'swarm-svc-1';
    const swarmDisc = await discoverDockerInstallation();
    expect(swarmDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_ORCHESTRATOR_UNSUPPORTED',
    );
    delete backend.Config.Labels!['com.docker.swarm.service.id'];

    // 3. Running docker-daemon inside API container (non-updater) must be rejected.
    process.env.DOCKER_CONTAINER_ID = backend.Id;
    const wrongRoleDisc = await discoverDockerInstallation();
    expect(wrongRoleDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DOCKER_LAYOUT_UNSUPPORTED',
    );
    process.env.DOCKER_CONTAINER_ID = updater.Id;

    // 4. Non-Compose pairing must NOT match on default `bridge` or `host`, and must NOT grab another Compose project's web container.
    delete updater.Config.Labels!['com.docker.compose.project'];
    delete backend.Config.Labels!['com.docker.compose.project'];
    updater.NetworkSettings.Networks = { bridge: { IPAddress: '127.0.0.1' } };
    backend.NetworkSettings.Networks = { bridge: { IPAddress: '127.0.0.1' } };
    web.NetworkSettings.Networks = { bridge: { IPAddress: '127.0.0.1' } };
    const bridgeDisc = await discoverDockerInstallation();
    expect(bridgeDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_BACKEND_NOT_FOUND',
    );

    // Setting explicit SYSTEM_UPDATE_BACKEND_CONTAINER / SYSTEM_UPDATE_WEB_CONTAINER on a dedicated network succeeds.
    delete web.Config.Labels!['com.docker.compose.project'];
    updater.NetworkSettings.Networks = {
      custom_net: { IPAddress: '127.0.0.1' },
    };
    backend.NetworkSettings.Networks = {
      custom_net: { IPAddress: '127.0.0.1' },
    };
    web.NetworkSettings.Networks = { custom_net: { IPAddress: '127.0.0.1' } };
    process.env.SYSTEM_UPDATE_BACKEND_CONTAINER = 'synology-rustdesk-console-1';
    process.env.SYSTEM_UPDATE_WEB_CONTAINER = 'synology-rustdesk-console-web-1';
    const explicitDisc = await discoverDockerInstallation();
    expect(explicitDisc.discoveryBlockers).toEqual([]);
  });

  test('reconcile supervises active jobs from record.originalInstallation across updater restarts and rejects unverified placeholder worker mounts', async () => {
    const discovered = await discoverDockerInstallation();
    expect(discovered.discoveryBlockers).toEqual([]);
    const store = new UpdateStore(discovered.installation.stateDir);
    await store.initialize();
    const deployment = new DockerDeployment(
      discovered.installation,
      [],
      undefined,
      undefined,
      (component) =>
        Promise.resolve(
          component === 'backend' ? acrPlatformShaBackend : acrPlatformShaWeb,
        ),
      helperVerifierSpy,
    );
    const planner = new Planner(
      discovered.installation,
      deployment,
      createBackupAdapter(discovered.installation.database),
      mockCatalog(),
      store,
    );
    const planView = await planner.create();
    const persistedPlan = await store.plan(planView.planId);

    // Simulate updater container restarting after host reboot while backend & web are stopped
    // AND live discovery throws (e.g. broken reload) — reconcile must still restart worker from record!
    findByRef('synology-rustdesk-console-1')!.State.Running = false;
    findByRef('synology-rustdesk-console-web-1')!.State.Running = false;
    const jobId = randomUUID();
    await store.saveJob({
      view: {
        protocolVersion: 1,
        installationId: discovered.installation.installationId,
        jobId,
        planId: planView.planId,
        status: 'running',
        phase: 'switching',
        components: planView.components,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        finishedAt: null,
        resultCode: null,
        safeMessage: 'Switching containers.',
        recoveryGuidance: null,
      },
      idempotencyKey: randomUUID(),
      requestDigest: 'req',
      actorId: 'admin',
      plan: persistedPlan,
      originalInstallation: discovered.installation,
      operations: { fence: 'done', stop: 'done', backup: 'done' },
    });

    const failingReload = jest.fn(() =>
      Promise.reject(new Error('live discovery unavailable during reboot')),
    );
    const control = new UpdateControl(
      planner,
      failingReload,
      (record) => new DockerDeployment(record.originalInstallation),
    );
    await control.reconcile();
    expect(failingReload).not.toHaveBeenCalled();
    const restartedWorker = findByRef(`rustdesk-console-update-${jobId}`);
    expect(restartedWorker?.State.Running).toBe(true);

    // Also verify post-commit_decided job still gets supervised by reconcile until terminal!
    restartedWorker!.State.Running = false;
    const postDecisionRecord = await store.job(jobId);
    postDecisionRecord.decision = 'commit_decided';
    await store.saveJob(postDecisionRecord);
    await control.reconcile();
    expect(findByRef(`rustdesk-console-update-${jobId}`)?.State.Running).toBe(
      true,
    );

    // Unverified fallback installation with empty updaterId must refuse startWorker
    // rather than copying mounts from a placeholder-named container.
    const fallbackInst = {
      ...structuredClone(discovered.installation),
      docker: {
        ...structuredClone(discovered.installation.docker!),
        updaterId: '',
        updaterName: 'synology-updater-1',
      },
    };
    await expect(
      new DockerDeployment(fallbackInst).startWorker(randomUUID()),
    ).rejects.toMatchObject({ code: 'DOCKER_LAYOUT_UNSUPPORTED' });
  });

  test('prunes excess retained backups for older succeeded jobs while protecting active and recovery_required backups', async () => {
    const discovered = await discoverDockerInstallation();
    const store = new UpdateStore(discovered.installation.stateDir);
    await store.initialize();
    const planner = new Planner(
      discovered.installation,
      new DockerDeployment(discovered.installation),
      createBackupAdapter(discovered.installation.database),
      mockCatalog(),
      store,
    );
    const planView = await planner.create();
    const persistedPlan = await store.plan(planView.planId);

    const makeJob = async (
      status: 'succeeded' | 'recovery_required' | 'running',
      ts: string,
    ) => {
      const id = randomUUID();
      await store.saveJob({
        view: {
          protocolVersion: 1,
          installationId: discovered.installation.installationId,
          jobId: id,
          planId: planView.planId,
          status,
          phase: 'committing',
          components: planView.components,
          createdAt: ts,
          updatedAt: ts,
          finishedAt: status === 'running' ? null : ts,
          resultCode: status === 'succeeded' ? 'UPDATED' : null,
          safeMessage: '',
          recoveryGuidance: null,
        },
        idempotencyKey: randomUUID(),
        requestDigest: 'r',
        actorId: 'admin',
        plan: persistedPlan,
        originalInstallation: discovered.installation,
        operations: {},
      });
      const dir = join(discovered.installation.stateDir, 'backups', id);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(join(dir, 'snapshot.json'), '{}');
      return { id, dir };
    };

    const s1 = await makeJob('succeeded', '2026-12-01T01:00:00.000Z');
    const s2 = await makeJob('succeeded', '2026-12-01T02:00:00.000Z');
    const s3 = await makeJob('succeeded', '2026-12-01T03:00:00.000Z');
    const rec = await makeJob('recovery_required', '2026-12-01T00:30:00.000Z');
    const unknownDir = join(
      discovered.installation.stateDir,
      'backups',
      'manual-archive',
    );
    await fs.mkdir(unknownDir, { recursive: true });

    const logs: string[] = [];
    await cleanupFinishedDockerWorkers(
      new DockerEngine(process.env.DOCKER_SOCKET!),
      store,
      discovered.installation.installationId,
      undefined,
      { retentionCount: 2, log: (line) => logs.push(line) },
    );

    // Oldest succeeded backup s1 pruned; newest two (s2, s3), recovery_required, and unknown dirs preserved!
    await expect(fs.stat(s1.dir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(s2.dir)).resolves.toBeDefined();
    await expect(fs.stat(s3.dir)).resolves.toBeDefined();
    await expect(fs.stat(rec.dir)).resolves.toBeDefined();
    await expect(fs.stat(unknownDir)).resolves.toBeDefined();
    expect(logs.some((l) => l.includes(s1.id))).toBe(true);
  });

  test('updater restarts stopped worker after simulated host reboot while backend is stopped and renamed', async () => {
    const discovered = await discoverDockerInstallation();
    expect(discovered.discoveryBlockers).toEqual([]);
    const store = new UpdateStore(discovered.installation.stateDir);
    await store.initialize();
    const planner = new Planner(
      discovered.installation,
      new DockerDeployment(discovered.installation),
      createBackupAdapter(discovered.installation.database),
      mockCatalog(),
      store,
    );
    const planView = await planner.create();
    const controlBeforeReboot = new UpdateControl(
      planner,
      () => Promise.resolve(planner),
      (record) => new DockerDeployment(record.originalInstallation),
    );
    const accepted = await controlBeforeReboot.accept(
      {
        planId: planView.planId,
        idempotencyKey: randomUUID(),
        acknowledgeDowntime: true,
      },
      'admin-1',
    );
    const workerName = `rustdesk-console-update-${accepted.jobId}`;
    const workerContainer = [...containers.values()].find(
      (c) => c.Name === `/${workerName}`,
    );
    expect(workerContainer?.State.Running).toBe(true);

    // Simulate a host reboot mid-switch: backend/web are stopped and backend is
    // renamed to -previous-, worker exited on shutdown, while updater restarts.
    const prefix = planView.planId.slice(0, 12);
    const backendContainer = containers.get('1'.repeat(64))!;
    const webContainer = containers.get('2'.repeat(64))!;
    backendContainer.State.Running = false;
    backendContainer.Name = `/synology-rustdesk-console-1-previous-${prefix}`;
    webContainer.State.Running = false;
    workerContainer!.State.Running = false;

    const afterReboot = await discoverDockerInstallation();
    expect(afterReboot.installation.stateDir).toBe(
      discovered.installation.stateDir,
    );
    const rebootStore = new UpdateStore(afterReboot.installation.stateDir);
    await rebootStore.initialize();
    const rebootPlanner = new Planner(
      afterReboot.installation,
      new DockerDeployment(
        afterReboot.installation,
        afterReboot.discoveryBlockers,
      ),
      createBackupAdapter(afterReboot.installation.database),
      mockCatalog(),
      rebootStore,
    );
    const controlAfterReboot = new UpdateControl(
      rebootPlanner,
      () => Promise.resolve(rebootPlanner),
      (record) => new DockerDeployment(record.originalInstallation),
    );
    await controlAfterReboot.reconcile();
    expect(workerContainer!.State.Running).toBe(true);
  });

  test('matches Docker Desktop Windows bind sources (C:\\... vs /run/desktop/mnt/host/c/...) between backend and updater', async () => {
    const backendContainer = containers.get('1'.repeat(64))!;
    const updaterContainer = containers.get('3'.repeat(64))!;
    backendContainer.Mounts = backendContainer.Mounts.map((m) =>
      m.Destination === dataDir
        ? {
            ...m,
            Source: 'C:\\Users\\tester\\console\\data',
          }
        : m,
    );
    updaterContainer.Mounts = updaterContainer.Mounts.map((m) =>
      m.Destination === dataDir
        ? {
            ...m,
            Source: '/run/desktop/mnt/host/c/Users/tester/console/data',
          }
        : m,
    );

    const discovered = await discoverDockerInstallation();
    expect(
      discovered.discoveryBlockers.some((b) => b.code === 'DATA_DIR_EPHEMERAL'),
    ).toBe(false);
    expect(discovered.discoveryBlockers).toEqual([]);
  });

  test('enforces backend maintenance fence, IPC read-only sharing, private state/socket isolation, same registry, cross-container refs, and legacy backup retention default', async () => {
    const backend = findByRef('synology-rustdesk-console-1')!;
    const web = findByRef('synology-rustdesk-console-web-1')!;
    const updater = findByRef('synology-updater-1')!;
    const origBackendEnv = [...(backend.Config.Env ?? [])];
    const origBackendMounts = structuredClone(backend.Mounts);
    const origWebMounts = structuredClone(web.Mounts);
    const origUpdaterImage = updater.Config.Image;

    // 1. P1: Removing backend maintenance env & mount must block in discovery AND preflight.
    backend.Config.Env = origBackendEnv.filter(
      (e) => !e.startsWith('SYSTEM_UPDATE_MAINTENANCE_FILE='),
    );
    backend.Mounts = origBackendMounts.filter(
      (m) => m.Name !== 'synology_updater-maintenance',
    );
    const missingMaintDisc = await discoverDockerInstallation();
    expect(missingMaintDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_MAINTENANCE_FENCE_UNSHARED',
    );
    const missingMaintPre = await new DockerDeployment(
      missingMaintDisc.installation,
    ).preflight();
    expect(missingMaintPre.map((b) => b.code)).toContain(
      'DEPLOYMENT_MAINTENANCE_FENCE_UNSHARED',
    );

    // Writable maintenance mount on backend must also be blocked.
    backend.Config.Env = [...origBackendEnv];
    backend.Mounts = origBackendMounts.map((m) =>
      m.Name === 'synology_updater-maintenance' ? { ...m, RW: true } : m,
    );
    const rwMaintDisc = await discoverDockerInstallation();
    expect(rwMaintDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_MAINTENANCE_MOUNT_UNSAFE',
    );

    // Mismatched IPC mount on backend must be blocked.
    backend.Mounts = origBackendMounts.map((m) =>
      m.Name === 'synology_updater-ipc'
        ? { ...m, Name: 'other_updater-ipc' }
        : m,
    );
    const badIpcDisc = await discoverDockerInstallation();
    expect(badIpcDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_IPC_UNSHARED',
    );
    backend.Mounts = structuredClone(origBackendMounts);

    // 2. P2: Mounting updater-state volume (even under DATA_DIR or on web) or Docker socket on business containers must be blocked.
    backend.Mounts.push({
      Type: 'volume',
      Name: 'synology_updater-state',
      Source: '/var/lib/docker/volumes/synology_updater-state/_data',
      Destination: join(dataDir, 'leaked-state'),
      RW: true,
    });
    const leakedStateDisc = await discoverDockerInstallation();
    expect(leakedStateDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'STATE_NOT_ISOLATED',
    );
    backend.Mounts = structuredClone(origBackendMounts);

    web.Mounts.push({
      Type: 'bind',
      Source: '/var/packages/ContainerManager/var/run/docker.sock',
      Destination: '/var/run/docker.sock',
      RW: false,
    });
    const leakedSockDisc = await discoverDockerInstallation();
    expect(leakedSockDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'BUSINESS_DOCKER_SOCKET_MOUNTED',
    );
    web.Mounts = structuredClone(origWebMounts);

    // 3. P2: Mixed official registries (backend ACR vs updater GHCR) must block in discovery AND preflight.
    updater.Config.Image = 'ghcr.io/databk/rustdesk-console:latest';
    const mixedRegDisc = await discoverDockerInstallation();
    expect(mixedRegDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_REGISTRY_MISMATCH',
    );
    const mixedRegPre = await new DockerDeployment(
      mixedRegDisc.installation,
    ).preflight();
    expect(mixedRegPre.map((b) => b.code)).toContain(
      'DEPLOYMENT_REGISTRY_MISMATCH',
    );
    updater.Config.Image = origUpdaterImage;

    // 4. Cross-container references (network_mode/ipc/pid/volumes_from) pointing to a replaced managed container must block.
    const sidecarId = 'c'.repeat(64);
    containers.set(sidecarId, {
      Id: sidecarId,
      Name: '/sidecar-tunnel',
      Image: 'sha256:sidecar',
      State: { Running: true },
      Config: { Image: 'alpine:latest' },
      HostConfig: { NetworkMode: 'container:synology-rustdesk-console-1' },
      Mounts: [],
      NetworkSettings: { Networks: {} },
    });
    const refDisc = await discoverDockerInstallation();
    expect(refDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_CONTAINER_REF_UNSUPPORTED',
    );
    const refPre = await new DockerDeployment(refDisc.installation).preflight();
    expect(refPre.map((b) => b.code)).toContain(
      'DEPLOYMENT_CONTAINER_REF_UNSUPPORTED',
    );
    containers.delete(sidecarId);

    // 5. Legacy 1.12 backup retention default must stay unlimited (0) unless explicitly configured.
    expect(resolveBackupRetentionCount(undefined)).toBe(3);
    expect(resolveBackupRetentionCount(undefined, 0)).toBe(0);
    expect(resolveBackupRetentionCount('2', 0)).toBe(2);
  });

  test('recovers cleanly when Docker container create succeeds but response is lost (backend and updater), while refusing unrelated live containers', async () => {
    const discovered = await discoverDockerInstallation();
    expect(discovered.discoveryBlockers).toEqual([]);
    const store = new UpdateStore(discovered.installation.stateDir);
    await store.initialize();
    const deployment = new DockerDeployment(
      discovered.installation,
      discovered.discoveryBlockers,
      undefined,
      undefined,
      (component) =>
        Promise.resolve(
          component === 'backend' ? acrPlatformShaBackend : acrPlatformShaWeb,
        ),
      helperVerifierSpy,
    );
    const planner = new Planner(
      discovered.installation,
      deployment,
      createBackupAdapter(discovered.installation.database),
      mockCatalog(),
      store,
    );
    const control = new UpdateControl(planner);

    // 1. Fault-inject dropped response after Docker creates replacement `backend` container.
    const plan1 = await planner.create();
    const job1 = await control.accept(
      {
        planId: plan1.planId,
        idempotencyKey: randomUUID(),
        acknowledgeDowntime: true,
      },
      'admin-1',
    );
    dropCreateResponseForName = 'synology-rustdesk-console-1';
    const worker1 = findByRef(`rustdesk-console-update-${job1.jobId}`)!;
    process.env.DOCKER_CONTAINER_ID = worker1.Id;
    await new UpdateWorker(planner).run(job1.jobId);

    const record1 = await store.job(job1.jobId);
    expect(record1.view.status).toBe('rolled_back');
    expect(record1.view.resultCode).toBe('RESTORED');
    expect(findByRef('synology-rustdesk-console-1')?.Id).toBe('1'.repeat(64));
    expect(findByRef('synology-rustdesk-console-1')?.State.Running).toBe(true);
    expect(findByRef('synology-rustdesk-console-web-1')?.Id).toBe(
      '2'.repeat(64),
    );
    expect(findByRef('synology-rustdesk-console-web-1')?.State.Running).toBe(
      true,
    );
    worker1.State.Running = false;
    await cleanupFinishedDockerWorkers(
      new DockerEngine(process.env.DOCKER_SOCKET!),
      store,
      discovered.installation.installationId,
    );

    // 2. Hard-crash simulation for `updater`: create-intent persisted, container created with
    //    ownership labels, `docker-created` NOT written, job stuck in `running` -> recover succeeds!
    process.env.DOCKER_CONTAINER_ID = '3'.repeat(64);
    const plan2 = await planner.create();
    const job2 = await control.accept(
      {
        planId: plan2.planId,
        idempotencyKey: randomUUID(),
        acknowledgeDowntime: true,
      },
      'admin-1',
    );
    dropCreateResponseForName = 'synology-updater-1';
    const worker2 = findByRef(`rustdesk-console-update-${job2.jobId}`)!;
    process.env.DOCKER_CONTAINER_ID = worker2.Id;
    // Also spy on `claimUncertainCreatedContainer`? Better: verify by deleting `docker-created`'s updater key
    // right after `create` drops so `recover` MUST prove ownership solely from `docker-create-intent` + labels!
    const createdPath2 = join(
      discovered.installation.stateDir,
      `docker-created-${plan2.planId.slice(0, 12)}.json`,
    );
    const origUpdateHelper = deployment.updateHelper.bind(deployment);
    jest.spyOn(deployment, 'updateHelper').mockImplementationOnce(async (p) => {
      try {
        await origUpdateHelper(p);
      } catch (err) {
        // Simulate process crash before catch could persist `createdIds.updater`.
        const currentCreated = JSON.parse(
          await fs.readFile(createdPath2, 'utf8'),
        ) as Record<string, string>;
        delete currentCreated.updater;
        await fs.writeFile(createdPath2, JSON.stringify(currentCreated));
        throw err;
      }
    });
    await new UpdateWorker(planner).run(job2.jobId);
    const record2 = await store.job(job2.jobId);
    expect(record2.view.status).toBe('rolled_back');
    expect(record2.view.resultCode).toBe('RESTORED');
    expect(findByRef('synology-updater-1')?.Id).toBe('3'.repeat(64));
    expect(findByRef('synology-updater-1')?.State.Running).toBe(true);
    worker2.State.Running = false;
    await cleanupFinishedDockerWorkers(
      new DockerEngine(process.env.DOCKER_SOCKET!),
      store,
      discovered.installation.installationId,
    );

    // 3. Negative ownership guard: an unrelated container occupying `liveName` without matching
    //    ownership labels must NEVER be deleted during recovery!
    process.env.DOCKER_CONTAINER_ID = '3'.repeat(64);
    const plan3 = await planner.create();
    const job3 = await control.accept(
      {
        planId: plan3.planId,
        idempotencyKey: randomUUID(),
        acknowledgeDowntime: true,
      },
      'admin-1',
    );
    const alienId = 'e'.repeat(64);
    const origSwitch3 = deployment.switchApplications.bind(deployment);
    jest
      .spyOn(deployment, 'switchApplications')
      .mockImplementationOnce(async (p) => {
        await origSwitch3(p);
        const createdBackend = findByRef('synology-rustdesk-console-1')!;
        containers.delete(createdBackend.Id);
        // Replace with an unrelated container lacking this plan's ownership labels.
        containers.set(alienId, {
          ...structuredClone(createdBackend),
          Id: alienId,
          Config: {
            ...structuredClone(createdBackend.Config),
            Labels: { 'com.example.owner': 'manual-operator' },
          },
        });
        throw new Error('simulated switch error with alien live container');
      });
    const worker3 = findByRef(`rustdesk-console-update-${job3.jobId}`)!;
    process.env.DOCKER_CONTAINER_ID = worker3.Id;
    await new UpdateWorker(planner).run(job3.jobId);
    const record3 = await store.job(job3.jobId);
    expect(record3.view.status).toBe('recovery_required');
    expect(findByRef('synology-rustdesk-console-1')?.Id).toBe(alienId);
  });

  test('disables restart: always on retained -previous- containers, restores it on rollback, blocks nested DATA_DIR mounts, enforces API capability gates, and fails closed if old image is missing', async () => {
    const backend = findByRef('synology-rustdesk-console-1')!;
    const updater = findByRef('synology-updater-1')!;
    const origBackendMounts = structuredClone(backend.Mounts);

    // 1. Nested mount inside DATA_DIR (e.g. separate SQLite file bind) must block in discovery AND preflight.
    backend.Mounts.push({
      Type: 'bind',
      Source: '/srv/separate-live.sqlite',
      Destination: join(dataDir, 'rustdesk-console.db'),
      RW: true,
    });
    const nestedDisc = await discoverDockerInstallation();
    expect(nestedDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_NESTED_DATA_MOUNT_UNSUPPORTED',
    );
    const nestedPre = await new DockerDeployment(
      nestedDisc.installation,
    ).preflight();
    expect(nestedPre.map((b) => b.code)).toContain(
      'DEPLOYMENT_NESTED_DATA_MOUNT_UNSUPPORTED',
    );
    backend.Mounts = structuredClone(origBackendMounts);

    // 1b. Excluded hbbs/hbbr subdirectories (/data/management) must NOT trigger nested-mount blocker.
    backend.Mounts.push({
      Type: 'bind',
      Source: '/srv/hbbs-management',
      Destination: join(dataDir, 'management'),
      RW: true,
    });
    const mgmtDisc = await discoverDockerInstallation();
    expect(mgmtDisc.discoveryBlockers.map((b) => b.code)).not.toContain(
      'DEPLOYMENT_NESTED_DATA_MOUNT_UNSUPPORTED',
    );
    backend.Mounts = structuredClone(origBackendMounts);

    // 2. API capability gates: VolumeOptions.Subpath requires >= 1.45, GwPriority requires >= 1.48.
    daemonApiVersion = '1.44';
    updater.HostConfig.Mounts = [
      {
        Type: 'volume',
        Source: 'synology_updater-state',
        Target: updaterRoot,
        ReadOnly: false,
        VolumeOptions: { Subpath: 'prod-state' },
      },
    ];
    const subpathOldApi = await discoverDockerInstallation();
    expect(subpathOldApi.discoveryBlockers.map((b) => b.code)).toContain(
      'DOCKER_API_FEATURE_UNSUPPORTED',
    );
    updater.HostConfig.Mounts = [];

    daemonApiVersion = '1.47';
    backend.NetworkSettings.Networks.synology_default.GwPriority = 10;
    const gwOldApi = await discoverDockerInstallation();
    expect(gwOldApi.discoveryBlockers.map((b) => b.code)).toContain(
      'DOCKER_API_FEATURE_UNSUPPORTED',
    );
    delete backend.NetworkSettings.Networks.synology_default.GwPriority;
    daemonApiVersion = '1.52';

    // 3. Stale Compose override hint on DEPLOYMENT_IMAGE_PINNED + container name on DEPLOYMENT_SHARED_LATEST_CONFLICT.
    const savedImage = backend.Config.Image;
    backend.Config.Image = 'databk/rustdesk-console:1.12.0';
    backend.Config.Labels!['com.docker.compose.project.config_files'] =
      '/opt/console/docker-compose.yml,/opt/console/docker-compose.override.yml';
    const staleOverrideDisc = await discoverDockerInstallation();
    expect(
      staleOverrideDisc.discoveryBlockers.find(
        (b) => b.code === 'DEPLOYMENT_IMAGE_PINNED',
      )?.message,
    ).toContain('docker-compose.override.yml');
    delete backend.Config.Labels!['com.docker.compose.project.config_files'];
    backend.Config.Image = savedImage;

    const conflictId = 'd'.repeat(64);
    containers.set(conflictId, {
      ...structuredClone(backend),
      Id: conflictId,
      Name: '/other-stack-rustdesk-console-1',
      Config: {
        ...structuredClone(backend.Config),
        Labels: {
          'com.docker.compose.project': 'other-stack',
          'com.docker.compose.service': 'rustdesk-console',
        },
      },
    });
    const conflictDisc = await discoverDockerInstallation();
    expect(
      conflictDisc.discoveryBlockers.find(
        (b) => b.code === 'DEPLOYMENT_SHARED_LATEST_CONFLICT',
      )?.message,
    ).toContain('other-stack-rustdesk-console-1');
    containers.delete(conflictId);

    // 4. `restart: always` on backend must be disabled (`no`) on `-previous-` during switch
    //    and restored back to `always` upon rollback, while preserved on the new container on upgrade!
    backend.HostConfig.RestartPolicy = { Name: 'always' };
    failNewHealth = true;
    const disc1 = await discoverDockerInstallation();
    expect(disc1.discoveryBlockers).toEqual([]);
    const store1 = new UpdateStore(disc1.installation.stateDir);
    await store1.initialize();
    const dep1 = new DockerDeployment(
      disc1.installation,
      [],
      undefined,
      async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error('500 broken');
        return (await res.json()) as Health;
      },
      (component) =>
        Promise.resolve(
          component === 'backend' ? acrPlatformShaBackend : acrPlatformShaWeb,
        ),
      helperVerifierSpy,
    );
    const realSetTimeout = global.setTimeout;
    jest
      .spyOn(global, 'setTimeout')
      .mockImplementation((fn: (...args: unknown[]) => void, ms?: number) => {
        return realSetTimeout(fn, ms === 2000 ? 5 : ms);
      });
    const planner1 = new Planner(
      disc1.installation,
      dep1,
      createBackupAdapter(disc1.installation.database),
      mockCatalog(),
      store1,
    );
    const control1 = new UpdateControl(planner1);
    const plan1 = await planner1.create();
    const job1 = await control1.accept(
      {
        planId: plan1.planId,
        idempotencyKey: randomUUID(),
        acknowledgeDowntime: true,
      },
      'admin-1',
    );
    const w1 = findByRef(`rustdesk-console-update-${job1.jobId}`)!;
    process.env.DOCKER_CONTAINER_ID = w1.Id;
    let prevPolicyDuringSwitch: string | undefined;
    const origStart = dep1.startApplications.bind(dep1);
    jest.spyOn(dep1, 'startApplications').mockImplementationOnce(() => {
      const prevBackend = findByRef(
        `synology-rustdesk-console-1-previous-${plan1.planId.slice(0, 12)}`,
      );
      prevPolicyDuringSwitch = prevBackend?.HostConfig.RestartPolicy?.Name;
      return origStart();
    });
    await new UpdateWorker(planner1).run(job1.jobId);
    expect(prevPolicyDuringSwitch).toBe('no');
    expect((await store1.job(job1.jobId)).view.status).toBe('rolled_back');
    // Original backend container restored with `restart: always` intact!
    expect(
      findByRef('synology-rustdesk-console-1')?.HostConfig.RestartPolicy?.Name,
    ).toBe('always');
    w1.State.Running = false;
    await cleanupFinishedDockerWorkers(
      new DockerEngine(process.env.DOCKER_SOCKET!),
      store1,
      disc1.installation.installationId,
    );

    // 5. Successful upgrade sets `-previous-` to `no` while preserving `always` on the new live backend.
    failNewHealth = false;
    process.env.DOCKER_CONTAINER_ID = updater.Id;
    const plan2 = await planner1.create();
    const job2 = await control1.accept(
      {
        planId: plan2.planId,
        idempotencyKey: randomUUID(),
        acknowledgeDowntime: true,
      },
      'admin-1',
    );
    const w2 = findByRef(`rustdesk-console-update-${job2.jobId}`)!;
    process.env.DOCKER_CONTAINER_ID = w2.Id;
    await new UpdateWorker(planner1).run(job2.jobId);
    expect((await store1.job(job2.jobId)).view.status).toBe('succeeded');
    expect(
      findByRef('synology-rustdesk-console-1')?.HostConfig.RestartPolicy?.Name,
    ).toBe('always');
    expect(
      findByRef(
        `synology-rustdesk-console-1-previous-${plan2.planId.slice(0, 12)}`,
      )?.HostConfig.RestartPolicy?.Name,
    ).toBe('no');
  });

  test('blocks tmpfs shadowing persistent DATA_DIR/maintenance, preserves endpoint-only MAC on updater replacement, and arms/disarms worker unless-stopped policy', async () => {
    const backend = findByRef('synology-rustdesk-console-1')!;
    const updater = findByRef('synology-updater-1')!;
    const origBackendEnv = [...(backend.Config.Env ?? [])];
    const origBackendMounts = structuredClone(backend.Mounts);
    const origBackendTmpfs = structuredClone(backend.HostConfig.Tmpfs);

    // 1a. tmpfs in Mounts shadowing DATA_DIR=/data/live over persistent /data must block as DATA_DIR_EPHEMERAL.
    backend.Config.Env = [
      ...origBackendEnv.filter((e) => !e.startsWith('DATA_DIR=')),
      `DATA_DIR=${join(dataDir, 'live')}`,
    ];
    backend.Mounts.push({
      Type: 'tmpfs',
      Source: '',
      Destination: join(dataDir, 'live'),
      RW: true,
    });
    const tmpfsDataDisc = await discoverDockerInstallation();
    expect(tmpfsDataDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DATA_DIR_EPHEMERAL',
    );
    backend.Mounts = structuredClone(origBackendMounts);

    // 1b. HostConfig.Tmpfs shadowing DATA_DIR=/data/live must also block as DATA_DIR_EPHEMERAL.
    backend.HostConfig.Tmpfs = { [join(dataDir, 'live')]: '' };
    const hostTmpfsDataDisc = await discoverDockerInstallation();
    expect(hostTmpfsDataDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DATA_DIR_EPHEMERAL',
    );
    backend.Config.Env = [...origBackendEnv];
    backend.HostConfig.Tmpfs = origBackendTmpfs;

    // 1c. HostConfig.Tmpfs shadowing maintenance directory on backend must block as DEPLOYMENT_MAINTENANCE_FENCE_UNSHARED.
    backend.HostConfig.Tmpfs = { [maintDir]: '' };
    const tmpfsMaintDisc = await discoverDockerInstallation();
    expect(tmpfsMaintDisc.discoveryBlockers.map((b) => b.code)).toContain(
      'DEPLOYMENT_MAINTENANCE_FENCE_UNSHARED',
    );
    backend.HostConfig.Tmpfs = origBackendTmpfs;

    // 2. Endpoint-only static MAC on updater (Config.MacAddress unset) must survive stop + re-inspect + replacementConfig,
    // and worker must carry `unless-stopped` through the updater replacement window before disarming to `no`.
    const staticUpdaterMac = '02:42:ac:11:00:99';
    updater.Config.MacAddress = undefined;
    updater.NetworkSettings.Networks.synology_default.MacAddress =
      staticUpdaterMac;

    const disc = await discoverDockerInstallation();
    expect(disc.discoveryBlockers).toEqual([]);
    const store = new UpdateStore(disc.installation.stateDir);
    await store.initialize();
    const dep = new DockerDeployment(
      disc.installation,
      disc.discoveryBlockers,
      undefined,
      async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error('500 broken');
        return (await res.json()) as Health;
      },
      (component) =>
        Promise.resolve(
          component === 'backend' ? acrPlatformShaBackend : acrPlatformShaWeb,
        ),
      helperVerifierSpy,
    );
    const planner = new Planner(
      disc.installation,
      dep,
      createBackupAdapter(disc.installation.database),
      mockCatalog(),
      store,
    );
    const control = new UpdateControl(planner);
    const plan = await planner.create();
    const job = await control.accept(
      {
        planId: plan.planId,
        idempotencyKey: randomUUID(),
        acknowledgeDowntime: true,
      },
      'admin-1',
    );
    const worker = findByRef(`rustdesk-console-update-${job.jobId}`)!;
    expect(worker.HostConfig.RestartPolicy).toEqual({ Name: 'unless-stopped' });

    process.env.DOCKER_CONTAINER_ID = worker.Id;
    await new UpdateWorker(planner).run(job.jobId);
    expect((await store.job(job.jobId)).view.status).toBe('succeeded');

    // Recreated updater must retain its endpoint-only static MAC!
    const newUpdater = findByRef('synology-updater-1')!;
    expect(newUpdater.Id).not.toBe(updater.Id);
    expect(
      newUpdater.NetworkSettings.Networks.synology_default.MacAddress,
    ).toBe(staticUpdaterMac);

    // Disarming worker sets RestartPolicy to `no`; restarting it for recovery re-arms `unless-stopped`.
    const engine = new DockerEngine(process.env.DOCKER_SOCKET!);
    await disarmDockerWorkerRestart(
      engine,
      disc.installation.installationId,
      job.jobId,
    );
    expect(worker.HostConfig.RestartPolicy).toEqual({ Name: 'no' });
    worker.State.Running = false;
    await dep.startWorker(job.jobId);
    expect(worker.HostConfig.RestartPolicy).toEqual({ Name: 'unless-stopped' });
  });

  it('treats Docker restarting state (Running: true, Status: restarting) as not running in discovery and aborts verify early', async () => {
    const backend = findByRef('synology-rustdesk-console-1')!;
    const origState = structuredClone(backend.State);
    backend.State = { Running: true, Status: 'restarting' };
    try {
      const restartingDisc = await discoverDockerInstallation();
      expect(restartingDisc.discoveryBlockers.map((b) => b.code)).toContain(
        'DEPLOYMENT_CONTAINER_STOPPED',
      );
    } finally {
      backend.State = origState;
    }

    const disc = await discoverDockerInstallation();
    expect(disc.discoveryBlockers).toEqual([]);
    let healthAttempts = 0;
    const dep = new DockerDeployment(
      disc.installation,
      disc.discoveryBlockers,
      undefined,
      () => {
        healthAttempts += 1;
        // Simulate a container that briefly appeared `running` during initial
        // inspect, then crashed into Docker's `restarting` backoff loop.
        backend.State = { Running: true, Status: 'restarting' };
        return Promise.reject(new Error('connect ETIMEDOUT'));
      },
    );
    const store = new UpdateStore(disc.installation.stateDir);
    await store.initialize();
    const planner = new Planner(
      disc.installation,
      dep,
      createBackupAdapter(disc.installation.database),
      mockCatalog(),
      store,
    );
    const planView = await planner.create();
    const persistedPlan = await store.plan(planView.planId);

    try {
      await expect(dep.verify(persistedPlan, true)).rejects.toMatchObject({
        code: 'DEPLOYMENT_CONTAINER_STOPPED',
      });
      // Aborted after 4 attempts (2 initial + 2 consecutive restarting checks),
      // well before verifyHealth's 30-attempt ceiling.
      expect(healthAttempts).toBe(4);
    } finally {
      backend.State = origState;
    }
  }, 20_000);
});
