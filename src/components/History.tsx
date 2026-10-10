import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ToggleGroup } from 'radix-ui';
import type { HistorySeries, ProviderId } from '../../shared/types.ts';
import { TZ, formatPercent } from '../lib/format.ts';
import { cx } from './ui.tsx';

const LINE: Record<ProviderId, string> = {
  claude: 'var(--claude)',
  openai: 'var(--openai)',
  gemini: 'var(--gemini-a)',
};
const PROVIDER: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini' };

const tipFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const axisFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });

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

function Spark({ s, from, to }: { s: HistorySeries; from: number; to: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 84;
  const PAD_T = 6;
  const PAD_B = 6;
  const pts = useMemo(
    () => s.points.map((p) => ({ t: new Date(p.t).getTime(), v: p.usedPercent })).filter((p) => p.t >= from),
    [s.points, from],
  );
  const x = (t: number) => ((t - from) / Math.max(1, to - from)) * width;
  const y = (v: number) => PAD_T + (1 - v / 100) * (H - PAD_T - PAD_B);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const area = pts.length ? `${path}L${x(pts[pts.length - 1]!.t).toFixed(1)},${H - PAD_B}L${x(pts[0]!.t).toFixed(1)},${H - PAD_B}Z` : '';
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
        {last && <span className="t-num text-[13px] text-ink-2">{formatPercent(last.v)}</span>}
      </figcaption>
      <div
        ref={ref}
        className="relative mt-2 h-[84px] touch-none"
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`${PROVIDER[s.provider]} ${s.label}: ${pts.length} readings, latest ${last ? formatPercent(last.v) : 'unknown'} used`}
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
            style={{ left: Math.min(Math.max(x(h.t) - 60, 0), Math.max(0, width - 130)) }}
          >
            <span className="t-num font-medium">{formatPercent(h.v)}</span>
            <span className="ml-1.5 text-ink-3">{tipFmt.format(new Date(h.t))}</span>
          </div>
        )}
      </div>
      <div className="mt-1 flex justify-between text-[11.5px] text-ink-3">
        <span>{axisFmt.format(new Date(from))}</span>
        <span>Now</span>
      </div>
    </figure>
  );
}

export function History({ load }: { load: (days: number) => Promise<HistorySeries[]> }) {
  const [days, setDays] = useState('7');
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

  if (!series || series.length === 0) return null;
  const to = Date.now();
  const from = to - Number(days) * 86400000;

  return (
    <section aria-labelledby="history-title" className="card mt-6 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="history-title" className="text-[16px] font-semibold text-ink">
            Usage history
          </h2>
          <p className="mt-0.5 text-[13px] text-ink-3">Provider-reported readings recorded on this PC. Manual values are not included.</p>
        </div>
        <div className="flex items-center gap-2">
          <ToggleGroup.Root
            type="single"
            value={days}
            onValueChange={(v) => v && setDays(v)}
            aria-label="Time range"
            className="inline-flex rounded-[var(--radius-ctl)] border border-line bg-surface-2 p-0.5"
          >
            {[
              ['1', '24 hours'],
              ['7', '7 days'],
              ['30', '30 days'],
            ].map(([v, l]) => (
              <ToggleGroup.Item
                key={v}
                value={v!}
                className="h-7 rounded-md px-2.5 text-[12.5px] text-ink-3 data-[state=on]:bg-surface-3 data-[state=on]:text-ink"
              >
                {l}
              </ToggleGroup.Item>
            ))}
          </ToggleGroup.Root>
          <button
            type="button"
            onClick={() => setTable((t) => !t)}
            className="h-8 rounded-[var(--radius-ctl)] px-2.5 text-[12.5px] text-ink-2 hover:bg-surface-2 hover:text-ink"
          >
            {table ? 'Show charts' : 'Show table'}
          </button>
        </div>
      </div>
      {table ? (
        <div className="mt-4 max-h-80 overflow-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label="Usage history table">
          <table className="w-full text-left text-[13px]">
            <caption className="sr-only">Recorded usage readings, newest first</caption>
            <thead className="sticky top-0 bg-surface-2 text-ink-3">
              <tr>
                <th className="px-3 py-2 font-medium">Time (ET)</th>
                <th className="px-3 py-2 font-medium">Allowance</th>
                <th className="px-3 py-2 text-right font-medium">Used</th>
              </tr>
            </thead>
            <tbody>
              {series
                .flatMap((s) => s.points.map((p) => ({ s, p })))
                .sort((a, b) => b.p.t.localeCompare(a.p.t))
                .map(({ s, p }) => (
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
      ) : (
        <div className={cx('mt-5 grid gap-x-8 gap-y-6', 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3')}>
          {series.map((s) => (
            <Spark key={s.allowanceId} s={s} from={from} to={to} />
          ))}
        </div>
      )}
    </section>
  );
}
