import { useState, type ReactNode } from 'react';
import { Bell, Check, Plug, RefreshCw, Smartphone, Terminal } from 'lucide-react';
import type { AppSettings, DashboardPayload, ProviderId, ProviderSnapshot } from '../../shared/types.ts';
import { api, ApiError } from '../lib/api.ts';
import { nextStepFor } from '../lib/format.ts';
import { GeminiTermsNote } from './GeminiTermsNote.tsx';
import { ProviderLogo } from './ProviderLogo.tsx';
import { Button, Notice, Toggle } from './ui.tsx';

const WHAT: Record<ProviderId, string> = {
  claude: 'Your 5-hour and weekly limits, read through Claude Code.',
  openai: 'Your Codex limits, read through the Codex tool.',
  gemini: 'Your Gemini limits, read through Google’s Antigravity tool, or typed in by hand.',
  grok: 'Your Grok usage pool and credits, read through xAI’s Grok CLI.',
};

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="inset p-4 sm:p-5" data-testid={`onboarding-step-${n}`}>
      <div className="flex items-start gap-3.5">
        <span
          aria-hidden
          className="mt-px inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface text-[13px] font-semibold text-ink"
        >
          {n}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="t-section">{title}</h3>
          <div className="mt-2.5 space-y-3">{children}</div>
        </div>
      </div>
    </li>
  );
}

/** One plain sentence about where a provider stands, and the one thing that would help. */
function status(p: ProviderSnapshot): { text: string; ok: boolean } {
  if (!p.monitoringEnabled || p.connection === 'disabled') return { text: 'Switched off. Turn it on in step 1 to include it.', ok: false };
  switch (p.connection) {
    case 'connected':
      return { text: 'Connected. Readings are coming in.', ok: true };
    case 'needs_setup':
      return { text: 'Found on this PC. One click connects it so it can report your usage.', ok: false };
    case 'signed_out':
      return { text: 'Found on this PC, but not signed in yet.', ok: false };
    case 'not_installed':
      return { text: 'Not found on this PC. You can still type values in by hand.', ok: false };
    case 'manual_only':
      return {
        text: p.liveCapable
          ? 'No automatic readings yet. You can type values in by hand.'
          : 'Not set up for automatic readings. You can set it up, or type values in by hand.',
        ok: false,
      };
    case 'waiting':
      return { text: 'Waiting for the first reading.', ok: false };
    case 'checking':
      return { text: 'Checking this PC. This can take a few minutes.', ok: false };
    default:
      return { text: 'The last check did not work. It will try again on its own.', ok: false };
  }
}

const CONNECT_LABEL: Record<string, string> = {
  'claude:connect': 'Connect Claude',
  'claude:signIn': 'Sign in to Claude',
  'openai:signIn': 'Sign in to ChatGPT',
  'gemini:signIn:signed_out': 'Sign in to Gemini',
  'gemini:signIn:manual_only': 'Set up Gemini',
  'grok:signIn': 'Sign in to Grok',
};

export function Onboarding({
  data,
  settings,
  onSettingsChange,
  onProviderAction,
  onOpenSettings,
  onError,
}: {
  data: DashboardPayload;
  settings: AppSettings;
  onSettingsChange: (s: AppSettings) => void;
  onProviderAction: (id: ProviderId, action: 'connect' | 'signIn' | 'refresh') => Promise<void>;
  onOpenSettings: () => void;
  onError: (err: unknown) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ text: string; ok: boolean } | null>(null);

  const guard = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const toggleProvider = (id: ProviderId, enabled: boolean) =>
    guard(`prov-${id}`, async () => {
      onSettingsChange(await api.saveSettings({ providers: { ...settings.providers, [id]: { enabled } } }));
    });

  const toggleDesktop = (desktop: boolean) =>
    guard('desktop', async () => {
      setTestResult(null);
      onSettingsChange(await api.saveSettings({ alerts: { ...settings.alerts, desktop } }));
    });

  const sendTest = () =>
    guard('test', async () => {
      try {
        const r = await api.testAlert();
        setTestResult({ text: r.message, ok: r.shown });
      } catch (err) {
        setTestResult({ text: err instanceof ApiError ? err.message : 'The test could not be sent.', ok: false });
      }
    });

  const finish = () =>
    guard('finish', async () => {
      onSettingsChange(await api.saveSettings({ onboardingCompleted: true }));
    });

  return (
    <section aria-labelledby="onboarding-title" className="card p-5 sm:p-6" data-testid="onboarding">
      <p className="t-eyebrow">First run</p>
      <h2 id="onboarding-title" className="t-title mt-0.5">
        Get started
      </h2>
      <p className="t-body mt-1 max-w-[62ch]">
        Four quick steps so the numbers below are your own. Skip any of them: everything here can be changed later in Settings.
      </p>

      <ol className="mt-5 grid gap-4 lg:grid-cols-2">
        <Step n={1} title="Choose what to monitor">
          <div className="grid gap-3.5">
            {data.providers.map((p) => (
              <div key={p.provider} className="flex items-start gap-3">
                <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface">
                  <ProviderLogo provider={p.provider} size={17} />
                </span>
                <div className="min-w-0 flex-1">
                  <Toggle
                    label={p.displayName}
                    description={WHAT[p.provider]}
                    checked={settings.providers[p.provider].enabled}
                    disabled={busy === `prov-${p.provider}`}
                    onChange={(v) => void toggleProvider(p.provider, v)}
                    testId={`onboarding-toggle-${p.provider}`}
                  />
                  {p.provider === 'gemini' && !settings.providers.gemini.enabled && <GeminiTermsNote className="mt-2" />}
                </div>
              </div>
            ))}
          </div>
        </Step>

        <Step n={2} title="Connect">
          <ul className="grid gap-3">
            {data.providers.map((p) => {
              const s = status(p);
              const step = nextStepFor(p);
              const key = step && step.kind !== 'turnOn' ? `${p.provider}:${step.kind}${step.kind === 'signIn' && p.provider === 'gemini' ? `:${p.connection}` : ''}` : null;
              const label = key ? CONNECT_LABEL[key] : undefined;
              return (
                <li key={p.provider} className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid={`onboarding-connect-${p.provider}`}>
                  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface">
                    <ProviderLogo provider={p.provider} size={17} />
                  </span>
                  <div className="min-w-0 flex-1 basis-40">
                    <div className="flex items-center gap-1.5 text-[14px] font-medium text-ink">
                      {p.displayName}
                      {s.ok && (
                        <>
                          <Check className="size-4 text-ok" aria-hidden />
                          <span className="sr-only">(connected)</span>
                        </>
                      )}
                    </div>
                    <p className="text-[13px] leading-snug text-ink-3">{s.text}</p>
                  </div>
                  {step && step.kind !== 'turnOn' && label && p.monitoringEnabled && (
                    <Button
                      size="sm"
                      variant="primary"
                      busy={busy === `act-${p.provider}`}
                      icon={step.kind === 'connect' ? <Plug className="size-4" aria-hidden /> : <Terminal className="size-4" aria-hidden />}
                      onClick={() => void guard(`act-${p.provider}`, () => onProviderAction(p.provider, step.kind === 'connect' ? 'connect' : 'signIn'))}
                    >
                      {label}
                    </Button>
                  )}
                  {(p.connection === 'error' || p.connection === 'waiting' || p.connection === 'checking') && p.monitoringEnabled && (
                    <Button
                      size="sm"
                      busy={busy === `act-${p.provider}`}
                      icon={<RefreshCw className="size-4" aria-hidden />}
                      onClick={() => void guard(`act-${p.provider}`, () => onProviderAction(p.provider, 'refresh'))}
                    >
                      Check again
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </Step>

        <Step n={3} title="Alerts">
          <p className="text-[13px] leading-relaxed text-ink-3">
            You are always told under the bell at the top when a limit is getting close, is used up, or has reset. This also puts a
            notice on this PC&apos;s desktop.
          </p>
          <Toggle
            label="Desktop notifications"
            description="A Windows notification on the computer running the monitor."
            checked={settings.alerts.desktop}
            disabled={busy === 'desktop'}
            onChange={(v) => void toggleDesktop(v)}
            testId="onboarding-toggle-desktop"
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" icon={<Bell className="size-4" aria-hidden />} busy={busy === 'test'} onClick={() => void sendTest()}>
              Send a test notification
            </Button>
          </div>
          {testResult && <Notice tone={testResult.ok ? 'success' : 'info'}>{testResult.text}</Notice>}
        </Step>

        <Step n={4} title="Phone access (optional)">
          <p className="text-[13px] leading-relaxed text-ink-3">
            See your usage on your phone, anywhere through Tailscale or on your home Wi-Fi. It stays off until you turn it on, and
            other devices can only look, not change anything.
          </p>
          <Button size="sm" icon={<Smartphone className="size-4" aria-hidden />} onClick={onOpenSettings}>
            Set up phone access
          </Button>
        </Step>
      </ol>

      <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
        <Button variant="ghost" busy={busy === 'finish'} onClick={() => void finish()}>
          Skip for now
        </Button>
        <Button variant="primary" busy={busy === 'finish'} onClick={() => void finish()}>
          Done
        </Button>
      </div>
    </section>
  );
}
