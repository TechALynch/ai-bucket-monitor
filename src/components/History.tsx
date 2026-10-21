import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ToggleGroup } from 'radix-ui';
import type { HistorySeries, ProviderId } from '../../shared/types.ts';
import { TZ, formatPercent } from '../lib/format.ts';
import { cx } from './ui.tsx';

const LINE: Record<ProviderId, string> = {
  claude: 'var(--claude)',
  openai: 'var(--openai)',
  gemini: 'var(--gemini-a)',
  grok: 'var(--grok)',
};
const PROVIDER: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini', grok: 'Grok' };

const TABLE_ROWS = 1500;

// Raw readings are kept for 90 days on the monitoring computer.
const RANGES: { value: string; label: string; long: string }[] = [
  { value: '1', label: '24 hours', long: 'the last 24 hours' },
  { value: '7', label: '7 days', long: 'the last 7 days' },
  { value: '14', label: '14 days', long: 'the last 14 days' },
  { value: '30', label: '30 days', long: 'the last 30 days' },
  { value: '90', label: '90 days', long: 'the last 90 days' },
];

const tipFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const axisDayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const axisTimeFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

interface Pt {
  t: number;
  v: number;
}

/** Keeps the shape of a long series (each column's lowest and highest reading) with far fewer points. */
function thin(pts: Pt[], from: number, to: number, columns: number): Pt[] {
  if (pts.length <= columns * 3) return pts;
  const span = Math.max(1, to - from);
  const buckets = new Map<number, Pt[]>();
  for (const p of pts) {
    const k = Math.min(columns - 1, Math.max(0, Math.floor(((p.t - from) / span) * columns)));
    const b = buckets.get(k);
    if (b) b.push(p);
    else buckets.set(k, [p]);
  }
  const out: Pt[] = [];
  for (const k of [...buckets.keys()].sort((a, b) => a - b)) {
    const b = buckets.get(k)!;
    const keep = new Set<Pt>([b[0]!, b[b.length - 1]!]);
    keep.add(b.reduce((m, p) => (p.v < m.v ? p : m), b[0]!));
    keep.add(b.reduce((m, p) => (p.v > m.v ? p : m), b[0]!));
    out.push(...[...keep].sort((a, c) => a.t - c.t));
  }
  return out;
}

function Spark({ s, from, to, days }: { s: HistorySeries; from: number; to: number; days: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 84;
  const PAD_T = 6;
  const PAD_B = 6;
  // A gap with no readings (the PC was off or asleep) is drawn as a break, never joined up as if
  // usage had been recorded across it.
  const gapMs = days <= 1 ? 90 * 60000 : 6 * 3600000;
  const pts = useMemo(() => {
    const all = s.points.map((p) => ({ t: new Date(p.t).getTime(), v: p.usedPercent })).filter((p) => p.t >= from);
    return thin(all, from, to, Math.max(40, width));
  }, [s.points, from, to, width]);
  const x = (t: number) => ((t - from) / Math.max(1, to - from)) * width;
  const y = (v: number) => PAD_T + (1 - v / 100) * (H - PAD_T - PAD_B);

  let path = '';
  let area = '';
  let run: Pt[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const d = run.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    path += d;
    if (run.length > 1) area += `${d}L${x(run[run.length - 1]!.t).toFixed(1)},${H - PAD_B}L${x(run[0]!.t).toFixed(1)},${H - PAD_B}Z`;
    run = [];
  };
  pts.forEach((p, i) => {
    if (i > 0 && p.t - pts[i - 1]!.t > gapMs) flush();
    run.push(p);
  });
  flush();

  const last = pts[pts.length - 1];
  const h = hover !== null ? pts[hover] : null;

  const onMove = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const px = e.clientX - rect.left;
    let best = 0;
    let bestD = Infinity;
    pts.forEach((p, i) => {
      const d = Math.abs(x(p.t) - px);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    setHover(pts.length ? best : null);
  };

  return (
    <figure className="min-w-0" data-testid={`history-${s.allowanceId}`}>
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[13px] text-ink-2">
          <span className="font-medium text-ink">{PROVIDER[s.provider]}</span> {s.label}
        </span>
        {last && (
          <span className="t-num text-[13px] text-ink-2">
            <span className="sr-only">Latest </span>
            {formatPercent(last.v)}
          </span>
        )}
      </figcaption>
      <div
        ref={ref}
        className="relative mt-2 h-[84px] touch-pan-y"
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`${PROVIDER[s.provider]} ${s.label}: ${s.points.length} readings, latest ${last ? formatPercent(last.v) : 'unknown'} used. The table view lists every reading.`}
      >
        {width > 0 && (
          <svg width={width} height={H} className="block overflow-visible" aria-hidden>
            {[0, 50, 100].map((g) => (
              <line key={g} x1={0} x2={width} y1={y(g)} y2={y(g)} stroke="var(--line)" strokeDasharray={g === 100 ? '3 3' : undefined} />
            ))}
            <path d={area} fill={LINE[s.provider]} opacity={0.08} />
            <path d={path} fill="none" stroke={LINE[s.provider]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {h && (
              <>
                <line x1={x(h.t)} x2={x(h.t)} y1={0} y2={H} stroke="var(--line-strong)" />
                <circle cx={x(h.t)} cy={y(h.v)} r={4} fill={LINE[s.provider]} stroke="var(--surface)" strokeWidth={2} />
              </>
            )}
          </svg>
        )}
        {h && (
          <div
            className="pointer-events-none absolute -top-2 z-10 -translate-y-full whitespace-nowrap rounded-md border border-line-strong bg-surface-3 px-2 py-1 text-[12px] text-ink shadow-lg"
            style={{ left: Math.min(Math.max(x(h.t) - 60, 0), Math.max(0, width - 170)) }}
          >
            <span className="t-num font-medium">{formatPercent(h.v)}</span>
            <span className="ml-1.5 text-ink-3">{tipFmt.format(new Date(h.t))}</span>
          </div>
        )}
      </div>
      <div className="mt-1 flex justify-between text-[11.5px] text-ink-3">
        <span>{(days <= 2 ? axisTimeFmt : axisDayFmt).format(new Date(from))}</span>
        <span>Now</span>
      </div>
    </figure>
  );
}

export function History({ load }: { load: (days: number) => Promise<HistorySeries[]> }) {
  const [days, setDays] = useState('7');
  const [touched, setTouched] = useState(false);
  const [series, setSeries] = useState<HistorySeries[] | null>(null);
  const [table, setTable] = useState(false);

  useEffect(() => {
    let alive = true;
    load(Number(days))
      .then((s) => alive && setSeries(s))
      .catch(() => alive && setSeries([]));
    return () => {
      alive = false;
    };
  }, [days, load]);

  // With no history at all there is nothing to show yet; once someone changes the range the
  // controls stay, so a quiet stretch doesn't make the whole section vanish.
  if (!series || (series.length === 0 && !touched)) return null;
  const to = Date.now();
  const n = Number(days);
  const from = to - n * 86400000;
  const range = RANGES.find((r) => r.value === days) ?? RANGES[1]!;
  const rows = table
    ? series.flatMap((s) => s.points.map((p) => ({ s, p }))).sort((a, b) => b.p.t.localeCompare(a.p.t))
    : [];

  return (
    <section aria-labelledby="history-title" className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 id="history-title" className="t-section">
            Usage history
          </h2>
          <p className="t-meta mt-0.5 max-w-[60ch]">
            Provider-reported readings recorded on this PC for {range.long}. Manual values are not included. A gap in a line means no
            reading was recorded then (the PC was off or asleep), not zero use.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup.Root
            type="single"
            value={days}
            onValueChange={(v) => {
              if (!v) return;
              setTouched(true);
              setDays(v);
            }}
            aria-label="Time range"
            className="inline-flex rounded-[var(--radius-ctl)] border border-line bg-surface-2 p-0.5"
          >
            {RANGES.map((r) => (
              <ToggleGroup.Item
                key={r.value}
                value={r.value}
                className="min-h-[40px] rounded-md px-2.5 text-[12.5px] text-ink-3 hover:text-ink data-[state=on]:bg-surface-3 data-[state=on]:font-semibold data-[state=on]:text-ink sm:min-h-8"
              >
                {r.label}
              </ToggleGroup.Item>
            ))}
          </ToggleGroup.Root>
          <button
            type="button"
            onClick={() => setTable((t) => !t)}
            className="min-h-[40px] rounded-[var(--radius-ctl)] px-2.5 text-[12.5px] text-ink-2 hover:bg-surface-2 hover:text-ink sm:min-h-8"
          >
            {table ? 'Show charts' : 'Show table'}
          </button>
        </div>
      </div>
      {series.length === 0 ? (
        <p className="mt-5 rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-[13.5px] text-ink-3">
          No readings were recorded in {range.long}.
        </p>
      ) : table ? (
        <div className="mt-4">
          <div className="max-h-80 overflow-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label="Usage history table">
            <table className="w-full text-left text-[13px]">
              <caption className="sr-only">Recorded usage readings, newest first, in the time zone {TZ}</caption>
              <thead className="sticky top-0 bg-surface-2 text-ink-3">
                <tr>
                  <th className="px-3 py-2 font-medium">Time ({TZ})</th>
                  <th className="px-3 py-2 font-medium">Allowance</th>
                  <th className="px-3 py-2 text-right font-medium">Used</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, TABLE_ROWS).map(({ s, p }) => (
                  <tr key={`${s.allowanceId}-${p.t}`} className="border-t border-line">
                    <td className="px-3 py-1.5 text-ink-2">{tipFmt.format(new Date(p.t))}</td>
                    <td className="px-3 py-1.5 text-ink-2">
                      {PROVIDER[s.provider]} {s.label}
                    </td>
                    <td className="t-num px-3 py-1.5 text-right text-ink">{formatPercent(p.usedPercent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > TABLE_ROWS && (
            <p className="t-meta mt-2">
              Showing the newest {TABLE_ROWS.toLocaleString('en-US')} of {rows.length.toLocaleString('en-US')} readings. Choose a shorter
              range to see the rest.
            </p>
          )}
        </div>
      ) : (
        <div className={cx('mt-5 grid gap-x-8 gap-y-6', 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3')}>
          {series.map((s) => (
            <Spark key={s.allowanceId} s={s} from={from} to={to} days={n} />
          ))}
        </div>
      )}
    </section>
  );
}
