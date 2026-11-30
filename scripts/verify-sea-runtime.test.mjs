import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifySeaRuntime } from './verify-sea-runtime.mjs';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

test('runs self-test and show-migrations with case-insensitive env scrubbing', () => {
  const calls = [];
  const saved = new Map();
  const dirtyKeys = [
    'NODE_OPTIONS',
    'node_options',
    'NODE_PATH',
    'node_path',
    'DB_TYPE',
    'db_type',
    'SYSTEM_UPDATE_MAINTENANCE_FILE',
    'system_update_socket',
  ];
  for (const key of dirtyKeys) {
    saved.set(key, process.env[key]);
    process.env[key] = 'dirty-value';
  }
  try {
    verifySeaRuntime('dist-sea/rustdesk-console', (binary, args, options) => {
      assert(fs.existsSync(options.cwd));
      calls.push({ binary, args, options });
    });
  } finally {
    for (const [key, value] of saved.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((c) => c.args),
    [['self-test'], ['show-migrations']],
  );
  for (const call of calls) {
    assert.equal(call.binary, path.resolve('dist-sea/rustdesk-console'));
    assert.equal(call.options.env.DB_TYPE, 'sqlite');
    assert.equal(call.options.env.DATA_DIR, call.options.cwd);
    assert.equal(call.options.env.NODE_ENV, 'production');
    for (const key of Object.keys(call.options.env)) {
      assert.equal(
        /^(?:node_options|node_path|system_update_.*)$/i.test(key),
        false,
        `unexpected env key: ${key}`,
      );
    }
    assert.deepEqual(
      Object.keys(call.options.env).filter((k) => /^db_type$/i.test(k)),
      ['DB_TYPE'],
    );
  }
  assert.equal(fs.existsSync(path.dirname(calls[0].options.cwd)), false);
});

test('rejects a temporary staging root inside the repository checkout', () => {
  const inRepoTmp = path.join(repoRoot, '.tmp', 'in-repo-sea-tmp-test');
  try {
    assert.throws(
      () => verifySeaRuntime('dist-sea/rustdesk-console', () => {}, inRepoTmp),
      /must be outside the repository/,
    );
  } finally {
    fs.rmSync(inRepoTmp, { recursive: true, force: true });
  }
});

test('stages bundle outside source directory when using default runner and cleans up on failure', () => {
  const repoTmp = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-fake-bundle-'),
  );
  try {
    const fakeExe = path.join(
      repoTmp,
      process.platform === 'win32' ? 'nonexistent.exe' : 'nonexistent',
    );
    fs.writeFileSync(fakeExe, 'not-an-executable');
    assert.throws(() => verifySeaRuntime(fakeExe));
  } finally {
    fs.rmSync(repoTmp, { recursive: true, force: true });
  }
});
