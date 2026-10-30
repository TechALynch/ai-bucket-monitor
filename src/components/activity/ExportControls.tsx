import { useId, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { downloadCsv } from '../../lib/download.ts';
import { exportCsvUrl, type ExportGranularity } from '../../lib/insightsApi.ts';
import { Input } from '../ui.tsx';
import { PROVIDER_NAME, PROVIDER_ORDER, addDays, isDayString } from './model.ts';
import type { ProviderFilter } from './Controls.tsx';

const SELECT_CLASS =
  'h-[40px] w-full rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-3 text-sm text-ink focus:border-[var(--focus)] focus:outline-none';

/**
 * Download the recorded history as a CSV file. It is a plain GET to this PC's own server, so it
 * works the same on a phone. What is and is not in the file is spelled out next to the button.
 */
export function ExportControls({ today, retentionDays }: { today: string; retentionDays: number }) {
  const uid = useId();
  const [provider, setProvider] = useState<ProviderFilter>('all');
  const [from, setFrom] = useState(() => addDays(today, -89));
  const [to, setTo] = useState(today);
  const [granularity, setGranularity] = useState<ExportGranularity>('daily');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const problem = useMemo(() => {
    if (from && !isDayString(from)) return 'Enter a start date, for example 2026-01-31.';
    if (to && !isDayString(to)) return 'Enter an end date, for example 2026-01-31.';
    if (from && to && from > to) return 'The start date is after the end date.';
    return null;
  }, [from, to]);

  const fileKind = granularity === 'daily' ? 'daily history' : 'individual readings';
  const radio = 'size-4 accent-[var(--ok)]';
  const shown = problem ?? failure;

  const download = async () => {
    setSaving(true);
    setFailure(null);
    try {
      await downloadCsv(exportCsvUrl({ from, to, provider, granularity }));
    } catch (err) {
      setFailure((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="export-controls">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${uid}-provider`} className="text-[13px] font-medium text-ink-2">
            Provider
          </label>
          <select id={`${uid}-provider`} className={SELECT_CLASS} value={provider} onChange={(e) => setProvider(e.target.value as ProviderFilter)} data-testid="export-provider">
            <option value="all">All providers</option>
            {PROVIDER_ORDER.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_NAME[p]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${uid}-from`} className="text-[13px] font-medium text-ink-2">
            From
          </label>
          <Input id={`${uid}-from`} type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} data-testid="export-from" aria-invalid={problem !== null || undefined} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${uid}-to`} className="text-[13px] font-medium text-ink-2">
            To
          </label>
          <Input id={`${uid}-to`} type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} data-testid="export-to" aria-invalid={problem !== null || undefined} />
        </div>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-[13px] font-medium text-ink-2">What to include</legend>
          <label className="flex min-h-[40px] items-center gap-2.5 text-[13.5px] text-ink sm:min-h-[32px]">
            <input type="radio" name={`${uid}-gran`} className={radio} checked={granularity === 'daily'} onChange={() => setGranularity('daily')} data-testid="export-daily" />
            Daily history
          </label>
          <label className="flex min-h-[40px] items-center gap-2.5 text-[13.5px] text-ink sm:min-h-[32px]">
            <input type="radio" name={`${uid}-gran`} className={radio} checked={granularity === 'readings'} onChange={() => setGranularity('readings')} data-testid="export-readings" />
            Individual readings
          </label>
        </fieldset>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        {problem ? (
          <button
            type="button"
            disabled
            aria-disabled
            className="inline-flex h-[40px] items-center gap-2 rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-4 text-sm font-medium text-ink opacity-50"
          >
            <Download className="size-4" aria-hidden /> Download CSV
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void download()}
            disabled={saving}
            data-testid="export-link"
            className="inline-flex h-[40px] items-center gap-2 rounded-[var(--radius-ctl)] border border-transparent bg-ink px-4 text-sm font-medium text-bg hover:opacity-90"
          >
            <Download className="size-4" aria-hidden /> Download CSV
          </button>
        )}
        <p className="t-meta" role={shown ? 'alert' : undefined} data-testid="export-summary">
          {shown ?? `Downloads ${fileKind} for ${provider === 'all' ? 'all providers' : PROVIDER_NAME[provider]}${from || to ? `, ${from || 'the start'} to ${to || 'today'}` : ''}.`}
        </p>
      </div>

      <div className="t-meta mt-6 grid gap-5 md:grid-cols-2">
        <div>
          <h4 className="t-label">What is in the file</h4>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>
              <span className="text-ink-2">Daily history:</span> one row per day and bucket with the highest and lowest percent used, the observed increase, the number of
              readings and the resets seen.
            </li>
            <li>
              <span className="text-ink-2">Individual readings:</span> the time, provider, bucket and percent used of each recorded reading. These are kept for a shorter
              time than daily history, which is kept for up to {retentionDays} days.
            </li>
          </ul>
        </div>
        <div>
          <h4 className="t-label">What is never in it</h4>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>No sign-in details, tokens or passwords.</li>
            <li>No account names, email addresses or plan details.</li>
            <li>No settings, and no values you typed in by hand.</li>
          </ul>
          <p className="mt-2">Days without readings have no row. They are not written as zero.</p>
        </div>
      </div>
    </div>
  );
}
