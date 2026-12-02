import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const entrypoint = join(
  dirname(fileURLToPath(import.meta.url)),
  'docker-entrypoint.sh',
);
const requiresRootLinux =
  process.platform !== 'linux' || process.getuid() !== 0;

function run(command, args, env) {
  const result = spawnSync(command, args, { encoding: 'utf8', env });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'console-entrypoint-'));
  await fs.chmod(root, 0o755);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  const state = join(root, 'state');
  await fs.mkdir(data, { mode: 0o755 });
  await fs.mkdir(state, { mode: 0o700 });
  await fs.chmod(state, 0o700);
  const env = {
    ...process.env,
    DATA_DIR: `${data}/`,
    TEST_STATE: state,
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith('SYSTEM_UPDATE_')) {
      delete env[key];
    }
  }
  return { root, data, state, env };
}

test(
  'API container drops to 1000:1000, ignores SERVER_MANAGEMENT_LOCAL=1, cannot access docker.sock or updater state, and preserves hbbs/hbbr root directories',
  { skip: requiresRootLinux },
  async (t) => {
    const { root, data, state, env } = await fixture(t);
    await fs.mkdir(join(data, 'server'), { mode: 0o700 });
    await fs.writeFile(join(data, 'server', 'id_ed25519'), 'secret-key', {
      mode: 0o600,
    });
    await fs.mkdir(join(data, 'server-relay'), { mode: 0o700 });
    await fs.writeFile(join(data, 'server-relay', 'blacklist.txt'), 'none', {
      mode: 0o600,
    });
    await fs.mkdir(join(data, 'management'), { mode: 0o700 });
    await fs.writeFile(join(data, 'management', 'hbbs-bans.json'), '{}', {
      mode: 0o644,
    });

    const socket = join(root, 'docker.sock');
    const server = createServer();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await fs.chown(socket, 0, 1234);
    await fs.chmod(socket, 0o660);

    const output = run(
      'sh',
      [
        entrypoint,
        'sh',
        '-ec',
        `
    id -u
    id -g
    printf 'managed\\n' > "$DATA_DIR/business.txt"
    test ! -r "$DOCKER_SOCKET"
    test ! -w "$DOCKER_SOCKET"
    test ! -r "$TEST_STATE"
    test ! -w "$TEST_STATE"
    test -z "\${GITHUB_TOKEN:-}"
  `,
      ],
      {
        ...env,
        DOCKER_SOCKET: socket,
        SERVER_MANAGEMENT_LOCAL: '1',
        GITHUB_TOKEN: 'ghp_secret_must_not_reach_api',
      },
    );
    assert.equal(output, '1000\n1000');
    const stat = await fs.stat(data);
    assert.equal(stat.uid, 1000);
    assert.equal(stat.gid, 1000);
    const hbbsKey = await fs.stat(join(data, 'server', 'id_ed25519'));
    assert.equal(hbbsKey.uid, 0);
    assert.equal(hbbsKey.gid, 0);
    const hbbrFile = await fs.stat(join(data, 'server-relay', 'blacklist.txt'));
    assert.equal(hbbrFile.uid, 0);
    assert.equal(hbbrFile.gid, 0);
    const hbbsMgmtFile = await fs.stat(
      join(data, 'management', 'hbbs-bans.json'),
    );
    assert.equal(hbbsMgmtFile.uid, 0);
    assert.equal(hbbsMgmtFile.gid, 0);
    assert.equal((await fs.stat(state)).uid, 0);
  },
);

test(
  'root-equivalent DATA_DIR skips recursive chown without modifying /',
  { skip: requiresRootLinux },
  async (t) => {
    const { env } = await fixture(t);
    const rootStatBefore = await fs.stat('/');
    const output = run('sh', [entrypoint, 'sh', '-c', 'id -u'], {
      ...env,
      DATA_DIR: '/./',
    });
    assert.equal(output, '1000');
    assert.equal((await fs.stat('/')).uid, rootStatBefore.uid);
  },
);

test(
  'explicit non-root invocation retains its configured identity',
  { skip: requiresRootLinux },
  async (t) => {
    const { env } = await fixture(t);
    const output = run(
      'su-exec',
      ['1234:1234', 'sh', entrypoint, 'id', '-u'],
      env,
    );
    assert.equal(output, '1234');
  },
);

for (const mode of ['updater', 'docker-daemon', 'worker', 'recover']) {
  test(
    `${mode} command branch retains root with umask 077 and proxy sanitization`,
    { skip: requiresRootLinux },
    async (t) => {
      const { env } = await fixture(t);
      const output = run(
        'sh',
        [
          entrypoint,
          'sh',
          '-c',
          'printf "%s:%s:%s:%s" "$(id -u)" "$(umask)" "${HTTP_PROXY:-}" "${NODE_USE_ENV_PROXY:-}"',
          `--system-update-mode=${mode}`,
        ],
        {
          ...env,
          HTTP_PROXY: 'http://bad:8080',
          HTTPS_PROXY: 'http://corp:8443',
        },
      );
      assert.equal(output, '0:0077::1');
    },
  );
}

test(
  'reversed --job-id and --system-update-mode=recover flags retain root',
  { skip: requiresRootLinux },
  async (t) => {
    const { env } = await fixture(t);
    const output = run(
      'sh',
      [
        entrypoint,
        'sh',
        '-c',
        'id -u',
        '--job-id=test',
        '--system-update-mode=recover',
      ],
      env,
    );
    assert.equal(output, '0');
  },
);

test(
  'legacy compose-bootstrap.mjs passes through as root with umask 077 without touching DATA_DIR',
  { skip: requiresRootLinux },
  async (t) => {
    const { root, env } = await fixture(t);
    const probeScript = join(root, 'compose-bootstrap.mjs');
    await fs.writeFile(
      probeScript,
      'process.stdout.write(`${process.getuid()}:${process.umask().toString(8)}`);\n',
    );
    const result = spawnSync('sh', [entrypoint, 'node', probeScript], {
      encoding: 'utf8',
      env,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '0:77');
  },
);
