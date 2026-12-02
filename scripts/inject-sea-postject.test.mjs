import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  buildPostjectArgs,
  injectSeaPostject,
} from './inject-sea-postject.mjs';

test('macOS postject args include --macho-segment-name NODE_SEA', () => {
  assert.deepEqual(
    buildPostjectArgs('rustdesk-console', 'sea-prep.blob', 'darwin'),
    [
      'rustdesk-console',
      'NODE_SEA_BLOB',
      'sea-prep.blob',
      '--sentinel-fuse',
      'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
      '--macho-segment-name',
      'NODE_SEA',
    ],
  );
});

test('Windows postject args omit --macho-segment-name', () => {
  const args = buildPostjectArgs(
    'rustdesk-console.exe',
    'sea-prep.blob',
    'win32',
  );
  assert.deepEqual(args, [
    'rustdesk-console.exe',
    'NODE_SEA_BLOB',
    'sea-prep.blob',
    '--sentinel-fuse',
    'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ]);
  assert.equal(args.includes('--macho-segment-name'), false);
});

test('rejects Linux, unsupported platforms, and missing or blank paths', () => {
  assert.throws(
    () => buildPostjectArgs('rustdesk-console', 'sea-prep.blob', 'linux'),
    /injectSeaElf/,
  );
  assert.throws(
    () => buildPostjectArgs('rustdesk-console', 'sea-prep.blob', 'freebsd'),
    /Unsupported postject target platform/,
  );
  for (const invalid of ['', '   ', null, undefined]) {
    assert.throws(
      () => buildPostjectArgs(invalid, 'sea-prep.blob', 'darwin'),
      /Executable path is required/,
    );
    assert.throws(
      () => buildPostjectArgs('rustdesk-console', invalid, 'darwin'),
      /SEA blob path is required/,
    );
  }
});

test('injectSeaPostject invokes the resolved local postject CLI with platform args', () => {
  for (const [platform, exeName, expectedTail] of [
    [
      'darwin',
      'rustdesk-console',
      [
        'rustdesk-console',
        'NODE_SEA_BLOB',
        'sea-prep.blob',
        '--sentinel-fuse',
        'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
        '--macho-segment-name',
        'NODE_SEA',
      ],
    ],
    [
      'win32',
      'rustdesk-console.exe',
      [
        'rustdesk-console.exe',
        'NODE_SEA_BLOB',
        'sea-prep.blob',
        '--sentinel-fuse',
        'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
      ],
    ],
  ]) {
    const calls = [];
    injectSeaPostject(exeName, 'sea-prep.blob', {
      cwd: '/tmp/workspace',
      platform,
      run: (command, args, options) => {
        calls.push({ command, args, options });
      },
    });

    assert.equal(calls.length, 1);
    const [{ command, args, options }] = calls;
    assert.equal(command, process.execPath);
    assert.equal(fs.existsSync(args[0]), true);
    assert.match(args[0], /postject[\\/]dist[\\/]cli\.js$/);
    assert.deepEqual(args.slice(1), expectedTail);
    assert.deepEqual(options, {
      stdio: 'inherit',
      cwd: '/tmp/workspace',
    });
  }
});

test('injectSeaPostject fails before invoking runner on Linux and propagates runner errors', () => {
  let called = false;
  assert.throws(
    () =>
      injectSeaPostject('rustdesk-console', 'sea-prep.blob', {
        platform: 'linux',
        run: () => {
          called = true;
        },
      }),
    /injectSeaElf/,
  );
  assert.equal(called, false);

  assert.throws(
    () =>
      injectSeaPostject('rustdesk-console', 'sea-prep.blob', {
        platform: 'darwin',
        run: () => {
          throw new Error('postject failed');
        },
      }),
    /postject failed/,
  );
});

test('real postject CLI parses generated darwin and win32 flags without option errors', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sea-postject-cli-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  for (const platform of ['darwin', 'win32']) {
    let failure;
    try {
      injectSeaPostject('rustdesk-console', 'missing.blob', {
        cwd: tmpDir,
        platform,
        run: (command, args, options) =>
          execFileSync(command, args, {
            ...options,
            stdio: 'pipe',
            encoding: 'utf8',
          }),
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(
      failure,
      `expected postject CLI to fail on missing blob for ${platform}`,
    );
    assert.equal(failure.status, 1);
    const combinedOutput = `${failure.stdout ?? ''}${failure.stderr ?? ''}`;
    assert.doesNotMatch(combinedOutput, /unknown option/i);
    assert.match(combinedOutput, /Can't read resource file/i);
  }
});
