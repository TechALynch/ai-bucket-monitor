import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import { Chip } from '../ui.tsx';
import {
  SPARSE_READINGS,
  fmtPercent,
  fmtPoints,
  formatDayLong,
  formatDayMediumYear,
  type BucketDay,
  type CellState,
  type MapRecord,
} from './model.ts';

function Figure({ label, children, hint, testId }: { label: string; children: React.ReactNode; hint?: string; testId?: string }) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <dt className="t-meta">{label}</dt>
      <dd className="mt-0.5">
        <div className="text-[15px] font-medium text-ink">{children}</div>
        {hint && <p className="t-meta mt-0.5">{hint}</p>}
      </dd>
    </div>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What one selected day recorded. It sits under the map so a tap or the keyboard gets everything a
 * hover would, and it is the only place the full figures are spelled out.
 */
export function DayDetail({
  day,
  providerName,
  state,
  record,
  breakdown,
  composite,
  firstDay,
  today,
  canPrev,
  canNext,
  onMove,
}: {
  day: string | null;
  providerName: string;
  state: CellState;
  record: MapRecord | undefined;
  breakdown: BucketDay[];
  /** Several buckets were compared: the headline figures come from the busiest one. */
  composite: boolean;
  firstDay: string | null;
  today: string;
  canPrev: boolean;
  canNext: boolean;
  onMove: (delta: -1 | 1) => void;
}) {
  if (!day) {
    return (
      <div
        data-testid="day-detail"
        data-empty="true"
        className="t-body mt-5 rounded-xl border border-dashed border-line-strong px-4 py-3.5"
      >
        <span className="inline-flex items-start gap-2">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>Select a day on the calendar to see its readings. On a touch screen, tap a square.</span>
        </span>
      </div>
    );
  }
  const navButton =
    'inline-flex min-h-[40px] items-center gap-1 rounded-[var(--radius-ctl)] border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:text-ink disabled:opacity-40 sm:min-h-[36px]';
  const others = breakdown.filter((b) => b.record !== null && b.allowanceId !== record?.bucketId);

  return (
    <div
      data-testid="day-detail"
      data-day={day}
      data-state={state}
      aria-live="polite"
      className="inset mt-5 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h4 className="t-section" data-testid="day-detail-date">
              {formatDayLong(day)}
            </h4>
            {day === today && <Chip kind="neutral">Today</Chip>}
            {firstDay === day && <Chip kind="neutral">History starts here</Chip>}
          </div>
          <p className="t-meta mt-0.5">
            {providerName}
            {composite && record ? ` · busiest bucket: ${record.bucketLabel}` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={navButton} disabled={!canPrev} onClick={() => onMove(-1)} data-testid="day-prev">
            <ChevronLeft className="size-4" aria-hidden /> Previous day
          </button>
          <button type="button" className={navButton} disabled={!canNext} onClick={() => onMove(1)} data-testid="day-next">
            Next day <ChevronRight className="size-4" aria-hidden />
          </button>
        </div>
      </div>

      {state !== 'observed' || !record ? (
        <div className="t-body mt-3" data-testid="day-detail-missing">
          <p className="font-medium text-ink">No readings that day.</p>
          <p className="mt-1">
            {state === 'before'
              ? `This is before the first day this PC recorded${firstDay ? ` (${formatDayMediumYear(firstDay)})` : ''}, so there is nothing to show yet.`
              : 'The monitor was not running, or the provider was not reporting. This is not zero use: nothing was recorded, so the real use that day is unknown.'}
          </p>
        </div>
      ) : (
        <>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            <Figure label="Highest reading" testId="detail-peak">
              <span className="t-num">{fmtPercent(record.peak)}</span> <span className="text-[13px] font-normal text-ink-3">used</span>
            </Figure>
            <Figure label="Observed increase" testId="detail-gain" hint={record.gain > 0 ? 'A lower bound. Use between readings is not seen.' : undefined}>
              {record.gain > 0 ? (
                <>
                  <span className="text-[13px] font-normal text-ink-3">at least </span>
                  <span className="t-num">{fmtPoints(record.gain)}</span>
                </>
              ) : (
                <span className="text-[13.5px] font-normal text-ink-2">None seen between readings</span>
              )}
            </Figure>
            <Figure label="Readings that day" testId="detail-samples">
              <span className="t-num">{record.samples}</span>
            </Figure>
            <Figure label="Resets seen" testId="detail-resets">
              <span className="t-num">{record.resets}</span>
            </Figure>
          </dl>
          {record.samples < SPARSE_READINGS && (
            <p
              data-testid="sparse-note"
              className="t-body mt-3 rounded-lg border border-line px-3 py-2"
            >
              Only {plural(record.samples, 'reading')} {record.samples === 1 ? 'was' : 'were'} recorded this day, so the highest reading may be lower than the real peak and
              the increase understates use.
            </p>
          )}
          {record.resets > 0 && (
            <p className="t-meta mt-2">A reset is a large drop between readings, which means the limit's window started over.</p>
          )}
          {composite && others.length > 0 && (
            <div className="mt-4 border-t border-line pt-3" data-testid="detail-others">
              <h5 className="t-meta font-medium !text-ink-2">Other buckets that day</h5>
              <ul className="mt-1.5 grid gap-1.5">
                {others.map((b) => (
                  <li key={b.allowanceId} className="t-body">
                    <span className="font-medium text-ink">{b.label}</span>
                    <span className="text-ink-3">
                      {' '}
                      · highest {fmtPercent(b.record!.peak)}
                      {b.record!.gain > 0 ? ` · increase at least ${fmtPoints(b.record!.gain)}` : ''} · {plural(b.record!.samples, 'reading')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
