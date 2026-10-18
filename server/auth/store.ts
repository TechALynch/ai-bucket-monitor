import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db.ts';

export const ADMIN_USERNAME = 'admin';
export const SESSION_IDLE_MS = 24 * 60 * 60 * 1000; // 24 hours without activity
export const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days maximum
const TOUCH_INTERVAL_MS = 60 * 1000;

// Throttle: 5 failures inside 15 minutes locks sign-in for 1 minute, doubling per lockout up to 15 minutes.
export const THROTTLE_MAX_FAILURES = 5;
const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const THROTTLE_BASE_LOCK_MS = 60 * 1000;
const THROTTLE_MAX_LOCK_MS = 15 * 60 * 1000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export interface AdminRow {
  username: string;
  password_hash: string;
  created_at: string;
  password_changed_at: string;
}

export function getAdmin(db: Db): AdminRow | null {
  return (db.prepare('SELECT username, password_hash, created_at, password_changed_at FROM admin WHERE id = 1').get() as
    | AdminRow
    | undefined) ?? null;
}

export function createAdmin(db: Db, passwordHash: string): void {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO admin (id, username, password_hash, created_at, password_changed_at) VALUES (1, ?, ?, ?, ?)',
  ).run(ADMIN_USERNAME, passwordHash, now, now);
}

/** Sets the admin password (creating the account if needed) and signs out every session. */
export function setAdminPassword(db: Db, passwordHash: string): void {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    const existing = getAdmin(db);
    if (existing) {
      db.prepare('UPDATE admin SET password_hash = ?, password_changed_at = ? WHERE id = 1').run(passwordHash, now);
    } else {
      createAdmin(db, passwordHash);
    }
    db.prepare('DELETE FROM sessions').run();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export interface SessionRecord {
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
  /** Created through another device (Tailscale or home Wi-Fi). Such a session is never valid on this PC, and the reverse. */
  remote: boolean;
  kind: 'password' | 'local';
}

/** "Keep me signed in": 30 days, both idle and absolute. */
export const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * `password`: signed in with the password. `local`: created without a password because the
 * owner turned on "no password on this PC"; only ever valid for requests made on this PC.
 */
export type SessionKind = 'password' | 'local';

export function createSession(
  db: Db,
  now = Date.now(),
  opts: { remember?: boolean; kind?: SessionKind; remote?: boolean } = {},
): { token: string; csrfToken: string; expiresAt: number } {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const long = opts.remember || opts.kind === 'local';
  const expiresAt = now + (long ? REMEMBER_MS : SESSION_ABSOLUTE_MS);
  const idleMs = long ? REMEMBER_MS : SESSION_IDLE_MS;
  db.prepare(
    'INSERT INTO sessions (id_hash, csrf_token, created_at, last_seen_at, expires_at, idle_ms, kind, remote) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(sha256(token), csrfToken, now, now, expiresAt, idleMs, opts.kind ?? 'password', opts.remote ? 1 : 0);
  if (opts.remote) {
    // Other devices: keep the newest 20, so a device that signs in over and over can't pile them up.
    db.prepare(
      'DELETE FROM sessions WHERE remote = 1 AND id_hash NOT IN (SELECT id_hash FROM sessions WHERE remote = 1 ORDER BY created_at DESC, rowid DESC LIMIT 20)',
    ).run();
  }
  if (opts.kind === 'local') {
    // Keep at most a handful of no-password sessions (one per browser is the normal case).
    db.prepare(
      "DELETE FROM sessions WHERE kind = 'local' AND id_hash NOT IN (SELECT id_hash FROM sessions WHERE kind = 'local' ORDER BY created_at DESC, rowid DESC LIMIT 5)",
    ).run();
  }
  return { token, csrfToken, expiresAt };
}

/**
 * Looks a session up by its cookie token. `touch: false` leaves its idle timer alone: the caller
 * touches it with touchSession() once the session's second credential (the CSRF token) has matched,
 * so a cookie on its own can't keep a session alive.
 */
export function getSession(db: Db, token: string | undefined, now = Date.now(), opts: { touch?: boolean } = {}): SessionRecord | null {
  if (!token || token.length > 128) return null;
  const idHash = sha256(token);
  const row = db
    .prepare('SELECT csrf_token, created_at, last_seen_at, expires_at, idle_ms, kind, remote FROM sessions WHERE id_hash = ?')
    .get(idHash) as
    | { csrf_token: string; created_at: number; last_seen_at: number; expires_at: number; idle_ms: number; kind: string; remote: number }
    | undefined;
  if (!row) return null;
  if (now > row.expires_at || now - row.last_seen_at > row.idle_ms) {
    db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash);
    return null;
  }
  if (opts.touch !== false && now - row.last_seen_at > TOUCH_INTERVAL_MS) {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?').run(now, idHash);
  }
  return {
    csrfToken: row.csrf_token,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    kind: row.kind === 'local' ? 'local' : 'password',
    remote: row.remote === 1,
  };
}

/** Records that a session was just used (at most once a minute). */
export function touchSession(db: Db, token: string, now = Date.now()): void {
  db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ? AND last_seen_at < ?').run(now, sha256(token), now - TOUCH_INTERVAL_MS);
}

/** Signs out every session that was created through a relayed (phone) request. */
export function deleteRemoteSessions(db: Db): void {
  db.prepare('DELETE FROM sessions WHERE remote = 1').run();
}

/** Signs out every session created without a password (when "no password" is turned off). */
export function deleteLocalSessions(db: Db): void {
  db.prepare("DELETE FROM sessions WHERE kind = 'local'").run();
}

export function deleteSession(db: Db, token: string | undefined): void {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(token));
}

export interface SessionListing {
  id: string;
  kind: SessionKind;
  remote: boolean;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  current: boolean;
}

/** Sessions that are still valid. The id is a short prefix of the stored hash: usable to revoke, useless as a credential. */
export function listSessions(db: Db, currentToken: string | undefined, now = Date.now()): SessionListing[] {
  const current = currentToken ? sha256(currentToken) : null;
  const rows = db
    .prepare('SELECT id_hash, kind, remote, created_at, last_seen_at, expires_at, idle_ms FROM sessions ORDER BY last_seen_at DESC')
    .all() as { id_hash: string; kind: string; remote: number; created_at: number; last_seen_at: number; expires_at: number; idle_ms: number }[];
  return rows
    .filter((r) => now <= r.expires_at && now - r.last_seen_at <= r.idle_ms)
    .map((r) => ({
      id: r.id_hash.slice(0, 16),
      kind: r.kind === 'local' ? ('local' as const) : ('password' as const),
      remote: r.remote === 1,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      expiresAt: r.expires_at,
      current: r.id_hash === current,
    }));
}

/** Revokes one session by its listing id. Returns whether one was removed. */
export function revokeSessionById(db: Db, id: string): boolean {
  if (!/^[0-9a-f]{16}$/.test(id)) return false;
  return Number(db.prepare('DELETE FROM sessions WHERE substr(id_hash, 1, 16) = ?').run(id).changes) > 0;
}

export function deleteOtherSessions(db: Db, keepToken: string): void {
  db.prepare('DELETE FROM sessions WHERE id_hash != ?').run(sha256(keepToken));
}

export function pruneSessions(db: Db, now = Date.now()): void {
  db.prepare('DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ? - idle_ms').run(now, now);
}

interface ThrottleRow {
  failures: number;
  window_started_at: number;
  lockouts: number;
  locked_until: number;
}

/**
 * Lockouts are counted per source: `local` (requests made on this PC) and `relayed` (requests
 * that came through Tailscale), so another device on the tailnet can't lock the owner out at the laptop.
 */
export type ThrottleBucket = 'local' | 'relayed' | 'wifi';

function getThrottle(db: Db, bucket: ThrottleBucket): ThrottleRow {
  const row = db
    .prepare('SELECT failures, window_started_at, lockouts, locked_until FROM auth_throttle_buckets WHERE bucket = ?')
    .get(bucket) as ThrottleRow | undefined;
  return row ?? { failures: 0, window_started_at: 0, lockouts: 0, locked_until: 0 };
}

/** Milliseconds until sign-in is allowed again, or 0. */
export function throttleRemainingMs(db: Db, now = Date.now(), bucket: ThrottleBucket = 'local'): number {
  return Math.max(0, getThrottle(db, bucket).locked_until - now);
}

export function recordAuthFailure(
  db: Db,
  now = Date.now(),
  bucket: ThrottleBucket = 'local',
): { lockedForMs: number; attemptsLeft: number } {
  const t = getThrottle(db, bucket);
  let failures = t.failures;
  let windowStart = t.window_started_at;
  if (now - windowStart > THROTTLE_WINDOW_MS) {
    failures = 0;
    windowStart = now;
  }
  failures += 1;
  let lockouts = t.lockouts;
  let lockedUntil = t.locked_until;
  let lockedForMs = 0;
  if (failures >= THROTTLE_MAX_FAILURES) {
    lockedForMs = Math.min(THROTTLE_BASE_LOCK_MS * 2 ** lockouts, THROTTLE_MAX_LOCK_MS);
    lockedUntil = now + lockedForMs;
    lockouts += 1;
    failures = 0;
    windowStart = now;
  }
  db.prepare(
    `INSERT INTO auth_throttle_buckets (bucket, failures, window_started_at, lockouts, locked_until) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(bucket) DO UPDATE SET failures = excluded.failures, window_started_at = excluded.window_started_at,
       lockouts = excluded.lockouts, locked_until = excluded.locked_until`,
  ).run(bucket, failures, windowStart, lockouts, lockedUntil);
  return { lockedForMs, attemptsLeft: Math.max(0, THROTTLE_MAX_FAILURES - failures) };
}

/** Clears one bucket after a successful sign-in, or every bucket (the reset tool). */
export function resetThrottle(db: Db, bucket?: ThrottleBucket): void {
  if (bucket) db.prepare('DELETE FROM auth_throttle_buckets WHERE bucket = ?').run(bucket);
  else db.prepare('DELETE FROM auth_throttle_buckets').run();
}
