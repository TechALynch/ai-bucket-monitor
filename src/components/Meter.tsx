import { CircleAlert, CircleDashed, FlaskConical, Hourglass, OctagonX, PencilLine, TriangleAlert } from 'lucide-react';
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
import { PaceChip, paceSummary } from './PaceChip.tsx';
import { Chip, InfoPopover, Tip, cx } from './ui.tsx';

function statusChip(a: Allowance, tone: Tone): ReactNode {
  const s = 'size-3.5';
  if (a.status === 'expired') return <Chip kind="unavailable" icon={<Hourglass className={s} aria-hidden />}>Reset</Chip>;
  if (tone === 'manual') return <Chip kind="manual" icon={<PencilLine className={s} aria-hidden />}>Manual</Chip>;
  if (tone === 'exhausted') return <Chip kind="crit" icon={<OctagonX className={s} aria-hidden />}>Limit reached</Chip>;
  if (tone === 'crit') return <Chip kind="crit" icon={<CircleAlert className={s} aria-hidden />}>Almost out</Chip>;
  if (tone === 'warn') return <Chip kind="warn" icon={<TriangleAlert className={s} aria-hidden />}>Nearing limit</Chip>;
  return null;
}

/** How fresh the number is, and where it came from, in words. Opens a short explanation on tap. */
function SourceNote({ a, now }: { a: Allowance; now: Date }) {
  const ago = a.observedAt ? formatAgo(a.observedAt, now) : null;
  const isManual = a.verification === 'manual';
  const isDemo = a.verification === 'fixture';
  const label = isManual
    ? ago
      ? `Entered by hand · ${ago}`
      : 'Entered by hand'
    : isDemo
      ? `Demo · ${ago ?? 'no reading'}`
      : a.status === 'stale'
        ? `Last reading ${ago ?? 'unknown'}`
        : a.status === 'ok' && ago
          ? `Updated ${ago}`
          : ago
            ? `Reading ${ago}`
            : 'No reading yet';
  const fresh = a.status === 'ok';
  return (
    <InfoPopover
      label={`Where ${a.label} comes from`}
      trigger={
        <button
          type="button"
          className="hit inline-flex items-center gap-1.5 rounded-md text-[12.5px] text-ink-3 underline decoration-dotted underline-offset-4 hover:text-ink-2"
          aria-label={`Source: ${a.source.name}. ${label}.`}
        >
          {isDemo ? (
            <FlaskConical className="size-3.5" aria-hidden />
          ) : isManual ? (
            <PencilLine className="size-3.5" aria-hidden />
          ) : (
            <span aria-hidden className="size-1.5 rounded-full" style={{ background: fresh ? 'var(--ok)' : 'var(--idle)' }} />
          )}
          {label}
        </button>
      }
    >
      <div className="space-y-1.5">
        <div className="font-semibold">{a.source.name}</div>
        <p className="text-ink-2">{a.source.detail}</p>
        {a.observedAt && <p className="text-ink-3">Reading from {formatFull(a.observedAt)}</p>}
        {isManual && (
          <p className="text-ink-3">You typed this number in. Nothing reads it automatically, so it can be out of date.</p>
        )}
        {isDemo && <p className="text-ink-3">Demo data: made-up numbers for trying the dashboard, not your accounts.</p>}
        {a.status === 'stale' && (
          <p className="text-ink-3">This is the last reading received. It is older than expected, so the real number may be different now.</p>
        )}
      </div>
    </InfoPopover>
  );
}

/**
 * One line per bucket for a collapsed card: the name, percent used (or what is left of a balance),
 * a thin bar and when it resets. Unknown stays unknown: a dash and the words, never 0%.
 */
export function MeterCompact({ a, now }: { a: Allowance; now: Date }) {
  const tone = toneFor(a);
  const isBalance = a.windowType === 'balance' || (a.usedPercent === null && a.remaining !== null);
  const resetMs = a.resetsAt ? new Date(a.resetsAt).getTime() - now.getTime() : null;
  const fill = a.usedPercent === null ? 0 : Math.min(100, Math.max(a.usedPercent, a.usedPercent > 0 ? 1.5 : 0));
  const showBar = !(isBalance && a.total === null);
  const isManual = a.verification === 'manual';
  // The full meter says where a number comes from in its source line; this one has room only for
  // the chips, so a value typed in by hand always carries its Manual chip, whatever its tone.
  const flag = (
    <>
      {a.status === 'stale' && (
        <Chip kind="stale" icon={<CircleDashed className="size-3.5" aria-hidden />}>
          Stale
        </Chip>
      )}
      {isManual && tone !== 'manual' && a.status !== 'expired' && (
        <Chip kind="manual" icon={<PencilLine className="size-3.5" aria-hidden />}>
          Manual
        </Chip>
      )}
      {statusChip(a, tone)}
    </>
  );
  const resetPassed = resetMs !== null && resetMs <= 0;
  const figure = isBalance
    ? a.remaining === null
      ? '—'
      : formatAmount(a.remaining, 'count')
    : formatPercent(a.status === 'expired' ? null : a.usedPercent);
  const figureNote = isBalance ? `${a.unit} left` : a.usedPercent === null || a.status === 'expired' ? 'unknown' : 'used';
  const when =
    a.status === 'expired'
      ? 'Waiting for a fresh reading'
      : resetPassed
        ? 'Reset date passed'
        : a.resetsAt && resetMs !== null
          ? `${tone === 'exhausted' ? 'Back in' : 'Resets in'} ${formatDuration(resetMs)}`
          : isBalance && a.total !== null
            ? `${formatAmount(a.used, a.unit)} used of ${formatAmount(a.total, a.unit)}`
            : isManual && a.observedAt
              ? `Entered ${formatAgo(a.observedAt, now)}`
              : null;
  return (
    // Single-column grids sized minmax(0, 1fr), so a long label ("GPT-6 Astra · 5-hour window")
    // is cut short with an ellipsis instead of pushing the figure out of the card.
    <li className="grid min-w-0 grid-cols-1 gap-1.5" data-testid={`compact-${a.id}`} data-tone={tone} data-status={a.status} title={a.label}>
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-[13.5px] font-medium text-ink">{a.label}</span>
          {flag}
        </div>
        <span className="shrink-0 whitespace-nowrap text-right">
          <span className={cx('t-figure text-[19px]', figure === '—' ? 'text-ink-3' : 'text-ink')}>{figure}</span>
          <span className="ml-1 text-[12px] text-ink-3">{figureNote}</span>
        </span>
      </div>
      <div className="flex items-center gap-3">
        {showBar ? (
          <div className="meter-track min-w-12 flex-1" data-size="sm" data-empty={tone === 'empty'} aria-hidden>
            {tone !== 'empty' && <div className="meter-fill" data-tone={tone} data-stale={a.status === 'stale'} style={{ width: `${fill}%` }} />}
          </div>
        ) : (
          <span className="flex-1" />
        )}
        {when && (
          <span className="shrink-0 whitespace-nowrap text-[12.5px] text-ink-3">
            {a.resetsAt && a.status !== 'expired' && !resetPassed ? (
              <time dateTime={a.resetsAt} title={formatFull(a.resetsAt)}>
                {when}
              </time>
            ) : (
              when
            )}
          </span>
        )}
      </div>
    </li>
  );
}

export function Meter({ a, now, action, tools }: { a: Allowance; now: Date; action?: ReactNode; tools?: ReactNode }) {
  const tone = toneFor(a);
  const isBalance = a.windowType === 'balance' || (a.usedPercent === null && a.remaining !== null);
  const elapsed = windowElapsed(a, now);
  const resetMs = a.resetsAt ? new Date(a.resetsAt).getTime() - now.getTime() : null;
  const fill = a.usedPercent === null ? 0 : Math.min(100, Math.max(a.usedPercent, a.usedPercent > 0 ? 1.5 : 0));
  const meterLabel = `${a.label}: ${a.usedPercent === null ? 'usage unknown' : `${formatPercent(a.usedPercent)} used`}`;
  const pace = paceSummary(a, now);
  const projectedTo =
    pace && a.pace && a.usedPercent !== null
      ? pace.state === 'may_reach'
        ? 100
        : Math.min(99, Math.round(a.pace.projectedAtReset ?? a.usedPercent))
      : null;
  const showProjection = projectedTo !== null && a.usedPercent !== null && projectedTo > fill + 1;
  const windowStart =
    elapsed !== null && a.windowMinutes && a.resetsAt ? new Date(new Date(a.resetsAt).getTime() - a.windowMinutes * 60000).toISOString() : null;

  return (
    <div data-testid={`meter-${a.id}`} data-tone={tone} data-status={a.status}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="t-label">{a.label}</h4>
            {a.status === 'stale' && (
              <Chip kind="stale" icon={<CircleDashed className="size-3.5" aria-hidden />}>
                Stale
              </Chip>
            )}
            {statusChip(a, tone)}
            {action}
            {tools}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-ink-3">
            {a.model && a.model !== a.label && <span>{a.model}</span>}
            <SourceNote a={a} now={now} />
          </div>
        </div>
        <div className="shrink-0 text-right">
          {isBalance ? (
            <>
              <div className="t-figure text-[30px] text-ink">{a.remaining === null ? '—' : formatAmount(a.remaining, a.unit === 'usd' ? 'usd' : 'count')}</div>
              <div className="mt-1 text-[12px] text-ink-3">{a.unit === 'usd' ? 'left' : `${a.unit} left`}</div>
            </>
          ) : (
            <>
              <div className={cx('t-figure text-[30px]', a.usedPercent === null ? 'text-ink-3' : 'text-ink')}>{formatPercent(a.usedPercent)}</div>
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
              {windowStart && elapsed !== null && (
                <div className="text-ink-2">
                  {Math.round(elapsed * 100)}% of this window has passed (started {formatTime(windowStart)}).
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
            aria-valuetext={
              a.usedPercent === null
                ? 'Unknown'
                : `${formatPercent(a.usedPercent)} used${elapsed !== null ? `, ${Math.round(elapsed * 100)}% of the window has passed` : ''}`
            }
            tabIndex={0}
          >
            {tone !== 'empty' && <div className="meter-fill" data-tone={tone} data-stale={a.status === 'stale'} style={{ width: `${fill}%` }} />}
            {showProjection && (
              <span
                className="meter-proj"
                data-testid={`proj-${a.id}`}
                style={{ left: `${fill}%`, width: `${Math.max(0, projectedTo! - fill)}%` }}
                aria-hidden
              />
            )}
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
      {pace && (
        <div className="mt-2.5">
          <PaceChip a={a} now={now} />
        </div>
      )}
      {(a.reason || (a.note && !isBalance)) && <p className="mt-2 text-[12.5px] leading-snug text-ink-3">{a.reason ?? a.note}</p>}
    </div>
  );
}
