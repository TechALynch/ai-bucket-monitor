import type { ActivityDay, ActivityPayload, ActivitySeries, ProviderId, WindowType } from '../shared/types.ts';
import type { Db } from './db.ts';
import { addDays, localDay } from './lib/time.ts';

// Long-term history: one row per local day and allowance, kept for DAILY_RETENTION_DAYS. Raw
// readings (usage_samples) are kept for RAW_RETENTION_DAYS and drive the line charts and pace
// estimates; the daily rows drive the activity calendar and weekly summary, and stay small
// (at most one row per allowance per day).

export const RAW_RETENTION_DAYS = 90;
export const DAILY_RETENTION_DAYS = 400;

/** A fall of at least this many points between two readings is treated as a window reset. */
const RESET_DROP = 10;

interface DailyRow {
  day: string;
  allowance_id: string;
  provider: string;
  label: string;
  window_type: string;
  peak: number;
  low: number;
  gain: number;
  samples: number;
  resets: number;
  first_at: string;
  last_at: string;
}

export interface SampleInput {
  provider: string;
  allowanceId: string;
  label: string;
  windowType: WindowType | string;
  used: number;
  observedAt: string;
  /** The previous recorded reading of this allowance, when there is one. */
  prevUsed: number | null;
}

/**
 * Folds one recorded reading into its day. `gain` adds the increase since the previous reading;
 * after a reset (a large drop) it adds the new reading, which is use since the window restarted.
 * It is a lower bound: use that happened between readings, or while the PC was off, is not seen.
 */
export function rollupSample(db: Db, s: SampleInput, timeZone: string): void {
  const day = localDay(s.observedAt, timeZone);
  let gain = 0;
  let reset = 0;
  if (s.prevUsed !== null) {
    if (s.used >= s.prevUsed) gain = s.used - s.prevUsed;
    else if (s.prevUsed - s.used >= RESET_DROP) {
      reset = 1;
      gain = s.used;
    }
  }
  db.prepare(
    `INSERT INTO usage_daily (day, allowance_id, provider, label, window_type, peak, low, gain, samples, resets, first_at, last_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT(day, allowance_id) DO UPDATE SET
       provider = excluded.provider,
       label = excluded.label,
       window_type = excluded.window_type,
       peak = MAX(peak, excluded.peak),
       low = MIN(low, excluded.low),
       gain = gain + excluded.gain,
       samples = samples + 1,
       resets = resets + excluded.resets,
       first_at = MIN(first_at, excluded.first_at),
       last_at = MAX(last_at, excluded.last_at)`,
  ).run(day, s.allowanceId, s.provider, s.label, String(s.windowType), s.used, s.used, gain, reset, s.observedAt, s.observedAt);
}

/** Window kind for readings recorded before windows were stored, from the label. */
function windowFromLabel(label: string): string {
  if (/5-?\s?hour|five/i.test(label)) return 'five_hour';
  if (/week/i.test(label)) return 'weekly';
  if (/month/i.test(label)) return 'monthly';
  if (/daily|day\b/i.test(label)) return 'daily';
  return 'rolling';
}

/** Builds the daily roll-up from existing raw readings (first run after upgrading). */
export function backfillDaily(db: Db, timeZone: string): number {
  if ((db.prepare('SELECT COUNT(*) AS n FROM usage_daily').get() as { n: number }).n > 0) return 0;
  // Checked again under the write lock: two processes opening the database together after an
  // upgrade must not both add the old readings (that would double every daily total).
  db.exec('BEGIN IMMEDIATE');
  let rows: { provider: string; allowance_id: string; label: string; used_percent: number; observed_at: string }[];
  try {
    const existing = db.prepare('SELECT COUNT(*) AS n FROM usage_daily').get() as { n: number };
    rows =
      existing.n > 0
        ? []
        : (db
            .prepare('SELECT provider, allowance_id, label, used_percent, observed_at FROM usage_samples ORDER BY allowance_id, observed_at, id')
            .all() as typeof rows);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  if (rows.length === 0) {
    db.exec('COMMIT');
    return 0;
  }
  try {
    let prevId = '';
    let prevUsed: number | null = null;
    for (const r of rows) {
      if (r.allowance_id !== prevId) {
        prevId = r.allowance_id;
        prevUsed = null;
      }
      rollupSample(
        db,
        { provider: r.provider, allowanceId: r.allowance_id, label: r.label, windowType: windowFromLabel(r.label), used: r.used_percent, observedAt: r.observed_at, prevUsed },
        timeZone,
      );
      prevUsed = r.used_percent;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return rows.length;
}

export function pruneDaily(db: Db, today: string): void {
  db.prepare('DELETE FROM usage_daily WHERE day < ?').run(addDays(today, -DAILY_RETENTION_DAYS));
}

/** Days with readings for each allowance, newest data last. Missing days are simply absent. */
export function activity(db: Db, days: number, timeZone: string, now = new Date()): ActivityPayload {
  const span = Math.min(DAILY_RETENTION_DAYS, Math.max(7, Math.floor(days)));
  const to = localDay(now, timeZone);
  const from = addDays(to, -(span - 1));
  const rows = db
    .prepare('SELECT * FROM usage_daily WHERE day >= ? AND day <= ? ORDER BY allowance_id, day')
    .all(from, to) as unknown as DailyRow[];
  const byId = new Map<string, ActivitySeries>();
  for (const r of rows) {
    let s = byId.get(r.allowance_id);
    if (!s) {
      s = { allowanceId: r.allowance_id, provider: r.provider as ProviderId, label: r.label, windowType: r.window_type as WindowType, days: [] };
      byId.set(r.allowance_id, s);
    }
    s.label = r.label;
    const d: ActivityDay = {
      day: r.day,
      peak: Math.round(r.peak * 10) / 10,
      gain: Math.round(r.gain * 10) / 10,
      samples: r.samples,
      resets: r.resets,
    };
    s.days.push(d);
  }
  const first = db.prepare('SELECT MIN(day) AS d FROM usage_daily').get() as { d: string | null };
  return { timezone: timeZone, from, to, firstDay: first.d, retentionDays: DAILY_RETENTION_DAYS, series: [...byId.values()] };
}
