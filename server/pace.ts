import type { Allowance, PaceEstimate } from '../shared/types.ts';
import type { Db } from './db.ts';

// Usage pace: "at the rate of the last little while, this window fills around T". An estimate,
// never a promise. It only uses provider-reported readings this dashboard recorded, only for
// windows that have a known reset, and says nothing when there isn't enough to go on.

const MIN_SPAN_MIN = 20;
const MIN_SAMPLES = 3;
/** Less than this much rise over the lookback counts as "no meaningful change". */
const IDLE_RISE = 0.5;
const RESET_DROP = 10;
const PACE_WINDOWS = new Set(['five_hour', 'daily', 'weekly', 'monthly', 'rolling']);

interface Row {
  used_percent: number;
  observed_at: string;
}

const hoursBetween = (a: number, b: number) => (b - a) / 3600000;

export function computePace(db: Db, a: Allowance, now = new Date()): PaceEstimate | null {
  if (a.verification === 'manual' || a.status !== 'ok' || a.usedPercent === null || !a.observedAt || !a.resetsAt) return null;
  if (!PACE_WINDOWS.has(a.windowType) || a.usedPercent >= 100) return null;
  const resetMs = Date.parse(a.resetsAt);
  const endMs = Date.parse(a.observedAt);
  if (!Number.isFinite(resetMs) || !Number.isFinite(endMs) || resetMs <= now.getTime()) return null;

  // Look back a quarter of the window (30 minutes to 6 hours), but never into the previous window.
  const lookbackMin = a.windowMinutes ? Math.min(360, Math.max(30, a.windowMinutes * 0.25)) : 90;
  const windowStartMs = a.windowMinutes ? resetMs - a.windowMinutes * 60000 : 0;
  const fromMs = Math.max(windowStartMs, endMs - lookbackMin * 60000);

  const rows = db
    .prepare('SELECT used_percent, observed_at FROM usage_samples WHERE allowance_id = ? AND observed_at >= ? AND observed_at <= ? ORDER BY observed_at')
    .all(a.id, new Date(fromMs - 6 * 3600000).toISOString(), a.observedAt) as unknown as Row[];

  // Start from the last reading at or before the lookback start (so quiet time counts), and drop
  // everything before the most recent reset.
  const pts: { t: number; v: number }[] = [];
  for (const r of rows) {
    const t = Date.parse(r.observed_at);
    if (pts.length && r.used_percent < pts[pts.length - 1]!.v - RESET_DROP) pts.length = 0;
    pts.push({ t, v: r.used_percent });
  }
  let startIdx = 0;
  for (let i = 0; i < pts.length; i++) if (pts[i]!.t <= fromMs) startIdx = i;
  const used = pts.slice(startIdx).filter((p) => p.t >= windowStartMs || windowStartMs === 0);
  // The current reading is the end point even when it wasn't separately recorded.
  if (!used.length || used[used.length - 1]!.t < endMs) used.push({ t: endMs, v: a.usedPercent });
  if (used.length < MIN_SAMPLES) return null;

  const first = used[0]!;
  const spanMin = (endMs - first.t) / 60000;
  if (spanMin < MIN_SPAN_MIN) return null;
  const rise = a.usedPercent - first.v;
  const hours = hoursBetween(first.t, endMs);

  const base = { basedOnMinutes: Math.round(spanMin), samples: used.length };
  if (rise < IDLE_RISE) {
    return { state: 'idle', ratePerHour: 0, projectedFullAt: null, projectedAtReset: null, confidence: 'medium', ...base };
  }
  const rate = rise / hours;
  const hoursToFull = (100 - a.usedPercent) / rate;
  const projectedFullAt = new Date(endMs + hoursToFull * 3600000).toISOString();
  const projectedAtReset = a.usedPercent + rate * hoursBetween(endMs, resetMs);

  // Confidence: how much it saw, discounted for stretching a short look over a long horizon.
  let confidence: PaceEstimate['confidence'] = spanMin >= 90 && used.length >= 6 ? 'high' : spanMin >= 40 && used.length >= 4 ? 'medium' : 'low';
  const horizonRatio = hoursBetween(endMs, resetMs) / Math.max(hours, 0.25);
  if (horizonRatio > 8) confidence = 'low';
  else if (horizonRatio > 4 && confidence === 'high') confidence = 'medium';

  return {
    state: projectedAtReset >= 100 ? 'may_reach' : 'on_track',
    ratePerHour: Math.round(rate * 10) / 10,
    projectedFullAt,
    projectedAtReset: Math.round(projectedAtReset),
    confidence,
    ...base,
  };
}
