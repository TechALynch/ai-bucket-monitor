import { Gauge, TrendingUp } from 'lucide-react';
import type { Allowance, PaceEstimate } from '../../shared/types.ts';
import { formatDuration, formatWhen } from '../lib/format.ts';
import { Chip, InfoPopover } from './ui.tsx';

const CONFIDENCE_WORDS: Record<PaceEstimate['confidence'], string> = {
  low: 'low confidence',
  medium: 'medium confidence',
  high: 'high confidence',
};

const CONFIDENCE_EXPLAINED: Record<PaceEstimate['confidence'], string> = {
  low: 'Low: it is based on a short stretch or only a few readings, or it is looking a long way ahead.',
  medium: 'Medium: a fair amount of recent readings, but use can change quickly.',
  high: 'High: many readings over a longer stretch, and the reset is not far off.',
};

/** "2:40 PM", "tomorrow 9:00 AM", "Sat 9:00 AM": reads naturally after "about". */
function phrase(iso: string, now: Date): string {
  return formatWhen(iso, now).replace(/^Tomorrow/, 'tomorrow');
}

export interface PaceSummary {
  state: 'may_reach' | 'on_track';
  text: string;
  qualifier: string;
}

/**
 * What to say about a window's pace, or null for nothing: no estimate, an idle window, a value
 * that is not current, or an estimate that the clock has already overtaken (the next reading
 * replaces it within a minute or so).
 */
export function paceSummary(a: Allowance, now: Date): PaceSummary | null {
  const pace = a.pace;
  if (!pace || pace.state === 'idle') return null;
  if (a.status !== 'ok' || a.verification === 'manual' || a.usedPercent === null) return null;
  if (a.resetsAt && new Date(a.resetsAt).getTime() <= now.getTime()) return null;
  const qualifier = `estimate, ${CONFIDENCE_WORDS[pace.confidence]}`;
  if (pace.state === 'may_reach') {
    if (!pace.projectedFullAt) return null;
    if (new Date(pace.projectedFullAt).getTime() <= now.getTime() - 60_000) return null;
    return { state: 'may_reach', text: `May fill about ${phrase(pace.projectedFullAt, now)}`, qualifier };
  }
  const text =
    pace.projectedAtReset !== null && Number.isFinite(pace.projectedAtReset)
      ? `On pace to reach ${Math.min(99, Math.max(Math.round(a.usedPercent), Math.round(pace.projectedAtReset)))}% by reset`
      : 'Using it at a steady pace';
  return { state: 'on_track', text, qualifier };
}

export function PaceChip({ a, now }: { a: Allowance; now: Date }) {
  const summary = paceSummary(a, now);
  const pace = a.pace;
  if (!summary || !pace) return null;
  const mayReach = summary.state === 'may_reach';
  const Icon = mayReach ? TrendingUp : Gauge;
  const lookedAt = pace.basedOnMinutes > 0 ? formatDuration(pace.basedOnMinutes * 60000) : null;

  return (
    <InfoPopover
      label={`Pace estimate for ${a.label}`}
      trigger={
        <button
          type="button"
          data-testid={`pace-${a.id}`}
          data-pace-state={pace.state}
          data-confidence={pace.confidence}
          className="chip chip-wrap"
          data-kind="estimate"
          style={mayReach ? { ['--chip' as string]: 'var(--warn)' } : undefined}
        >
          <Icon className="size-3.5" aria-hidden />
          <span>
            {summary.text}
            <span className="text-ink-3"> · {summary.qualifier}</span>
          </span>
        </button>
      }
    >
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Chip kind="estimate" icon={<Icon className="size-3.5" aria-hidden />}>
            Estimate
          </Chip>
          <span className="font-semibold">{a.label}</span>
        </div>
        <p className="text-ink-2">
          {mayReach && pace.projectedFullAt
            ? `At the recent pace this window may fill about ${phrase(pace.projectedFullAt, now)}${a.resetsAt ? `, before it resets at ${phrase(a.resetsAt, now)}` : ''}.`
            : pace.projectedAtReset !== null
              ? `At the recent pace this window would be about ${Math.min(99, Math.round(pace.projectedAtReset))}% used by its reset${a.resetsAt ? ` at ${phrase(a.resetsAt, now)}` : ''}.`
              : 'Use has been steady lately.'}
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
          <dt className="text-ink-3">Recent pace</dt>
          <dd className="t-num text-ink">about {pace.ratePerHour}% of the window per hour</dd>
          {lookedAt && (
            <>
              <dt className="text-ink-3">Looked at</dt>
              <dd className="text-ink">the last {lookedAt}</dd>
            </>
          )}
          <dt className="text-ink-3">Readings used</dt>
          <dd className="t-num text-ink">{pace.samples}</dd>
        </dl>
        <p className="text-[12.5px] text-ink-2">{CONFIDENCE_EXPLAINED[pace.confidence]}</p>
        <p className="border-t border-line pt-2.5 text-[12.5px] text-ink-3">
          This is an estimate worked out from this dashboard&apos;s own recent readings. It is not a promise: using it more or less
          than you just did changes it, and a reset starts a new window.
        </p>
      </div>
    </InfoPopover>
  );
}
