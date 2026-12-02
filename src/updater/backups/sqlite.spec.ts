import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sqlite3 from 'sqlite3';
import type { BackupContext } from '../contracts';
import { createNativeSqliteDriver, SqliteBackupAdapter } from './sqlite';

function runSql(file: string, sql: string): Promise<void> {
  return new Promise((resolveRun, rejectRun) => {
    const db = new sqlite3.Database(file, (openErr) => {
      if (openErr) {
        rejectRun(openErr);
        return;
      }
      db.exec(sql, (execErr) => {
        db.close((closeErr) => {
          if (execErr) rejectRun(execErr);
          else if (closeErr) rejectRun(closeErr);
          else resolveRun();
        });
      });
    });
  });
}

function queryRows<T>(file: string, sql: string): Promise<T[]> {
  return new Promise((resolveQuery, rejectQuery) => {
    const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (openErr) => {
      if (openErr) {
        rejectQuery(openErr);
        return;
      }
      db.all<T>(sql, (allErr, rows) => {
        db.close((closeErr) => {
          if (allErr) rejectQuery(allErr);
          else if (closeErr) rejectQuery(closeErr);
          else resolveQuery(rows);
        });
      });
    });
  });
}

describe('native SQLite online backup, hbbs/hbbr exclusion, and incomplete backup guard', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'console-sqlite-backup-test-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('backs up uncheckpointed WAL state and restores database + business files while preserving live server and server-relay directories', async () => {
    const dataDir = join(root, 'data');
    const stateDir = join(root, 'updater-state', 'state');
    const jobId = randomUUID();
    const dbPath = join(dataDir, 'database.sqlite');
    await fs.mkdir(dataDir, { recursive: true, mode: 0o755 });
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });

    // Co-deployed hbbs/hbbr directories inside dataDir must never be backed up or deleted on rollback.
    await fs.mkdir(join(dataDir, 'server'), { recursive: true, mode: 0o700 });
    await fs.writeFile(
      join(dataDir, 'server', 'id_ed25519'),
      'hbbs-live-private-key',
      { mode: 0o600 },
    );
    await fs.mkdir(join(dataDir, 'server-relay'), {
      recursive: true,
      mode: 0o700,
    });
    await fs.writeFile(
      join(dataDir, 'server-relay', 'blacklist.txt'),
      'relay-live-list',
      { mode: 0o600 },
    );
    await fs.mkdir(join(dataDir, 'management'), {
      recursive: true,
      mode: 0o700,
    });
    await fs.writeFile(
      join(dataDir, 'management', 'hbbs-bans.json'),
      '{"bans":[]}',
      { mode: 0o644 },
    );

    // Leave committed rows solely in the WAL without checkpointing (works on Node >= 20 via sqlite3).
    const child = spawnSync(
      process.execPath,
      [
        '-e',
        `
        const sqlite3 = require('sqlite3');
        const db = new sqlite3.Database(${JSON.stringify(dbPath)}, (err) => {
          if (err) { console.error(err); process.exit(1); }
          db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE items(id INTEGER PRIMARY KEY, val TEXT); INSERT INTO items VALUES (1, 'wal-committed');", (err2) => {
            if (err2) { console.error(err2); process.exit(1); }
            process.exit(0);
          });
        });
      `,
      ],
      { encoding: 'utf8' },
    );
    expect(child.status).toBe(0);
    expect((await fs.stat(`${dbPath}-wal`)).size).toBeGreaterThan(0);

    await fs.mkdir(join(dataDir, 'avatars'), { mode: 0o750 });
    await fs.writeFile(join(dataDir, 'avatars', 'u1.png'), 'avatar-v1', {
      mode: 0o640,
    });

    const context: BackupContext = {
      jobId,
      database: { kind: 'sqlite', path: dbPath },
      dataDir,
      backupDir: join(stateDir, 'backups', jobId),
      servicesStopped: true,
    };

    const adapter = new SqliteBackupAdapter();
    expect(await adapter.preflight(context)).toEqual([]);

    const snapshot = await adapter.backup(context);
    await adapter.validate(context, snapshot);

    // Simulate failed migration + modified business file + live hbbs peer update after backup.
    await runSql(
      dbPath,
      "ALTER TABLE items ADD COLUMN extra TEXT; INSERT INTO items(id, val) VALUES (2, 'bad-migration');",
    );
    await fs.writeFile(join(dataDir, 'avatars', 'u1.png'), 'avatar-v2');
    await fs.writeFile(join(dataDir, 'extra.bin'), 'remove-me');
    await fs.writeFile(
      join(dataDir, 'server', 'live-peer.txt'),
      'connected-during-update',
    );
    await fs.writeFile(
      join(dataDir, 'management', 'hbbs-bans.json'),
      '{"bans":["live-ban-during-update"]}',
    );

    await adapter.restore(context, snapshot);

    const rows = await queryRows<{ id: number; val: string }>(
      dbPath,
      'SELECT id, val FROM items ORDER BY id',
    );
    expect(rows).toEqual([{ id: 1, val: 'wal-committed' }]);
    expect(await fs.readFile(join(dataDir, 'avatars', 'u1.png'), 'utf8')).toBe(
      'avatar-v1',
    );
    await expect(fs.stat(join(dataDir, 'extra.bin'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(
      await fs.readFile(join(dataDir, 'server', 'id_ed25519'), 'utf8'),
    ).toBe('hbbs-live-private-key');
    expect(
      await fs.readFile(join(dataDir, 'server', 'live-peer.txt'), 'utf8'),
    ).toBe('connected-during-update');
    expect(
      await fs.readFile(join(dataDir, 'server-relay', 'blacklist.txt'), 'utf8'),
    ).toBe('relay-live-list');
    expect(
      await fs.readFile(join(dataDir, 'management', 'hbbs-bans.json'), 'utf8'),
    ).toBe('{"bans":["live-ban-during-update"]}');
  });

  it('rejects a 0-byte incomplete backup file even though SQLite integrity_check returns ok on empty files', async () => {
    const dataDir = join(root, 'data');
    const stateDir = join(root, 'updater-state', 'state');
    const jobId = randomUUID();
    const dbPath = join(dataDir, 'database.sqlite');
    await fs.mkdir(dataDir, { recursive: true, mode: 0o755 });
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await runSql(
      dbPath,
      'CREATE TABLE t(id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);',
    );

    const adapter = new SqliteBackupAdapter({
      version: () => Promise.resolve('3.45.0'),
      integrityCheck: () => Promise.resolve('ok'),
      backup: async (_src, dest) => {
        await fs.writeFile(dest, '');
      },
    });

    await expect(
      adapter.backup({
        jobId,
        database: { kind: 'sqlite', path: dbPath },
        dataDir,
        backupDir: join(stateDir, 'backups', jobId),
        servicesStopped: true,
      }),
    ).rejects.toMatchObject({ code: 'SQLITE_INTEGRITY_FAILED' });

    // Valid 512-byte-page databases (< 4096 bytes) must still succeed.
    const smallDbPath = join(dataDir, 'small-512.sqlite');
    await runSql(
      smallDbPath,
      'PRAGMA page_size=512; CREATE TABLE s(x INTEGER); INSERT INTO s VALUES (1);',
    );
    expect((await fs.stat(smallDbPath)).size).toBeLessThan(4096);
    const smallJobId = randomUUID();
    const smallAdapter = new SqliteBackupAdapter();
    const smallSnap = await smallAdapter.backup({
      jobId: smallJobId,
      database: { kind: 'sqlite', path: smallDbPath },
      dataDir,
      backupDir: join(stateDir, 'backups', smallJobId),
      servicesStopped: true,
    });
    await smallAdapter.validate(
      {
        jobId: smallJobId,
        database: { kind: 'sqlite', path: smallDbPath },
        dataDir,
        backupDir: join(stateDir, 'backups', smallJobId),
        servicesStopped: true,
      },
      smallSnap,
    );
  });

  it('interrupts native integrityCheck on deadline and closes the database before rejecting', async () => {
    const dbPath = join(root, 'interrupt.sqlite');
    await runSql(dbPath, 'CREATE TABLE t(id INTEGER PRIMARY KEY);');

    const driver = createNativeSqliteDriver({ integrityTimeoutMs: 25 });
    const interruptSpy = jest.spyOn(sqlite3.Database.prototype, 'interrupt');
    const originalAll = sqlite3.Database.prototype.all;
    const allSpy = jest
      .spyOn(sqlite3.Database.prototype, 'all')
      .mockImplementation(function (
        this: sqlite3.Database,
        sql: string,
        ...rest: unknown[]
      ) {
        const query =
          sql === 'PRAGMA integrity_check;'
            ? "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 50000000) SELECT 'ok' AS integrity_check FROM cnt;"
            : sql;
        return (originalAll as (...args: unknown[]) => sqlite3.Database).apply(
          this,
          [query, ...rest],
        );
      });

    try {
      await expect(driver.integrityCheck(dbPath)).rejects.toMatchObject({
        code: 'BACKUP_TOOL_TIMEOUT',
        status: 503,
      });
      expect(interruptSpy).toHaveBeenCalled();
    } finally {
      allSpy.mockRestore();
      interruptSpy.mockRestore();
    }
  });

  it('cancels chunked native backup on deadline, finishes native handles, and removes the partial file', async () => {
    const dbPath = join(root, 'chunked.sqlite');
    const destPath = join(root, 'chunked-backup.sqlite');
    const inserts = Array.from(
      { length: 40 },
      () => 'INSERT INTO blobs VALUES (hex(randomblob(2048)));',
    ).join(' ');
    await runSql(dbPath, `CREATE TABLE blobs(data TEXT); ${inserts}`);

    let calls = 0;
    const driver = createNativeSqliteDriver({
      backupTimeoutMs: 500,
      backupStepPages: 1,
      now: () => {
        calls += 1;
        // 1: deadline = 1500, 2: post-open check, 3: pre-step 1, 4+: past deadline after first chunk
        return calls <= 3 ? 1000 : 2000;
      },
    });

    await expect(driver.backup(dbPath, destPath)).rejects.toMatchObject({
      code: 'BACKUP_TOOL_TIMEOUT',
      status: 503,
    });
    expect(calls).toBeGreaterThanOrEqual(4);
    await expect(fs.stat(destPath)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
