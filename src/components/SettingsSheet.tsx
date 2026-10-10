import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Collapsible, Dialog, Switch, ToggleGroup } from 'radix-ui';
import { ChevronDown, Monitor as MonitorIcon, Moon, Sun, X } from 'lucide-react';
import type { AppSettings, DashboardPayload, InfoItem, ProviderId, SourceDetail, ThemePreference } from '../../shared/types.ts';
import { api, ApiError, setCsrfToken } from '../lib/api.ts';
import { connectionLabel, formatAgo, formatFull } from '../lib/format.ts';
import { AccessSection } from './AccessSection.tsx';
import { ProviderMark } from './ProviderLogo.tsx';
import { Button, Field, IconButton, Input, Notice } from './ui.tsx';

const INTERVALS = [2, 5, 10, 15, 30, 60];

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="border-t border-line py-6 first:border-t-0 first:pt-2">
      <h3 className="text-[15px] font-semibold text-ink">{title}</h3>
      {description && <p className="mt-1 text-[13px] leading-relaxed text-ink-3">{description}</p>}
      <div className="mt-4 grid gap-4">{children}</div>
    </section>
  );
}

function SwitchRow({
  label,
  description,
  checked,
  onChange,
  testId,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  testId?: string;
}) {
  const id = `sw-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <label htmlFor={id} className="text-[14px] font-medium text-ink">
          {label}
        </label>
        {description && <p className="mt-0.5 text-[13px] leading-snug text-ink-3">{description}</p>}
      </div>
      <Switch.Root
        id={id}
        data-testid={testId}
        checked={checked}
        onCheckedChange={onChange}
        className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-line-strong bg-surface-3 transition-colors data-[state=checked]:border-transparent data-[state=checked]:bg-ok"
      >
        <Switch.Thumb className="block size-[18px] translate-x-[2px] rounded-full bg-[var(--text)] shadow transition-transform data-[state=checked]:translate-x-[22px] data-[state=checked]:bg-white" />
      </Switch.Root>
    </div>
  );
}

function DetailList({ items }: { items: InfoItem[] }) {
  if (items.length === 0) return <p className="text-[13px] text-ink-3">No details yet. Press Refresh on the card.</p>;
  return (
    <dl className="grid gap-1.5 text-[12.5px]">
      {items.map((i) => (
        <div key={i.label} className="grid grid-cols-[minmax(110px,40%)_1fr] gap-3">
          <dt className="text-ink-3">{i.label}</dt>
          <dd className="break-words text-ink-2">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (next !== confirm) return setError("The new passwords don't match.");
    setBusy(true);
    try {
      const r = await api.changePassword(current, next);
      setCsrfToken(r.csrfToken);
      setCurrent('');
      setNext('');
      setConfirm('');
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="grid gap-3" aria-label="Change password">
      <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
      <Field label="Current password">
        {(p) => <Input {...p} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />}
      </Field>
      <Field label="New password" hint="At least 10 characters. A short phrase works well.">
        {(p) => <Input {...p} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} />}
      </Field>
      <Field label="Confirm new password">
        {(p) => <Input {...p} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />}
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="success">Password changed. Other browsers have been signed out.</Notice>}
      <div>
        <Button type="submit" variant="primary" busy={busy}>
          Change password
        </Button>
      </div>
    </form>
  );
}

export function SettingsSheet({
  open,
  onOpenChange,
  settings,
  onSettingsChange,
  data,
  onProviderAction,
  onHistoryCleared,
  now,
  focusProvider,
  onThisPc,
  onSessionChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: AppSettings | null;
  onSettingsChange: (s: AppSettings) => void;
  data: DashboardPayload | null;
  onProviderAction: (id: ProviderId, action: 'connect' | 'disconnect' | 'signIn' | 'refresh') => Promise<void>;
  onHistoryCleared: () => void;
  now: Date;
  focusProvider: ProviderId | null;
  onThisPc: boolean;
  onSessionChanged: () => void;
}) {
  const [sources, setSources] = useState<{ providers: SourceDetail[]; app: InfoItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMessage(null);
    setError(null);
    setConfirmClear(false);
    api.sources().then(setSources).catch(() => setSources(null));
  }, [open, data?.generatedAt]);

  useEffect(() => {
    if (open && focusProvider) {
      setTimeout(() => document.getElementById(`settings-provider-${focusProvider}`)?.scrollIntoView({ block: 'start' }), 80);
    }
  }, [open, focusProvider]);

  const save = async (patch: Partial<AppSettings>) => {
    setError(null);
    try {
      onSettingsChange(await api.saveSettings(patch));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save settings.');
    }
  };

  const toggleNotifications = async (enabled: boolean) => {
    if (enabled && 'Notification' in window && Notification.permission !== 'granted') {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setError('Your browser blocked notifications for this page. Allow them in the browser’s site settings, then try again.');
        return;
      }
    }
    await save({ notificationsEnabled: enabled });
  };

  const providerAction = async (id: ProviderId, action: 'connect' | 'disconnect' | 'signIn') => {
    setBusy(`${id}-${action}`);
    try {
      await onProviderAction(id, action);
    } finally {
      setBusy(null);
    }
  };

  const clearHistory = async () => {
    setBusy('clear');
    try {
      const r = await api.clearHistory();
      setMessage(`Deleted ${r.deleted} history readings.`);
      setConfirmClear(false);
      onHistoryCleared();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not clear history.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content
          className="fixed inset-y-0 right-0 z-50 flex w-[min(560px,100vw)] flex-col border-l border-line-strong bg-surface shadow-2xl focus:outline-none"
          aria-describedby={undefined}
        >
          <div className="flex items-center justify-between border-b border-line px-6 py-4">
            <Dialog.Title className="text-[18px] font-semibold text-ink">Settings</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label="Close settings">
                <X className="size-4" />
              </IconButton>
            </Dialog.Close>
          </div>
          <div className="flex-1 overflow-y-auto px-6 pb-10">
            {error && (
              <div className="pt-4">
                <Notice tone="error">{error}</Notice>
              </div>
            )}
            {message && (
              <div className="pt-4">
                <Notice tone="success">{message}</Notice>
              </div>
            )}
            {!settings ? (
              <p className="py-6 text-ink-3">Loading…</p>
            ) : (
              <>
                <Section title="Monitoring" description="Read-only checks. Nothing here sends messages or uses your AI allowances.">
                  <SwitchRow
                    label="Automatic refresh"
                    description={settings.monitoringEnabled ? 'Running. Turn off to stop all background checks.' : 'Stopped. Only manual refreshes run.'}
                    checked={settings.monitoringEnabled}
                    onChange={(v) => void save({ monitoringEnabled: v })}
                    testId="toggle-monitoring"
                  />
                  <Field
                    label="Refresh interval"
                    hint="Applies to Codex and Antigravity checks. Claude's local reading is checked every minute because it costs nothing."
                  >
                    {(p) => (
                      <select
                        {...p}
                        value={settings.refreshIntervalMinutes}
                        onChange={(e) => void save({ refreshIntervalMinutes: Number(e.target.value) })}
                        className="h-10 w-full max-w-60 rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-3 text-sm text-ink focus:border-[var(--focus)] focus:outline-none"
                      >
                        {INTERVALS.map((m) => (
                          <option key={m} value={m}>
                            Every {m} minutes
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </Section>

                <Section title="Providers" description="Connect, reconnect or turn off each provider. Turning one off never signs you out of the provider.">
                  {(data?.providers ?? []).map((p) => {
                    const detail = sources?.providers.find((s) => s.provider === p.provider);
                    return (
                      <div key={p.provider} id={`settings-provider-${p.provider}`} className="rounded-xl border border-line bg-surface-2 p-4">
                        <div className="flex items-center gap-3">
                          <ProviderMark provider={p.provider} className="size-8 bg-surface" />
                          <div className="min-w-0 flex-1">
                            <div className="text-[14px] font-semibold text-ink">{p.displayName}</div>
                            <div className="text-[12.5px] text-ink-3">
                              {connectionLabel(p)}
                              {p.lastSuccessAt ? ` · last synced ${formatAgo(p.lastSuccessAt, now)}` : ''}
                            </div>
                          </div>
                        </div>
                        <p className="mt-3 text-[13px] leading-snug text-ink-2">{p.connectionDetail}</p>
                        {!onThisPc ? (
                          <p className="mt-3 text-[12.5px] text-ink-3">Connect, sign in and turn off providers on the laptop itself.</p>
                        ) : (
                          <div className="mt-3 flex flex-wrap gap-2">
                            {p.connection === 'disabled' || p.connection === 'needs_setup' ? (
                              <Button size="sm" variant="primary" busy={busy === `${p.provider}-connect`} onClick={() => void providerAction(p.provider, 'connect')}>
                                {p.provider === 'claude' ? 'Connect Claude Code' : 'Turn on monitoring'}
                              </Button>
                            ) : (
                              <Button size="sm" busy={busy === `${p.provider}-connect`} onClick={() => void providerAction(p.provider, 'connect')}>
                                Reconnect
                              </Button>
                            )}
                            {(p.provider === 'claude' || p.provider === 'openai') && p.connection !== 'disabled' && (
                              <Button size="sm" busy={busy === `${p.provider}-signIn`} onClick={() => void providerAction(p.provider, 'signIn')}>
                                Sign in again
                              </Button>
                            )}
                            {p.connection !== 'disabled' && (
                              <Button size="sm" variant="danger" busy={busy === `${p.provider}-disconnect`} onClick={() => void providerAction(p.provider, 'disconnect')}>
                                Disconnect
                              </Button>
                            )}
                          </div>
                        )}
                        <Collapsible.Root className="mt-3">
                          <Collapsible.Trigger className="group inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-2 hover:text-ink">
                            Data source details
                            <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" aria-hidden />
                          </Collapsible.Trigger>
                          <Collapsible.Content className="mt-3 grid gap-3">
                            <DetailList items={detail?.lines ?? []} />
                            {p.allowances.length > 0 && (
                              <ul className="grid gap-1 text-[12.5px] text-ink-3">
                                {[...new Map(p.allowances.map((a) => [a.source.name, a.source])).values()].map((s) => (
                                  <li key={s.name}>
                                    <span className="text-ink-2">{s.name}:</span> {s.detail}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {p.lastSuccessAt && <p className="text-[12.5px] text-ink-3">Last successful sync {formatFull(p.lastSuccessAt)}</p>}
                          </Collapsible.Content>
                        </Collapsible.Root>
                      </div>
                    );
                  })}
                </Section>

                <Section title="Appearance">
                  <ToggleGroup.Root
                    type="single"
                    value={settings.theme}
                    onValueChange={(v) => v && void save({ theme: v as ThemePreference })}
                    aria-label="Theme"
                    className="inline-flex w-fit rounded-[var(--radius-ctl)] border border-line bg-surface-2 p-0.5"
                  >
                    {(
                      [
                        ['dark', 'Dark', <Moon key="d" className="size-4" />],
                        ['light', 'Light', <Sun key="l" className="size-4" />],
                        ['system', 'System', <MonitorIcon key="s" className="size-4" />],
                      ] as const
                    ).map(([v, l, icon]) => (
                      <ToggleGroup.Item
                        key={v}
                        value={v}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] text-ink-3 data-[state=on]:bg-surface-3 data-[state=on]:text-ink"
                      >
                        {icon}
                        {l}
                      </ToggleGroup.Item>
                    ))}
                  </ToggleGroup.Root>
                </Section>

                <Section title="Alerts" description="Browser notifications while this dashboard is open. Off by default.">
                  <SwitchRow
                    label="Notify me near a limit and when it resets"
                    checked={settings.notificationsEnabled}
                    onChange={(v) => void toggleNotifications(v)}
                    testId="toggle-notifications"
                  />
                  <Field label="Alert when usage reaches">
                    {(p) => (
                      <select
                        {...p}
                        value={settings.notifyThresholdPercent}
                        disabled={!settings.notificationsEnabled}
                        onChange={(e) => void save({ notifyThresholdPercent: Number(e.target.value) })}
                        className="h-10 w-full max-w-60 rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-3 text-sm text-ink focus:border-[var(--focus)] focus:outline-none disabled:opacity-50"
                      >
                        {[75, 80, 85, 90, 95].map((n) => (
                          <option key={n} value={n}>
                            {n}% used
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                </Section>

                <Section title="Access" description="Open the dashboard on your phone (anywhere through Tailscale, or on your home Wi-Fi), and whether this laptop asks for a password.">
                  <AccessSection onThisPc={onThisPc} onSessionChanged={onSessionChanged} />
                </Section>

                <Section title="Account" description='Username is "admin". Forgot it? Double-click "Reset Admin Password.cmd" in the app folder on this laptop.'>
                  <PasswordForm />
                  <div>
                    <Button size="sm" onClick={() => void api.signOutOthers().then(() => setMessage('Other browsers have been signed out.'))}>
                      Sign out other browsers
                    </Button>
                  </div>
                </Section>

                <Section title="Data" description="Everything is stored on this PC only.">
                  {sources && <DetailList items={sources.app} />}
                  <p className="text-[13px] leading-relaxed text-ink-3">
                    Back up with <code className="rounded bg-surface-3 px-1.5 py-0.5 text-ink-2">npm run backup</code> in the app folder.
                  </p>
                  {confirmClear ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface-2 p-3">
                      <span className="text-[13px] text-ink-2">Delete all usage history? Current readings are kept.</span>
                      <Button size="sm" variant="danger" busy={busy === 'clear'} onClick={() => void clearHistory()}>
                        Delete history
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div>
                      <Button size="sm" variant="danger" onClick={() => setConfirmClear(true)}>
                        Clear usage history
                      </Button>
                    </div>
                  )}
                </Section>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
