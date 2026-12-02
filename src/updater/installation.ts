import { promises as fs } from 'node:fs';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { Installation } from './contracts';
import { assert } from './errors';
import { readJson } from './io';
import { UUID } from './store';
import { STABLE_VERSION, assertArtifact } from './manifest';

export function pathsOverlap(first: string, second: string): boolean {
  const left = resolve(first);
  const right = resolve(second);
  const check = (root: string, candidate: string) => {
    const rel = relative(root, candidate);
    return (
      rel === '' ||
      (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
    );
  };
  return check(left, right) || check(right, left);
}

export async function assertProtectedStateDir(stateDir: string): Promise<void> {
  if (
    process.platform === 'linux' &&
    typeof process.getuid === 'function' &&
    process.getuid() === 0
  ) {
    const stat = await fs.lstat(stateDir);
    assert(
      stat.isDirectory() &&
        !stat.isSymbolicLink() &&
        stat.uid === 0 &&
        (stat.mode & 0o077) === 0,
      'INSTALLATION_PERMISSIONS',
      'The updater state directory must be root-owned with 0700 permissions.',
    );
  }
}

export const installationPath = () =>
  process.env.SYSTEM_UPDATE_INSTALLATION ??
  '/etc/rustdesk-console/installation.json';
function validateLinuxLayout(installation: Installation): void {
  const linux = installation.linux;
  const requiredConfigs = [
    '/etc/rustdesk-console/backend.env',
    '/etc/rustdesk-console/web.env',
    '/etc/rustdesk-console/updater.env',
  ];
  if (installation.database.kind === 'mysql') {
    requiredConfigs.push(installation.database.passwordFile);
    for (const path of [
      installation.database.tls?.ca,
      installation.database.tls?.cert,
      installation.database.tls?.key,
    ])
      if (path) requiredConfigs.push(path);
  }
  assert(
    linux?.configFiles &&
      requiredConfigs.every((path) =>
        Object.prototype.hasOwnProperty.call(linux.configFiles, path),
      ) &&
      Object.entries(linux.configFiles).every(
        ([path, hash]) =>
          path.startsWith('/etc/rustdesk-console/') &&
          !path.includes('\0') &&
          posix.normalize(path) === path &&
          /^[a-f0-9]{64}$/.test(hash),
      ),
    'LINUX_CONFIGURATION_UNKNOWN',
    'Managed environment file fingerprints are required before automatic updating.',
  );
  assert(
    linux &&
      linux.releasesDir === '/opt/rustdesk-console/releases' &&
      linux.backendLink === '/opt/rustdesk-console/current-backend' &&
      linux.webLink === '/opt/rustdesk-console/current-web' &&
      linux.updaterLink === '/opt/rustdesk-console/current-updater',
    'LINUX_LAYOUT_UNSUPPORTED',
    'The installation does not use the official Linux layout.',
  );
  assert(
    linux.units.backend === 'rustdesk-console-backend.service' &&
      linux.units.web === 'rustdesk-console-web.service' &&
      linux.units.updater === 'rustdesk-console-updater.service' &&
      linux.units.job === 'rustdesk-console-update-job@.service',
    'LINUX_UNITS_UNSUPPORTED',
    'Only the installed official service units can be managed.',
  );
  for (const path of Object.values(linux.executableRelativePath))
    assert(
      path && !isAbsolute(path) && !path.split(/[\\/]/).includes('..'),
      'LINUX_LAYOUT_UNSUPPORTED',
      'The release executable path is invalid.',
    );
}

function validateDockerLayout(docker: Installation['docker']): void {
  const validName = (value: unknown): value is string =>
    typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
  assert(
    docker &&
      typeof docker.socketPath === 'string' &&
      docker.socketPath.length > 0 &&
      !docker.socketPath.includes('\0') &&
      validName(docker.backendName) &&
      validName(docker.webName) &&
      (docker.updaterName === undefined || validName(docker.updaterName)) &&
      (docker.overrideFile === undefined ||
        (typeof docker.overrideFile === 'string' &&
          isAbsolute(docker.overrideFile) &&
          !docker.overrideFile.includes('\0'))) &&
      (docker.composeServices === undefined ||
        (validName(docker.composeServices.backend) &&
          validName(docker.composeServices.web) &&
          validName(docker.composeServices.updater))),
    'DOCKER_LAYOUT_UNSUPPORTED',
    'The Docker installation record is incomplete.',
  );
}

export function validateInstallation(installation: Installation): void {
  assert(
    installation?.schemaVersion === 1 && UUID.test(installation.installationId),
    'INSTALLATION_INVALID',
    'The managed installation record is invalid.',
  );
  assert(
    ['managed-compose', 'managed-linux'].includes(installation.deployment),
    'DEPLOYMENT_UNSUPPORTED',
    'This deployment is not a managed installation.',
  );
  assert(
    installation.platform?.os === 'linux' &&
      ['x64', 'arm64'].includes(installation.platform.arch) &&
      ['glibc', 'musl'].includes(installation.platform.libc),
    'PLATFORM_UNSUPPORTED',
    'This Linux platform is unsupported.',
  );
  for (const value of [
    installation.stateDir,
    installation.ipcDir,
    installation.maintenanceFile,
    installation.dataDir,
  ])
    assert(
      typeof value === 'string' && isAbsolute(value) && !value.includes('\0'),
      'INSTALLATION_INVALID',
      'The managed installation contains an invalid path.',
    );
  const data = resolve(installation.dataDir);
  const state = resolve(installation.stateDir);
  const maintenance = resolve(installation.maintenanceFile);
  assert(
    !pathsOverlap(data, state) && !pathsOverlap(data, maintenance),
    'STATE_NOT_ISOLATED',
    'Updater state and maintenance fence must be outside the business recovery set.',
  );
  for (const component of ['backend', 'web'] as const) {
    const current = installation.current?.[component];
    assert(
      current &&
        STABLE_VERSION.test(current.version) &&
        current.manifest?.version === current.version &&
        current.manifest.sourceCommit === current.sourceCommit &&
        /^[a-f0-9]{40}$/.test(current.sourceCommit),
      'CURRENT_VERSION_UNKNOWN',
      'The installed component version cannot be proved.',
    );
    assert(
      current.manifest.updaterProtocol === 1 &&
        current.manifest.maintenanceProtocol === 1 &&
        current.manifest.bundleFormat === 1,
      'BOOTSTRAP_REQUIRED',
      'The installed release does not implement the managed update protocol.',
    );
    assertArtifact(current.artifact, component, current.manifest.tag);
  }
  assert(
    installation.database &&
      ['sqlite', 'mysql'].includes(installation.database.kind),
    'DATABASE_UNSUPPORTED',
    'The managed database configuration is invalid.',
  );
  for (const health of [
    installation.backendHealthUrl,
    installation.webHealthUrl,
  ]) {
    const url = new URL(health);
    assert(
      ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password,
      'INSTALLATION_INVALID',
      'The managed health endpoint is invalid.',
    );
  }
  if (installation.deployment === 'managed-linux') {
    validateLinuxLayout(installation);
  } else {
    validateDockerLayout(installation.docker);
  }
}
export async function loadInstallation(
  path = installationPath(),
): Promise<Installation> {
  const stat = await fs.lstat(path);
  assert(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      (stat.mode & 0o022) === 0 &&
      stat.uid === 0,
    'INSTALLATION_PERMISSIONS',
    'The installation record must be root-owned and protected from writes by application users.',
  );
  const installation = await readJson<Installation>(path);
  validateInstallation(installation);
  assert(
    process.platform === 'linux' && installation.platform.arch === process.arch,
    'PLATFORM_UNSUPPORTED',
    'The installation does not match this Linux host.',
  );
  return installation;
}
