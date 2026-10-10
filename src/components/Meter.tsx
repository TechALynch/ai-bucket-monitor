import { CircleAlert, CircleDashed, Hourglass, OctagonX, PencilLine, TriangleAlert, FlaskConical } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Allowance } from '../../shared/types.ts';
import {
  formatAgo,
  formatAmount,
  formatDuration,
  formatFull,
  formatPercent,
  formatTime,
  formatWhen,
  toneFor,
  windowElapsed,
  type Tone,
} from '../lib/format.ts';
import { Tip, cx } from './ui.tsx';

function Tag({ icon, children, color }: { icon: ReactNode; children: ReactNode; color: string }) {
  return (
    <span
      className="inline-flex h-[22px] items-center gap-1 rounded-full border border-line px-2 text-[12px] font-medium text-ink-2"
      style={{ background: `color-mix(in oklab, ${color} 12%, transparent)` }}
    >
      <span style={{ color }} className="inline-flex">
        {icon}
      </span>
      {children}
    </span>
  );
}

function statusTag(a: Allowance, tone: Tone): ReactNode {
  const s = 'size-3.5';
  if (a.status === 'expired') return <Tag icon={<Hourglass className={s} />} color="var(--idle)">Reset</Tag>;
  if (tone === 'manual') return <Tag icon={<PencilLine className={s} />} color="var(--manual)">Manual</Tag>;
  if (tone === 'exhausted') return <Tag icon={<OctagonX className={s} />} color="var(--crit)">Limit reached</Tag>;
  if (tone === 'crit') return <Tag icon={<CircleAlert className={s} />} color="var(--crit)">Almost out</Tag>;
  if (tone === 'warn') return <Tag icon={<TriangleAlert className={s} />} color="var(--warn)">Nearing limit</Tag>;
  return null;
}

function FreshnessChip({ a, now }: { a: Allowance; now: Date }) {
  const fresh = a.status === 'ok';
  const isFixture = a.verification === 'fixture';
  const label = a.observedAt ? formatAgo(a.observedAt, now) : 'no reading';
  return (
    <Tip
      content={
        <div className="space-y-1">
          <div className="font-medium">{a.source.name}</div>
          <div className="text-ink-2">{a.source.detail}</div>
          {a.observedAt && <div className="text-ink-3">Reading from {formatFull(a.observedAt)}</div>}
        </div>
      }
    >
      <button
        type="button"
        className="inline-flex items-center gap-1.5 rounded-md px-1 text-[12px] text-ink-3 hover:text-ink-2"
        aria-label={`Source: ${a.source.name}. Reading ${label}.`}
      >
        {isFixture ? (
          <FlaskConical className="size-3.5" aria-hidden />
        ) : (
          <span
            aria-hidden
            className="size-1.5 rounded-full"
            style={{ background: fresh ? 'var(--ok)' : 'var(--idle)' }}
          />
        )}
        {label}
      </button>
    </Tip>
  );
}

export function Meter({ a, now, action }: { a: Allowance; now: Date; action?: ReactNode }) {
  const tone = toneFor(a);
  const isBalance = a.windowType === 'balance' || (a.usedPercent === null && a.remaining !== null);
  const elapsed = windowElapsed(a, now);
  const resetMs = a.resetsAt ? new Date(a.resetsAt).getTime() - now.getTime() : null;
  const fill = a.usedPercent === null ? 0 : Math.min(100, Math.max(a.usedPercent, a.usedPercent > 0 ? 1.5 : 0));
  const meterLabel = `${a.label}: ${a.usedPercent === null ? 'usage unknown' : `${formatPercent(a.usedPercent)} used`}`;

  return (
    <div className="py-4 first:pt-1" data-testid={`meter-${a.id}`} data-tone={tone} data-status={a.status}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="text-[14.5px] font-semibold text-ink">{a.label}</h4>
            {a.status === 'stale' && (
              <Tag icon={<CircleDashed className="size-3.5" />} color="var(--idle)">
                Stale
              </Tag>
            )}
            {statusTag(a, tone)}
            {action}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-3">
            {a.model && a.model !== a.label && <span>{a.model}</span>}
            <FreshnessChip a={a} now={now} />
          </div>
        </div>
        <div className="shrink-0 text-right">
          {isBalance ? (
            <>
              <div className="t-figure text-[30px] text-ink">{a.remaining === null ? '—' : formatAmount(a.remaining, 'count')}</div>
              <div className="mt-1 text-[12px] text-ink-3">{a.unit} left</div>
            </>
          ) : (
            <>
              <div className={cx('t-figure text-[30px]', a.usedPercent === null ? 'text-ink-3' : 'text-ink')}>
                {formatPercent(a.usedPercent)}
              </div>
              <div className="mt-1 text-[12px] text-ink-3">used</div>
            </>
          )}
        </div>
      </div>

      {!(isBalance && a.total === null) && (
        <Tip
          content={
            <div className="space-y-0.5">
              <div>{meterLabel}</div>
              {elapsed !== null && a.windowMinutes && (
                <div className="text-ink-2">
                  {Math.round(elapsed * 100)}% of this window has passed (started{' '}
                  {formatTime(new Date(new Date(a.resetsAt!).getTime() - a.windowMinutes * 60000).toISOString())}).
                </div>
              )}
            </div>
          }
        >
          <div
            className="meter-track mt-3"
            data-empty={tone === 'empty'}
            role="meter"
            aria-label={meterLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={a.usedPercent ?? undefined}
            aria-valuetext={a.usedPercent === null ? 'Unknown' : `${formatPercent(a.usedPercent)} used`}
            tabIndex={0}
          >
            {tone !== 'empty' && <div className="meter-fill" data-tone={tone} data-stale={a.status === 'stale'} style={{ width: `${fill}%` }} />}
            {elapsed !== null && tone !== 'empty' && <span className="meter-tick" style={{ left: `${elapsed * 100}%` }} aria-hidden />}
          </div>
        </Tip>
      )}

      <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px]">
        <span className="text-ink-2">
          {a.status === 'expired'
            ? 'Waiting for a fresh reading'
            : isBalance
              ? a.note ?? (a.total !== null ? `${formatAmount(a.used, a.unit)} used of ${formatAmount(a.total, a.unit)}` : 'Balance')
              : a.remainingPercent !== null
                ? a.unit === 'percent' || a.remaining === null
                  ? `${formatPercent(a.remainingPercent)} left`
                  : `${formatAmount(a.remaining, a.unit)} left of ${formatAmount(a.total, a.unit)}`
                : 'Remaining unknown'}
        </span>
        {a.resetsAt && resetMs !== null && (
          <span className="text-ink-3">
            {a.status === 'expired' ? (
              <>Reset {formatWhen(a.resetsAt, now)}</>
            ) : (
              <>
                {tone === 'exhausted' ? 'Available again in ' : 'Resets in '}
                <span className={cx('t-num font-medium', tone === 'exhausted' ? 'text-ink' : 'text-ink-2')}>{formatDuration(resetMs)}</span>
                <time dateTime={a.resetsAt} className="ml-2" title={formatFull(a.resetsAt)}>
                  {formatWhen(a.resetsAt, now)}
                </time>
              </>
            )}
          </span>
        )}
      </div>
      {(a.reason || (a.note && !isBalance)) && (
        <p className="mt-1.5 text-[12.5px] leading-snug text-ink-3">{a.reason ?? a.note}</p>
      )}
    </div>
  );
}
