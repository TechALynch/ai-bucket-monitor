import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { ProviderId } from '../../../shared/types.ts';
import { ProviderLogo } from '../ProviderLogo.tsx';
import { cx } from '../ui.tsx';
import {
  addDays,
  cellState,
  describeDay,
  formatDayShortYear,
  fmtNum,
  fmtPercent,
  levelFor,
  metricValue,
  rowOf,
  weekdayName,
  weekdayShort,
  type CellState,
  type Grid,
  type Level,
  type MapRecord,
  type Metric,
} from './model.ts';

// A GitHub-style calendar: one square per local calendar day, weeks as columns. Squares are
// filled only for days with readings. A day without readings is hollow and hatched, so it can
// never be mistaken for a day of zero use (which is the lowest filled shade).

export const GAP = 3;
const LABEL_W = 34;
const MAX_CELL = 22;
/** A little room after the last column so a selection ring is not cut off. */
const END_PAD = 4;

/** Fill for each of the five steps. Mixing toward the page surface keeps both themes legible. */
export const LEVEL_FILL: Record<Level, string> = {
  0: 'color-mix(in oklab, var(--ok) 24%, var(--surface))',
  1: 'color-mix(in oklab, var(--ok) 42%, var(--surface))',
  2: 'color-mix(in oklab, var(--ok) 60%, var(--surface))',
  3: 'color-mix(in oklab, var(--ok) 80%, var(--surface))',
  4: 'var(--ok)',
};

export const UNOBSERVED_STYLE = {
  backgroundImage: 'repeating-linear-gradient(135deg, var(--line-strong) 0 1px, transparent 1px 4px)',
  boxShadow: 'inset 0 0 0 1px var(--line-strong)',
} as const;

export const BEFORE_STYLE = {
  boxShadow: 'inset 0 0 0 1px var(--line)',
} as const;

export interface HeatRow {
  provider: ProviderId;
  title: string;
  subtitle: string;
  /** Observed days only. */
  records: Map<string, MapRecord>;
  /** The provider has no recorded buckets at all. */
  empty: boolean;
  /** Several buckets were compared, so a day's figures say which bucket they came from. */
  composite: boolean;
}

export interface Selection {
  provider: ProviderId;
  day: string;
}

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(Math.round(el.getBoundingClientRect().width));
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

interface Hover {
  provider: ProviderId;
  day: string;
  left: number;
  top: number;
}

export function HeatMapStack({
  rows,
  grid,
  metric,
  firstDay,
  selected,
  onSelect,
}: {
  rows: HeatRow[];
  grid: Grid;
  metric: Metric;
  firstDay: string | null;
  selected: Selection | null;
  onSelect: (s: Selection) => void;
}) {
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const cellRefs = useRef(new Map<string, HTMLElement>());
  const [hover, setHover] = useState<Hover | null>(null);
  const [focusDay, setFocusDay] = useState<Partial<Record<ProviderId, string>>>({});

  const weeks = grid.weeks.length;
  const compact = width > 0 && width < 640;
  const minCell = compact ? 24 : 12;
  const fit = width > 0 ? Math.floor((width - END_PAD - LABEL_W - 2) / weeks) - GAP : minCell;
  const cell = Math.max(minCell, Math.min(MAX_CELL, fit));
  const pitch = cell + GAP;
  const innerWidth = LABEL_W + weeks * pitch - GAP;
  const overflowing = width > 0 && innerWidth + END_PAD > width + 1;

  // Start at the most recent weeks when the map is wider than its box, and stay there while the
  // box is resized or turned, unless the person has scrolled back in time.
  const atEnd = useRef(true);
  // Only the person's own scrolling counts as "scrolled back". A resize also produces scroll
  // events (the browser clamps the position), and those must not stop the map following the end.
  const lastUserScroll = useRef(0);
  const markUserScroll = () => {
    lastUserScroll.current = Date.now();
  };
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el && atEnd.current) el.scrollLeft = el.scrollWidth;
  }, [cell, weeks, width, rows.length]);

  const firstCol = firstDay ? grid.weeks.findIndex((w) => w.days.includes(firstDay)) : -1;
  const monthStartCols = useMemo(() => new Set(grid.months.map((m) => m.col)), [grid.months]);

  const lastObserved = useCallback(
    (row: HeatRow): string => {
      let best: string | null = null;
      for (const d of row.records.keys()) if (d >= grid.start && d <= grid.end && (!best || d > best)) best = d;
      return best ?? grid.end;
    },
    [grid.start, grid.end],
  );

  const rovingDay = (row: HeatRow): string => {
    const f = focusDay[row.provider];
    if (f && f >= grid.start && f <= grid.end) return f;
    if (selected && selected.provider === row.provider && selected.day >= grid.start && selected.day <= grid.end) return selected.day;
    return lastObserved(row);
  };

  const showTip = (el: HTMLElement, provider: ProviderId, day: string) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const r = el.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    const half = 112;
    const left = Math.min(Math.max(r.left - w.left + r.width / 2, half), Math.max(half, w.width - half));
    setHover({ provider, day, left, top: r.top - w.top });
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>, provider: ProviderId, day: string) => {
    let target: string | null = null;
    switch (e.key) {
      case 'ArrowRight':
        target = addDays(day, 7);
        break;
      case 'ArrowLeft':
        target = addDays(day, -7);
        break;
      case 'ArrowDown':
        target = addDays(day, 1);
        break;
      case 'ArrowUp':
        target = addDays(day, -1);
        break;
      case 'Home':
        target = addDays(day, -rowOf(day, grid.weekStart));
        break;
      case 'End':
        target = addDays(day, 6 - rowOf(day, grid.weekStart));
        break;
      case 'PageUp':
        target = addDays(day, -28);
        break;
      case 'PageDown':
        target = addDays(day, 28);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        onSelect({ provider, day });
        return;
      default:
        return;
    }
    e.preventDefault();
    if (target < grid.start) target = grid.start;
    if (target > grid.end) target = grid.end;
    if (target === day) return;
    setFocusDay((f) => ({ ...f, [provider]: target! }));
    cellRefs.current.get(`${provider}|${target}`)?.focus();
  };

  // Rows of the grid are weekdays (what a screen reader walks), cells are weeks.
  const rowIndexes = [0, 1, 2, 3, 4, 5, 6];
  const weekdayAt = (row: number) => (grid.weekStart + row) % 7;

  const hoverRow = hover ? rows.find((r) => r.provider === hover.provider) : undefined;
  const hoverRec = hover && hoverRow ? hoverRow.records.get(hover.day) : undefined;
  const hoverState: CellState | null = hover ? cellState(hover.day, hoverRec, firstDay) : null;

  return (
    <div ref={wrapRef} className="relative min-w-0" data-testid="heatmap" data-metric={metric} data-cell={cell}>
      <div
        ref={scrollerRef}
        className="overflow-x-auto pb-1 pt-1"
        style={{ scrollSnapType: overflowing ? 'x proximity' : undefined, scrollPaddingLeft: LABEL_W }}
        data-testid="heatmap-scroller"
        onWheel={markUserScroll}
        onPointerDown={markUserScroll}
        onTouchStart={markUserScroll}
        onKeyDown={markUserScroll}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (Date.now() - lastUserScroll.current < 1500) atEnd.current = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
          setHover(null);
        }}
      >
        <div style={{ width: innerWidth + END_PAD, paddingRight: END_PAD }}>
          {rows.map((row, rowNo) => {
            const roving = rovingDay(row);
            return (
              <div key={row.provider} className={cx(rowNo > 0 && 'mt-6')} data-testid={`heatmap-${row.provider}`}>
                <div className="sticky left-0 flex w-fit max-w-[88vw] items-center gap-2 pb-1.5">
                  <ProviderLogo provider={row.provider} size={16} />
                  <h4 className="t-label">{row.title}</h4>
                  <span className="text-[12.5px] text-ink-3">{row.subtitle}</span>
                </div>

                {row.empty ? (
                  <p className="sticky left-0 w-fit max-w-[88vw] rounded-lg border border-dashed border-line-strong px-3 py-3 text-[13px] text-ink-2" data-testid={`heatmap-${row.provider}-empty`}>
                    No readings have been recorded for {row.title} yet. Days appear here once its readings are saved.
                  </p>
                ) : (
                  <>
                    {/* month names */}
                    <div className="relative h-[18px]" style={{ marginLeft: LABEL_W }} aria-hidden>
                      {grid.months.map((m) => (
                        <span key={m.col} className="absolute top-0 text-[11.5px] leading-[18px] text-ink-3" style={{ left: m.col * pitch }}>
                          {m.label}
                        </span>
                      ))}
                    </div>
                    {rowNo === 0 && firstCol >= 0 && firstDay && (
                      <div className="relative h-[18px]" style={{ marginLeft: LABEL_W }} data-testid="history-starts-marker" aria-hidden>
                        <span
                          className="absolute top-0 inline-flex items-center gap-1 whitespace-nowrap text-[11.5px] font-medium leading-[18px] text-ink-2"
                          style={firstCol > weeks - 10 ? { right: (weeks - 1 - firstCol) * pitch } : { left: firstCol * pitch }}
                        >
                          History starts here
                          <svg width="9" height="6" viewBox="0 0 9 6" aria-hidden>
                            <path d="M0 0h9L4.5 6z" fill="currentColor" />
                          </svg>
                        </span>
                      </div>
                    )}
                    <div
                      role="grid"
                      aria-label={`${row.title} ${row.subtitle}: ${metric === 'peak' ? 'highest reading' : 'observed increase'} by day, last twelve months`}
                      aria-rowcount={7}
                      aria-colcount={weeks}
                    >
                      {rowIndexes.map((r) => {
                        const dow = weekdayAt(r);
                        const visible = dow === 1 || dow === 3 || dow === 5;
                        return (
                          <div role="row" aria-rowindex={r + 1} key={r} className="flex" style={{ height: pitch }}>
                            <div role="rowheader" className="sticky left-0 z-[1] shrink-0 bg-surface pr-1 text-[11px] leading-none text-ink-3" style={{ width: LABEL_W, height: pitch, lineHeight: `${cell}px` }}>
                              <span className="sr-only">{weekdayName(dow)}</span>
                              {visible && <span aria-hidden>{weekdayShort(dow)}</span>}
                            </div>
                            {grid.weeks.map((w, col) => {
                              const day = w.days[r];
                              if (!day) return null;
                              const rec = row.records.get(day);
                              const state = cellState(day, rec, firstDay);
                              const level = rec ? levelFor(metric, metricValue(rec, metric)) : null;
                              const isSelected = selected?.provider === row.provider && selected.day === day;
                              const snap = r === 0 && (monthStartCols.has(col) || col === weeks - 1);
                              return (
                                <div
                                  key={day}
                                  ref={(el) => {
                                    const k = `${row.provider}|${day}`;
                                    if (el) cellRefs.current.set(k, el);
                                    else cellRefs.current.delete(k);
                                  }}
                                  role="gridcell"
                                  aria-colindex={col + 1}
                                  aria-selected={isSelected}
                                  aria-label={describeDay(day, state, rec, metric, row.composite)}
                                  tabIndex={day === roving ? 0 : -1}
                                  data-testid={`cell-${row.provider}-${day}`}
                                  data-day={day}
                                  data-provider={row.provider}
                                  data-state={state}
                                  data-level={level ?? undefined}
                                  data-value={rec ? metricValue(rec, metric) : undefined}
                                  data-selected={isSelected || undefined}
                                  className={cx(
                                    'shrink-0 cursor-pointer rounded-[3px] hover:outline hover:outline-2 hover:outline-[var(--text-2)]',
                                    'data-[selected=true]:outline data-[selected=true]:outline-2 data-[selected=true]:outline-offset-1 data-[selected=true]:outline-[var(--text)]',
                                  )}
                                  style={{
                                    width: cell,
                                    height: cell,
                                    alignSelf: 'flex-start',
                                    forcedColorAdjust: 'none',
                                    marginRight: col === weeks - 1 ? 0 : GAP,
                                    background: level !== null ? LEVEL_FILL[level] : undefined,
                                    ...(state === 'unobserved' ? UNOBSERVED_STYLE : state === 'before' ? BEFORE_STYLE : null),
                                    scrollSnapAlign: snap ? (col === weeks - 1 ? 'end' : 'start') : undefined,
                                  }}
                                  onClick={() => onSelect({ provider: row.provider, day })}
                                  onKeyDown={(e) => onKeyDown(e, row.provider, day)}
                                  onFocus={(e) => {
                                    setFocusDay((f) => (f[row.provider] === day ? f : { ...f, [row.provider]: day }));
                                    // Keyboard focus shows the same detail as hovering; a tap does not leave a tooltip behind.
                                    if (e.currentTarget.matches(':focus-visible')) showTip(e.currentTarget, row.provider, day);
                                  }}
                                  onBlur={() => setHover(null)}
                                  onPointerEnter={(e: ReactPointerEvent<HTMLElement>) => {
                                    if (e.pointerType === 'mouse') showTip(e.currentTarget, row.provider, day);
                                  }}
                                  onPointerLeave={() => setHover(null)}
                                />
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {hover && hoverState && (
        <div
          role="presentation"
          aria-hidden
          data-testid="heatmap-tooltip"
          className="pointer-events-none absolute z-20 w-max max-w-[224px] -translate-x-1/2 -translate-y-full rounded-lg border border-line-strong bg-surface-3 px-3 py-2 text-[12.5px] leading-snug text-ink shadow-lg"
          style={{ left: hover.left, top: hover.top - 8 }}
        >
          <div className="font-medium">{formatDayShortYear(hover.day)}</div>
          {hoverState === 'observed' && hoverRec ? (
            <div className="mt-0.5 text-ink-2">
              {hoverRow?.composite && <div>{hoverRec.bucketLabel}</div>}
              <div>
                {metric === 'peak' ? (
                  <>
                    Highest reading <span className="t-num font-medium text-ink">{fmtPercent(hoverRec.peak)}</span>
                  </>
                ) : (
                  <>
                    {hoverRec.gain > 0 ? (
                      <>
                        Increase of at least <span className="t-num font-medium text-ink">{fmtNum(hoverRec.gain)}</span> points
                      </>
                    ) : (
                      'No increase seen'
                    )}
                  </>
                )}
              </div>
              <div>
                {hoverRec.samples} reading{hoverRec.samples === 1 ? '' : 's'}
              </div>
            </div>
          ) : (
            <div className="mt-0.5 text-ink-2">{hoverState === 'before' ? 'No readings. Recording had not started.' : 'No readings that day'}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** Legend: five fill steps plus the two kinds of "no data", each with words. */
export function HeatLegend({ metric, labels }: { metric: Metric; labels: [string, string, string, string, string] }) {
  const swatch = 'inline-block size-[14px] shrink-0 rounded-[3px] align-middle [forced-color-adjust:none]';
  return (
    <div data-testid="heatmap-legend" className="mt-4 flex flex-col gap-3 text-[12.5px] text-ink-2 sm:flex-row sm:flex-wrap sm:items-start sm:gap-x-8">
      <div>
        <div className="font-medium text-ink">{metric === 'peak' ? 'Highest reading that day' : 'Observed increase that day (at least)'}</div>
        <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5">
          {([0, 1, 2, 3, 4] as Level[]).map((l) => (
            <li key={l} className="inline-flex items-center gap-1.5" data-testid={`legend-level-${l}`}>
              <span className={swatch} style={{ background: LEVEL_FILL[l] }} aria-hidden />
              {labels[l]}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <div className="font-medium text-ink">Not measured</div>
        <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5">
          <li className="inline-flex items-center gap-1.5" data-testid="legend-unobserved">
            <span className={swatch} style={UNOBSERVED_STYLE} aria-hidden />
            No readings that day
          </li>
          <li className="inline-flex items-center gap-1.5" data-testid="legend-before">
            <span className={swatch} style={BEFORE_STYLE} aria-hidden />
            Before recording started
          </li>
        </ul>
      </div>
    </div>
  );
}
