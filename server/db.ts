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

export function openDb(file: string): Db {
  if (file !== ':memory:') ensureDir(path.dirname(file));
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  migrate(db);
  return db;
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
