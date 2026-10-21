import type { Allowance } from '../shared/types.ts';
import { whenText } from './alerts.ts';
import type { Db } from './db.ts';
import { DISPLAY_TIMEZONE } from './config.ts';
import { addDays, localDay } from './lib/time.ts';

// Demo data for the fixture ("demo") mode only: a believable stretch of history so the activity
// calendar, summaries and pace estimates have something to show. It is written only to the
// separate demo database, under the always-visible "Demo data" banner, and is never mixed with a
// real installation's data. Used for screenshots and for trying the dashboard without accounts.

/** A small deterministic random generator, so the demo looks the same every time. */
function rng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

export function seedDemoHistory(db: Db, current: Allowance[], now = new Date(), timeZone = DISPLAY_TIMEZONE, days = 270): number {
  const existing = db.prepare('SELECT COUNT(*) AS n FROM usage_daily').get() as { n: number };
  if (existing.n > 0) return 0;
  const buckets = current.filter((a) => a.verification === 'fixture' && a.unit === 'percent' && a.usedPercent !== null && (a.windowType === 'five_hour' || a.windowType === 'weekly'));
  const today = localDay(now, timeZone);
  const insert = db.prepare(
    'INSERT OR REPLACE INTO usage_daily (day, allowance_id, provider, label, window_type, peak, low, gain, samples, resets, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  let rows = 0;
  db.exec('BEGIN');
  try {
    for (const a of buckets) {
      const rand = rng(hash(a.id));
      // Each provider is used a different amount, so the calendar isn't uniform.
      const appetite = a.provider === 'claude' ? 1 : a.provider === 'openai' ? 0.65 : a.provider === 'grok' ? 0.5 : 0.35;
      for (let back = days; back >= 1; back--) {
        const day = addDays(today, -back);
        const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
        const weekend = dow === 0 || dow === 6;
        // The computer is off (or the person away) some days: no readings, which the calendar shows as such.
        if (rand() < (weekend ? 0.45 : 0.1)) continue;
        const busy = (weekend ? 0.35 : 1) * appetite * (0.35 + rand() * 0.9);
        let peak: number;
        let gain: number;
        let resets: number;
        if (a.windowType === 'five_hour') {
          peak = Math.min(100, Math.round(Math.pow(rand(), 1.4) * 100 * busy * 10) / 10);
          gain = Math.round(peak * (1 + rand() * 1.6) * 10) / 10;
          resets = peak > 25 ? 1 + (rand() > 0.55 ? 1 : 0) : rand() > 0.7 ? 1 : 0;
        } else {
          const cycle = back % 7;
          peak = Math.min(100, Math.round((8 + (6 - cycle) * 9 * busy + rand() * 6) * 10) / 10);
          gain = Math.round((4 + rand() * 14 * busy) * 10) / 10;
          resets = cycle === 0 ? 1 : 0;
        }
        const samples = 12 + Math.floor(rand() * 70 * Math.min(1, 0.3 + busy));
        const first = `${day}T${String(8 + Math.floor(rand() * 3)).padStart(2, '0')}:00:00.000Z`;
        const last = `${day}T${String(17 + Math.floor(rand() * 5)).padStart(2, '0')}:30:00.000Z`;
        insert.run(day, a.id, a.provider, a.label, a.windowType, peak, Math.max(0, Math.round(peak * 0.1 * 10) / 10), gain, samples, resets, first, last);
        rows++;
      }
    }
    // The last couple of hours of readings, ending at each bucket's current value, so pace
    // estimates and the history chart have a recent trend to work from.
    const sample = db.prepare('INSERT INTO usage_samples (provider, allowance_id, label, used_percent, observed_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const a of buckets) {
      const end = a.observedAt ? Date.parse(a.observedAt) : now.getTime();
      const target = a.usedPercent!;
      const steps = 10;
      // A bucket that is already high is shown rising briskly, so the demo shows a pace estimate.
      const climb = a.windowType === 'five_hour' ? Math.min(target, 38 + target * 0.15) : Math.min(target, 3);
      for (let i = 0; i <= steps; i++) {
        const t = new Date(end - (steps - i) * 12 * 60000).toISOString();
        const v = Math.round((target - climb + (climb * i) / steps) * 10) / 10;
        sample.run(a.provider, a.id, a.label, v, t, t);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // A few past alerts, so the alert list isn't empty in the demo.
  const alert = db.prepare('INSERT INTO alert_events (at, provider, allowance_id, label, kind, level, title, body, acknowledged) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const ago = (min: number) => new Date(now.getTime() - min * 60000).toISOString();
  // The times named in the alert text come from the demo windows themselves, so they agree with
  // the cards: the previous Claude window ended 5 hours before the current one does, and the
  // OpenAI alert is about the window that is still open.
  const resetOf = (id: string) => current.find((a) => a.id === id)?.resetsAt ?? null;
  const claudeNow = resetOf('claude.five_hour');
  const previousClaudeReset = claudeNow ? new Date(Date.parse(claudeNow) - 5 * 3600000).toISOString() : ago(167);
  const openaiReset = resetOf('openai.codex.300') ?? new Date(now.getTime() + 37 * 60000).toISOString();
  const text = (iso: string) => whenText(iso, timeZone);
  alert.run(ago(190), 'claude', 'claude.five_hour', '5-hour session', 'threshold', 80, 'Claude 5-hour session is at 82%', `18% left, resets ${text(previousClaudeReset)}. (Alert level 80%.)`, 1);
  alert.run(ago(95), 'openai', 'openai.codex.300', '5-hour window', 'threshold', 95, 'OpenAI 5-hour window is at 96%', `4% left, resets ${text(openaiReset)}. (Alert level 95%.)`, 0);
  alert.run(ago(2880), 'claude', 'claude.five_hour', '5-hour session', 'limit', null, 'Claude 5-hour session is used up', `Available again around ${text(ago(2700))}.`, 1);
  alert.run(ago(2700), 'claude', 'claude.five_hour', '5-hour session', 'reset', null, 'Claude 5-hour session has reset', 'Now at 2% used. A fresh window has started.', 1);
  return rows;
}
