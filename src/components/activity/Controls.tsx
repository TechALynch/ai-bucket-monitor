import { ToggleGroup } from 'radix-ui';
import type { ProviderId } from '../../../shared/types.ts';
import { cx } from '../ui.tsx';
import { METRIC_LABEL, PROVIDER_NAME, PROVIDER_ORDER, type Metric } from './model.ts';

export type ProviderFilter = 'all' | ProviderId;

/** One segmented control. Radix gives it radio semantics and arrow-key movement. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
  testId,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
  className?: string;
  testId?: string;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      aria-label={label}
      data-testid={testId}
      className={cx('inline-flex flex-wrap gap-0.5 rounded-[12px] border border-line bg-surface-2 p-[3px]', className)}
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          className="relative inline-flex min-h-[40px] items-center rounded-[9px] px-3.5 text-[13.5px] font-medium text-ink-2 hover:text-ink data-[state=on]:bg-surface-3 data-[state=on]:font-semibold data-[state=on]:text-ink data-[state=on]:shadow-[0_0_0_1px_var(--line-strong)] data-[state=on]:after:absolute data-[state=on]:after:inset-x-3.5 data-[state=on]:after:bottom-[3px] data-[state=on]:after:h-0.5 data-[state=on]:after:rounded data-[state=on]:after:bg-[var(--ok)] data-[state=on]:after:content-[''] sm:min-h-[36px]"
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

const METRIC_HELP: Record<Metric, string> = {
  peak: 'The highest percentage of the limit that this bucket showed on that day. It is exactly what was read, not an estimate.',
  gain: 'How many percentage points of the limit use rose between readings that day, added up. Use between readings, or while this PC was off, is not seen, so the real amount is at least this much.',
};

export function ActivityControls({
  provider,
  onProvider,
  bucket,
  onBucket,
  buckets,
  metric,
  onMetric,
  asTable,
  onAsTable,
}: {
  provider: ProviderFilter;
  onProvider: (p: ProviderFilter) => void;
  bucket: string;
  onBucket: (b: string) => void;
  /** The chosen provider's buckets (empty for "All providers"). */
  buckets: { id: string; label: string }[];
  metric: Metric;
  onMetric: (m: Metric) => void;
  asTable: boolean;
  onAsTable: (v: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-4" data-testid="activity-controls">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="flex flex-col gap-1.5">
          <span className="t-meta font-medium !text-ink-2">Provider</span>
          <Segmented<ProviderFilter>
            label="Provider"
            testId="filter-provider"
            value={provider}
            onChange={onProvider}
            options={[{ value: 'all', label: 'All providers' }, ...PROVIDER_ORDER.map((p) => ({ value: p, label: PROVIDER_NAME[p] }))]}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="t-meta font-medium !text-ink-2">Measure</span>
          <Segmented<Metric>
            label="Measure"
            testId="filter-metric"
            value={metric}
            onChange={onMetric}
            options={(['peak', 'gain'] as Metric[]).map((m) => ({ value: m, label: METRIC_LABEL[m] }))}
          />
        </div>
        <div className="flex flex-col gap-1.5 sm:ml-auto">
          <span className="t-meta font-medium !text-ink-2">View</span>
          <button
            type="button"
            onClick={() => onAsTable(!asTable)}
            aria-pressed={asTable}
            data-testid="toggle-table"
            className="inline-flex min-h-[40px] items-center rounded-[12px] border border-line bg-surface-2 px-3.5 text-[13.5px] font-medium text-ink-2 hover:text-ink aria-pressed:bg-surface-3 aria-pressed:text-ink sm:min-h-[42px]"
          >
            {asTable ? 'Show calendar' : 'Show as table'}
          </button>
        </div>
      </div>

      <div className="grid max-w-3xl gap-2">
        <p className="t-meta" data-testid="metric-help">
          <span className="font-medium text-ink-2">{METRIC_LABEL[metric]}.</span> {METRIC_HELP[metric]}
        </p>
        {provider === 'all' && (
          <p className="t-meta" data-testid="bucket-note">
            Each provider shows its busiest bucket for the day. Choose one provider to look at a single bucket.
          </p>
        )}
      </div>

      {provider === 'all' ? null : (
        <div className="flex flex-col gap-1.5">
          <span className="t-meta font-medium !text-ink-2">Bucket</span>
          {buckets.length === 0 ? (
            <p className="t-meta">No buckets have been recorded for {PROVIDER_NAME[provider]} yet.</p>
          ) : (
            <Segmented<string>
              label={`${PROVIDER_NAME[provider]} bucket`}
              testId="filter-bucket"
              value={bucket}
              onChange={onBucket}
              options={[{ value: 'busiest', label: 'Busiest bucket' }, ...buckets.map((b) => ({ value: b.id, label: b.label }))]}
            />
          )}
        </div>
      )}
    </div>
  );
}
