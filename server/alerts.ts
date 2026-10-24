import type { AlertEvent, AlertKind, AlertSettings, AlertsPayload, Allowance, ProviderId, ProviderSnapshot } from '../shared/types.ts';
import { kvGet, kvSet, type Db } from './db.ts';
import { hostTimeZone } from './lib/time.ts';

// Server-side usage alerts. They run on the monitoring computer after every reading, so they
// fire whether or not a dashboard tab is open. Each level fires once per window; a reset re-arms
// it. A window seen for the first time is recorded silently, so turning alerts on never produces
// a burst for things that were already high.

const STATE_KEY = 'alertState';
const KEEP_EVENTS = 200;
/** A fall of at least this many points since the last reading means the window reset. */
const RESET_DROP = 15;

interface WindowState {
  /** The window's reset time, rounded to 10 minutes, so small jitter doesn't look like a new window. */
  k: string;
  /** The highest threshold already announced in this window (0 = none). */
  level: number;
  limit: boolean;
  used: number;
}

type StateMap = Record<string, WindowState>;

const NAMES: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini', grok: 'Grok' };

const trackable = (a: Allowance) =>
  a.verification !== 'manual' && a.status === 'ok' && a.usedPercent !== null && a.windowType !== 'balance' && a.windowType !== 'none' && a.unit === 'percent';

const windowKey = (a: Allowance) => (a.resetsAt ? String(Math.round(Date.parse(a.resetsAt) / 600000)) : 'none');

function highestAtOrBelow(thresholds: number[], used: number): number {
  let level = 0;
  for (const t of thresholds) if (used >= t) level = t;
  return level;
}

/** "Fri 5:28 AM": a moment as it reads in an alert, in the monitoring computer's time zone. */
export const whenText = (iso: string | null, timeZone: string = hostTimeZone()) =>
  iso ? new Date(iso).toLocaleString(undefined, { timeZone, weekday: 'short', hour: 'numeric', minute: '2-digit' }) : null;

function describe(kind: AlertKind, a: Allowance, level: number | null): { title: string; body: string } {
  const name = `${NAMES[a.provider]} ${a.label}`;
  const used = Math.round(a.usedPercent ?? 0);
  const reset = whenText(a.resetsAt);
  if (kind === 'reset') {
    return { title: `${name} has reset`, body: `Now at ${used}% used. A fresh window has started.` };
  }
  if (kind === 'limit') {
    return { title: `${name} is used up`, body: reset ? `Available again around ${reset}.` : 'The reset time is not known.' };
  }
  return {
    title: `${name} is at ${used}%`,
    body: `${Math.max(0, 100 - used)}% left${reset ? `, resets ${reset}` : ''}. (Alert level ${level}%.)`,
  };
}

export interface NewAlert {
  provider: ProviderId;
  allowance: Allowance;
  kind: AlertKind;
  level: number | null;
  title: string;
  body: string;
}

/**
 * Compares current readings with what was last seen and returns the alerts to raise (already
 * stored). Call after every successful refresh with the full provider snapshots.
 */
export function evaluateAlerts(db: Db, snapshots: ProviderSnapshot[], settings: AlertSettings, now = new Date()): NewAlert[] {
  const state = kvGet<StateMap>(db, STATE_KEY) ?? {};
  const out: NewAlert[] = [];
  const thresholds = [...settings.thresholds].sort((a, b) => a - b);
  const seen = new Set<string>();

  for (const snap of snapshots) {
    for (const a of snap.allowances) {
      if (!trackable(a)) continue;
      seen.add(a.id);
      const used = a.usedPercent!;
      const key = windowKey(a);
      const st = state[a.id];
      if (!st) {
        state[a.id] = { k: key, level: highestAtOrBelow(thresholds, used), limit: used >= 100, used };
        continue;
      }
      const dropped = used <= st.used - RESET_DROP;
      const newWindow = key !== 'none' && st.k !== 'none' && key !== st.k && used < st.used;
      if (dropped || newWindow) {
        if ((st.level > 0 || st.limit) && settings.onReset) {
          out.push({ provider: a.provider, allowance: a, kind: 'reset', level: null, ...describe('reset', a, null) });
        }
        state[a.id] = { k: key, level: highestAtOrBelow(thresholds, used), limit: used >= 100, used };
        continue;
      }
      if (used >= 100 && !st.limit) {
        if (settings.onLimit) out.push({ provider: a.provider, allowance: a, kind: 'limit', level: null, ...describe('limit', a, null) });
        st.limit = true;
        st.level = Math.max(st.level, highestAtOrBelow(thresholds, used));
      } else {
        const level = highestAtOrBelow(thresholds, used);
        if (level > st.level) {
          out.push({ provider: a.provider, allowance: a, kind: 'threshold', level, ...describe('threshold', a, level) });
          st.level = level;
        }
      }
      st.k = key;
      st.used = used;
    }
  }
  // Forget windows that no longer exist (a provider was disconnected, a bucket was renamed).
  for (const id of Object.keys(state)) if (!seen.has(id) && !snapshots.some((s) => s.allowances.some((a) => a.id === id))) delete state[id];
  kvSet(db, STATE_KEY, state);

  if (settings.enabled && out.length) {
    const insert = db.prepare('INSERT INTO alert_events (at, provider, allowance_id, label, kind, level, title, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const n of out) insert.run(now.toISOString(), n.provider, n.allowance.id, n.allowance.label, n.kind, n.level, n.title, n.body);
    db.prepare('DELETE FROM alert_events WHERE id NOT IN (SELECT id FROM alert_events ORDER BY id DESC LIMIT ?)').run(KEEP_EVENTS);
    return out;
  }
  return [];
}

interface EventRow {
  id: number;
  at: string;
  provider: string;
  allowance_id: string;
  label: string;
  kind: string;
  level: number | null;
  title: string;
  body: string;
  acknowledged: number;
}

/**
 * Records an alert about the app itself rather than one provider's usage (phone access stopped
 * working), if alerts are on. Returns whether it was recorded.
 */
export function recordAppAlert(db: Db, settings: AlertSettings, alert: { kind: AlertKind; label: string; title: string; body: string }, now = new Date()): boolean {
  if (!settings.enabled) return false;
  db.prepare('INSERT INTO alert_events (at, provider, allowance_id, label, kind, level, title, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    now.toISOString(),
    '',
    alert.kind,
    alert.label,
    alert.kind,
    null,
    alert.title,
    alert.body,
  );
  db.prepare('DELETE FROM alert_events WHERE id NOT IN (SELECT id FROM alert_events ORDER BY id DESC LIMIT ?)').run(KEEP_EVENTS);
  return true;
}

const toEvent = (r: EventRow): AlertEvent => ({
  id: r.id,
  at: r.at,
  provider: r.provider ? (r.provider as ProviderId) : null,
  allowanceId: r.allowance_id,
  label: r.label,
  kind: r.kind as AlertKind,
  level: r.level,
  title: r.title,
  body: r.body,
  acknowledged: r.acknowledged === 1,
});

export function listAlerts(db: Db, limit = 50): AlertsPayload {
  // A whole number in 1..200; anything else (a fraction, NaN) falls back to the default.
  const n = Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.trunc(limit))) : 50;
  const rows = db.prepare('SELECT * FROM alert_events ORDER BY id DESC LIMIT ?').all(n) as unknown as EventRow[];
  const unack = db.prepare('SELECT COUNT(*) AS n FROM alert_events WHERE acknowledged = 0').get() as { n: number };
  return { alerts: rows.map(toEvent), unacknowledged: unack.n };
}

/** Marks the given events (or all, when `ids` is omitted) as seen. Returns how many changed. */
export function acknowledgeAlerts(db: Db, ids?: number[]): number {
  if (!ids) return Number(db.prepare('UPDATE alert_events SET acknowledged = 1 WHERE acknowledged = 0').run().changes);
  const stmt = db.prepare('UPDATE alert_events SET acknowledged = 1 WHERE id = ? AND acknowledged = 0');
  let n = 0;
  for (const id of ids.slice(0, 200)) if (Number.isInteger(id)) n += Number(stmt.run(id).changes);
  return n;
}
