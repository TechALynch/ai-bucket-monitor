import { useId, useState } from 'react';
import { ChevronDown, Scale } from 'lucide-react';
import type { ProviderId, Recommendation as RecommendationData, RecommendationRow } from '../../shared/types.ts';
import { formatPercent, formatWhen } from '../lib/format.ts';
import { ProviderLogo } from './ProviderLogo.tsx';
import { Chip, cx } from './ui.tsx';

const NAMES: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini', grok: 'Grok' };

function Badge({ provider, large }: { provider: ProviderId; large?: boolean }) {
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-[10px] border border-line bg-surface-2',
        large ? 'size-10' : 'size-8',
      )}
    >
      <ProviderLogo provider={provider} size={large ? 21 : 17} />
    </span>
  );
}

// Always visible. The server sends this as the first caveat; this wording is the fallback so the
// comparison can never be shown without saying it isn't like-for-like.
const FALLBACK_CAVEAT =
  "Each provider's limits are a different size and aren't interchangeable. This compares how much is left in each one's tightest window, not tokens or messages.";

function RankRow({ row, now, top }: { row: RecommendationRow; now: Date; top: boolean }) {
  return (
    <li
      className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
      data-testid={`rank-${row.provider}`}
      data-reliable={row.reliable}
    >
      <Badge provider={row.provider} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[14px] font-semibold text-ink">{NAMES[row.provider]}</span>
          {top && <Chip kind="live">Most room</Chip>}
          {row.reliable ? <Chip kind="live">Current reading</Chip> : <Chip kind="stale">Not current</Chip>}
        </div>
        <p className="mt-1 text-[13px] text-ink-2">
          {row.headroomPercent === null ? (
            'No usable reading yet.'
          ) : (
            <>
              <span className="t-num font-medium text-ink">{formatPercent(row.headroomPercent)} left</span>
              {row.bindingLabel ? <> in its {row.bindingLabel.toLowerCase()}</> : null}
              {row.resetsAt ? <span className="text-ink-3"> · resets {formatWhen(row.resetsAt, now)}</span> : null}
            </>
          )}
        </p>
        {row.note && <p className="mt-0.5 text-[12.5px] leading-snug text-ink-3">{row.note}</p>}
      </div>
      {row.headroomPercent !== null && (
        <div
          aria-hidden
          className="col-span-2 mt-1 h-1.5 w-full overflow-hidden rounded-full bg-track sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:mt-2 sm:w-28"
        >
          <div
            className={cx('h-full rounded-full', row.reliable ? 'bg-ok' : 'bg-idle')}
            style={{ width: `${Math.max(0, Math.min(100, row.headroomPercent))}%` }}
          />
        </div>
      )}
    </li>
  );
}

/**
 * "Which provider has the most room right now?" A pointer, never a verdict: it always says that
 * providers' limits aren't comparable, and says "not current" for readings that are stale.
 */
export function Recommendation({ rec, now }: { rec: RecommendationData; now: Date }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const comparability = rec.caveats[0] ?? FALLBACK_CAVEAT;
  const otherCaveats = rec.caveats.slice(1);
  const lead = rec.provider !== null ? rec.reasons[0] : null;

  return (
    <section
      aria-labelledby="rec-title"
      data-testid="recommendation"
      data-provider={rec.provider ?? 'none'}
      className={cx('card p-5', rec.provider === null && 'border-dashed')}
    >
      <div className="flex items-start gap-3.5">
        {rec.provider ? (
          <Badge provider={rec.provider} large />
        ) : (
          <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-[10px] border border-line bg-surface-2 text-ink-3">
            <Scale className="size-5" aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="t-eyebrow">Where to spend next</p>
          <h2 id="rec-title" className="t-title mt-0.5" data-testid="recommendation-title">
            {rec.title}
          </h2>
          {lead && <p className="t-body mt-1">{lead}</p>}
          <p className="t-meta mt-2" data-testid="recommendation-caveat">
            {comparability}
          </p>
        </div>
      </div>

      <div className="mt-3 border-t border-line pt-1">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={panelId}
          className="group -ml-1 inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-1 text-[13px] font-medium text-ink-2 hover:text-ink"
        >
          Why?
          <ChevronDown className={cx('size-4 transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
        {open && (
          <div id={panelId} className="max-w-[760px] pb-1 pt-1" data-testid="recommendation-why">
            {rec.reasons.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-[13.5px] leading-relaxed text-ink-2">
                {rec.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
            <h3 className="t-eyebrow mt-4">Every provider, tightest window first</h3>
            <ol className="mt-1 divide-y divide-[var(--line)]">
              {rec.ranking.map((row, i) => (
                <RankRow key={row.provider} row={row} now={now} top={i === 0 && rec.provider === row.provider} />
              ))}
            </ol>
            {otherCaveats.length > 0 && (
              <>
                <h3 className="t-eyebrow mt-3">Worth knowing</h3>
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-ink-3">
                  {otherCaveats.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
