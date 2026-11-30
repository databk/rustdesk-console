import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const SCRUBBED_ENV_KEY =
  /^(?:NODE_OPTIONS|NODE_PATH|DB_TYPE|DATA_DIR|NODE_ENV|SYSTEM_UPDATE_.*)$/i;

function isInsideDirectory(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  );
}

export function verifySeaRuntime(executable, run, tmpRoot = os.tmpdir()) {
  const realRepoRoot = fs.realpathSync(REPO_ROOT);
  const resolvedTmpRoot = path.resolve(tmpRoot);
  fs.mkdirSync(resolvedTmpRoot, { recursive: true });
  const realTmpRoot = fs.realpathSync(resolvedTmpRoot);
  if (isInsideDirectory(realRepoRoot, realTmpRoot)) {
    throw new Error(
      `Temporary staging root (${realTmpRoot}) must be outside the repository (${realRepoRoot})`,
    );
  }

  const temporary = fs.mkdtempSync(
    path.join(realTmpRoot, 'console-sea-check-'),
  );
  try {
    const dataDir = path.join(temporary, 'data');
    fs.mkdirSync(dataDir, { recursive: true });

    const sourceBinary = path.resolve(executable);
    const binary = run
      ? sourceBinary
      : (() => {
          // Stage the bundle outside the repository tree so module resolution
          // cannot accidentally fall back to <repo>/node_modules.
          const stagedDir = path.join(temporary, 'bundle');
          fs.cpSync(path.dirname(sourceBinary), stagedDir, {
            recursive: true,
            verbatimSymlinks: true,
          });
          return path.join(stagedDir, path.basename(sourceBinary));
        })();

    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!SCRUBBED_ENV_KEY.test(key) && value !== undefined) {
        env[key] = value;
      }
    }
    Object.assign(env, {
      DB_TYPE: 'sqlite',
      DATA_DIR: dataDir,
      NODE_ENV: 'production',
    });

    const runner = run ?? execFileSync;
    // Exercise native addons (sqlite3, sharp) and TypeORM CLI inside the
    // injected SEA executable itself, not the host Node binary that built it.
    for (const command of ['self-test', 'show-migrations']) {
      runner(binary, [command], {
        cwd: dataDir,
        env,
        stdio: 'inherit',
        timeout: 120000,
      });
    }
  } finally {
    fs.rmSync(temporary, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  }
}
