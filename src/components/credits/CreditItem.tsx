import { CircleDashed, FlaskConical, Hourglass, PencilLine } from 'lucide-react';
import type { Allowance } from '../../../shared/types.ts';
import { formatAgo, formatFull, formatWhen } from '../../lib/format.ts';
import { Chip, cx } from '../ui.tsx';
import { describeCredit, resetWord } from './model.ts';

/**
 * One balance or spend amount, in its own unit. It says where the number came from and how old it
 * is, and it draws a bar only when a total (or a share of the limit) is known.
 */
export function CreditItem({ a, now, demo }: { a: Allowance; now: Date; demo: boolean }) {
  const f = describeCredit(a);
  const manual = a.verification === 'manual';
  const stale = a.status === 'stale';
  const expired = a.status === 'expired';
  const noValue = f.kind === 'unknown';
  const fixture = demo || a.verification === 'fixture';
  const resetMs = a.resetsAt ? new Date(a.resetsAt).getTime() - now.getTime() : null;
  const small = 'size-3.5';
  // The big number and its caption already say it all when there is no total or period to add.
  const redundant = f.summary.toLowerCase() === `${f.figure} ${f.caption}`.toLowerCase();

  return (
    <li
      className="py-4 first:pt-1 last:pb-2"
      data-testid={`credit-${a.id}`}
      data-kind={f.kind}
      data-status={a.status}
      data-unit={a.unit}
      data-manual={manual || undefined}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="t-label">{a.label}</h4>
            {manual && (
              <Chip kind="manual" icon={<PencilLine className={small} aria-hidden />} data-testid="tag-manual">
                Manual
              </Chip>
            )}
            {stale && (
              <Chip kind="stale" icon={<CircleDashed className={small} aria-hidden />} data-testid="tag-stale">
                Stale
              </Chip>
            )}
            {expired && (
              <Chip kind="unavailable" icon={<Hourglass className={small} aria-hidden />} data-testid="tag-reset">
                Reset
              </Chip>
            )}
            {fixture && !manual && (
              <Chip kind="demo" icon={<FlaskConical className={small} aria-hidden />} data-testid="tag-demo">
                Demo
              </Chip>
            )}
          </div>
          <p className="t-meta mt-0.5">{a.product}</p>
        </div>
        <div className="shrink-0 text-right">
          <div className={cx('t-figure text-[28px]', noValue ? 'text-ink-3' : 'text-ink')} data-testid="credit-figure">
            {f.figure}
          </div>
          <div className="t-meta mt-1 max-w-[9.5rem] leading-tight">{f.caption}</div>
        </div>
      </div>

      {f.bar !== null && (
        <div
          className="meter-track mt-3"
          role="meter"
          aria-label={`${a.label}: ${f.summary}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={f.bar}
          aria-valuetext={f.summary}
          tabIndex={0}
          data-testid="credit-bar"
        >
          <div
            className="meter-fill"
            data-tone={manual ? 'manual' : 'ok'}
            data-stale={stale}
            style={{ width: `${f.bar > 0 ? Math.max(f.bar, 1.5) : 0}%` }}
          />
        </div>
      )}

      {(expired || !redundant) && (
        <p className="mt-3 text-[13.5px] text-ink-2" data-testid="credit-summary">
          {expired ? 'Waiting for a fresh reading.' : f.summary}
        </p>
      )}

      <p className="t-meta mt-2 flex flex-wrap items-center gap-x-3 gap-y-0.5" data-testid="credit-source">
        <span>
          Source: <span className="text-ink-2">{a.source.name}</span>
        </span>
        <span>
          {a.observedAt ? (
            <>
              {manual ? 'Entered by hand' : stale ? 'Last reading' : demo || a.verification === 'fixture' ? 'Demo reading' : 'Reading'}{' '}
              <time dateTime={a.observedAt} title={formatFull(a.observedAt)}>
                {formatAgo(a.observedAt, now)}
              </time>
            </>
          ) : (
            'No reading time reported'
          )}
        </span>
        {a.resetsAt && resetMs !== null && !expired && (
          <span>
            {resetWord(a)}{' '}
            <time dateTime={a.resetsAt} title={formatFull(a.resetsAt)}>
              {formatWhen(a.resetsAt, now)}
            </time>
          </span>
        )}
      </p>

      {(a.reason || a.note) && (
        <p className="t-meta mt-2" data-testid="credit-note">
          {a.reason ?? a.note}
        </p>
      )}
      {a.reason && a.note && a.reason !== a.note && <p className="t-meta mt-1">{a.note}</p>}
    </li>
  );
}
