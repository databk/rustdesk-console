import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, promises as fs, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = join(repoRoot, 'install.sh');

function findPosixShell() {
  if (process.platform !== 'win32') return '/bin/sh';
  // Prefer usr\bin\sh.exe directly because bin\sh.exe prepends /usr/bin to PATH.
  for (const candidate of [
    'C:\\Program Files\\Git\\usr\\bin\\sh.exe',
    'C:\\Program Files\\Git\\bin\\sh.exe',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function findPython() {
  for (const candidate of ['python3', 'python']) {
    const res = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    if (res.status === 0 && /Python 3\./.test(`${res.stdout}${res.stderr}`)) {
      return candidate;
    }
  }
  return null;
}

const POSIX_SH = findPosixShell();
const PYTHON = findPython();
const isWindows = process.platform === 'win32';
const hasSystemdDir = existsSync('/run/systemd/system');

function toPosixPath(p) {
  if (!isWindows) return p;
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
}

async function writeExecutable(filePath, content) {
  await fs.writeFile(filePath, content, { encoding: 'utf8', mode: 0o755 });
  await fs.chmod(filePath, 0o755).catch(() => undefined);
}

/**
 * Shared test harness placing lightweight shims in a private PATH prefix
 * without adding any test hooks to production install.sh.
 */
async function createHarness(t, opts = {}) {
  const root = await fs.mkdtemp(join(tmpdir(), 'rdc-install-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const binDir = join(root, 'bin');
  const logDir = join(root, 'logs');
  const fixturesDir = join(root, 'fixtures');
  await fs.mkdir(binDir, { recursive: true });
  await fs.mkdir(logDir, { recursive: true });
  await fs.mkdir(fixturesDir, { recursive: true });

  const osName = opts.os ?? 'Linux';
  const archName = opts.arch ?? 'x86_64';
  const longBit = opts.longBit ?? '64';
  const libc = opts.libc ?? 'glibc';
  const uid = opts.uid ?? '0';

  await writeExecutable(
    join(binDir, 'uname'),
    `#!/bin/sh
case "$1" in
  -s) printf '%s\\n' '${osName}' ;;
  -m) printf '%s\\n' '${archName}' ;;
  *) printf '%s\\n' '${osName}' ;;
esac
`,
  );

  await writeExecutable(
    join(binDir, 'getconf'),
    `#!/bin/sh
case "$1" in
  LONG_BIT) printf '%s\\n' '${longBit}' ;;
  GNU_LIBC_VERSION)
    ${libc === 'glibc' ? "printf 'glibc 2.36\\n'; exit 0" : "printf 'undefined\\n'; exit 0"}
    ;;
  *) exit 1 ;;
esac
`,
  );

  await writeExecutable(
    join(binDir, 'ldd'),
    `#!/bin/sh
${libc === 'musl' ? "printf 'musl libc (x86_64)\\n' >&2" : "printf 'ldd (Debian GLIBC 2.36) 2.36\\n'"}
exit 0
`,
  );

  await writeExecutable(
    join(binDir, 'id'),
    `#!/bin/sh
if [ "$1" = "-u" ]; then printf '%s\\n' '${uid}'; exit 0; fi
printf 'uid=%s\\n' '${uid}'
`,
  );

  if (opts.brokenOpenssl) {
    await writeExecutable(join(binDir, 'openssl'), '#!/bin/sh\nexit 1\n');
  }

  const dockerLog = toPosixPath(join(logDir, 'docker.log'));
  const dockerEnvLog = toPosixPath(join(logDir, 'docker-env.log'));
  if (opts.withDocker !== false) {
    const psNames = (opts.dockerPsNames ?? []).join('\\n');
    const psWorkDir = opts.dockerPsWorkingDir ? toPosixPath(opts.dockerPsWorkingDir) : '';
    const composeIds = (opts.dockerComposeIds ?? []).join('\\n');
    const composeRunIds = (opts.dockerComposeRunIds ?? []).join('\\n');
    const ociVersion = opts.dockerOciVersion ?? '';
    const webPort = opts.dockerWebPort ?? '';
    await writeExecutable(
      join(binDir, 'docker'),
      `#!/bin/sh
printf '%s | %s\\n' "$PWD" "$*" >> '${dockerLog}'
if [ "$1" = "compose" ]; then
  shift
  while [ "$#" -gt 0 ]; do
    case "$1" in -p|-f) shift 2 ;; *) break ;; esac
  done
  case "$1" in
    version) printf 'Docker Compose version v2.29.0\\n'; exit ${opts.composeVersionCode ?? 0} ;;
    ps)
      case "$*" in
        *"--status running"*) ${composeRunIds ? `printf '${composeRunIds}\\n'` : ':'} ;;
        *"-a -q"*) ${composeIds ? `printf '${composeIds}\\n'` : ':'} ;;
        *) printf 'NAME   STATUS\\nrustdesk-console   Up\\n' ;;
      esac
      exit 0 ;;
    port) ${webPort ? `printf '0.0.0.0:${webPort}\\n'` : ':'}; exit 0 ;;
    logs) printf 'rustdesk-console | ready\\n'; exit 0 ;;
    up) printf 'HTTPS_PROXY=%s NO_PROXY=%s\\n' "\${HTTPS_PROXY:-}" "\${NO_PROXY:-}" >> '${dockerEnvLog}'; exit 0 ;;
    pull) ${opts.logAllComposeEnv ? `printf 'HTTPS_PROXY=%s NO_PROXY=%s GITHUB_TOKEN=%s DB_PASSWORD=%s COMPOSE_PROJECT_NAME=%s JWT_SECRET=%s COMPOSE_PROFILES=%s CONSOLE_IMAGE_REGISTRY=%s\\n' "\${HTTPS_PROXY:-}" "\${NO_PROXY:-}" "\${GITHUB_TOKEN:-}" "\${DB_PASSWORD:-}" "\${COMPOSE_PROJECT_NAME:-}" "\${JWT_SECRET:-}" "\${COMPOSE_PROFILES:-}" "\${CONSOLE_IMAGE_REGISTRY:-}" >> '${dockerEnvLog}'; ` : ''}exit 0 ;;
    down) exit ${opts.composeDownCode ?? 0} ;;
    *) exit 0 ;;
  esac
fi
case "$1 $2" in
  "info "*) exit ${opts.dockerInfoCode ?? 0} ;;
  "inspect "*) ${ociVersion ? `printf '${ociVersion}\\n'` : ':'}; exit 0 ;;
  "ps -a"*)
    case "$*" in
      *"{{.Names}}"*) ${psNames ? `printf '${psNames}\\n'` : ':'} ;;
      *"com.docker.compose.project="*) ${opts.dockerPsProjectRows ? `printf '${opts.dockerPsProjectRows}\\n'` : ':'} ;;
      *"{{.Image}}|"*working_dir*) ${opts.dockerPsImageRows ? `printf '${opts.dockerPsImageRows}\\n'` : ':'} ;;
      *"working_dir"*) ${opts.dockerPsLabelRows ? `printf '${opts.dockerPsLabelRows}\\n'` : (psWorkDir ? `printf '${psWorkDir}|${psWorkDir}/docker-compose.yml|rustdesk\\n'` : ':')} ;;
    esac
    exit 0 ;;
  *) exit 0 ;;
esac
`,
    );
  }

  if (opts.dfAvailKb !== undefined) {
    await writeExecutable(
      join(binDir, 'df'),
      `#!/bin/sh
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n'
printf '/dev/vda1 10485760 9973760 ${opts.dfAvailKb} 95%% /\\n'
`,
    );
  }

  if (opts.ufwActive) {
    await writeExecutable(join(binDir, 'ufw'), `#!/bin/sh\nprintf 'Status: active\\n'\n`);
  }
  if (opts.firewalldActive) {
    await writeExecutable(join(binDir, 'firewall-cmd'), `#!/bin/sh\nprintf 'running\\n'\n`);
  }
  if (opts.ssOutput) {
    await writeExecutable(join(binDir, 'ss'), `#!/bin/sh\nprintf '%s\\n' '${opts.ssOutput}'\n`);
  }
  if (opts.hostIp) {
    await writeExecutable(join(binDir, 'ip'), `#!/bin/sh\nprintf '1.1.1.1 via 10.0.0.1 dev eth0 src ${opts.hostIp}\\n'\n`);
  }

  if (opts.withCurl !== false) {
    const curlLog = toPosixPath(join(logDir, 'curl.log'));
    const proxyLog = toPosixPath(join(logDir, 'proxy.log'));
    const getDockerLog = toPosixPath(join(logDir, 'get-docker.log'));
    const getDockerScript = `#!/bin/sh
printf 'INSTALLED_DOCKER\\n' >> '${getDockerLog}'
cat > '${toPosixPath(join(binDir, 'docker'))}' <<'DOCK'
#!/bin/sh
printf '%s | %s\\n' "$PWD" "$*" >> '${dockerLog}'
exit 0
DOCK
chmod 755 '${toPosixPath(join(binDir, 'docker'))}'
`;
    const getDockerFixture = join(fixturesDir, 'get-docker.sh');
    await fs.writeFile(getDockerFixture, getDockerScript, 'utf8');

    await writeExecutable(
      join(binDir, 'curl'),
      `#!/bin/sh
printf '%s\\n' "$*" >> '${curlLog}'
printf 'PROXY=%s\\n' "\${HTTPS_PROXY:-}" >> '${proxyLog}'
out=""
url=""
write_out=""
noproxy=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) write_out="$2"; shift 2 ;;
    --noproxy) noproxy="$2"; shift 2 ;;
    -A|-H|--connect-timeout|--max-time|--proto|--proto-redir|--max-redirs|--max-filesize) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  https://github.com/databk/rustdesk-console/releases/latest)
    ${opts.requireProxyForRelease ? 'if [ -z "${HTTPS_PROXY:-}${https_proxy:-}" ]; then exit 28; fi;' : ''}
    ${opts.latestReleaseTag ? `[ "$write_out" = "%{redirect_url}" ] && printf 'https://github.com/databk/rustdesk-console/releases/tag/${opts.latestReleaseTag}'; exit 0` : 'exit 22'}
    ;;
  http://*/api/system-update/health)
    if [ -n "\${HTTP_PROXY:-}\${http_proxy:-}\${HTTPS_PROXY:-}\${https_proxy:-}\${ALL_PROXY:-}\${all_proxy:-}" ]; then
      printf 'Ambient proxy leaked into local health check\\n' >&2
      exit 99
    fi
    if [ "$noproxy" != "*" ]; then
      printf 'Missing --noproxy * on local health check\\n' >&2
      exit 98
    fi
    ${opts.healthVersion ? `printf '{"component":"backend","version":"${opts.healthVersion}","ready":true}'` : ':'}
    exit ${opts.healthCode ?? 0}
    ;;
  https://raw.githubusercontent.com/databk/rustdesk-console/*/docker-compose.yml)
    ${opts.curlFail ? 'exit 28' : `cp '${toPosixPath(join(repoRoot, 'docker-compose.yml'))}' "$out"
    [ "$write_out" = "%{url_effective}" ] && printf '%s' "$url"
    exit 0`}
    ;;
  https://raw.githubusercontent.com/databk/rustdesk-console/*/.env.example)
    cp '${toPosixPath(join(repoRoot, '.env.example'))}' "$out"
    [ "$write_out" = "%{url_effective}" ] && printf '%s' "$url"
    exit 0
    ;;
  https://get.docker.com)
    cp '${toPosixPath(getDockerFixture)}' "$out"
    [ "$write_out" = "%{url_effective}" ] && printf '%s' "$url"
    exit 0
    ;;
  *)
    printf 'Unexpected curl URL: %s\\n' "$url" >&2
    exit 22
    ;;
esac
`,
    );
  }

  if (opts.withWget) {
    const wgetLog = toPosixPath(join(logDir, 'wget.log'));
    const hasHttpsOnly = opts.busyboxWget !== true;
    await writeExecutable(
      join(binDir, 'wget'),
      `#!/bin/sh
if [ "$1" = "--help" ]; then ${hasHttpsOnly ? "printf '  --https-only\\n'" : "printf 'BusyBox wget\\n'"}; exit 0; fi
printf '%s\\n' "$*" >> '${wgetLog}'
out=""
url=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -O) out="$2"; shift 2 ;;
    -T|-U|--secure-protocol|--max-redirect) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  http://127.0.0.1:21114/api/system-update/health)
    [ -z "\${HTTP_PROXY:-}\${HTTPS_PROXY:-}\${ALL_PROXY:-}" ] || exit 99
    exit 0
    ;;
  https://raw.githubusercontent.com/databk/rustdesk-console/*/docker-compose.yml)
    cp '${toPosixPath(join(repoRoot, 'docker-compose.yml'))}' "$out"; exit 0 ;;
  https://raw.githubusercontent.com/databk/rustdesk-console/*/.env.example)
    cp '${toPosixPath(join(repoRoot, '.env.example'))}' "$out"; exit 0 ;;
  *) exit 8 ;;
esac
`,
    );
  }

  if (isWindows && PYTHON) {
    const pyExec = spawnSync(PYTHON, ['-c', 'import sys; print(sys.executable)'], {
      encoding: 'utf8',
    }).stdout.trim();
    if (pyExec) {
      await writeExecutable(
        join(binDir, 'python3'),
        `#!/bin/sh\nexec '${toPosixPath(pyExec)}' "$@"\n`,
      );
    }
  }

  let basePath = process.env.PATH ?? '/usr/bin:/bin';
  if ((opts.hideCurl || opts.withDocker === false || opts.hidePython) && !isWindows) {
    const cleanSys = join(root, 'sysbin');
    await fs.mkdir(cleanSys, { recursive: true });
    for (const util of [
      'sh', 'cat', 'chmod', 'cp', 'dd', 'dirname', 'basename', 'grep', 'ls',
      'mkdir', 'mktemp', 'od', 'openssl', 'printf', 'rm', 'sed', 'sleep',
      'tr', 'stty', 'tar', 'env', 'wc', ...(opts.hidePython ? [] : ['python3']),
    ]) {
      for (const dir of ['/usr/bin', '/bin', '/usr/local/bin']) {
        const src = join(dir, util);
        if (existsSync(src)) {
          await fs.symlink(src, join(cleanSys, util)).catch(() => undefined);
          break;
        }
      }
    }
    basePath = cleanSys;
  }

  const winHostPath = isWindows
    ? (process.env.PATH ?? '')
        .split(';')
        .filter((seg) => !(opts.withDocker === false && /docker/i.test(seg)))
        .join(';')
    : '';
  const sep = isWindows ? ';' : ':';
  const env = {
    ...process.env,
    PATH: isWindows
      ? `${binDir};C:\\Program Files\\Git\\usr\\bin;C:\\Program Files\\Git\\mingw64\\bin;${winHostPath}`
      : `${binDir}${sep}${basePath}`,
    CI: 'true',
    TMPDIR: toPosixPath(root),
    ...(isWindows ? { MSYS: 'noglob' } : {}),
  };
  for (const k of ['DB_PASSWORD', 'CONSOLE_GITHUB_TOKEN', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'ALL_PROXY', 'all_proxy']) {
    delete env[k];
  }

  let helperCounter = 0;
  function run(args, extraEnv = {}) {
    return spawnSync(POSIX_SH, [toPosixPath(scriptPath), ...args], {
      encoding: 'utf8',
      env: { ...env, ...extraEnv },
      cwd: repoRoot,
    });
  }

  function runHelper(helperCall, extraEnv = {}) {
    const body = readFileSync(scriptPath, 'utf8').replace(/\nmain "\$@"\s*$/, '\n');
    const helperFile = join(root, `helper-${++helperCounter}.sh`);
    writeFileSync(helperFile, `${body}\n${helperCall}\n`, 'utf8');
    return spawnSync(POSIX_SH, [toPosixPath(helperFile)], {
      encoding: 'utf8',
      env: { ...env, ...extraEnv },
      cwd: repoRoot,
    });
  }

  return { root, binDir, logDir, fixturesDir, env, run, runHelper };
}

function buildTarArchive(destPath, entries) {
  const py = `
import io, json, sys, tarfile
with tarfile.open(sys.argv[1], 'w:gz') as tf:
    for e in json.loads(sys.argv[2]):
        info = tarfile.TarInfo(e['name'])
        kind = e.get('kind', 'file')
        if kind == 'file':
            data = e.get('data', '').encode('utf8')
            info.type = tarfile.REGTYPE; info.size = len(data); info.mode = e.get('mode', 0o644)
            tf.addfile(info, io.BytesIO(data))
        elif kind == 'dir':
            info.type = tarfile.DIRTYPE; info.mode = 0o755; tf.addfile(info)
        elif kind == 'symlink':
            info.type = tarfile.SYMTYPE; info.linkname = e.get('linkname', '/etc/passwd'); tf.addfile(info)
        elif kind == 'hardlink':
            info.type = tarfile.LNKTYPE; info.linkname = e.get('linkname', 'deployment/install-linux.sh'); tf.addfile(info)
`;
  const res = spawnSync(PYTHON, ['-c', py, destPath, JSON.stringify(entries)], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const raw = readFileSync(destPath);
  return { size: raw.length, sha256: createHash('sha256').update(raw).digest('hex') };
}

async function createReleaseFixtures(dir, opts = {}) {
  const version = opts.version ?? '1.15.0';
  const tag = opts.tag ?? version;
  const arch = opts.arch ?? 'x64';
  const libc = opts.libc ?? 'glibc';
  const commit = opts.commit ?? 'a'.repeat(40);
  const suffix = libc === 'musl' ? `${arch}-musl` : arch;
  const archiveName = `rustdesk-console-linux-${suffix}.tar.gz`;
  const archivePath = join(dir, archiveName);

  const entries = opts.entries ?? [
    { name: 'deployment/install-linux.sh', data: '#!/bin/sh\necho "HANDOFF:$*"\n', mode: 0o755 },
    { name: 'deployment/install_linux.py', data: '# stub\n', mode: 0o644 },
  ];
  const { size, sha256 } = buildTarArchive(archivePath, entries);

  const manifestUrl = `https://github.com/databk/rustdesk-console/releases/download/${tag}/update-manifest.json`;
  const archiveUrl = `https://github.com/databk/rustdesk-console/releases/download/${tag}/${archiveName}`;

  const release = {
    id: 123456,
    tag_name: tag,
    draft: opts.draft ?? false,
    prerelease: opts.prerelease ?? false,
    published_at: '2026-12-27T00:00:00Z',
    assets: [
      { name: 'update-manifest.json', state: 'uploaded', browser_download_url: manifestUrl, size: 100 },
      { name: archiveName, state: 'uploaded', browser_download_url: archiveUrl, size },
    ],
  };

  const manifest = {
    schemaVersion: opts.schemaVersion ?? 1,
    repository: opts.repository ?? 'databk/rustdesk-console',
    component: opts.component ?? 'backend',
    version,
    releaseId: 123456,
    tag,
    sourceCommit: commit,
    publishedAt: '2026-12-27T00:00:00Z',
    peerVersionRange: '>=1.10.0 <2.0.0',
    updaterProtocol: 1,
    maintenanceProtocol: 1,
    bundleFormat: 1,
    artifacts: [
      {
        kind: 'archive',
        platform: { os: 'linux', arch, libc },
        name: archiveName,
        url: archiveUrl,
        size: opts.manifestSize ?? size,
        sha256: opts.manifestSha256 ?? sha256,
      },
    ],
  };

  const releasePath = join(dir, 'release.json');
  const manifestPath = join(dir, 'manifest.json');
  const commitPath = join(dir, 'commit.json');
  await fs.writeFile(releasePath, JSON.stringify(release));
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  await fs.writeFile(commitPath, JSON.stringify({ sha: opts.commitSha ?? commit }));

  return { releasePath, manifestPath, commitPath, archivePath, archiveName, archiveUrl, manifestUrl, size, sha256, tag };
}

test('install.sh uses strict LF line endings, valid POSIX sh syntax, and ends with main "$@"', () => {
  const raw = readFileSync(scriptPath, 'utf8');
  assert.equal(raw.includes('\r'), false, 'install.sh must use LF line endings');
  assert.match(raw.trimEnd(), /\nmain "\$@"$/, 'install.sh must invoke main "$@" on its final line');
  if (POSIX_SH) {
    const syntax = spawnSync(POSIX_SH, ['-n', toPosixPath(scriptPath)], { encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
  }
});

test('CLI help, cross-mode conflict rejection, and input validation reject malformed/unsafe flags', { skip: !POSIX_SH }, async (t) => {
  const h = await createHarness(t);

  const help = h.run(['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /RustDesk Console One-Click Installer/);
  assert.match(help.stdout, /sudo --preserve-env=DB_PASSWORD/);

  const badCases = [
    [['--unknown-flag'], /Unknown option/],
    [['--yes=1'], /does not take a value/],
    [['--dir'], /requires a non-empty value/],
    [['--lang', 'fr'], /Invalid --lang/],
    [['--mode', 'invalid'], /Invalid --mode/],
    [['--ref', '../evil'], /Invalid --ref/],
    [['--ref', '/abs'], /Invalid --ref/],
    [['--ref', '-lead'], /Invalid --ref/],
    [['--ref', 'a//b'], /Invalid --ref/],
    [['--dir', '/'], /filesystem root/],
    [['--registry', 'evil.example.com'], /Unsupported --registry/],
    [['--profiles', 'bogus'], /Unsupported profile/],
    [['--profiles', '*'], /Unsupported profile/],
    [['--db-type', 'postgres'], /Invalid --db-type/],
    [['--db-port', '70000'], /valid TCP port/],
    [['--port', '70000'], /valid TCP port/],
    [['--port', '999.0.0.1:8080'], /Invalid --port bind IP/],
    [['--port', 'badhost:8080'], /Invalid --port bind IP/],
    [['--mode', 'systemd', '--port', '8080'], /cannot be used with --mode systemd/],
    [['--https-proxy', 'ftp://proxy:21'], /must start with http/],
    [['--backend-tag', 'nightly'], /official stable release tag/],
    [['--web-tag', '1.0.0-rc.1'], /official stable release tag/],
    // Relay address validation (including empty host, leading dash, unbracketed IPv6)
    [['--mode', 'docker', '--yes', '--profiles', 'server'], /RUSTDESK_RELAY_ADDRESS is required/],
    [['--mode', 'docker', '--yes', '--relay-address', 'bad host:21117'], /Invalid --relay-address/],
    [['--mode', 'docker', '--yes', '--relay-address', ':21117'], /host is required/],
    [['--mode', 'docker', '--yes', '--relay-address', '[]:21117'], /empty IPv6 host/],
    [['--mode', 'docker', '--yes', '--relay-address', '-bad:21117'], /Invalid --relay-address/],
    [['--mode', 'docker', '--yes', '--relay-address', '2001:db8::1'], /bracket IPv6/],
    // Cross-mode flag conflicts must fail fast instead of silently ignoring options
    [['--mode', 'systemd', '--db-type', 'mysql'], /cannot be used with --mode systemd/],
    [['--mode', 'systemd', '--dir', '/tmp/x'], /cannot be used with --mode systemd/],
    [['--mode', 'docker', '--backend-tag', '1.15.0'], /cannot be used with --mode docker/],
    [['--dir', '/tmp/x', '--backend-tag', '1.15.0'], /Cannot combine Docker Compose options with Linux systemd/],
    [['--mode', 'docker', '--yes', '--profiles', 'updater', '--db-type', 'mysql'], /--mysql-exclusive-schema/],
    ...(!isWindows
      ? [[['--mode', 'docker', '--yes', '--relay-address', 'a.example.com:21117\nINJECT=1'], /must not contain newline/]]
      : []),
  ];

  for (const [args, pattern] of badCases) {
    const res = h.run(args);
    assert.notEqual(res.status, 0, `Expected failure for ${args.join(' ')}`);
    assert.match(res.stderr, pattern, `Unexpected stderr for ${args.join(' ')}: ${res.stderr}`);
  }

  // DB_PASSWORD combined with --mode systemd must fail fast
  const pwdSystemd = h.run(['--mode', 'systemd', '--dry-run'], { DB_PASSWORD: 'secret' });
  assert.notEqual(pwdSystemd.status, 0);
  assert.match(pwdSystemd.stderr, /cannot be used with --mode systemd/);

  // Newline validation via both helper and DB_PASSWORD env var
  const badRelayNewline = h.runHelper(`validate_relay_address "a.example.com:21117\nINJECT=1"`);
  assert.notEqual(badRelayNewline.status, 0);
  assert.match(badRelayNewline.stderr, /must not contain newline/);

  const badPwd = h.run(['--mode', 'docker', '--dry-run'], { DB_PASSWORD: 'line1\nline2' });
  assert.notEqual(badPwd.status, 0);
  assert.match(badPwd.stderr, /must not contain newline/);

  // Dry-run redacts proxy userinfo credentials and accepts bracketed IPv6 relay address
  const dryRedacted = h.run([
    '--mode', 'docker', '--dry-run', '--profiles', 'server',
    '--relay-address', '[2001:db8::1]:21117',
    '--https-proxy', 'http://alice:topsecret@192.168.1.2:7890',
  ]);
  assert.equal(dryRedacted.status, 0, dryRedacted.stderr);
  assert.match(dryRedacted.stdout, /http:\/\/\*\*\*@192\.168\.1\.2:7890/);
  assert.equal(dryRedacted.stdout.includes('topsecret'), false);
});

test('multi-architecture, libc, 32-bit userland, and OS detection (including macOS default dir) work accurately', { skip: !POSIX_SH }, async (t) => {
  const hX64 = await createHarness(t, { os: 'Linux', arch: 'x86_64', libc: 'glibc' });
  const rX64Docker = hX64.run(['--mode', 'docker', '--dry-run', '--profiles', 'updater,server,updater', '--relay-address', 'relay.example.com:21117', '--registry', 'ghcr']);
  assert.equal(rX64Docker.status, 0, rX64Docker.stderr);
  assert.match(rX64Docker.stdout, /linux \/ x64 \(linux\/amd64 images\)/);
  assert.match(rX64Docker.stdout, /Install dir:\s+\/opt\/rustdesk-console/);
  assert.match(rX64Docker.stdout, /Compose profiles:\s+server,updater/);

  const hArm = await createHarness(t, { os: 'Linux', arch: 'aarch64', libc: 'musl' });
  const rArmSys = hArm.run(['--backend-tag', '1.15.0', '--web-tag', '1.10.0', '--dry-run']);
  assert.equal(rArmSys.status, 0, rArmSys.stderr);
  assert.match(rArmSys.stdout, /Dry-Run Plan \(Linux systemd\)/);
  assert.match(rArmSys.stdout, /linux \/ arm64 \(musl\)/);

  // 32-bit userland on 64-bit kernel rejected
  const h32 = await createHarness(t, { os: 'Linux', arch: 'aarch64', longBit: '32' });
  assert.match(h32.run(['--mode', 'docker', '--dry-run']).stderr, /32-bit userland/);

  // Unsupported CPU architectures rejected
  for (const badArch of ['armv7l', 'i686', 'mips64']) {
    const hBad = await createHarness(t, { os: 'Linux', arch: badArch });
    assert.match(hBad.run(['--mode', 'docker', '--dry-run']).stderr, /Unsupported CPU architecture/);
  }

  // macOS defaults to $HOME/rustdesk-console (Docker Desktop shared path) and rejects systemd
  const hMac = await createHarness(t, { os: 'Darwin', arch: 'arm64' });
  const rMacDocker = hMac.run(['--mode', 'docker', '--dry-run'], { HOME: '/Users/alice' });
  assert.equal(rMacDocker.status, 0, rMacDocker.stderr);
  assert.match(rMacDocker.stdout, /macos \/ arm64 \(linux\/arm64 images\)/);
  assert.match(rMacDocker.stdout, /Install dir:\s+\/Users\/alice\/rustdesk-console/);
  assert.match(hMac.run(['--mode', 'systemd', '--dry-run']).stderr, /only supported on Linux/);

  // Unsupported OS rejected
  const hBsd = await createHarness(t, { os: 'FreeBSD', arch: 'amd64' });
  assert.match(hBsd.run(['--dry-run']).stderr, /Unsupported operating system/);
});

test('Docker Compose install writes protected .env (incl. trailing backslash), preserves host proxy, and verifies readiness', { skip: !POSIX_SH }, async (t) => {
  const h = await createHarness(t, { os: 'Linux', arch: 'aarch64', libc: 'glibc' });
  const installDir = join(h.root, 'console-deploy');
  const trickyPassword = `p@ss'w"o$rd\\`;

  const res = h.run(
    [
      '--mode', 'docker', '--yes',
      '--dir', toPosixPath(installDir),
      '--profiles', 'server,updater',
      '--registry', 'acr',
      '--relay-address', 'relay.example.com:21117',
      '--db-type', 'mariadb', '--db-host', 'db.internal', '--db-port', '3307',
      '--db-user', 'rdc_user', '--db-name', 'rdc_db',
      '--mysql-exclusive-schema',
      '--https-proxy', 'http://container-proxy:7890',
    ],
    { DB_PASSWORD: trickyPassword, HTTPS_PROXY: 'http://host-proxy:8080', NO_PROXY: 'host-only.local' },
  );
  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

  const envPath = join(installDir, '.env');
  const envText = readFileSync(envPath, 'utf8');
  if (!isWindows) {
    assert.equal((await fs.stat(envPath)).mode & 0o777, 0o600, '.env must be mode 0600');
  }

  const jwtMatch = envText.match(/^JWT_SECRET=([0-9a-f]{64})$/m);
  const srvMatch = envText.match(/^SERVER_MANAGEMENT_TOKEN=([0-9a-f]{64})$/m);
  assert.ok(jwtMatch && srvMatch && jwtMatch[1] !== srvMatch[1]);

  const combined = `${res.stdout}\n${res.stderr}`;
  assert.equal(combined.includes(jwtMatch[1]), false, 'JWT_SECRET leaked');
  assert.equal(combined.includes(srvMatch[1]), false, 'SERVER_MANAGEMENT_TOKEN leaked');
  assert.equal(combined.includes(trickyPassword), false, 'DB_PASSWORD leaked');

  assert.match(envText, /^COMPOSE_PROFILES=server,updater$/m);
  assert.match(envText, /^CONSOLE_IMAGE_REGISTRY=crpi-8wc5qc1w5xy96oh3\.cn-hangzhou\.personal\.cr\.aliyuncs\.com$/m);
  assert.match(envText, /^SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true$/m);
  assert.match(envText, /^HTTPS_PROXY=http:\/\/container-proxy:7890$/m);
  // Trailing backslash + single quote + double quote + dollar escaped cleanly for Compose v2
  assert.match(envText, /^DB_PASSWORD="p@ss'w\\"o\$\$rd\\\\"$/m);

  // Also test a value with trailing backslash and NO single quote (must NOT single-quote!)
  const bsDir = join(h.root, 'bs-deploy');
  const bsRes = h.run(
    ['--mode', 'docker', '--yes', '--no-start', '--dir', toPosixPath(bsDir), '--db-type', 'mysql'],
    { DB_PASSWORD: 'mysecret\\' },
  );
  assert.equal(bsRes.status, 0, bsRes.stderr);
  assert.match(readFileSync(join(bsDir, '.env'), 'utf8'), /^DB_PASSWORD="mysecret\\\\"$/m);

  // Host ambient HTTPS_PROXY was preserved during downloads, stripped during local health check, and unset for docker compose up so .env wins
  const seenProxies = readFileSync(join(h.logDir, 'proxy.log'), 'utf8').trim().split('\n');
  assert.equal(seenProxies[0], 'PROXY=http://host-proxy:8080');
  assert.equal(readFileSync(join(h.logDir, 'docker-env.log'), 'utf8').trim(), 'HTTPS_PROXY= NO_PROXY=');
  assert.equal(seenProxies[1], 'PROXY=http://host-proxy:8080');
  assert.equal(seenProxies[2], 'PROXY=');

  const curlLog = readFileSync(join(h.logDir, 'curl.log'), 'utf8');
  assert.match(curlLog, /--proto =https --proto-redir =https --tlsv1\.2 .*docker-compose\.yml/);
  assert.match(curlLog, /--noproxy \* .*http:\/\/127\.0\.0\.1:21114\/api\/system-update\/health/);

  const dockerLog = readFileSync(join(h.logDir, 'docker.log'), 'utf8');
  assert.match(dockerLog, /compose pull/);
  assert.match(dockerLog, /compose up -d/);

  // Re-running on same directory refuses overwrite
  const rerun = h.run(['--mode', 'docker', '--yes', '--dir', toPosixPath(installDir)]);
  assert.notEqual(rerun.status, 0);
  assert.match(rerun.stderr, /already exists/);
  assert.equal(readFileSync(envPath, 'utf8'), envText);
});

test('Docker guards, daemon/compose errors, --install-docker, wget/BusyBox handling, and secret fallback work', { skip: !POSIX_SH }, async (t) => {
  const h = await createHarness(t);

  // Non-empty data dir, non-directory path, and .env.example / symlink dir guards
  const existingDataDir = join(h.root, 'has-data');
  await fs.mkdir(join(existingDataDir, 'data'), { recursive: true });
  await fs.writeFile(join(existingDataDir, 'data', 'rustdesk-console.db'), 'sqlite');
  assert.match(h.run(['--mode', 'docker', '--yes', '--no-start', '--dir', toPosixPath(existingDataDir)]).stderr, /not empty/);

  const filePath = join(h.root, 'not-a-dir');
  await fs.writeFile(filePath, 'occupied');
  assert.match(h.run(['--mode', 'docker', '--yes', '--no-start', '--dir', toPosixPath(filePath)]).stderr, /not a directory/);

  if (!isWindows) {
    const linkTarget = join(h.root, 'real-dir');
    const linkPath = join(h.root, 'link-dir');
    await fs.mkdir(linkTarget, { recursive: true });
    await fs.symlink(linkTarget, linkPath);
    assert.match(h.run(['--mode', 'docker', '--yes', '--no-start', '--dir', linkPath]).stderr, /Refusing symlink/);

    const envExDir = join(h.root, 'env-ex-symlink');
    await fs.mkdir(envExDir, { recursive: true });
    await fs.symlink('/etc/hosts', join(envExDir, '.env.example'));
    assert.match(h.run(['--mode', 'docker', '--yes', '--no-start', '--dir', envExDir]).stderr, /already exists/);
  }

  // Docker daemon unreachable & missing Compose v2
  const hBadDaemon = await createHarness(t, { dockerInfoCode: 1 });
  assert.match(hBadDaemon.run(['--mode', 'docker', '--yes', '--dir', toPosixPath(join(hBadDaemon.root, 'd'))]).stderr, /Docker daemon is not reachable/);

  const hBadCompose = await createHarness(t, { composeVersionCode: 1 });
  assert.match(hBadCompose.run(['--mode', 'docker', '--yes', '--dir', toPosixPath(join(hBadCompose.root, 'd'))]).stderr, /Docker Compose v2/);

  // probe_local_http_ok genuinely strips proxies (curl shim exits 99/98 if proxy leaks or --noproxy missing) and propagates failure
  const probeOk = h.runHelper(`HTTP_PROXY=http://bad:8080 HTTPS_PROXY=http://bad:8443 probe_local_http_ok 'http://127.0.0.1:21114/api/system-update/health'`);
  assert.equal(probeOk.status, 0, probeOk.stderr);

  const hHealthFail = await createHarness(t, { healthCode: 7 });
  const probeFail = hHealthFail.runHelper(`probe_local_http_ok 'http://127.0.0.1:21114/api/system-update/health'`);
  assert.equal(probeFail.status, 7);

  // generate_hex_secret falls back to python3/urandom when openssl fails
  const hBrokenSsl = await createHarness(t, { brokenOpenssl: true });
  const secRes = hBrokenSsl.runHelper('generate_hex_secret');
  assert.equal(secRes.status, 0, secRes.stderr);
  assert.match(secRes.stdout.trim(), /^[0-9a-f]{64}$/);

  // --install-docker: rejects non-root & macOS, succeeds on root Linux via https://get.docker.com
  const hNoDockerNonRoot = await createHarness(t, { withDocker: false, uid: '1000' });
  assert.match(hNoDockerNonRoot.run(['--mode', 'docker', '--yes', '--install-docker', '--dir', toPosixPath(join(hNoDockerNonRoot.root, 'd'))]).stderr, /requires root/);

  const hNoDockerMac = await createHarness(t, { os: 'Darwin', arch: 'arm64', withDocker: false, uid: '0' });
  assert.match(hNoDockerMac.run(['--mode', 'docker', '--yes', '--install-docker', '--dir', toPosixPath(join(hNoDockerMac.root, 'd'))]).stderr, /supported on Linux only/);

  const hInstallDocker = await createHarness(t, { withDocker: false, uid: '0' });
  const instRes = hInstallDocker.run(['--mode', 'docker', '--yes', '--install-docker', '--dir', toPosixPath(join(hInstallDocker.root, 'd'))]);
  assert.equal(instRes.status, 0, instRes.stderr);
  assert.match(readFileSync(join(hInstallDocker.logDir, 'get-docker.log'), 'utf8'), /INSTALLED_DOCKER/);

  // GNU wget fallback works; BusyBox wget without --https-only (and no curl/python3) is refused
  if (!isWindows) {
    const hWget = await createHarness(t, { withCurl: false, hideCurl: true, withWget: true });
    const wgetRes = hWget.run(['--mode', 'docker', '--yes', '--dir', join(hWget.root, 'wget-app')]);
    assert.equal(wgetRes.status, 0, wgetRes.stderr);
    const wgetLog = readFileSync(join(hWget.logDir, 'wget.log'), 'utf8');
    assert.match(wgetLog, /--https-only --secure-protocol=TLSv1_2 .*docker-compose\.yml/);

    const hBusybox = await createHarness(t, { withCurl: false, hideCurl: true, hidePython: true, withWget: true, busyboxWget: true });
    const bbRes = hBusybox.run(['--mode', 'docker', '--yes', '--no-start', '--dir', join(hBusybox.root, 'bb')]);
    assert.notEqual(bbRes.status, 0);
    assert.match(bbRes.stderr, /verified HTTPS downloads/);
  }
});

test('systemd manifest verification, archive extraction, and HTTPS allowlist reject adversarial inputs', { skip: !POSIX_SH || !PYTHON }, async (t) => {
  const h = await createHarness(t);

  // fetch_python_https rejects non-HTTPS, non-allowlisted host, userinfo, and custom ports
  for (const badUrl of [
    'http://github.com/a',
    'https://evil.example.com/a',
    'https://user@github.com/a',
    'https://github.com:444/a',
  ]) {
    const r = h.runHelper(`fetch_python_https '${badUrl}' '${join(h.root, 'out')}' 1024 'github.com'`);
    assert.notEqual(r.status, 0, `Expected rejection for ${badUrl}`);
    assert.match(r.stderr, /official HTTPS allowlist/);
  }

  // Valid linux/arm64/musl bundle
  const validDir = join(h.fixturesDir, 'valid');
  await fs.mkdir(validDir, { recursive: true });
  const valid = await createReleaseFixtures(validDir, { arch: 'arm64', libc: 'musl' });

  const verifyOk = h.runHelper(
    `verify_systemd_manifest '${valid.releasePath}' '${valid.manifestPath}' '${valid.commitPath}' 'databk/rustdesk-console' 'arm64' 'musl'`,
  );
  assert.equal(verifyOk.status, 0, verifyOk.stderr);
  assert.equal(verifyOk.stdout.trim(), `${valid.tag}\t${valid.archiveUrl}\t${valid.size}\t${valid.sha256}`);

  const extractDir = join(h.root, 'extracted');
  await fs.mkdir(extractDir, { recursive: true });
  const extractOk = h.runHelper(`extract_verified_installer '${valid.archivePath}' '${valid.size}' '${valid.sha256}' '${extractDir}'`);
  assert.equal(extractOk.status, 0, extractOk.stderr);
  assert.equal(existsSync(join(extractDir, 'deployment', 'install-linux.sh')), true);
  assert.equal(existsSync(join(extractDir, 'deployment', 'install_linux.py')), true);

  // Adversarial manifest rejections (including boolean size & invalid sha256)
  for (const [label, opts, pattern] of [
    ['draft', { draft: true }, /not an official published stable/],
    ['prerelease', { prerelease: true }, /not an official published stable/],
    ['commit-mismatch', { commitSha: 'b'.repeat(40) }, /source commit differs/],
    ['bad-repo', { repository: 'evil/rustdesk-console' }, /identity or protocol is invalid/],
    ['bad-schema', { schemaVersion: 2 }, /identity or protocol is invalid/],
    ['bad-sha-format', { manifestSha256: 'not-a-sha' }, /does not match the published release asset/],
    ['bool-size', { manifestSize: true }, /does not match the published release asset/],
  ]) {
    const d = join(h.fixturesDir, `bad-m-${label}`);
    await fs.mkdir(d, { recursive: true });
    const f = await createReleaseFixtures(d, opts);
    const res = h.runHelper(`verify_systemd_manifest '${f.releasePath}' '${f.manifestPath}' '${f.commitPath}' 'databk/rustdesk-console' 'x64' 'glibc'`);
    assert.notEqual(res.status, 0, `Expected failure for ${label}`);
    assert.match(res.stderr, pattern);
  }

  // Tampered SHA-256 and adversarial tar entries (two-pass check: nothing extracted on late bad entry!)
  const badShaRes = h.runHelper(`extract_verified_installer '${valid.archivePath}' '${valid.size}' '${'0'.repeat(64)}' '${join(h.root, 'bad-sha')}'`);
  assert.notEqual(badShaRes.status, 0);
  assert.match(badShaRes.stderr, /SHA-256 verification/);

  for (const [label, entries, pattern] of [
    ['late-traversal', [{ name: 'deployment/install-linux.sh', data: 'ok' }, { name: 'deployment/install_linux.py', data: 'ok' }, { name: '../escape.sh', data: 'evil' }], /Unsafe archive entry/],
    ['symlink', [{ name: 'deployment/link', kind: 'symlink', linkname: '/etc/shadow' }, { name: 'deployment/install-linux.sh', data: 'ok' }, { name: 'deployment/install_linux.py', data: 'ok' }], /Unsafe archive entry/],
    ['hardlink', [{ name: 'deployment/install-linux.sh', data: 'ok' }, { name: 'deployment/install_linux.py', kind: 'hardlink', linkname: 'deployment/install-linux.sh' }], /Unsafe archive entry/],
    ['duplicate-entry', [{ name: 'deployment/install-linux.sh', data: 'ok' }, { name: './deployment/install-linux.sh', data: 'dup' }, { name: 'deployment/install_linux.py', data: 'ok' }], /Duplicate archive entry/],
    ['missing-py', [{ name: 'deployment/install-linux.sh', data: 'ok' }], /missing deployment\/install-linux\.sh or deployment\/install_linux\.py/],
  ]) {
    const d = join(h.fixturesDir, `bad-tar-${label}`);
    const out = join(h.root, `bad-tar-out-${label}`);
    await fs.mkdir(d, { recursive: true });
    await fs.mkdir(out, { recursive: true });
    const f = await createReleaseFixtures(d, { entries });
    const res = h.runHelper(`extract_verified_installer '${f.archivePath}' '${f.size}' '${f.sha256}' '${out}'`);
    assert.notEqual(res.status, 0, `Expected failure for tar case ${label}`);
    assert.match(res.stderr, pattern);
    assert.equal(existsSync(join(out, 'deployment', 'install-linux.sh')), false, 'Two-pass validation must not write partial files');
  }
});

test('systemd mode end-to-end handoff uses Python HTTPS allowlist, deletes staging archive, and invokes install-linux.sh', { skip: isWindows || !POSIX_SH || !PYTHON || !hasSystemdDir }, async (t) => {
  const prepDir = await fs.mkdtemp(join(tmpdir(), 'rdc-sys-fix-'));
  t.after(() => fs.rm(prepDir, { recursive: true, force: true }));
  const fix = await createReleaseFixtures(prepDir, {
    version: '1.15.0',
    arch: 'x64',
    libc: 'glibc',
    entries: [
      {
        name: 'deployment/install-linux.sh',
        data: '#!/bin/sh\nset -eu\nparent="$(dirname "$(dirname "$0")")"\ntest ! -e "$parent/../backend.tar.gz"\necho "HANDOFF:$*"\n',
        mode: 0o755,
      },
      { name: 'deployment/install_linux.py', data: '# stub\n', mode: 0o644 },
    ],
  });
  const cfgPath = join(prepDir, 'custom.env');
  await fs.writeFile(cfgPath, 'PORT=3000\n');

  // Test-only PYTHONPATH sitecustomize intercepts HTTPSHandler.https_open so OfficialRedirect & streaming size limit run genuinely
  const pyModDir = join(prepDir, 'pymod');
  await fs.mkdir(pyModDir, { recursive: true });
  const routeMap = {
    'https://api.github.com/repos/databk/rustdesk-console/releases/latest': fix.releasePath,
    [fix.manifestUrl]: fix.manifestPath,
    [`https://api.github.com/repos/databk/rustdesk-console/commits/${fix.tag}`]: fix.commitPath,
    [fix.archiveUrl]: fix.archivePath,
  };
  await fs.writeFile(
    join(pyModDir, 'sitecustomize.py'),
    `
import email, io, json, os, urllib.request
ROUTES = json.loads(os.environ['TEST_URLLIB_ROUTES'])
REDIRECTS = json.loads(os.environ.get('TEST_URLLIB_REDIRECTS', '{}'))
class _Resp(io.BytesIO):
    def __init__(self, url, data):
        super().__init__(data); self.url = url; self.status = 200; self.code = 200; self.msg = 'OK'; self.headers = email.message_from_string('')
    def info(self): return self.headers
    def geturl(self): return self.url
    def __enter__(self): return self
    def __exit__(self, *a): self.close()
_orig = urllib.request.HTTPSHandler.https_open
def _patched(self, req):
    url = req.full_url
    if url in REDIRECTS:
        hdrs = email.message_from_string(f'Location: {REDIRECTS[url]}\\n')
        return self.parent.error('http', req, _Resp(url, b''), 302, 'Found', hdrs)
    if url in ROUTES:
        return _Resp(url, open(ROUTES[url], 'rb').read())
    return _orig(self, req)
urllib.request.HTTPSHandler.https_open = _patched
`,
  );

  const h = await createHarness(t, { os: 'Linux', arch: 'x86_64', libc: 'glibc', uid: '0' });
  const hNonRoot = await createHarness(t, { os: 'Linux', arch: 'x86_64', uid: '1000' });
  assert.match(hNonRoot.run(['--mode', 'systemd', '--yes']).stderr, /requires root/);

  // Verify OfficialRedirect rejects cross-host redirects and fetch_python_https enforces byte size cap
  const redirRes = h.runHelper(
    `fetch_python_https 'https://github.com/databk/rustdesk-console/releases/download/1.15.0/update-manifest.json' '${join(prepDir, 'r.out')}' 4096 'github.com'`,
    {
      PYTHONPATH: pyModDir,
      TEST_URLLIB_ROUTES: JSON.stringify(routeMap),
      TEST_URLLIB_REDIRECTS: JSON.stringify({ [fix.manifestUrl]: 'https://evil.example/manifest.json' }),
    },
  );
  assert.notEqual(redirRes.status, 0);
  assert.match(redirRes.stderr, /Refusing URL outside official HTTPS allowlist/);

  const sizeRes = h.runHelper(
    `fetch_python_https '${fix.manifestUrl}' '${join(prepDir, 's.out')}' 10 'github.com'`,
    { PYTHONPATH: pyModDir, TEST_URLLIB_ROUTES: JSON.stringify(routeMap) },
  );
  assert.notEqual(sizeRes.status, 0);
  assert.match(sizeRes.stderr, /exceeded download size limit/);

  const res = h.run(['--mode', 'systemd', '--yes', '--web-tag', '1.10.0', '--config', cfgPath], {
    PYTHONPATH: pyModDir,
    TEST_URLLIB_ROUTES: JSON.stringify(routeMap),
  });
  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  assert.match(res.stdout, new RegExp(`HANDOFF:--backend-tag 1\\.15\\.0 --web-tag 1\\.10\\.0 --config ${cfgPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});

function runPtyScript(env, installerArgs, bodyPy, extraArgs = [], secretGuard = '') {
  const driver = `
import fcntl, json, os, pty, re, select, subprocess, sys, termios, time
ANSI = re.compile(r'\\x1b(?:\\[[0-9;?]*[A-Za-z]|[78])')
clean = lambda s: ANSI.sub('', s)
installer_args = json.loads(sys.argv[1])
secret_guard = sys.argv[2]
extra_args = sys.argv[3:]
env = os.environ.copy()
env.pop('CI', None)
env['TERM'] = 'xterm-256color'
env['LANG'] = 'C.UTF-8'
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, b'\\x1e\\x00\\x78\\x00\\x00\\x00\\x00\\x00')
def setup_ctty():
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
r_pipe, w_pipe = os.pipe()
os.close(w_pipe)
proc = subprocess.Popen(
    ['/bin/sh', *installer_args],
    stdin=r_pipe, stdout=slave, stderr=slave, env=env, preexec_fn=setup_ctty, close_fds=True,
)
os.close(r_pipe)
os.close(slave)
all_out = []
def wait_for(substr, timeout=10.0):
    buf = ''
    end = time.time() + timeout
    while time.time() < end:
        if select.select([master], [], [], 0.1)[0]:
            try: chunk = os.read(master, 8192)
            except OSError: break
            if not chunk: break
            txt = chunk.decode('utf8', errors='replace')
            all_out.append(txt)
            buf += txt
            if substr in clean(buf):
                time.sleep(0.05)
                while select.select([master], [], [], 0.03)[0]:
                    try:
                        more = os.read(master, 8192)
                        if not more: break
                        mtxt = more.decode('utf8', errors='replace')
                        all_out.append(mtxt); buf += mtxt
                    except OSError: break
                return clean(buf)
        elif proc.poll() is not None:
            break
    sys.stderr.write(f'Timeout waiting for {substr!r}; got:\\n{clean(buf)[-1000:]}\\n')
    sys.exit(2)
def send(b, pause=0.05):
    os.write(master, b)
    time.sleep(pause)
def edit_field(val, expect=None):
    send(b'\\r', 0.05)
    wait_for('Ctrl+U')
    send(b'\\x15', 0.05)
    send(val.encode('utf8') + b'\\r', 0.05)
    wait_for(expect if expect is not None else '编辑')
def finish(timeout=15.0):
    end = time.time() + timeout
    while time.time() < end:
        if select.select([master], [], [], 0.15)[0]:
            try: chunk = os.read(master, 8192)
            except OSError: break
            if not chunk: break
            all_out.append(chunk.decode('utf8', errors='replace'))
        elif proc.poll() is not None:
            break
    code = proc.wait(timeout=5)
    os.close(master)
    if secret_guard and secret_guard in clean(''.join(all_out)):
        sys.stderr.write('Secret password leaked to terminal output\\n')
        sys.exit(3)
    sys.exit(code)
${bodyPy}
`;
  return spawnSync(
    PYTHON,
    ['-c', driver, JSON.stringify([scriptPath, ...installerArgs]), secretGuard, ...extraArgs],
    { encoding: 'utf8', env, cwd: repoRoot },
  );
}

test('interactive CCometixLine-style TUI handles piped stdin via /dev/tty, in-place editing, Esc cancel, back nav, and live preview', { skip: isWindows || !POSIX_SH || !PYTHON }, async (t) => {
  const h = await createHarness(t, { os: 'Linux', arch: 'x86_64', libc: 'glibc' });
  const installDir = join(h.root, 'pty-app');
  const secretPwd = `sec'ret*?[1]\\`;
  const res = runPtyScript(
    h.env,
    ['--mode', 'docker', '--no-start'],
    `
install_dir, secret_pwd = extra_args[0], extra_args[1]
# 1. Language screen (English default -> Down live-switches to 简体中文 -> Enter)
wait_for('Select Language')
send(b'\\x1b[B'); wait_for('选择语言'); send(b'\\r')
wait_for('部署配置')

# 2. Test b and Esc back-navigation from workbench -> language -> workbench, and systemd toggle (or locked when unavailable)
send(b'b'); wait_for('选择语言'); send(b'\\r'); wait_for('部署配置')
send(b'\\x1b', 0.2); wait_for('选择语言'); send(b'\\r'); wait_for('部署配置')
has_sd = os.path.isdir('/run/systemd/system') and any(os.access(os.path.join(p, 'systemctl'), os.X_OK) for p in env.get('PATH', '').split(':'))
if has_sd:
    send(b'\\x1b[C'); wait_for('后端版本')
    send(b'\\x1b[D'); wait_for('镜像仓库')
else:
    send(b'\\x1b[C'); wait_for('本机不可用')

# 3. Registry (Down from mode -> Right Right to 阿里云 ACR)
send(b'\\x1b[B'); wait_for('镜像仓库')
send(b'\\x1b[C'); wait_for('ghcr.io')
send(b'\\x1b[C'); wait_for('阿里云 ACR')

# 4. Install dir + Web Port: test invalid '/' + Esc cancel + mid-string edit, then edit Web Port (reject invalid, set 127.0.0.1:21118)
send(b'\\x1b[B'); wait_for('安装目录')
send(b'\\r'); wait_for('Ctrl+U'); send(b'\\x15'); send(b'/\\r'); wait_for('filesystem root')
send(b'\\x1b', 0.2); wait_for('编辑')
send(b'\\r'); wait_for('Ctrl+U'); send(b'\\x15')
send((install_dir + 'X').encode('utf8'))
send(b'\\x1b[D', 0.05)  # Left before X
send(b'\\x1b[3~', 0.05) # Delete X
send(b'\\x1b[D\\x1b[D', 0.05) # Left 2 chars
send(b'Z', 0.05)        # Insert Z in middle
send(b'\\x7f', 0.05)    # Backspace Z
send(b'\\x1b[F', 0.05)  # End
send(b'\\r', 0.05); wait_for('编辑')

send(b'\\x1b[B'); wait_for('Web 访问端口')
send(b'\\r'); wait_for('Ctrl+U'); send(b'\\x15'); send(b'99999\\r'); wait_for('valid TCP port')
send(b'\\x15'); send(b'127.0.0.1:21118\\r'); wait_for('编辑')

# 5. Toggle Bundled Server -> verify databk/rustdesk-server + official server help -> empty relay block -> Esc cancel -> fill relay
send(b'\\x1b[B'); wait_for('databk/rustdesk-server')
send(b' '); wait_for('公网中继')
send(b'i'); wait_for('必须填写公网中继地址')
send(b'\\r'); wait_for('Ctrl+U'); send(b'bad'); send(b'\\x1b', 0.2); wait_for('编辑')
edit_field('relay.pty.example:21117', 'relay.pty.example:21117')

# 6. Toggle WebUI Updater -> expands Proxy & GH Token right below it -> Tab autofill on Proxy + plain-text GH Token -> switch DB to MySQL -> edit DB fields
send(b'\\x1b[B'); wait_for('一键更新')
send(b' '); wait_for('更新代理')
send(b'\\x1b[B'); wait_for('按 Tab')
send(b'\\r'); wait_for('填模板')
send(b'\\t', 0.05); wait_for('7890')
send(b'\\x15'); send(b'http://192.168.1.2:7890\\r'); wait_for('192.168.1.2')
send(b'\\x1b[B'); wait_for('GitHub 令牌')
send(b'\\r'); wait_for('Ctrl+U'); send(b'\\x15'); send(b'ghp_testPlainTok123\\r'); wait_for('ghp_testPlainTok123')
send(b'\\x1b[B'); wait_for('数据引擎')
send(b'\\x1b[C'); wait_for('主机地址')
send(b'\\x1b[B'); edit_field('db.pty.local', 'db.pty.local')
send(b'\\x1b[B')
send(b'\\r'); wait_for('Ctrl+U'); send(b'\\x15'); send(b'99999\\r'); wait_for('valid TCP port')
send(b'\\x15'); send(b'3306\\r'); wait_for('编辑')
send(b'\\x1b[B'); edit_field('pty_user', 'pty_user')
send(b'\\x1b[B'); edit_field('pty_db', 'pty_db')
send(b'\\x1b[B')
send(b'\\r'); wait_for('Ctrl+U'); send(b'\\x15')
send('päss\\r'.encode('utf8')); wait_for('ASCII')
send(b'\\x15')
send(secret_pwd.encode('utf8'))
send(b'\\x1b[D\\x1b[D\\x1b[D\\x1b[C\\x1b[C\\x1b[C', 0.05) # Left/Right across *?[1]\\ glob chars!
send(b'\\r', 0.05); wait_for('编辑')
send(b'\\x1b[B'); send(b' '); wait_for('已确认')

# 7. Press i to install!
send(b'i')
finish(15.0)
`,
    [installDir, secretPwd],
    secretPwd,
  );
  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  const composeText = readFileSync(join(installDir, 'docker-compose.yml'), 'utf8');
  assert.match(composeText, /^\s*- '127\.0\.0\.1:21118:80'$/m);
  const envText = readFileSync(join(installDir, '.env'), 'utf8');
  assert.match(envText, /^COMPOSE_PROFILES=server,updater$/m);
  assert.match(envText, /^RUSTDESK_RELAY_ADDRESS=relay\.pty\.example:21117$/m);
  assert.match(envText, /^CONSOLE_IMAGE_REGISTRY=crpi-8wc5qc1w5xy96oh3\.cn-hangzhou\.personal\.cr\.aliyuncs\.com$/m);
  assert.match(envText, /^DB_TYPE=mysql$/m);
  assert.match(envText, /^DB_HOST=db\.pty\.local$/m);
  assert.match(envText, /^DB_USERNAME=pty_user$/m);
  assert.match(envText, /^DB_DATABASE=pty_db$/m);
  assert.match(envText, /^DB_PASSWORD="sec'ret\*\?\[1\]\\\\"$/m);
  assert.match(envText, /^SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true$/m);
  assert.match(envText, /^HTTPS_PROXY=http:\/\/192\.168\.1\.2:7890$/m);
  assert.match(envText, /^GITHUB_TOKEN=ghp_testPlainTok123$/m);
});

test('preflight checks, 4-state Docker, private IP, cross-mode guard, disk/port/container checks, and existing-install detection work', { skip: !POSIX_SH }, async (t) => {
  const h = await createHarness(t);

  // 1. Private IPv4 detection (RFC1918, CGNAT, link-local vs public)
  for (const ip of ['10.0.0.5', '172.17.0.2', '172.31.255.1', '192.168.1.9', '100.64.0.1', '169.254.1.2']) {
    assert.equal(h.runHelper(`is_private_ipv4 '${ip}'`).status, 0, `Expected private: ${ip}`);
  }
  for (const ip of ['1.1.1.1', '8.8.8.8', '172.15.0.1', '172.32.0.1', '100.128.0.1']) {
    assert.notEqual(h.runHelper(`is_private_ipv4 '${ip}'`).status, 0, `Expected public: ${ip}`);
  }

  // 2. Docker 4-state detection
  assert.equal(h.runHelper('detect_docker_state; printf %s "$DOCKER_STATE"').stdout, 'ready');
  const hDaemon = await createHarness(t, { dockerInfoCode: 1 });
  assert.equal(hDaemon.runHelper('detect_docker_state; printf %s "$DOCKER_STATE"').stdout, 'daemon');
  const hNoComp = await createHarness(t, { composeVersionCode: 1 });
  assert.equal(hNoComp.runHelper('detect_docker_state; printf %s "$DOCKER_STATE"').stdout, 'no_compose');
  const hNoDk = await createHarness(t, { withDocker: false });
  assert.equal(hNoDk.runHelper('detect_docker_state; printf %s "$DOCKER_STATE"').stdout, 'missing');

  // 3. Cross-mode systemd marker inside Docker target dir is refused
  const sysDir = join(h.root, 'has-systemd-marker');
  await fs.mkdir(sysDir, { recursive: true });
  await fs.writeFile(join(sysDir, 'current-backend'), 'bin');
  const crossRes = h.run(['--mode', 'docker', '--yes', '--no-start', '--dir', toPosixPath(sysDir)]);
  assert.notEqual(crossRes.status, 0);
  assert.match(crossRes.stderr, /already exists.*current-backend/);

  // 4. Conflicting hbbs/hbbr container name fails BEFORE writing files
  const hConflict = await createHarness(t, { dockerPsNames: ['other', 'hbbs'] });
  const conflictDir = join(hConflict.root, 'conflict-dir');
  const conflictRes = hConflict.run([
    '--mode', 'docker', '--yes', '--dir', toPosixPath(conflictDir),
    '--profiles', 'server', '--relay-address', 'relay.example.com:21117',
  ]);
  assert.notEqual(conflictRes.status, 0);
  assert.match(conflictRes.stderr, /container named 'hbbs' already exists/);
  assert.equal(existsSync(join(conflictDir, '.env')), false, 'Must fail before writing .env');

  // 5. Low disk space, UDP/TCP port warnings, DB_HOST=localhost warning, ufw firewall & LAN IP note
  const hWarn = await createHarness(t, {
    dfAvailKb: 512000,
    ufwActive: true,
    hostIp: '10.0.0.12',
    ssOutput: 'LISTEN 0 128 0.0.0.0:21117 0.0.0.0:*\\nUNCONN 0 0 0.0.0.0:21116 0.0.0.0:*',
  });
  const warnDir = join(hWarn.root, 'warn-dir');
  const warnRes = hWarn.run([
    '--mode', 'docker', '--yes', '--dir', toPosixPath(warnDir),
    '--profiles', 'server', '--relay-address', 'relay.example.com:21117',
    '--db-type', 'mysql', '--db-host', 'localhost',
  ]);
  assert.equal(warnRes.status, 0, warnRes.stderr);
  assert.match(warnRes.stderr, /Low free disk space/);
  assert.match(warnRes.stderr, /tcp port 21117 appears to be in use/);
  assert.match(warnRes.stderr, /udp port 21116 appears to be in use/);
  assert.match(warnRes.stderr, /localhost points to the container itself/);
  assert.match(warnRes.stdout, /21114\/tcp, 21115-21119\/tcp, 21116\/udp/);
  assert.match(warnRes.stdout, /ufw active/);
  assert.match(warnRes.stdout, /LAN IP/);

  // 6. Download failure emits sudo --preserve-env proxy hint
  const hFailCurl = await createHarness(t, { curlFail: true });
  const failRes = hFailCurl.run(['--mode', 'docker', '--yes', '--no-start', '--dir', toPosixPath(join(hFailCurl.root, 'f'))]);
  assert.notEqual(failRes.status, 0);
  assert.match(failRes.stderr, /sudo --preserve-env=HTTPS_PROXY/);

  // 7. Non-writable directory check (POSIX non-root)
  if (!isWindows && typeof process.getuid === 'function' && process.getuid() !== 0) {
    const roParent = join(h.root, 'readonly-parent');
    await fs.mkdir(roParent, { mode: 0o500 });
    t.after(() => fs.chmod(roParent, 0o700).catch(() => undefined));
    const roRes = h.run(['--mode', 'docker', '--yes', '--no-start', '--dir', join(roParent, 'child')]);
    assert.notEqual(roRes.status, 0);
    assert.match(roRes.stderr, /Cannot write to/);
    assert.equal(existsSync(join(h.logDir, 'curl.log')), false, 'Must fail before downloading');
  }

  // 8. Existing installation classification: git repo (none) vs incomplete vs complete vs docker ps discovery
  const gitLike = join(h.root, 'git-repo');
  await fs.mkdir(join(gitLike, '.git'), { recursive: true });
  await fs.writeFile(join(gitLike, 'docker-compose.yml'), 'services:\n  rustdesk-console:\n');
  await fs.writeFile(join(gitLike, '.env.example'), '# example\n');
  const rGit = h.runHelper(`DOCKER_STATE=ready DIR_SET=1 INSTALL_DIR='${toPosixPath(gitLike)}' detect_existing_install; printf '%s' "$EXIST_KIND"`);
  assert.equal(rGit.stdout, '', 'Cloned git repo without .env must not trigger existing install');

  const incDir = join(h.root, 'inc-app');
  await fs.mkdir(join(incDir, 'data'), { recursive: true });
  await fs.writeFile(join(incDir, 'docker-compose.yml'), 'services:\n  rustdesk-console:\n');
  await fs.writeFile(join(incDir, '.env'), 'JWT_SECRET=abc\n');
  const rInc = h.runHelper(`DOCKER_STATE=ready DIR_SET=1 INSTALL_DIR='${toPosixPath(incDir)}' detect_existing_install; printf '%s:%s' "$EXIST_KIND" "$EXIST_DIR"`);
  assert.equal(rInc.stdout, `docker_incomplete:${toPosixPath(incDir)}`);

  await fs.writeFile(join(incDir, 'data', 'rustdesk-console.db'), 'db');
  const rFull = h.runHelper(`DOCKER_STATE=ready DIR_SET=1 INSTALL_DIR='${toPosixPath(incDir)}' detect_existing_install; printf '%s:%s' "$EXIST_KIND" "$EXIST_DIR"`);
  assert.equal(rFull.stdout, `docker:${toPosixPath(incDir)}`);

  const hDisc = await createHarness(t, { dockerPsWorkingDir: incDir, dockerComposeIds: ['c1', 'c2'], dockerComposeRunIds: ['c1', 'c2'], dockerOciVersion: '1.14.0', latestReleaseTag: '1.15.0', dockerWebPort: '8080' });
  const rDisc = hDisc.runHelper(`OS_NAME=linux; DOCKER_STATE=ready; DIR_SET=0; INSTALL_DIR='${toPosixPath(join(hDisc.root, 'missing-default'))}'; detect_existing_install; detect_version_status 1; printf '%s:%s:%s/%s:%s->%s:u=%s:p=%s' "$EXIST_KIND" "$EXIST_DIR" "$EXIST_RUNNING" "$EXIST_TOTAL" "$EXIST_VER" "$LATEST_VER" "$EXIST_UPDATE" "$EXIST_PORT"`);
  assert.equal(rDisc.stdout, `docker:${toPosixPath(incDir)}:2/2:1.14.0->1.15.0:u=1:p=8080`);

  // 9. Semver comparison (numeric, not string!) & up-to-date status
  assert.equal(h.runHelper(`semver_lt '1.9.0' '1.15.0'`).status, 0);
  assert.notEqual(h.runHelper(`semver_lt '1.15.0' '1.15.0'`).status, 0);
  assert.notEqual(h.runHelper(`semver_lt '1.16.0' '1.15.0'`).status, 0);
  const hCur = await createHarness(t, { dockerPsWorkingDir: incDir, dockerComposeIds: ['c1'], dockerComposeRunIds: ['c1'], dockerOciVersion: '1.15.0', latestReleaseTag: '1.15.0' });
  const rCur = hCur.runHelper(`OS_NAME=linux; DOCKER_STATE=ready; DIR_SET=0; INSTALL_DIR='${toPosixPath(join(hCur.root, 'missing'))}'; detect_existing_install; detect_version_status 1; printf '%s:%s' "$EXIST_VER" "$EXIST_UPDATE"`);
  assert.equal(rCur.stdout, '1.15.0:2');

  // 10. Proxy fallback from existing .env when sudo stripped ambient HTTPS_PROXY
  const prxDir = join(h.root, 'prx-app');
  await fs.mkdir(join(prxDir, 'data'), { recursive: true });
  await fs.writeFile(join(prxDir, 'docker-compose.yml'), 'services:\n  rustdesk-console:\n');
  await fs.writeFile(join(prxDir, '.env'), 'HTTPS_PROXY=http://192.168.31.102:7890\nJWT_SECRET=abc\n');
  await fs.writeFile(join(prxDir, 'data', 'rustdesk-console.db'), 'db');
  const hPrx = await createHarness(t, { dockerPsWorkingDir: prxDir, dockerComposeIds: ['c1'], dockerComposeRunIds: ['c1'], dockerOciVersion: '1.14.0', latestReleaseTag: '1.15.0', requireProxyForRelease: true });
  const rPrx = hPrx.runHelper(`OS_NAME=linux; DOCKER_STATE=ready; DIR_SET=1; INSTALL_DIR='${toPosixPath(prxDir)}'; detect_existing_install; detect_version_status 1; printf '%s->%s:%s' "$EXIST_VER" "$LATEST_VER" "$EXIST_UPDATE"`);
  assert.equal(rPrx.stdout, '1.14.0->1.15.0:1');

  // 11. Custom --port (pure port & localhost bind) rewrites docker-compose.yml port, probes custom port, and redacts CONSOLE_GITHUB_TOKEN
  const portDir = join(h.root, 'custom-port-app');
  const portRes = h.run(
    ['--mode', 'docker', '--yes', '--dir', toPosixPath(portDir), '--port', '127.0.0.1:18080', '--profiles', 'updater'],
    { CONSOLE_GITHUB_TOKEN: 'ghp_cliSecret999' },
  );
  assert.equal(portRes.status, 0, portRes.stderr);
  assert.match(readFileSync(join(portDir, 'docker-compose.yml'), 'utf8'), /^\s*- '127\.0\.0\.1:18080:80'$/m);
  assert.match(readFileSync(join(portDir, '.env'), 'utf8'), /^GITHUB_TOKEN=ghp_cliSecret999$/m);
  assert.equal(`${portRes.stdout}${portRes.stderr}`.includes('ghp_cliSecret999'), false);
  assert.match(portRes.stdout, /http:\/\/127\.0\.0\.1:18080\/setup/);
  assert.match(portRes.stdout, /localhost-only/);
  assert.match(readFileSync(join(h.logDir, 'curl.log'), 'utf8'), /http:\/\/127\.0\.0\.1:18080\/api\/system-update\/health/);

  // 12. Proxy Tab suggestion priority: ambient env -> existing .env -> local listening proxy port -> template fallback
  const rPsEnv = h.runHelper(`HTTPS_PROXY='http://10.0.0.9:7890'; detect_proxy_suggest; printf '%s:%s' "$PROXY_SUGGEST_KIND" "$PROXY_SUGGEST"`);
  assert.equal(rPsEnv.stdout, 'env:http://10.0.0.9:7890');
  const rPsEx = h.runHelper(`HTTPS_PROXY=''; HTTP_PROXY=''; EXIST_DIR='${toPosixPath(prxDir)}'; detect_proxy_suggest; printf '%s:%s' "$PROXY_SUGGEST_KIND" "$PROXY_SUGGEST"`);
  assert.equal(rPsEx.stdout, 'env:http://192.168.31.102:7890');
  const hPortPrx = await createHarness(t, { hostIp: '192.168.31.102', ssOutput: 'LISTEN 0 128 0.0.0.0:7890 0.0.0.0:*' });
  const rPsPort = hPortPrx.runHelper(`HTTPS_PROXY=''; HTTP_PROXY=''; HOST_IP='192.168.31.102'; detect_proxy_suggest; printf '%s:%s' "$PROXY_SUGGEST_KIND" "$PROXY_SUGGEST"`);
  assert.equal(rPsPort.stdout, 'port:http://192.168.31.102:7890');
  const rPsTpl = h.runHelper(`HTTPS_PROXY=''; HTTP_PROXY=''; HOST_IP='192.168.31.102'; detect_proxy_suggest; printf '%s:%s' "$PROXY_SUGGEST_KIND" "$PROXY_SUGGEST"`);
  assert.equal(rPsTpl.stdout, 'tpl:http://192.168.31.102:7890');

  // 13. Gate 2 security/portability regression coverage: @-in-password redaction, huge port overflow, read_env_safe_key roundtrip,
  //     IPv6/custom-IP bind health probe, stopped MySQL classification, compose.yml collision, unrelated --dir, multi-file & image-fallback discovery, relative --dir
  assert.equal(h.runHelper(`redact_url_userinfo 'http://alice:p@ss@192.168.1.2:7890'`).stdout.trim(), 'http://***@192.168.1.2:7890');
  const hugePort = h.run(['--port', '9999999999999999999999', '--dry-run']);
  assert.notEqual(hugePort.status, 0);
  assert.match(hugePort.stderr, /valid TCP port/);
  assert.doesNotMatch(hugePort.stderr, /Illegal number/);

  const escEnv = join(h.root, 'esc.env');
  const rEsc = h.runHelper(`write_env_kv '${toPosixPath(escEnv)}' HTTPS_PROXY "http://a:b'c\\\\d\\$e@10.0.0.1:7890"; printf 'FOO=bar # comment\\n' >> '${toPosixPath(escEnv)}'; printf '%s|%s' "$(read_env_safe_key '${toPosixPath(escEnv)}' HTTPS_PROXY)" "$(read_env_safe_key '${toPosixPath(escEnv)}' FOO)"`);
  assert.equal(rEsc.stdout, "http://a:b'c\\d$e@10.0.0.1:7890|bar");

  // IPv6 [::1] & explicit IPv4 bind probe the actual bind host and print the matching Setup URL
  const v6Dir = join(h.root, 'v6-port-app');
  const v6Res = h.run(['--mode', 'docker', '--yes', '--dir', toPosixPath(v6Dir), '--port', '[::1]:18081']);
  assert.equal(v6Res.status, 0, v6Res.stderr);
  assert.match(v6Res.stdout, /http:\/\/\[::1\]:18081\/setup/);
  assert.match(readFileSync(join(h.logDir, 'curl.log'), 'utf8'), /http:\/\/\[::1\]:18081\/api\/system-update\/health/);

  const ip4Dir = join(h.root, 'ip4-port-app');
  const ip4Res = h.run(['--mode', 'docker', '--yes', '--dir', toPosixPath(ip4Dir), '--port', '10.0.0.5:18082']);
  assert.equal(ip4Res.status, 0, ip4Res.stderr);
  assert.match(ip4Res.stdout, /http:\/\/10\.0\.0\.5:18082\/setup/);
  assert.match(readFileSync(join(h.logDir, 'curl.log'), 'utf8'), /http:\/\/10\.0\.0\.5:18082\/api\/system-update\/health/);

  // Stopped MySQL/MariaDB (including quoted + inline comment) and unrecognized DB_TYPE must stay 'docker' (never 'docker_incomplete')
  const mysqlDir = join(h.root, 'mysql-stopped');
  await fs.mkdir(join(mysqlDir, 'data'), { recursive: true });
  await fs.writeFile(join(mysqlDir, 'docker-compose.yml'), 'services:\n  rustdesk-console:\n');
  await fs.writeFile(join(mysqlDir, '.env'), 'DB_TYPE="mysql" # production db\nJWT_SECRET=abc\n');
  assert.equal(h.runHelper(`read_env_safe_key '${toPosixPath(join(mysqlDir, '.env'))}' DB_TYPE`).stdout, 'mysql');
  assert.equal(h.runHelper(`DOCKER_STATE=ready; DIR_SET=1; INSTALL_DIR='${toPosixPath(mysqlDir)}'; detect_existing_install; printf '%s' "$EXIST_KIND"`).stdout, 'docker');
  await fs.writeFile(join(mysqlDir, '.env'), "DB_TYPE='postgres' # custom\nJWT_SECRET=abc\n");
  assert.equal(h.runHelper(`read_env_safe_key '${toPosixPath(join(mysqlDir, '.env'))}' DB_TYPE`).stdout, 'postgres');
  assert.equal(h.runHelper(`DOCKER_STATE=ready; DIR_SET=1; INSTALL_DIR='${toPosixPath(mysqlDir)}'; detect_existing_install; printf '%s' "$EXIST_KIND"`).stdout, 'docker');

  const otherDir = join(h.root, 'other-app');
  await fs.mkdir(otherDir, { recursive: true });
  await fs.writeFile(join(otherDir, 'compose.yml'), 'services:\n  nginx:\n');
  await fs.writeFile(join(otherDir, '.env'), 'APP_NAME=other\nJWT_SECRET=unrelated_app_secret\n');
  assert.equal(h.runHelper(`DOCKER_STATE=ready; DIR_SET=1; INSTALL_DIR='${toPosixPath(otherDir)}'; detect_existing_install; printf '%s' "$EXIST_KIND"`).stdout, '');
  const otherEnvOnly = join(h.root, 'other-env-only');
  await fs.mkdir(otherEnvOnly, { recursive: true });
  await fs.writeFile(join(otherEnvOnly, '.env'), 'JWT_SECRET=other_jwt_only\n');
  assert.equal(h.runHelper(`DOCKER_STATE=ready; DIR_SET=1; INSTALL_DIR='${toPosixPath(otherEnvOnly)}'; detect_existing_install; printf '%s' "$EXIST_KIND"`).stdout, '');
  const colRes = h.run(['--mode', 'docker', '--yes', '--no-start', '--dir', toPosixPath(otherDir)]);
  assert.notEqual(colRes.status, 0);
  assert.match(colRes.stderr, /already exists/);

  // Image fallback discovery skips empty working_dir, preserves empty middle field & multi-file -f order, and canonicalizes relative --dir
  const mfDir = join(h.root, 'multi-file');
  await fs.mkdir(mfDir, { recursive: true });
  await fs.writeFile(join(mfDir, 'docker-compose.yml'), 'services:\n  rustdesk-console:\n');
  await fs.writeFile(join(mfDir, 'docker-compose.override.yml'), 'services:\n  rustdesk-console:\n');
  const mfPosix = toPosixPath(mfDir);
  const hImg = await createHarness(t, {
    dockerPsLabelRows: '',
    dockerPsImageRows: `databk/rustdesk-console:latest|||noncompose\\nghr.io/databk/rustdesk-console:1.15.0|${mfPosix}|${mfPosix}/docker-compose.yml,${mfPosix}/docker-compose.override.yml|myproj`,
  });
  const rImg = hImg.runHelper(`DOCKER_STATE=ready; detect_docker_container_stack; exist_compose ps; printf '%s|%s|%s' "$EXIST_DIR" "$EXIST_PROJECT" "$EXIST_FILES"`);
  assert.equal(rImg.status, 0, rImg.stderr);
  assert.match(rImg.stdout, /\|myproj\|.*docker-compose\.yml,.*docker-compose\.override\.yml$/);
  assert.match(readFileSync(join(hImg.logDir, 'docker.log'), 'utf8'), new RegExp(`compose -p myproj -f ${mfPosix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/docker-compose\\.yml -f ${mfPosix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/docker-compose\\.override\\.yml ps`));

  const rRel = h.runHelper(`cd '${toPosixPath(h.root)}' && DOCKER_STATE=ready && classify_docker_dir './multi-file' && printf '%s' "$EXIST_DIR"`);
  assert.equal(rRel.stdout.startsWith('/'), true, `Relative dir must canonicalize: ${rRel.stdout}`);

  // Directory-based discovery (--dir and $PWD) retains container -p project and multi-file -f order, and exist_compose isolates ambient env
  const hDirMeta = await createHarness(t, {
    logAllComposeEnv: true,
    dockerPsLabelRows: `${mfPosix}|${mfPosix}/docker-compose.yml,${mfPosix}/docker-compose.override.yml|production`,
  });
  const rDirMeta = hDirMeta.runHelper(
    `DOCKER_STATE=ready; DIR_SET=1; INSTALL_DIR='${mfPosix}'; detect_existing_install; exist_compose pull; printf '%s|%s' "$EXIST_PROJECT" "$EXIST_FILES"`,
    { HTTPS_PROXY: 'http://stale:7890', NO_PROXY: 'stale', GITHUB_TOKEN: 'ghp_stale', DB_PASSWORD: 'stale_password', COMPOSE_PROJECT_NAME: 'wrong_proj', JWT_SECRET: 'stale_jwt', COMPOSE_PROFILES: 'updater', CONSOLE_IMAGE_REGISTRY: 'evil.invalid' },
  );
  assert.equal(rDirMeta.status, 0, rDirMeta.stderr);
  assert.equal(rDirMeta.stdout, `production|${mfPosix}/docker-compose.yml,${mfPosix}/docker-compose.override.yml`);
  assert.match(readFileSync(join(hDirMeta.logDir, 'docker.log'), 'utf8'), new RegExp(`compose -p production -f ${mfPosix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/docker-compose\\.yml -f ${mfPosix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/docker-compose\\.override\\.yml pull`));
  assert.equal(readFileSync(join(hDirMeta.logDir, 'docker-env.log'), 'utf8').trim(), 'HTTPS_PROXY= NO_PROXY= GITHUB_TOKEN= DB_PASSWORD= COMPOSE_PROJECT_NAME= JWT_SECRET= COMPOSE_PROFILES= CONSOLE_IMAGE_REGISTRY=');

  // Fresh startup also isolates all Compose interpolation variables
  const hFreshIso = await createHarness(t, { logAllComposeEnv: true });
  const rFreshIso = hFreshIso.run(['--mode', 'docker', '--yes', '--dir', toPosixPath(join(hFreshIso.root, 'iso-fresh'))], {
    JWT_SECRET: 'stale_jwt',
    COMPOSE_PROFILES: 'updater',
    CONSOLE_IMAGE_REGISTRY: 'evil.invalid',
    HTTPS_PROXY: 'http://stale:7890',
    GITHUB_TOKEN: 'ghp_stale',
  });
  assert.equal(rFreshIso.status, 0, rFreshIso.stderr);
  assert.match(readFileSync(join(hFreshIso.logDir, 'docker-env.log'), 'utf8'), /^HTTPS_PROXY= NO_PROXY= GITHUB_TOKEN= DB_PASSWORD= COMPOSE_PROJECT_NAME= JWT_SECRET= COMPOSE_PROFILES= CONSOLE_IMAGE_REGISTRY=$/m);

  // Compose project-name collision guard rejects reusing another directory's default project name
  const srvSameBase = join(h.root, 'srv', 'rustdesk-console');
  const optSameBase = join(h.root, 'opt', 'rustdesk-console');
  await fs.mkdir(srvSameBase, { recursive: true });
  await fs.mkdir(join(h.root, 'opt'), { recursive: true });
  const hProjCol = await createHarness(t, { dockerPsProjectRows: `cid123|${toPosixPath(srvSameBase)}` });
  const rProjCol = hProjCol.run(['--mode', 'docker', '--yes', '--dir', toPosixPath(optSameBase)]);
  assert.notEqual(rProjCol.status, 0);
  assert.match(rProjCol.stderr, /Compose project 'rustdesk-console' is already associated/);
  assert.equal(existsSync(join(optSameBase, '.env')), false);
  assert.equal(h.runHelper(`compose_project_name_for_dir '/srv/RustDesk-Console'`).stdout.trim(), 'rustdesk-console');

  // Pre-start exposure warning appears on default wildcard bind (pointing to --port 127.0.0.1:21114) and stays quiet on loopback bind
  const defBindDir = join(h.root, 'def-bind-warn');
  const rDefWarn = h.run(['--mode', 'docker', '--yes', '--dir', toPosixPath(defBindDir)]);
  assert.equal(rDefWarn.status, 0, rDefWarn.stderr);
  assert.match(rDefWarn.stderr, /--port 127\.0\.0\.1:21114/);
  assert.doesNotMatch(v6Res.stderr, /--port 127\.0\.0\.1:/);
});

test('interactive existing-install management TUI handles incomplete cleanup/reinstall, update/status/restart, and two-stage safe uninstall', { skip: isWindows || !POSIX_SH || !PYTHON }, async (t) => {
  // Part A: docker_incomplete -> language toggle -> Clean & Reconfigure -> fresh install
  const h1 = await createHarness(t, { os: 'Linux', arch: 'x86_64', libc: 'glibc' });
  const incDir = join(h1.root, 'inc-pty');
  await fs.mkdir(join(incDir, 'data'), { recursive: true });
  await fs.writeFile(join(incDir, 'docker-compose.yml'), 'services:\n  rustdesk-console:\n');
  await fs.writeFile(join(incDir, '.env'), 'JWT_SECRET=old_broken\n');
  await fs.writeFile(join(incDir, '.env.example'), '# ex\n');

  const rInc = runPtyScript(
    h1.env,
    ['--dir', incDir, '--no-start'],
    `
wait_for('Select Language')
send(b'\\x1b[B'); wait_for('选择语言'); send(b'\\r')
wait_for('未完成安装')
send(b'l'); wait_for('Unstarted Setup')
send(b'l'); wait_for('未完成安装')
send(b'b'); wait_for('选择语言'); send(b'\\r'); wait_for('未完成安装')
send(b'2'); send(b'\\r')  # Clean & Reconfigure -> Workbench
wait_for('部署配置')
send(b'i')
finish(10.0)
`,
  );
  assert.equal(rInc.status, 0, `stdout:\n${rInc.stdout}\nstderr:\n${rInc.stderr}`);
  const freshEnv = readFileSync(join(incDir, '.env'), 'utf8');
  assert.match(freshEnv, /^JWT_SECRET=[0-9a-f]{64}$/m);
  assert.equal(freshEnv.includes('old_broken'), false);

  // Part B: complete docker install with older version -> shows update badge -> r refresh -> Update (preserves custom .env!) -> Status summary card -> Restart -> Uninstall keep-data -> Full wipe cancel -> Full wipe DELETE
  const h2 = await createHarness(t, { os: 'Linux', arch: 'x86_64', libc: 'glibc', dockerComposeIds: ['c1', 'c2'], dockerComposeRunIds: ['c1', 'c2'], dockerOciVersion: '1.14.0', latestReleaseTag: '1.15.0', dockerWebPort: '21114' });
  const appDir = join(h2.root, 'live-pty');
  await fs.mkdir(join(appDir, 'data'), { recursive: true });
  await fs.writeFile(join(appDir, 'docker-compose.yml'), 'services:\n  rustdesk-console:\n');
  const customEnv = '# HAND_EDITED_MARKER=keep_me\nCONSOLE_IMAGE_REGISTRY=ghcr.io\nCOMPOSE_PROFILES=server,updater\nJWT_SECRET=' + 'a'.repeat(64) + '\n';
  await fs.writeFile(join(appDir, '.env'), customEnv);
  await fs.writeFile(join(appDir, 'data', 'rustdesk-console.db'), 'sqlite-data');

  const rMan = runPtyScript(
    h2.env,
    ['--lang', 'zh', '--dir', appDir],
    `
target = extra_args[0]
scr0 = wait_for('已有安装管理')
assert 'v1.14.0' in scr0 and 'v1.15.0' in scr0, f'Missing version badge in initial manage screen: {scr0[-500:]}'
# 0. Press r to refresh live status
send(b'r'); wait_for('✦新版')
# 1. Update & Restart
send(b'\\r'); wait_for('实例更新并启动完成'); send(b'\\r'); wait_for('已有安装管理')
# 2. Status & Logs (includes summary card + logs)
send(b'2'); send(b'\\r')
scr2 = wait_for('rustdesk-console | ready')
assert '已部署实例概览' in scr2 and 'ghcr.io' in scr2, f'Missing summary card in status view: {scr2[-500:]}'
send(b'\\r'); wait_for('已有安装管理')
# 3. Restart
send(b'3'); send(b'\\r'); wait_for('按 Enter 返回管理菜单'); send(b'\\r'); wait_for('已有安装管理')
# 4. Uninstall submenu -> keep data (option 1)
send(b'5'); send(b'\\r'); wait_for('安全卸载')
send(b'1'); send(b'\\r'); wait_for('按 Enter 返回管理菜单')
assert os.path.exists(os.path.join(target, '.env')), '.env must survive keep-data uninstall!'
assert os.path.exists(os.path.join(target, 'data', 'rustdesk-console.db')), 'data must survive keep-data uninstall!'
assert 'HAND_EDITED_MARKER=keep_me' in open(os.path.join(target, '.env')).read(), '.env must never be overwritten!'
send(b'\\r'); wait_for('已有安装管理')
# 5. Uninstall submenu -> Full wipe -> wrong confirmation cancels safely
send(b'5'); send(b'\\r'); wait_for('安全卸载')
send(b'2'); send(b'\\r'); wait_for('请输入 DELETE 确认删除')
send(b'NOPE\\r'); wait_for('已取消删除')
assert os.path.exists(target), 'Wrong confirmation must NOT delete dir!'
send(b'\\r'); wait_for('已有安装管理')
# 5b. Unrelated file present -> Full wipe refuses whole-directory delete
open(os.path.join(target, 'unrelated.txt'), 'w').write('keep')
send(b'r'); wait_for('已有安装管理')
send(b'5'); send(b'\\r'); wait_for('安全卸载')
send(b'2'); send(b'\\r'); wait_for('拒绝整目录删除')
assert os.path.exists(os.path.join(target, 'unrelated.txt')), 'Unrelated file must NOT be deleted!'
send(b'\\r'); wait_for('已有安装管理')
os.remove(os.path.join(target, 'unrelated.txt'))
send(b'r'); wait_for('已有安装管理')
# 6. Uninstall submenu -> Full wipe -> DELETE removes dir cleanly
send(b'5'); send(b'\\r'); wait_for('安全卸载')
send(b'2'); send(b'\\r'); wait_for('请输入 DELETE 确认删除')
send(b'DELETE\\r'); wait_for('已彻底卸载并删除')
finish(5.0)
`,
    [appDir],
  );
  assert.equal(rMan.status, 0, `stdout:\n${rMan.stdout}\nstderr:\n${rMan.stderr}`);
  assert.equal(existsSync(appDir), false, 'DELETE confirmation must remove target dir');
  const dlog = readFileSync(join(h2.logDir, 'docker.log'), 'utf8');
  assert.match(dlog, /compose .*pull/);
  assert.match(dlog, /compose .*up -d/);
  assert.match(dlog, /compose .*logs --tail=25/);
  assert.match(dlog, /compose .*restart/);
  assert.match(dlog, /compose .*down$/m);
  assert.match(dlog, /compose .*down -v --remove-orphans/);

  // Part C: Stopped custom-port instance refreshes published port after start, and failed teardown preserves files on Full Wipe
  const h3 = await createHarness(t, { os: 'Linux', arch: 'x86_64', libc: 'glibc', dockerComposeIds: [], dockerComposeRunIds: [], dockerWebPort: '8088', composeDownCode: 1 });
  const stoppedDir = join(h3.root, 'stopped-custom-port');
  await fs.mkdir(join(stoppedDir, 'data'), { recursive: true });
  await fs.writeFile(join(stoppedDir, 'docker-compose.yml'), 'services:\n  rustdesk-console:\n');
  await fs.writeFile(join(stoppedDir, '.env'), 'DB_TYPE=mysql\nJWT_SECRET=' + 'b'.repeat(64) + '\n');
  const rPartC = runPtyScript(
    h3.env,
    ['--lang', 'zh', '--dir', stoppedDir],
    `
target = extra_args[0]
wait_for('已有安装管理')
# 1. Start stopped custom-port instance -> must probe refreshed port 8088 (not stale 21114)
send(b'\\r'); wait_for('实例更新并启动完成'); send(b'\\r'); wait_for('已有安装管理')
# 2. Create unrelated file ONLY while DELETE prompt is open -> re-scan cancels before down -v
send(b'5'); send(b'\\r'); wait_for('安全卸载')
send(b'2'); send(b'\\r'); wait_for('请输入 DELETE 确认删除')
open(os.path.join(target, 'late.txt'), 'w').write('keep')
send(b'DELETE\\r'); wait_for('已取消删除')
assert os.path.exists(os.path.join(target, 'late.txt'))
os.remove(os.path.join(target, 'late.txt'))
send(b'\\r'); wait_for('已有安装管理')
# 3. Failed docker compose down -v must preserve directory and NOT print uninstalled
send(b'5'); send(b'\\r'); wait_for('安全卸载')
send(b'2'); send(b'\\r'); wait_for('请输入 DELETE 确认删除')
send(b'DELETE\\r'); wait_for('卸载失败')
assert os.path.exists(os.path.join(target, '.env')), 'Failed teardown must preserve .env!'
send(b'q\\r')
finish(5.0)
`,
    [stoppedDir],
  );
  assert.equal(rPartC.status, 0, `stdout:\n${rPartC.stdout}\nstderr:\n${rPartC.stderr}`);
  assert.match(readFileSync(join(h3.logDir, 'curl.log'), 'utf8'), /http:\/\/127\.0\.0\.1:8088\/api\/system-update\/health/);
  assert.equal(existsSync(join(stoppedDir, '.env')), true);

  // Part D: Full wipe refuses when Compose file is missing (even if Docker unavailable), and reports rm failure under OR-list (set -e disabled)
  const h4 = await createHarness(t, { os: 'Linux', arch: 'x86_64', libc: 'glibc', dockerInfoCode: 1 });
  const noComposeDir = join(h4.root, 'env-only-wipe');
  await fs.mkdir(join(noComposeDir, 'data'), { recursive: true });
  await fs.writeFile(join(noComposeDir, '.env'), '# Generated by RustDesk Console installer\nJWT_SECRET=' + 'c'.repeat(64) + '\n');
  await fs.writeFile(join(noComposeDir, 'data', 'db.sqlite'), 'data');
  const rNoComp = runPtyScript(
    h4.env,
    ['--lang', 'en', '--dir', noComposeDir],
    `
wait_for('Manage Install')
send(b'5'); send(b'\\r'); wait_for('Uninstall')
send(b'2'); send(b'\\r'); wait_for('Type DELETE')
send(b'DELETE\\r'); wait_for('Compose file is missing')
send(b'q\\r')
finish(5.0)
`,
  );
  assert.equal(rNoComp.status, 0, `stdout:\n${rNoComp.stdout}\nstderr:\n${rNoComp.stderr}`);
  assert.equal(existsSync(join(noComposeDir, '.env')), true, 'Missing Compose file must NOT wipe directory!');

  const h5 = await createHarness(t, { os: 'Linux', arch: 'x86_64', libc: 'glibc', dockerComposeIds: ['c1'], dockerComposeRunIds: [] });
  const rmFailDir = join(h5.root, 'rm-fail-wipe');
  await writeExecutable(join(h5.binDir, 'rm'), `#!/bin/sh\ncase "$*" in *"${toPosixPath(rmFailDir)}"*) exit 1 ;; esac\nexec /bin/rm "$@"\n`);
  await fs.mkdir(join(rmFailDir, 'data'), { recursive: true });
  await fs.writeFile(join(rmFailDir, 'docker-compose.yml'), 'services:\n  rustdesk-console:\n');
  await fs.writeFile(join(rmFailDir, '.env'), 'JWT_SECRET=' + 'd'.repeat(64) + '\n');
  const rRmFail = runPtyScript(
    h5.env,
    ['--lang', 'en', '--dir', rmFailDir],
    `
wait_for('Manage Install')
send(b'5'); send(b'\\r'); wait_for('Uninstall')
send(b'2'); send(b'\\r'); wait_for('Type DELETE')
send(b'DELETE\\r')
scr = wait_for('Failed to remove directory')
assert 'Uninstalled and removed' not in scr, 'Must not claim uninstall succeeded when rm fails!'
send(b'q\\r')
finish(5.0)
`,
  );
  assert.equal(rRmFail.status, 0, `stdout:\n${rRmFail.stdout}\nstderr:\n${rRmFail.stderr}`);
  assert.equal(existsSync(rmFailDir), true);
});
