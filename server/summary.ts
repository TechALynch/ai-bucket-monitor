import type { ProviderId, WeeklyBucketSummary, WeeklySummary, WindowType } from '../shared/types.ts';
import type { Db } from './db.ts';
import { addDays, localDay } from './lib/time.ts';

// A seven-day look compared with the seven days before it, built from the daily history. It
// describes what the dashboard observed (highest readings, days with rising use, resets). It does
// not claim token counts or money, which providers don't report for subscriptions.

interface Row {
  day: string;
  allowance_id: string;
  provider: string;
  label: string;
  window_type: string;
  peak: number;
  gain: number;
  resets: number;
}

const ORDER: ProviderId[] = ['claude', 'openai', 'gemini', 'grok'];

export function weeklySummary(db: Db, timeZone: string, now = new Date()): WeeklySummary {
  const to = localDay(now, timeZone);
  const from = addDays(to, -6);
  const previousTo = addDays(from, -1);
  const previousFrom = addDays(previousTo, -6);
  const rows = db
    .prepare('SELECT day, allowance_id, provider, label, window_type, peak, gain, resets FROM usage_daily WHERE day >= ? AND day <= ? ORDER BY allowance_id, day')
    .all(previousFrom, to) as unknown as Row[];

  const days = new Set(rows.filter((r) => r.day >= from).map((r) => r.day));
  const buckets = new Map<string, { provider: ProviderId; summary: WeeklyBucketSummary; busiestGain: number }>();
  for (const r of rows) {
    let b = buckets.get(r.allowance_id);
    if (!b) {
      b = {
        provider: r.provider as ProviderId,
        summary: {
          allowanceId: r.allowance_id,
          label: r.label,
          windowType: r.window_type as WindowType,
          peak: null,
          previousPeak: null,
          daysObserved: 0,
          previousDaysObserved: 0,
          activeDays: 0,
          previousActiveDays: 0,
          resets: 0,
          previousResets: 0,
          busiestDay: null,
        },
        busiestGain: 0,
      };
      buckets.set(r.allowance_id, b);
    }
    const s = b.summary;
    s.label = r.label;
    const current = r.day >= from;
    if (current) {
      s.peak = Math.max(s.peak ?? 0, r.peak);
      s.daysObserved += 1;
      if (r.gain >= 1) s.activeDays += 1;
      s.resets += r.resets;
      if (r.gain >= 1 && r.gain > b.busiestGain) {
        b.busiestGain = r.gain;
        s.busiestDay = r.day;
      }
    } else {
      s.previousPeak = Math.max(s.previousPeak ?? 0, r.peak);
      s.previousDaysObserved += 1;
      if (r.gain >= 1) s.previousActiveDays += 1;
      s.previousResets += r.resets;
    }
  }

  const providers = ORDER.map((provider) => ({
    provider,
    buckets: [...buckets.values()]
      .filter((b) => b.provider === provider && (b.summary.daysObserved > 0 || b.summary.previousDaysObserved > 0))
      .map((b) => ({ ...b.summary, peak: b.summary.peak === null ? null : Math.round(b.summary.peak * 10) / 10, previousPeak: b.summary.previousPeak === null ? null : Math.round(b.summary.previousPeak * 10) / 10 })),
  })).filter((p) => p.buckets.length > 0);

  const notes: string[] = [];
  if (days.size === 0) notes.push('No readings were recorded in the last seven days.');
  else if (days.size < 7) notes.push(`Readings exist for ${days.size} of the last 7 days. Days without readings are not counted as zero use.`);
  notes.push('Figures are the dashboard\'s own observations as percentages of each limit. They are not tokens, messages or money.');
  return { timezone: timeZone, from, to, previousFrom, previousTo, daysWithData: days.size, providers, notes };
}
