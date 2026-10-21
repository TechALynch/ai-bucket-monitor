import { useEffect, useState, type FormEvent } from 'react';
import { Dialog } from 'radix-ui';
import { ExternalLink, X } from 'lucide-react';
import type { AllowanceUnit, ManualEntry, ProviderId } from '../../shared/types.ts';
import { api, ApiError } from '../lib/api.ts';
import { Button, Field, IconButton, Input, Notice, cx } from './ui.tsx';

const UNITS: { value: AllowanceUnit; label: string }[] = [
  { value: 'percent', label: 'Percent' },
  { value: 'credits', label: 'Credits' },
  { value: 'requests', label: 'Requests' },
  { value: 'messages', label: 'Messages' },
  { value: 'prompts', label: 'Prompts' },
  { value: 'usd', label: 'US dollars' },
];

type ManualWindow = NonNullable<ManualEntry['windowType']>;

const WINDOWS: { value: ManualWindow | ''; label: string }[] = [
  { value: '', label: 'Not sure / something else' },
  { value: 'five_hour', label: '5-hour limit' },
  { value: 'daily', label: 'Daily limit' },
  { value: 'weekly', label: 'Weekly limit' },
  { value: 'monthly', label: 'Monthly limit' },
];

const WINDOW_PHRASE: Record<ManualWindow, string> = {
  five_hour: '5 hours',
  daily: 'a day',
  weekly: 'a week',
  monthly: 'a month',
};

const PROVIDER_NAMES: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini', grok: 'Grok' };

const SUGGESTIONS: Record<ProviderId, string[]> = {
  claude: ['Weekly Opus', 'Weekly Sonnet', 'Usage credits'],
  openai: ['ChatGPT image generation', 'Deep Research', 'ChatGPT agent'],
  gemini: ['Google AI credits', 'Antigravity weekly'],
  grok: ['Weekly usage pool', 'Grok credits'],
};

/** The Gemini app's limits can't be read by any program, so they are typed in from Gemini's own page. */
const GEMINI_PRESETS: { label: string; windowType: ManualWindow }[] = [
  { label: 'Gemini app: 5-hour limit', windowType: 'five_hour' },
  { label: 'Gemini app: weekly limit', windowType: 'weekly' },
];
const GEMINI_HELP_URL = 'https://support.google.com/gemini/answer/16275805';

/** Converts an ISO timestamp to the value format of <input type="datetime-local"> in local time. */
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ManualEntryDialog({
  open,
  onOpenChange,
  provider,
  entry,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: ProviderId;
  entry: ManualEntry | null;
  onSaved: () => void;
}) {
  const [label, setLabel] = useState('');
  const [unit, setUnit] = useState<AllowanceUnit>('percent');
  const [windowType, setWindowType] = useState<ManualWindow | ''>('');
  const [used, setUsed] = useState('');
  const [total, setTotal] = useState('');
  const [remaining, setRemaining] = useState('');
  const [resetsAt, setResetsAt] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);

  useEffect(() => {
    if (!open) return;
    setLabel(entry?.label ?? '');
    setUnit(entry?.unit ?? 'percent');
    setWindowType(entry?.windowType ?? '');
    setUsed(entry?.used?.toString() ?? '');
    setTotal(entry?.total?.toString() ?? '');
    setRemaining(entry?.remaining?.toString() ?? '');
    setResetsAt(toLocalInput(entry?.resetsAt ?? null));
    setNote(entry?.note ?? '');
    setError(null);
  }, [open, entry]);

  const geminiApp = provider === 'gemini' && /^gemini app/i.test(label.trim());

  const usePreset = (p: (typeof GEMINI_PRESETS)[number]) => {
    setLabel(p.label);
    setWindowType(p.windowType);
    setUnit('percent');
    setTotal('');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save');
    setError(null);
    const payload = {
      provider,
      label,
      unit,
      used: used === '' ? null : Number(used),
      total: unit === 'percent' || total === '' ? null : Number(total),
      remaining: remaining === '' ? null : Number(remaining),
      resetsAt: resetsAt ? new Date(resetsAt).toISOString() : null,
      note,
      windowType: windowType === '' ? null : windowType,
    };
    try {
      if (entry) await api.manualUpdate(entry.id, payload);
      else await api.manualCreate(payload);
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save this value.');
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!entry) return;
    setBusy('delete');
    try {
      await api.manualDelete(entry.id);
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete this value.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px]" />
        <Dialog.Content className="card fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(520px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-5 focus:outline-none sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="t-title">{entry ? 'Edit manual value' : `Add a manual value for ${PROVIDER_NAMES[provider]}`}</Dialog.Title>
              <Dialog.Description className="t-body mt-1">
                For allowances no supported source can read. It is labeled as manual on the dashboard and never mixed with
                provider-reported numbers.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <IconButton label="Close">
                <X className="size-4" />
              </IconButton>
            </Dialog.Close>
          </div>

          <form onSubmit={submit} className="mt-5 grid gap-4">
            {provider === 'gemini' && !entry && (
              <div role="group" aria-label="Quick start for the Gemini app" className="grid gap-2">
                <span className="text-[13px] font-medium text-ink-2">Quick start</span>
                <div className="grid gap-2 sm:grid-cols-2">
                  {GEMINI_PRESETS.map((p) => {
                    const selected = label === p.label && windowType === p.windowType;
                    return (
                      <button
                        key={p.windowType}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => usePreset(p)}
                        className={cx(
                          'min-h-[40px] rounded-[var(--radius-ctl)] border px-3 py-2 text-left text-[13.5px] font-medium transition-colors',
                          selected ? 'border-[var(--focus)] bg-surface-3 text-ink' : 'border-line-strong bg-surface-2 text-ink-2 hover:bg-surface-3 hover:text-ink',
                        )}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {geminiApp && (
              <div className="inset p-3.5" data-testid="gemini-app-help">
                <p className="text-[13px] leading-relaxed text-ink-2">
                  Google doesn&apos;t let other programs read the Gemini app&apos;s limits, so you type the number in yourself. Open
                  Gemini and go to <span className="font-medium text-ink">Settings &gt; Usage limits</span>, then enter the percentage it
                  shows as used. After the {windowType === 'weekly' ? 'week' : windowType === 'five_hour' ? '5 hours' : 'limit period'} passes, this value marks itself out of date
                  automatically, so an old number never looks current.
                </p>
                <a
                  href={GEMINI_HELP_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex min-h-8 items-center gap-1 text-[13px] font-medium text-ink underline underline-offset-4"
                >
                  Google&apos;s page about Gemini usage limits
                  <ExternalLink className="size-3.5" aria-hidden />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </div>
            )}

            <Field label="Allowance name" hint={`For example: ${SUGGESTIONS[provider].join(', ')}`}>
              {(p) => <Input {...p} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} required autoFocus />}
            </Field>
            <Field label="Unit">
              {(p) => (
                <select
                  {...p}
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as AllowanceUnit)}
                  className="h-[40px] w-full rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-3 text-sm text-ink focus:border-[var(--focus)] focus:outline-none"
                >
                  {UNITS.map((u) => (
                    <option key={u.value} value={u.value}>
                      {u.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label={unit === 'percent' ? 'Used (%)' : 'Used'}>
                {(p) => <Input {...p} inputMode="decimal" value={used} onChange={(e) => setUsed(e.target.value)} />}
              </Field>
              <Field label={unit === 'percent' ? 'Remaining (%)' : 'Remaining'}>
                {(p) => <Input {...p} inputMode="decimal" value={remaining} onChange={(e) => setRemaining(e.target.value)} />}
              </Field>
              {unit !== 'percent' && (
                <Field label="Total">
                  {(p) => <Input {...p} inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} />}
                </Field>
              )}
            </div>
            <Field
              label="What kind of limit is it? (optional)"
              hint={
                windowType
                  ? `Because it covers ${WINDOW_PHRASE[windowType]}, the value is marked out of date by itself once that long has passed since you entered it.`
                  : 'Pick one if you know. It lets the dashboard mark the value out of date by itself, instead of showing an old number as current.'
              }
            >
              {(p) => (
                <select
                  {...p}
                  value={windowType}
                  onChange={(e) => setWindowType(e.target.value as ManualWindow | '')}
                  className="h-[40px] w-full rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-3 text-sm text-ink focus:border-[var(--focus)] focus:outline-none"
                >
                  {WINDOWS.map((w) => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Resets (optional)" hint="Your local time.">
              {(p) => <Input {...p} type="datetime-local" value={resetsAt} onChange={(e) => setResetsAt(e.target.value)} />}
            </Field>
            <Field label="Note (optional)">
              {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />}
            </Field>
            {error && <Notice tone="error">{error}</Notice>}
            <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
              {entry ? (
                <Button variant="danger" onClick={() => void remove()} busy={busy === 'delete'}>
                  Delete value
                </Button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <Dialog.Close asChild>
                  <Button variant="ghost">Cancel</Button>
                </Dialog.Close>
                <Button variant="primary" type="submit" busy={busy === 'save'}>
                  {entry ? 'Save changes' : 'Add value'}
                </Button>
              </div>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
