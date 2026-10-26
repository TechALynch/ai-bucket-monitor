import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, unlinkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { ensureDir } from './config.ts';
import { backfillDaily } from './history.ts';
import { databaseSplit } from './lib/packageContainer.ts';
import { hostTimeZone } from './lib/time.ts';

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
  // 4 - long-term history (one row per local day and allowance), alert events, manual window kinds
  `
  CREATE TABLE usage_daily (
    day TEXT NOT NULL,
    allowance_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    window_type TEXT NOT NULL,
    peak REAL NOT NULL,
    low REAL NOT NULL,
    gain REAL NOT NULL DEFAULT 0,
    samples INTEGER NOT NULL DEFAULT 0,
    resets INTEGER NOT NULL DEFAULT 0,
    first_at TEXT NOT NULL,
    last_at TEXT NOT NULL,
    PRIMARY KEY (day, allowance_id)
  );
  CREATE INDEX usage_daily_allowance ON usage_daily (allowance_id, day);
  CREATE TABLE alert_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    provider TEXT NOT NULL,
    allowance_id TEXT NOT NULL,
    label TEXT NOT NULL,
    kind TEXT NOT NULL,
    level INTEGER,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    acknowledged INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX alert_events_at ON alert_events (at);
  ALTER TABLE manual_entries ADD COLUMN window_type TEXT;
  `,
  // Readings in time order (CSV export pages, the history chart) without scanning and sorting the whole table.
  `
  CREATE INDEX IF NOT EXISTS usage_samples_time ON usage_samples (observed_at, allowance_id);
  `,
  // 1.0.0-beta.5: Gemini monitoring is off by default (Google's Antigravity terms restrict third-party
  // tools), so a new install turns it on only by choice. A database that was already in use keeps
  // what it had: on, unless the person had turned it off. A brand-new one has no admin and no
  // readings yet, and is left alone.
  `
  INSERT INTO kv (key, value)
    SELECT 'settings', '{}'
    WHERE NOT EXISTS (SELECT 1 FROM kv WHERE key = 'settings')
      AND (EXISTS (SELECT 1 FROM admin) OR EXISTS (SELECT 1 FROM provider_state));
  UPDATE kv SET value = json_set(value, '$.providers', json('{}'))
    WHERE key = 'settings' AND json_type(value, '$.providers') IS NULL;
  UPDATE kv SET value = json_set(value, '$.providers.gemini', json('{"enabled":true}'))
    WHERE key = 'settings' AND json_type(value, '$.providers.gemini') IS NULL;
  `,
];

/**
 * Opens and checks that the database can be read; a connection that fails is closed again.
 *
 * busy_timeout comes first: the journal_mode pragma already reads the database, and while another
 * process holds it (the first one to open it rebuilds the journal index) that read fails at once
 * with "database is locked" unless SQLite has been told to wait.
 */
function open(file: string): Db {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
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
export function openDb(
  file: string,
  onRecovered?: (detail: string) => void,
  opts: { checkJournal?: boolean; splitCheck?: (file: string) => string | null } = {},
): Db {
  if (file !== ':memory:') {
    // First, before anything here touches the folder: from inside a packaged app (the Claude desktop
    // app) the files may be a mix of a private copy and the real ones, and opening that damages both.
    const split = (opts.splitCheck ?? databaseSplit)(path.resolve(file));
    if (split) throw new Error(split);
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
  // Existing readings become the daily history the first time this runs after an upgrade.
  try {
    backfillDaily(db, hostTimeZone());
  } catch {
    /* the roll-up is rebuilt from new readings; never block startup on it */
  }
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
/**
 * A backup never carries sign-ins: restoring one must not bring back sessions (a phone signed out
 * since, say) or sign-in lockouts. The password hash stays, so after a restore the password is the
 * one that was set when the backup was made.
 */
export function scrubBackup(file: string): void {
  const b = new DatabaseSync(file);
  try {
    // Overwrite what is deleted, so no session row lingers in the file's free pages.
    b.exec('PRAGMA secure_delete = ON');
    for (const table of ['sessions', 'auth_throttle_buckets', 'auth_throttle']) {
      try {
        b.exec(`DELETE FROM ${table}`);
      } catch {
        /* table not in this schema version */
      }
    }
    // A restored copy starts with home Wi-Fi access, changes from other devices and no-password
    // mode off, whatever they were on the day of the backup: restoring must not open the dashboard
    // to whatever network the PC is on now. (Phone access follows Tailscale's own setting.)
    try {
      const row = b.prepare("SELECT value FROM kv WHERE key = 'access'").get() as { value: string } | undefined;
      if (row) {
        const { wifi: _wifi, ...rest } = JSON.parse(row.value) as Record<string, unknown>;
        b.prepare("UPDATE kv SET value = ? WHERE key = 'access'").run(JSON.stringify({ ...rest, passwordless: false, remoteEdits: false }));
      }
    } catch {
      /* no settings saved yet */
    }
  } finally {
    b.close();
  }
}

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
    scrubBackup(tmp);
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
  const versionNow = () => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  while (versionNow() < MIGRATIONS.length) {
    // IMMEDIATE takes the write lock before the version is read again, so two processes opening the
    // database at the same moment (the server and a command-line tool, say) never run a step twice.
    db.exec('BEGIN IMMEDIATE');
    try {
      const version = versionNow();
      if (version < MIGRATIONS.length) {
        db.exec(MIGRATIONS[version]!);
        db.exec(`PRAGMA user_version = ${version + 1}`);
      }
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
