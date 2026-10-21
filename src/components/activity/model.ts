import type { ActivityDay, ActivitySeries, ProviderId, WindowType } from '../../../shared/types.ts';

// Pure helpers for the Activity view: calendar-day arithmetic, the week grid, the five colour
// steps, and the per-day records behind each map. Nothing here touches the DOM.
//
// The one rule that matters: a day with no entry was NOT observed. It is never turned into zero.

export const PROVIDER_NAME: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini', grok: 'Grok' };
export const PROVIDER_ORDER: readonly ProviderId[] = ['claude', 'openai', 'gemini', 'grok'];

/** Fewer readings than this on a day and the highest reading may be well below the real peak. */
export const SPARSE_READINGS = 6;

export type Metric = 'peak' | 'gain';
export type Level = 0 | 1 | 2 | 3 | 4;

export const METRIC_LABEL: Record<Metric, string> = { peak: 'Highest reading', gain: 'Observed increase' };

// ---------- calendar days (YYYY-MM-DD, no time zone: arithmetic is on the date alone) ----------

function parts(day: string): [number, number, number] {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return [y, m, d];
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = parts(day);
  return new Date(Date.UTC(y, m - 1, d) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (positive when b is later). */
export function dayDiff(a: string, b: string): number {
  const [ay, am, ad] = parts(a);
  const [by, bm, bd] = parts(b);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekday(day: string): number {
  const [y, m, d] = parts(day);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function isDayString(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

function utcNoon(day: string): Date {
  const [y, m, d] = parts(day);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

const fmt = {
  long: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
  short: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }),
  shortYear: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
  medium: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }),
  mediumYear: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }),
  month: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' }),
  weekdayLong: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long' }),
  weekdayShort: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }),
};

/** "Tuesday, October 14, 2026" */
export const formatDayLong = (day: string) => fmt.long.format(utcNoon(day));
/** "Tue, Oct 14" */
export const formatDayShort = (day: string) => fmt.short.format(utcNoon(day));
/** "Tue, Oct 14, 2026" */
export const formatDayShortYear = (day: string) => fmt.shortYear.format(utcNoon(day));
/** "Oct 14" */
export const formatDayMedium = (day: string) => fmt.medium.format(utcNoon(day));
/** "Oct 14, 2026" */
export const formatDayMediumYear = (day: string) => fmt.mediumYear.format(utcNoon(day));
export const weekdayName = (dow: number) => fmt.weekdayLong.format(new Date(Date.UTC(2023, 0, 1 + dow, 12)));
export const weekdayShort = (dow: number) => fmt.weekdayShort.format(new Date(Date.UTC(2023, 0, 1 + dow, 12)));

/** Which day the week starts on: Monday where the browser's locale says so, otherwise Sunday (like GitHub). */
export function weekStartFromLocale(): 0 | 1 {
  try {
    const loc = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const info = typeof loc.getWeekInfo === 'function' ? loc.getWeekInfo() : loc.weekInfo;
    if (info?.firstDay === 1) return 1;
  } catch {
    /* unknown locale or no week info: Sunday */
  }
  return 0;
}

// ---------- numbers ----------

export function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}
export const fmtPercent = (n: number) => `${fmtNum(n)}%`;
/** "5 points" / "1 point" (percentage points of a limit). */
export const fmtPoints = (n: number) => `${fmtNum(n)} point${n === 1 ? '' : 's'}`;

// ---------- the week grid ----------

export interface Grid {
  /** Columns, oldest first. `days[row]` is the day in that weekday row, or null after today. */
  weeks: { days: (string | null)[] }[];
  /** First and last day shown. */
  start: string;
  end: string;
  weekStart: 0 | 1;
  months: { col: number; label: string }[];
}

export function buildGrid(to: string, weekStart: 0 | 1, weekCount = 53): Grid {
  const toRow = (weekday(to) - weekStart + 7) % 7;
  const lastColumnStart = addDays(to, -toRow);
  const firstColumnStart = addDays(lastColumnStart, -7 * (weekCount - 1));
  const weeks: Grid['weeks'] = [];
  for (let w = 0; w < weekCount; w++) {
    const base = addDays(firstColumnStart, w * 7);
    weeks.push({ days: Array.from({ length: 7 }, (_, r) => (addDays(base, r) > to ? null : addDays(base, r))) });
  }
  // A month name sits above the first column that starts in a new month; a name is dropped when
  // the next one is too close to fit.
  const raw: { col: number; label: string; month: number }[] = [];
  let prevMonth = -1;
  weeks.forEach((w, col) => {
    const first = w.days[0] ?? w.days.find((d) => d !== null);
    if (!first) return;
    const month = Number(first.slice(5, 7));
    if (month !== prevMonth) raw.push({ col, label: fmt.month.format(utcNoon(first)), month });
    prevMonth = month;
  });
  const months = raw.filter((m, i) => {
    const next = raw[i + 1];
    return !next || next.col - m.col >= 3;
  });
  return { weeks, start: weeks[0]!.days[0]!, end: to, weekStart, months };
}

/** Row (0..6) of a day within its week column. */
export function rowOf(day: string, weekStart: 0 | 1): number {
  return (weekday(day) - weekStart + 7) % 7;
}

// ---------- colour steps ----------

/**
 * Five steps. Step 0 is a day that WAS observed with no use: it is the lowest filled shade, and is
 * different from a day with no readings (which is drawn hollow).
 */
export function levelFor(metric: Metric, value: number): Level {
  if (value <= 0) return 0;
  if (metric === 'peak') return value <= 25 ? 1 : value <= 50 ? 2 : value <= 75 ? 3 : 4;
  return value <= 10 ? 1 : value <= 25 ? 2 : value <= 50 ? 3 : 4;
}

export const LEGEND_LABELS: Record<Metric, [string, string, string, string, string]> = {
  peak: ['0% used', 'Up to 25%', 'Up to 50%', 'Up to 75%', 'Over 75%'],
  gain: ['No increase seen', 'Up to 10 points', 'Up to 25 points', 'Up to 50 points', 'Over 50 points'],
};

// ---------- per-day records ----------

export interface MapRecord extends ActivityDay {
  /** The bucket this record came from (the busiest one, when several were compared). */
  bucketId: string;
  bucketLabel: string;
}

export const metricValue = (r: Pick<ActivityDay, 'peak' | 'gain'>, m: Metric) => (m === 'peak' ? r.peak : r.gain);

function beats(a: MapRecord, b: MapRecord, metric: Metric): boolean {
  const av = metricValue(a, metric);
  const bv = metricValue(b, metric);
  if (av !== bv) return av > bv;
  const other: Metric = metric === 'peak' ? 'gain' : 'peak';
  return metricValue(a, other) > metricValue(b, other);
}

/**
 * One record per observed day. With several buckets, each day takes the bucket with the largest
 * value of the chosen metric ("busiest bucket"), so every number on a day comes from one bucket.
 */
export function recordsFor(series: ActivitySeries[], metric: Metric): Map<string, MapRecord> {
  const out = new Map<string, MapRecord>();
  for (const s of series) {
    for (const d of s.days) {
      const rec: MapRecord = { ...d, bucketId: s.allowanceId, bucketLabel: s.label };
      const cur = out.get(d.day);
      if (!cur || beats(rec, cur, metric)) out.set(d.day, rec);
    }
  }
  return out;
}

/** What each bucket recorded on one day, for the detail panel. */
export interface BucketDay {
  allowanceId: string;
  label: string;
  windowType: WindowType;
  record: ActivityDay | null;
}

export function breakdownFor(series: ActivitySeries[], day: string): BucketDay[] {
  return series.map((s) => ({ allowanceId: s.allowanceId, label: s.label, windowType: s.windowType, record: s.days.find((d) => d.day === day) ?? null }));
}

const WINDOW_ORDER: Record<WindowType, number> = { five_hour: 0, daily: 1, weekly: 2, monthly: 3, rolling: 4, balance: 5, none: 6 };

export function sortSeries(series: ActivitySeries[]): ActivitySeries[] {
  return [...series].sort((a, b) => WINDOW_ORDER[a.windowType] - WINDOW_ORDER[b.windowType] || a.label.localeCompare(b.label));
}

// ---------- cell state and descriptions ----------

export type CellState = 'observed' | 'unobserved' | 'before';

export function cellState(day: string, rec: MapRecord | undefined, firstDay: string | null): CellState {
  if (rec) return 'observed';
  if (firstDay === null || day < firstDay) return 'before';
  return 'unobserved';
}

export function describeObserved(rec: MapRecord, metric: Metric, withBucket: boolean): string {
  const peak = `highest reading ${fmtPercent(rec.peak)}`;
  const gain = rec.gain > 0 ? `observed increase at least ${fmtPoints(rec.gain)}` : 'no increase seen between readings';
  const body = metric === 'peak' ? `${peak}, ${gain}` : `${gain}, ${peak}`;
  const readings = `${rec.samples} reading${rec.samples === 1 ? '' : 's'}`;
  const bucket = withBucket ? `${rec.bucketLabel}: ` : '';
  return `${bucket}${body}, ${readings}`;
}

export function describeDay(day: string, state: CellState, rec: MapRecord | undefined, metric: Metric, withBucket: boolean): string {
  const date = formatDayShortYear(day);
  if (state === 'observed' && rec) return `${date}. ${describeObserved(rec, metric, withBucket)}.`;
  if (state === 'before') return `${date}. No readings: before recording started.`;
  return `${date}. No readings that day.`;
}

// ---------- summary figures ----------

export interface RangeStats {
  observedDays: number;
  /** Days from the first recorded day (or the start of the map) to the last day shown. */
  totalDays: number;
  startDay: string;
  busiest: { day: string; value: number; record: MapRecord } | null;
  longestRun: { length: number; from: string; to: string } | null;
}

export function rangeStats(records: Map<string, MapRecord>, metric: Metric, gridStart: string, to: string, firstDay: string | null): RangeStats {
  const startDay = firstDay && firstDay > gridStart ? firstDay : gridStart;
  const total = Math.max(0, dayDiff(startDay, to) + 1);
  let observed = 0;
  let busiest: RangeStats['busiest'] = null;
  let run = 0;
  let runStart = '';
  let best: RangeStats['longestRun'] = null;
  for (let i = 0; i < total; i++) {
    const day = addDays(startDay, i);
    const rec = records.get(day);
    if (!rec) {
      run = 0;
      continue;
    }
    observed++;
    if (run === 0) runStart = day;
    run++;
    if (!best || run > best.length) best = { length: run, from: runStart, to: day };
    const v = metricValue(rec, metric);
    // Days are visited oldest first, so a later day replaces an equal one unless the earlier day's
    // other figure was higher.
    if (v > 0 && (!busiest || v > busiest.value || (v === busiest.value && !beats(busiest.record, rec, metric)))) {
      busiest = { day, value: v, record: rec };
    }
  }
  return { observedDays: observed, totalDays: total, startDay, busiest, longestRun: best };
}
