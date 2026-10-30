import { useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import type { InfoItem } from '../../../shared/types.ts';
import { api, ApiError } from '../../lib/api.ts';
import { downloadCsv } from '../../lib/download.ts';
import { formatFull } from '../../lib/format.ts';
import { exportUrl, type ExportChoice, type ExportGranularity } from '../../lib/settingsApi.ts';
import { Button, Field, Input, Notice } from '../ui.tsx';
import { DetailList, Panel, PanelTitle, selectClass } from './primitives.tsx';

const RAW_DAYS = 90;
const DAILY_DAYS = 400;

const PROVIDER_OPTIONS: { value: ExportChoice['provider']; label: string }[] = [
  { value: 'all', label: 'All providers' },
  { value: 'claude', label: 'Claude' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'gemini', label: 'Gemini' },
  { value: 'grok', label: 'Grok' },
];

const downloadClass =
  'inline-flex h-9 items-center justify-center gap-2 rounded-[var(--radius-ctl)] border border-transparent bg-ink px-3.5 text-sm font-medium whitespace-nowrap text-bg shadow-[0_1px_0_rgb(255_255_255/0.15)_inset] hover:opacity-90 max-md:min-h-[40px] pointer-coarse:min-h-[40px]';

/** Timestamps the server reports as ISO text are shown as a date and time. */
const readable = (item: InfoItem): InfoItem =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(item.value) && !Number.isNaN(Date.parse(item.value)) ? { ...item, value: formatFull(item.value) } : item;

export function DataSection({
  appInfo,
  laptop,
  onHistoryCleared,
}: {
  appInfo: InfoItem[] | null;
  /** This device is the laptop: only it may delete history. */
  laptop: boolean;
  onHistoryCleared: () => void;
}) {
  const [choice, setChoice] = useState<ExportChoice>({ provider: 'all', granularity: 'daily', from: '', to: '' });
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const rangeProblem = choice.from && choice.to && choice.from > choice.to ? 'The start date is after the end date.' : null;

  const download = async () => {
    setSaving(true);
    setExportError(null);
    try {
      await downloadCsv(exportUrl(choice));
    } catch (err) {
      setExportError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const clearHistory = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await api.clearHistory();
      setMessage(`Deleted ${r.deleted} recorded ${r.deleted === 1 ? 'reading' : 'readings'}, the activity calendar and the alert log.`);
      setConfirmClear(false);
      onHistoryCleared();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete the history.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-4">
      {error && <Notice tone="error">{error}</Notice>}
      {message && <Notice tone="success">{message}</Notice>}

      <Panel testId="export">
        <div className="p-4">
          <PanelTitle
            title="Export your history"
            description="A CSV file you can open in a spreadsheet. It holds only the readings this dashboard recorded: no passwords, tokens or account names."
          />
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Provider">
              {(p) => (
                <select {...p} className={selectClass} value={choice.provider} onChange={(e) => setChoice({ ...choice, provider: e.target.value as ExportChoice['provider'] })}>
                  {PROVIDER_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field
              label="Detail"
              hint={
                choice.granularity === 'daily'
                  ? `One row per day and limit. Goes back up to ${DAILY_DAYS} days.`
                  : `Every recorded reading. Goes back up to ${RAW_DAYS} days.`
              }
            >
              {(p) => (
                <select {...p} className={selectClass} value={choice.granularity} onChange={(e) => setChoice({ ...choice, granularity: e.target.value as ExportGranularity })}>
                  <option value="daily">Daily summaries</option>
                  <option value="readings">Every reading</option>
                </select>
              )}
            </Field>
            <Field label="From (optional)">
              {(p) => <Input {...p} type="date" value={choice.from} max={choice.to || undefined} onChange={(e) => setChoice({ ...choice, from: e.target.value })} />}
            </Field>
            <Field label="To (optional)" error={rangeProblem}>
              {(p) => <Input {...p} type="date" value={choice.to} min={choice.from || undefined} onChange={(e) => setChoice({ ...choice, to: e.target.value })} />}
            </Field>
          </div>
          <div className="mt-4">
            {rangeProblem ? (
              <button type="button" disabled className={`${downloadClass} opacity-50`}>
                <Download className="size-4" aria-hidden />
                Download CSV
              </button>
            ) : (
              <button type="button" onClick={() => void download()} disabled={saving} className={downloadClass} data-testid="export-link">
                <Download className="size-4" aria-hidden />
                Download CSV
              </button>
            )}
          </div>
          {exportError && <Notice tone="error">{exportError}</Notice>}
        </div>
      </Panel>

      <Panel testId="data-storage">
        <div className="p-4">
          <PanelTitle title="Where your data is stored" description="Everything stays on this PC, in one folder. Nothing is uploaded anywhere." />
          <div className="mt-3">
            <DetailList items={(appInfo ?? []).map(readable)} empty="Not available right now." />
          </div>
          <p className="mt-4 text-[13px] leading-relaxed text-ink-3">
            Recorded readings are kept in detail for {RAW_DAYS} days, and as one summary per day for {DAILY_DAYS} days. The activity calendar
            and the daily export use the daily summaries.
          </p>
          <p className="mt-2 text-[13px] leading-relaxed text-ink-3">
            A backup of the database is saved once a day in the <code className="rounded bg-surface-3 px-1.5 py-0.5 text-ink-2">backups</code> folder
            (the newest seven are kept). To make one now, choose Exit in the tray menu, then copy{' '}
            <code className="rounded bg-surface-3 px-1.5 py-0.5 text-ink-2">monitor.db</code> and any{' '}
            <code className="rounded bg-surface-3 px-1.5 py-0.5 text-ink-2">monitor.db-wal</code> and{' '}
            <code className="rounded bg-surface-3 px-1.5 py-0.5 text-ink-2">monitor.db-shm</code> from the data folder.
          </p>
        </div>
      </Panel>

      <Panel testId="delete-history">
        <div className="p-4">
          <PanelTitle
            title="Delete recorded history"
            description="Removes the activity calendar, every recorded reading (the usage charts) and the alert log from this PC. Your current readings and manual values are kept. This can't be undone."
          />
          <div className="mt-3">
            {!laptop ? (
              <p className="text-[13px] text-ink-3">History can be deleted only on the laptop itself.</p>
            ) : confirmClear ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-3">
                <span className="text-[13px] text-ink-2">Delete the activity calendar, readings and alert log?</span>
                <Button size="sm" variant="danger" busy={busy} onClick={() => void clearHistory()}>
                  Delete history
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" aria-hidden />} onClick={() => setConfirmClear(true)}>
                Delete recorded history
              </Button>
            )}
          </div>
        </div>
      </Panel>
    </div>
  );
}
