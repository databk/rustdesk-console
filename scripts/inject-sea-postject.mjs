import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

const SEA_RESOURCE_NAME = 'NODE_SEA_BLOB';
const SEA_SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const MACHO_SEA_SEGMENT_NAME = 'NODE_SEA';

function resolvePostjectCli() {
  const pkgPath = require.resolve('postject/package.json');
  const pkg = require(pkgPath);
  const binEntry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.postject;
  if (typeof binEntry !== 'string' || !binEntry.trim()) {
    throw new Error('Could not resolve postject CLI entry point');
  }
  return path.resolve(path.dirname(pkgPath), binEntry);
}

/**
 * Build postject CLI arguments for injecting a Node.js SEA blob on non-Linux
 * targets. macOS requires `--macho-segment-name NODE_SEA`; omitting it stores
 * the blob in `__POSTJECT` while flipping the fuse, causing Node.js to
 * dereference null and crash with SIGSEGV at startup.
 */
export function buildPostjectArgs(
  executable,
  blobPath,
  platform = process.platform,
) {
  if (typeof executable !== 'string' || !executable.trim()) {
    throw new Error('Executable path is required');
  }
  if (typeof blobPath !== 'string' || !blobPath.trim()) {
    throw new Error('SEA blob path is required');
  }
  if (platform === 'linux') {
    throw new Error(
      'Linux SEA builds must use injectSeaElf instead of postject',
    );
  }
  if (platform !== 'darwin' && platform !== 'win32') {
    throw new Error(`Unsupported postject target platform: ${platform}`);
  }
  const args = [
    executable,
    SEA_RESOURCE_NAME,
    blobPath,
    '--sentinel-fuse',
    SEA_SENTINEL_FUSE,
  ];
  if (platform === 'darwin') {
    args.push('--macho-segment-name', MACHO_SEA_SEGMENT_NAME);
  }
  return args;
}

export function injectSeaPostject(
  executable,
  blobPath,
  { cwd, platform = process.platform, run = execFileSync } = {},
) {
  const args = buildPostjectArgs(executable, blobPath, platform);
  const postjectCli = resolvePostjectCli();
  if (run === execFileSync) {
    console.log(`> postject ${args.join(' ')}`);
  }
  run(process.execPath, [postjectCli, ...args], {
    stdio: 'inherit',
    cwd,
  });
}
