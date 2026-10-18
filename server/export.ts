import { PROVIDER_IDS, type ProviderId } from '../shared/types.ts';
import type { Db } from './db.ts';
import { addDays, isDay } from './lib/time.ts';

// CSV export of the monitoring history. Only readings the dashboard recorded: no credentials,
// tokens, account names or settings. Cells that a spreadsheet could read as a formula are
// defused, so opening the file can never run anything.

export type ExportGranularity = 'daily' | 'readings';

export interface ExportOptions {
  from: string | null;
  to: string | null;
  provider: ProviderId | null;
  granularity: ExportGranularity;
}

/**
 * Quotes a cell, and prefixes cells that start like a formula so spreadsheets treat them as text.
 * Spreadsheets set to a ';' list separator (much of Europe) also split cells at ';' and tabs, so a
 * formula sign after one of those is defused too.
 */
export function csvCell(v: string | number | null): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  let s = v;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  s = s.replace(/([;\t])(?=[=+\-@])/g, "$1'");
  return /[",;\n\r\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function parseExportOptions(q: { from?: string; to?: string; provider?: string; granularity?: string }): ExportOptions | string {
  if (q.from !== undefined && q.from !== '' && !isDay(q.from)) return 'Start date must look like 2026-01-31.';
  if (q.to !== undefined && q.to !== '' && !isDay(q.to)) return 'End date must look like 2026-01-31.';
  if (q.provider && !PROVIDER_IDS.includes(q.provider as ProviderId)) return 'Unknown provider.';
  const granularity = q.granularity === 'readings' ? 'readings' : 'daily';
  const from = q.from || null;
  const to = q.to || null;
  if (from && to && from > to) return 'The start date is after the end date.';
  return { from, to, provider: (q.provider as ProviderId) || null, granularity };
}

const MAX_ROWS = 500_000;
const PAGE = 2000;

type Row = Record<string, string | number>;

interface Plan {
  header: string;
  /** The SELECT for one page; `after` adds the keyset condition that continues after the last row. */
  sql: (after: boolean) => string;
  args: (string | number)[];
  key: (r: Row) => (string | number)[];
  line: (r: Row) => string;
}

function plan(o: ExportOptions): Plan {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (o.granularity === 'daily') {
    if (o.from) (where.push('day >= ?'), args.push(o.from));
    if (o.to) (where.push('day <= ?'), args.push(o.to));
    if (o.provider) (where.push('provider = ?'), args.push(o.provider));
    return {
      header: 'day,provider,allowance_id,label,window,highest_percent_used,lowest_percent_used,observed_increase_percent,readings,resets',
      sql: (after) => {
        const w = after ? [...where, '(day, provider, allowance_id) > (?, ?, ?)'] : where;
        return `SELECT day, provider, allowance_id, label, window_type, peak, low, gain, samples, resets FROM usage_daily ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY day, provider, allowance_id LIMIT ?`;
      },
      args,
      key: (r) => [r.day!, r.provider!, r.allowance_id!],
      line: (r) =>
        [r.day, r.provider, r.allowance_id, r.label, r.window_type, round(Number(r.peak)), round(Number(r.low)), round(Number(r.gain)), r.samples, r.resets]
          .map((v) => csvCell(v ?? null))
          .join(','),
    };
  }
  // Readings carry UTC timestamps; widen by a day on each side and let the date range apply loosely by UTC date.
  if (o.from) (where.push('observed_at >= ?'), args.push(`${addDays(o.from, -1)}T00:00:00.000Z`));
  if (o.to) (where.push('observed_at < ?'), args.push(`${addDays(o.to, 2)}T00:00:00.000Z`));
  if (o.provider) (where.push('provider = ?'), args.push(o.provider));
  return {
    header: 'observed_at,provider,allowance_id,label,percent_used',
    sql: (after) => {
      const w = after ? [...where, '(observed_at, allowance_id, rowid) > (?, ?, ?)'] : where;
      return `SELECT observed_at, provider, allowance_id, label, used_percent, rowid AS rid FROM usage_samples ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY observed_at, allowance_id, rowid LIMIT ?`;
    },
    args,
    key: (r) => [r.observed_at!, r.allowance_id!, r.rid!],
    line: (r) => [r.observed_at, r.provider, r.allowance_id, r.label, round(Number(r.used_percent))].map((v) => csvCell(v ?? null)).join(','),
  };
}

/**
 * The CSV a page of rows at a time, so a large export never sits whole in memory and no query
 * stays open while a slow client reads.
 */
export function* csvChunks(db: Db, o: ExportOptions): Generator<string> {
  const p = plan(o);
  yield `${p.header}\r\n`;
  let after: (string | number)[] | null = null;
  let total = 0;
  while (total < MAX_ROWS) {
    const limit = Math.min(PAGE, MAX_ROWS - total);
    const rows = db.prepare(p.sql(after !== null)).all(...p.args, ...(after ?? []), limit) as unknown as Row[];
    if (rows.length === 0) break;
    yield `${rows.map(p.line).join('\r\n')}\r\n`;
    total += rows.length;
    after = p.key(rows[rows.length - 1]!);
    if (rows.length < limit) break;
  }
}

/** The SQL for one page of an export (for checking its query plan in tests). */
export const exportPageSql = (o: ExportOptions, after: boolean): string => plan(o).sql(after);

export function buildCsv(db: Db, o: ExportOptions): string {
  return [...csvChunks(db, o)].join('');
}

const round = (n: number) => Math.round(n * 10) / 10;
