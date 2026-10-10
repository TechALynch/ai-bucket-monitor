import { useEffect, useState, type FormEvent } from 'react';
import { Dialog } from 'radix-ui';
import { X } from 'lucide-react';
import type { AllowanceUnit, ManualEntry, ProviderId } from '../../shared/types.ts';
import { api, ApiError } from '../lib/api.ts';
import { Button, Field, IconButton, Input, Notice } from './ui.tsx';

const UNITS: { value: AllowanceUnit; label: string }[] = [
  { value: 'percent', label: 'Percent' },
  { value: 'credits', label: 'Credits' },
  { value: 'requests', label: 'Requests' },
  { value: 'messages', label: 'Messages' },
  { value: 'prompts', label: 'Prompts' },
  { value: 'usd', label: 'US dollars' },
];

const PROVIDER_NAMES: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini' };

const SUGGESTIONS: Record<ProviderId, string[]> = {
  claude: ['Weekly Opus', 'Weekly Sonnet', 'Usage credits'],
  openai: ['ChatGPT image generation', 'Deep Research', 'ChatGPT agent'],
  gemini: ['Google AI credits', 'Gemini app (weekly)', 'Antigravity weekly'],
};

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
    setUsed(entry?.used?.toString() ?? '');
    setTotal(entry?.total?.toString() ?? '');
    setRemaining(entry?.remaining?.toString() ?? '');
    setResetsAt(toLocalInput(entry?.resetsAt ?? null));
    setNote(entry?.note ?? '');
    setError(null);
  }, [open, entry]);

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
        <Dialog.Content className="card fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-6 focus:outline-none">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-[18px] font-semibold text-ink">
                {entry ? 'Edit manual value' : `Add a manual value for ${PROVIDER_NAMES[provider]}`}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-[13.5px] leading-relaxed text-ink-3">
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
            <Field label="Allowance name" hint={`For example: ${SUGGESTIONS[provider].join(', ')}`}>
              {(p) => <Input {...p} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} required autoFocus />}
            </Field>
            <Field label="Unit">
              {(p) => (
                <select
                  {...p}
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as AllowanceUnit)}
                  className="h-10 w-full rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-3 text-sm text-ink focus:border-[var(--focus)] focus:outline-none"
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
