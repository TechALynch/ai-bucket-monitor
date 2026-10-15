import { describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkpoint, dailyBackup, openDb } from '../../server/db.ts';
import { tempDir } from '../helpers.ts';

const numbers = (n: number) => `(WITH RECURSIVE c(v) AS (SELECT 1 UNION ALL SELECT v + 1 FROM c WHERE v < ${n}) SELECT v FROM c)`;

/**
 * Recreates what happened on a real PC: a server stopped without cleaning up its journal, a later
 * server wrote newer data to the database, and the old journal was still there at the next start.
 */
function databaseWithStaleJournal(): string {
  const dir = tempDir('abm-db-');
  const file = path.join(dir, 'monitor.db');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
  db.exec(`CREATE TABLE t(a, b); INSERT INTO t SELECT v, randomblob(300) FROM ${numbers(200)};`);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.exec("UPDATE t SET b = randomblob(300) WHERE a % 7 = 0; INSERT INTO t VALUES (999, 'late');");
  copyFileSync(`${file}-wal`, path.join(dir, 'stale-wal'));
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.exec(`DROP TABLE t; CREATE TABLE kept(x); CREATE INDEX kept_x ON kept(x); INSERT INTO kept SELECT randomblob(200) FROM ${numbers(400)}; VACUUM;`);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  copyFileSync(path.join(dir, 'stale-wal'), `${file}-wal`);
  return file;
}

describe('database safety', () => {
  it('sets aside a stale journal that would damage the database, keeping the newer data', () => {
    const file = databaseWithStaleJournal();
    const before = readFileSync(file);
    const notes: string[] = [];
    const db = openDb(file, (d) => notes.push(d));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/set aside a damaged leftover journal/);
    expect((db.prepare('SELECT COUNT(*) AS n FROM kept').get() as { n: number }).n).toBe(400);
    db.close();
    const dir = path.dirname(file);
    expect(readdirSync(dir).some((n) => n.startsWith('monitor.db-wal.set-aside-'))).toBe(true);
    expect(readdirSync(dir).some((n) => n.startsWith('.db-check-'))).toBe(false); // scratch copies removed
    expect(before.length).toBeGreaterThan(0);
  });

  it('checks on copies only: the real files are untouched until the journal is set aside', () => {
    const file = databaseWithStaleJournal();
    const main = readFileSync(file);
    const wal = readFileSync(`${file}-wal`);
    // A plain SQLite open of the real files would fold the bad journal into the database.
    const aside = readdirSync(path.dirname(file));
    expect(aside).toContain('monitor.db-wal');
    const db = openDb(file);
    db.close();
    const setAside = readdirSync(path.dirname(file)).find((n) => n.startsWith('monitor.db-wal.set-aside-'))!;
    expect(readFileSync(path.join(path.dirname(file), setAside)).equals(wal)).toBe(true);
    expect(main.length).toBeGreaterThan(0);
  });

  it('opens a healthy database with a normal journal without setting anything aside', () => {
    const dir = tempDir('abm-db-');
    const file = path.join(dir, 'monitor.db');
    const db = openDb(file);
    db.exec("INSERT INTO kv (key, value) VALUES ('x', '1')");
    // Leave the journal behind, as after a crash.
    const again = openDb(file, () => {
      throw new Error('should not recover anything');
    });
    expect((again.prepare("SELECT value FROM kv WHERE key = 'x'").get() as { value: string }).value).toBe('1');
    again.close();
    db.close();
    expect(readdirSync(dir).some((n) => n.includes('set-aside'))).toBe(false);
  });

  it('refuses to open a damaged database instead of papering over it', () => {
    const file = databaseWithStaleJournal();
    const bytes = readFileSync(file);
    writeFileSync(file, bytes.subarray(0, Math.floor(bytes.length / 3))); // the main file itself is damaged
    expect(() => openDb(file)).toThrow(/damaged/);
  });

  it('empties the journal in place on checkpoint', () => {
    const file = path.join(tempDir('abm-db-'), 'monitor.db');
    const db = openDb(file);
    db.exec("INSERT INTO kv (key, value) VALUES ('a', 'b')");
    expect(statSync(`${file}-wal`).size).toBeGreaterThan(0);
    checkpoint(db);
    expect(statSync(`${file}-wal`).size).toBe(0);
    db.close();
  });

  it('keeps one backup per day, the newest seven, and leaves other files alone', () => {
    const dir = tempDir('abm-db-');
    const db = openDb(path.join(dir, 'monitor.db'));
    const backups = path.join(dir, 'backups');
    mkdirSync(backups, { recursive: true });
    for (let d = 1; d <= 9; d++) writeFileSync(path.join(backups, `monitor-auto-2026-01-0${d}.db`), 'old');
    writeFileSync(path.join(backups, 'claude-settings-keep.json'), '{}');
    const today = dailyBackup(db, backups);
    expect(today && existsSync(today)).toBeTruthy();
    expect(dailyBackup(db, backups)).toBeNull(); // already done today
    const kept = readdirSync(backups).filter((n) => n.startsWith('monitor-auto-')).sort();
    expect(kept).toHaveLength(7);
    expect(kept).toContain(path.basename(today!));
    expect(kept).not.toContain('monitor-auto-2026-01-01.db');
    expect(existsSync(path.join(backups, 'claude-settings-keep.json'))).toBe(true);
    // The backup is a real, readable copy.
    const copy = new DatabaseSync(today!, { readOnly: true });
    expect((copy.prepare('PRAGMA integrity_check').get() as Record<string, string>).integrity_check).toBe('ok');
    copy.close();
    db.close();
  });

  it('replaces an empty backup left by an earlier failure, and never counts empty files', () => {
    const dir = tempDir('abm-db-');
    const db = openDb(path.join(dir, 'monitor.db'));
    const backups = path.join(dir, 'backups');
    mkdirSync(backups, { recursive: true });
    const today = path.join(backups, `monitor-auto-${new Date().toISOString().slice(0, 10)}.db`);
    writeFileSync(today, '');
    for (let d = 1; d <= 6; d++) writeFileSync(path.join(backups, `monitor-auto-2026-02-0${d}.db`), d % 2 ? '' : 'real');
    expect(dailyBackup(db, backups)).toBe(today);
    expect(statSync(today).size).toBeGreaterThan(0);
    const left = readdirSync(backups).filter((n) => n.startsWith('monitor-auto-'));
    expect(left.every((n) => statSync(path.join(backups, n)).size > 0)).toBe(true);
    expect(readdirSync(backups).some((n) => n.endsWith('.tmp'))).toBe(false);
    db.close();
  });
});
