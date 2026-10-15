import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, unlinkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { ensureDir } from './config.ts';

export type Db = DatabaseSync;

const MIGRATIONS: string[] = [
  // 1 — initial schema
  `
  CREATE TABLE admin (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    password_changed_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id_hash TEXT PRIMARY KEY,
    csrf_token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE auth_throttle (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    failures INTEGER NOT NULL DEFAULT 0,
    window_started_at INTEGER NOT NULL DEFAULT 0,
    lockouts INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO auth_throttle (id) VALUES (1);
  CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE provider_state (
    provider TEXT PRIMARY KEY,
    snapshot TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE usage_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    allowance_id TEXT NOT NULL,
    label TEXT NOT NULL,
    used_percent REAL NOT NULL,
    observed_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  );
  CREATE INDEX usage_samples_lookup ON usage_samples (allowance_id, observed_at);
  CREATE TABLE manual_entries (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    unit TEXT NOT NULL,
    used REAL,
    total REAL,
    remaining REAL,
    resets_at TEXT,
    note TEXT,
    updated_at TEXT NOT NULL
  );
  `,
  // 2 — per-session lifetimes ("keep me signed in") and session kinds (password / no-password-local)
  `
  ALTER TABLE sessions ADD COLUMN idle_ms INTEGER NOT NULL DEFAULT 86400000;
  ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'password';
  `,
  // 3 — lockouts counted per source (this PC vs. relayed through Tailscale); phone-created sessions marked
  `
  CREATE TABLE auth_throttle_buckets (
    bucket TEXT PRIMARY KEY,
    failures INTEGER NOT NULL DEFAULT 0,
    window_started_at INTEGER NOT NULL DEFAULT 0,
    lockouts INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0
  );
  ALTER TABLE sessions ADD COLUMN remote INTEGER NOT NULL DEFAULT 0;
  -- Older sessions can't be told apart (laptop or phone), so everyone signs in once more.
  DELETE FROM sessions;
  `,
];

/** Opens and checks that the database can be read; a connection that fails is closed again. */
function open(file: string): Db {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
    db.prepare('PRAGMA user_version').get();
    return db;
  } catch (err) {
    try {
      db.close();
    } catch {
      /* already unusable */
    }
    throw err;
  }
}

/** Removes a scratch folder, retrying briefly (antivirus or indexers can hold a fresh copy). */
function removeScratch(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* removed at the next start */
  }
}

type CheckResult = 'ok' | 'damaged' | 'unknown';

/**
 * Checks a copy of these files with SQLite's integrity check. Always a copy, in a scratch folder
 * next to the database: SQLite folds a journal into the database when a connection closes, so
 * probing the real files could write a damaged journal into a good database. Only the integrity
 * verdict counts as "damaged"; a check that couldn't run (a file held open, a full disk) is
 * "unknown" and never leads to setting anything aside.
 */
function checkCopy(main: string, wal: string | null): CheckResult {
  const dir = path.join(path.dirname(main), `.db-check-${process.pid}-${Date.now()}`);
  const copy = path.join(dir, 'check.db');
  try {
    mkdirSync(dir, { recursive: true });
    copyFileSync(main, copy);
    if (wal) copyFileSync(wal, `${copy}-wal`);
  } catch {
    removeScratch(dir);
    return 'unknown';
  }
  try {
    let db: Db;
    try {
      db = new DatabaseSync(copy);
    } catch (err) {
      return isCorrupt(err) ? 'damaged' : 'unknown';
    }
    try {
      const rows = db.prepare('PRAGMA integrity_check').all().map((r) => String(Object.values(r as Record<string, unknown>)[0]));
      return rows.length === 1 && rows[0] === 'ok' ? 'ok' : 'damaged';
    } catch (err) {
      return isCorrupt(err) ? 'damaged' : 'unknown';
    } finally {
      try {
        db.close();
      } catch {
        /* the copy is thrown away */
      }
    }
  } finally {
    removeScratch(dir);
  }
}

const isCorrupt = (err: unknown) => /malformed|not a database|SQLITE_CORRUPT|SQLITE_NOTADB|file is not a database/i.test(String((err as Error)?.message ?? err));

/** Scratch folders left by a check that was interrupted (the process was killed meanwhile). */
function removeStaleScratch(dataDir: string): void {
  try {
    for (const n of readdirSync(dataDir)) {
      const m = /^\.db-check-(\d+)-\d+$/.exec(n);
      if (!m || Number(m[1]) === process.pid) continue;
      removeScratch(path.join(dataDir, n));
    }
  } catch {
    /* nothing to clean */
  }
}

/** Moves the journal out of the way; if Windows won't rename a file another program holds, copies it aside and empties it in place. */
function setAside(file: string, stamp: string): string {
  const aside = `${file}.set-aside-${stamp}`;
  try {
    renameSync(file, aside);
  } catch {
    copyFileSync(file, aside);
    truncateSync(file, 0);
  }
  return aside;
}

/**
 * Opens the database. A journal left behind by a server that didn't shut down cleanly is checked
 * first (on a copy). If it would damage the database (for example a stale journal that Windows
 * didn't let the previous server remove, replayed over newer data), it is set aside next to the
 * database and the main file is used on its own, but only if that passes SQLite's integrity check.
 * Anything else is reported, never papered over. `checkJournal: false` skips the check, for tools
 * that run while the server has the database open (its journal is live, not left over).
 */
export function openDb(file: string, onRecovered?: (detail: string) => void, opts: { checkJournal?: boolean } = {}): Db {
  if (file !== ':memory:') {
    ensureDir(path.dirname(file));
    removeStaleScratch(path.dirname(file));
    const wal = `${file}-wal`;
    if (opts.checkJournal !== false && existsSync(file) && existsSync(wal) && statSync(wal).size > 0) {
      // A failed check is repeated once: a file briefly held by another program doesn't repeat.
      let withJournal = checkCopy(file, wal);
      if (withJournal !== 'ok') withJournal = checkCopy(file, wal);
      if (withJournal === 'damaged') {
        const mainOnly = checkCopy(file, null);
        if (mainOnly === 'damaged') {
          throw new Error(`The database at ${file} is damaged. Restore a copy from the backups folder (monitor-auto-<date>.db), or move it away to start fresh.`);
        }
        if (mainOnly === 'ok') {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          const aside = setAside(wal, stamp);
          onRecovered?.(`set aside a damaged leftover journal (${path.basename(aside)}); the database itself passed its integrity check`);
          if (existsSync(`${file}-shm`)) {
            try {
              setAside(`${file}-shm`, stamp);
            } catch {
              /* SQLite rebuilds the shared-memory index anyway */
            }
          }
        }
      }
    }
  }
  const db = open(file);
  migrate(db);
  return db;
}

/**
 * Folds the journal into the database and empties it in place. Called before closing and hourly,
 * so no stale journal is ever left behind for the next start, even if Windows won't let SQLite
 * delete the journal file (for example while antivirus is scanning it).
 */
export function checkpoint(db: Db): void {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    /* busy: the next one will do */
  }
}

/** Keeps a daily copy of the database in the backups folder (newest `keep` kept). */
export function dailyBackup(db: Db, backupsDir: string, keep = 7): string | null {
  ensureDir(backupsDir);
  const day = new Date().toISOString().slice(0, 10);
  const dest = path.join(backupsDir, `monitor-auto-${day}.db`);
  if (existsSync(dest) && statSync(dest).size > 0) return null;
  // Written under a temporary name and renamed only when complete, so a failure never leaves an
  // empty or partial "backup" behind.
  const tmp = `${dest}.tmp`;
  rmSync(tmp, { force: true });
  try {
    db.prepare('VACUUM INTO ?').run(tmp);
    rmSync(dest, { force: true });
    renameSync(tmp, dest);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  const backups = readdirSync(backupsDir)
    .filter((n) => /^monitor-auto-\d{4}-\d{2}-\d{2}\.db$/.test(n))
    .sort();
  // Empty files (from older versions) never count toward the copies kept.
  for (const n of backups) {
    try {
      if (statSync(path.join(backupsDir, n)).size === 0) unlinkSync(path.join(backupsDir, n));
    } catch {
      /* ignore */
    }
  }
  const real = backups.filter((n) => existsSync(path.join(backupsDir, n)));
  for (const n of real.slice(0, -keep)) {
    try {
      unlinkSync(path.join(backupsDir, n));
    } catch {
      /* ignore */
    }
  }
  return dest;
}

/**
 * For the command-line tools: open the database the way they should while the server may be
 * running. A running server's journal is live, so it is not checked (and never set aside), and any
 * recovery is reported on the console and in the server log.
 */
export function openDbForTool(file: string, runtimePidFile: string, logFile: string): Db {
  let serverRunning = false;
  try {
    const pid = Number(readFileSync(runtimePidFile, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0) {
      process.kill(pid, 0);
      serverRunning = true;
    }
  } catch {
    serverRunning = false;
  }
  return openDb(
    file,
    (detail) => {
      console.warn(`Note: ${detail}.`);
      try {
        appendFileSync(logFile, `${new Date().toISOString()} WARN  database: ${detail} (by a command-line tool)\n`);
      } catch {
        /* the console note is enough */
      }
    },
    { checkJournal: !serverRunning },
  );
}

function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  let version = row.user_version;
  while (version < MIGRATIONS.length) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]!);
      version += 1;
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export function kvGet<T>(db: Db, key: string): T | null {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

export function kvSet(db: Db, key: string, value: unknown): void {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    JSON.stringify(value),
  );
}
