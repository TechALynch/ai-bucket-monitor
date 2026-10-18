import { ArrowDown, ArrowUp, Equal, Minus } from 'lucide-react';
import type { WeeklyBucketSummary, WeeklySummary } from '../../../shared/types.ts';
import { ProviderLogo } from '../ProviderLogo.tsx';
import { PROVIDER_NAME, fmtNum, fmtPercent, formatDayMedium, formatDayShort } from './model.ts';

type Dir = 'up' | 'down' | 'same' | 'none';

/** A change in words and an arrow, never colour alone. Higher use is not "bad": no red or green. */
function Change({ dir, text, testId }: { dir: Dir; text: string; testId?: string }) {
  const Icon = dir === 'up' ? ArrowUp : dir === 'down' ? ArrowDown : dir === 'same' ? Equal : Minus;
  return (
    <span className="t-meta mt-1 inline-flex items-start gap-1 !text-ink-2" data-testid={testId} data-dir={dir}>
      <Icon className="mt-[3px] size-3.5 shrink-0" aria-hidden />
      <span>{text}</span>
    </span>
  );
}

function compare(now: number, prev: number, unit: (n: number) => string, noun: [string, string]): { dir: Dir; text: string } {
  const diff = Math.round((now - prev) * 10) / 10;
  if (diff === 0) return { dir: 'same', text: `Same as the 7 days before (${unit(prev)})` };
  const size = Math.abs(diff);
  const word = size === 1 ? noun[0] : noun[1];
  return diff > 0
    ? { dir: 'up', text: `Up ${fmtNum(size)} ${word} from ${unit(prev)}` }
    : { dir: 'down', text: `Down ${fmtNum(size)} ${word} from ${unit(prev)}` };
}

const POINTS: [string, string] = ['point', 'points'];
const DAYS: [string, string] = ['day', 'days'];
const RESETS: [string, string] = ['reset', 'resets'];

function Metric({ label, value, change, testId }: { label: string; value: React.ReactNode; change: { dir: Dir; text: string }; testId: string }) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <dt className="t-meta">{label}</dt>
      <dd className="mt-0.5">
        <div className="text-[17px] font-semibold leading-tight text-ink">{value}</div>
        <Change dir={change.dir} text={change.text} testId={`${testId}-change`} />
      </dd>
    </div>
  );
}

function Bucket({ b }: { b: WeeklyBucketSummary }) {
  const hasPrev = b.previousDaysObserved > 0;
  const hasNow = b.daysObserved > 0;
  const none = { dir: 'none' as Dir, text: 'No readings the 7 days before, so no comparison' };

  const peakChange =
    b.peak !== null && b.previousPeak !== null
      ? compare(b.peak, b.previousPeak, fmtPercent, POINTS)
      : b.peak === null && b.previousPeak !== null
        ? { dir: 'none' as Dir, text: `No readings in the last 7 days. The 7 days before peaked at ${fmtPercent(b.previousPeak)}` }
        : none;
  const daysChange = compare(b.daysObserved, b.previousDaysObserved, (n) => `${n} of 7`, DAYS);
  const activeChange = hasPrev && hasNow ? compare(b.activeDays, b.previousActiveDays, (n) => String(n), DAYS) : none;
  const resetChange = hasPrev && hasNow ? compare(b.resets, b.previousResets, (n) => String(n), RESETS) : none;

  return (
    <li className="inset p-4" data-testid={`weekly-${b.allowanceId}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h5 className="t-label">{b.label}</h5>
        <p className="t-meta">
          Busiest day: <span className="text-ink-2">{b.busiestDay ? formatDayShort(b.busiestDay) : 'no rise seen'}</span>
        </p>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-5 gap-y-4 xl:grid-cols-4">
        <Metric
          testId="weekly-peak"
          label="Highest reading"
          value={b.peak === null ? <span className="text-[14px] font-medium text-ink-2">No readings</span> : <span className="t-num">{fmtPercent(b.peak)}</span>}
          change={peakChange}
        />
        <Metric
          testId="weekly-days"
          label="Days with readings"
          value={
            <>
              <span className="t-num">{b.daysObserved}</span>
              <span className="text-[13.5px] font-normal text-ink-3"> of 7</span>
            </>
          }
          change={daysChange}
        />
        <Metric
          testId="weekly-active"
          label="Days use went up"
          value={hasNow ? <span className="t-num">{b.activeDays}</span> : <span className="text-[14px] font-medium text-ink-2">Unknown</span>}
          change={activeChange}
        />
        <Metric
          testId="weekly-resets"
          label="Resets seen"
          value={hasNow ? <span className="t-num">{b.resets}</span> : <span className="text-[14px] font-medium text-ink-2">Unknown</span>}
          change={resetChange}
        />
      </dl>
    </li>
  );
}

/** Last 7 days compared with the 7 days before, from the daily history. Percentages of each limit only. */
export function WeeklySummaryCard({ data }: { data: WeeklySummary }) {
  const range = (from: string, to: string) => `${formatDayMedium(from)} to ${formatDayMedium(to)}`;
  return (
    <div data-testid="weekly-summary">
      <p className="t-meta">
        <span className="font-medium text-ink-2">Last 7 days</span> ({range(data.from, data.to)}) compared with the{' '}
        <span className="font-medium text-ink-2">7 days before</span> ({range(data.previousFrom, data.previousTo)}). Readings on{' '}
        <span className="t-num" data-testid="weekly-days-with-data">
          {data.daysWithData}
        </span>{' '}
        of the last 7 days.
      </p>

      {data.providers.length === 0 ? (
        <p className="t-body mt-4 rounded-xl border border-dashed border-line-strong px-4 py-3.5" data-testid="weekly-empty">
          No readings were recorded in these two weeks, so there is nothing to compare yet.
        </p>
      ) : (
        <div className="mt-4 grid gap-6">
          {data.providers.map((p) => (
            <section key={p.provider} aria-label={`${PROVIDER_NAME[p.provider]} weekly summary`} data-testid={`weekly-provider-${p.provider}`}>
              <div className="flex items-center gap-2">
                <ProviderLogo provider={p.provider} size={16} />
                <h4 className="t-label">{PROVIDER_NAME[p.provider]}</h4>
              </div>
              <ul className="mt-2 grid gap-3">
                {p.buckets.map((b) => (
                  <Bucket key={b.allowanceId} b={b} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {data.notes.length > 0 && (
        <ul className="t-meta mt-4 space-y-1" data-testid="weekly-notes">
          {data.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
