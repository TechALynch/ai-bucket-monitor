import { CircleAlert, Eye, EyeOff, FlaskConical, LogOut, OctagonX, Pause, RefreshCw, Settings, Smartphone } from 'lucide-react';
import { phoneForwardProblem } from '../../shared/phoneForward.ts';
import type { Allowance, AlertSettings, AlertsPayload, DashboardPayload, PhoneConnection, ProviderSnapshot } from '../../shared/types.ts';
import {
  connectionLabel,
  connectionTone,
  formatDuration,
  formatPercent,
  formatTimeWithZone,
  formatWhen,
  severity,
} from '../lib/format.ts';
import type { ViewId } from '../lib/hooks.ts';
import { AlertsPanel } from './AlertsPanel.tsx';
import { Nav } from './Nav.tsx';
import { ProviderLogo } from './ProviderLogo.tsx';
import { Button, IconButton, InfoPopover, ProgressBar, Tip } from './ui.tsx';

/** The app mark: a bucket with its fill line. */
export function AppMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="shrink-0">
      <rect x="0.5" y="0.5" width="31" height="31" rx="9" fill="var(--surface-2)" stroke="var(--line-strong)" />
      <path d="M8.5 10.5h15l-1.6 12.2a2 2 0 0 1-2 1.8h-7.8a2 2 0 0 1-2-1.8z" fill="none" stroke="var(--text)" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M10.2 16.2h11.6l-.86 6.4a1 1 0 0 1-1 .9h-7.9a1 1 0 0 1-1-.9z" fill="var(--ok)" />
      <path d="M11 10.5c0-2.6 2.2-4.5 5-4.5s5 1.9 5 4.5" fill="none" stroke="var(--text-3)" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

const PROVIDER_NAMES = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini', grok: 'Grok' } as const;

function describeTightest(providers: ProviderSnapshot[], now: Date, partial: boolean): { text: string; level: 'calm' | 'warn' | 'crit' | 'none' } {
  const candidates: Allowance[] = providers
    .flatMap((p) => p.allowances)
    .filter((a) => a.usedPercent !== null && (a.status === 'ok' || a.status === 'stale') && a.verification !== 'manual');
  if (candidates.length === 0) {
    if (partial) {
      return {
        text: providers.length === 0 ? 'Nothing is shown on this dashboard right now.' : 'No provider-reported readings among the cards shown.',
        level: 'none',
      };
    }
    const anyManual = providers.some((p) => p.allowances.some((a) => a.verification === 'manual'));
    return {
      text: anyManual
        ? 'No provider-reported readings yet. Manual values are shown on the cards below.'
        : 'No usage readings yet. Connect a provider below to start monitoring.',
      level: 'none',
    };
  }
  const top = [...candidates].sort((a, b) => severity(b) - severity(a))[0]!;
  const label = top.label === 'Weekly' ? 'weekly limit' : top.label;
  const name = `${PROVIDER_NAMES[top.provider]}'s ${label}`;
  const resetMs = top.resetsAt ? new Date(top.resetsAt).getTime() - now.getTime() : null;
  const soon = resetMs !== null && resetMs < 6 * 3600000;
  const resetText = top.resetsAt && resetMs !== null ? (soon ? `in ${formatDuration(resetMs)}` : formatWhen(top.resetsAt, now)) : null;
  const stale = top.status === 'stale' ? ' (last known reading)' : '';
  const used = top.usedPercent!;
  if (used >= 100) {
    return {
      text: `${name} is used up${stale}.${resetText ? ` Available again ${resetText}.` : ''}`,
      level: 'crit',
    };
  }
  const left = formatPercent(Math.round((100 - used) * 10) / 10);
  if (used >= 90) return { text: `${name} is almost out: ${left} left${stale}${resetText ? `, resets ${resetText}` : ''}.`, level: 'crit' };
  if (used >= 70) return { text: `${name} is closest to its cap: ${left} left${stale}${resetText ? `, resets ${resetText}` : ''}.`, level: 'warn' };
  if (top.status === 'stale') return { text: `At the last reading, ${name} had ${left} left. Refresh to confirm.`, level: 'calm' };
  return { text: `Plenty of headroom. The tightest is ${name}, with ${left} left.`, level: 'calm' };
}

const TONE_COLOR = { live: 'var(--ok)', pending: 'var(--warn)', problem: 'var(--crit)', neutral: 'var(--idle)' } as const;

/** A small "View only" label that explains itself on tap, shown on devices that can't change anything. */
function ViewOnlyPill() {
  return (
    <InfoPopover
      label="Why this device is view only"
      align="start"
      trigger={
        <button type="button" data-testid="view-only-pill" className="chip hit mt-0.5 w-fit" data-kind="neutral">
          <Eye className="size-3.5" aria-hidden />
          View only
        </button>
      }
    >
      <div className="space-y-2">
        <p className="font-semibold">This device can look, not change</p>
        <p className="text-ink-2">
          You can see all of your usage and refresh the readings here. Changing settings, adding manual values, and connecting
          accounts is done on the laptop that runs the monitor.
        </p>
        <p className="text-[12.5px] text-ink-3">
          To allow changes from other devices, open Settings on the laptop and look under Access.
        </p>
      </div>
    </InfoPopover>
  );
}

export function Header({
  data,
  now,
  view,
  refreshing,
  canEdit,
  alerts,
  alertSettings,
  onRefreshAll,
  onOpenSettings,
  onOpenAlertSettings,
  onMarkAlertsRead,
  onAlertsOpened,
  onLogout,
  canSignOut = true,
}: {
  data: DashboardPayload | null;
  now: Date;
  view: ViewId;
  refreshing: boolean;
  /** False on a view-only device: shows the "View only" label. */
  canEdit: boolean;
  alerts: AlertsPayload | null;
  alertSettings: AlertSettings | null;
  onRefreshAll: () => void;
  onOpenSettings: () => void;
  onOpenAlertSettings: () => void;
  onMarkAlertsRead: () => Promise<void>;
  /** The alerts list was opened: a good moment to fetch the newest ones. */
  onAlertsOpened: () => void;
  onLogout: () => void;
  /** False in no-password mode, where signing out would sign straight back in. */
  canSignOut?: boolean;
}) {
  return (
    <header>
      {data?.fixtureMode && (
        <div
          role="status"
          className="mb-5 flex items-start gap-2.5 rounded-xl border border-[color-mix(in_oklab,var(--warn)_45%,transparent)] bg-[color-mix(in_oklab,var(--warn)_10%,transparent)] px-4 py-2.5 text-[13.5px] leading-snug text-ink"
        >
          <FlaskConical className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
          <span>Demo data. These numbers are test fixtures, not your accounts. Restart without demo mode to see real usage.</span>
        </div>
      )}
      <div className="appbar">
        <div className="appbar-brand flex min-w-0 items-center gap-3">
          <AppMark size={36} />
          <div className="min-w-0">
            <h1 className="t-wordmark text-[16px] leading-tight text-ink max-sm:[font-stretch:100%] sm:text-[21px]">AI Bucket Monitor</h1>
            {canEdit ? (
              <p className="hidden text-[13px] text-ink-3 sm:block">Your AI subscriptions. One place.</p>
            ) : (
              <ViewOnlyPill />
            )}
          </div>
        </div>

        <Nav view={view} className="appbar-nav" />

        <div className="appbar-refresh">
          <Button
            variant="primary"
            onClick={onRefreshAll}
            busy={refreshing}
            icon={<RefreshCw className="size-4" aria-hidden />}
            className="max-sm:w-[40px] max-sm:px-0"
            aria-label="Refresh all"
          >
            <span className="max-sm:hidden">Refresh all</span>
          </Button>
        </div>

        <div className="appbar-tools flex items-center gap-0.5 sm:gap-1">
          <AlertsPanel
            payload={alerts}
            settings={alertSettings}
            now={now}
            onMarkAllRead={onMarkAlertsRead}
            onOpenSettings={onOpenAlertSettings}
            onOpened={onAlertsOpened}
          />
          <Tip content="Settings">
            <IconButton label="Settings" onClick={onOpenSettings}>
              <Settings className="size-[18px]" aria-hidden />
            </IconButton>
          </Tip>
          {canSignOut && (
            <Tip content="Sign out">
              <IconButton label="Sign out" onClick={onLogout}>
                <LogOut className="size-[18px]" aria-hidden />
              </IconButton>
            </Tip>
          )}
        </div>
      </div>
    </header>
  );
}

/**
 * A flag under the top bar while phone access is on but no phone can reach the dashboard: the
 * phone's Tailscale is switched off, Tailscale isn't running on this PC, or Tailscale no longer
 * sends the phone link here and the app left it alone. Shown on this PC only.
 */
export function PhoneFlag({
  phone,
  checking,
  onCheck,
  onOpenAccess,
}: {
  phone: PhoneConnection;
  checking: boolean;
  onCheck: () => void;
  onOpenAccess: () => void;
}) {
  const pcDown = !phone.tailscaleRunning;
  const forwardProblem = pcDown ? null : phoneForwardProblem(phone.forward);
  if (!pcDown && !forwardProblem && !(phone.phoneJoined && phone.phonesOnline === 0)) return null;
  return (
    <div
      role="status"
      data-testid="phone-flag"
      className="mt-4 flex flex-wrap items-start gap-x-4 gap-y-2.5 rounded-xl border border-[color-mix(in_oklab,var(--warn)_50%,transparent)] bg-[color-mix(in_oklab,var(--warn)_12%,transparent)] px-4 py-3 text-[13.5px] leading-snug text-ink"
    >
      <div className="flex min-w-0 flex-[1_1_320px] gap-2.5">
        <Smartphone className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
        <div className="min-w-0">
          {checking ? (
            // Until the phone has answered (or not), the old result isn't shown.
            <div className="space-y-2" data-testid="phone-flag-checking">
              <p className="font-semibold">Checking your phone's connection</p>
              <p className="text-ink-2">Waiting for your phone to answer over Tailscale (a few seconds)…</p>
              <ProgressBar label="Checking your phone's connection" className="max-w-[320px]" />
            </div>
          ) : (
            <p className="font-semibold">
              {pcDown ? "Phone access is down: Tailscale isn't running on this PC" : forwardProblem ? forwardProblem.title : "Your phone isn't connected to Tailscale"}
            </p>
          )}
          {!checking && (
            <p className="mt-0.5 text-ink-2">
              {pcDown
                ? 'Open Tailscale on this PC and sign in, so your phone can reach the dashboard.'
                : forwardProblem
                  ? forwardProblem.body
                  : "The dashboard won't open on your phone until you switch Tailscale on in its app."}
              {!forwardProblem && phone.offlineSince && <> Since {formatTimeWithZone(phone.offlineSince)}.</>}{' '}
              <span className="text-ink-3">Checked {formatTimeWithZone(forwardProblem && phone.forward ? phone.forward.checkedAt : phone.checkedAt)}.</span>
            </p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" busy={checking} icon={<RefreshCw className="size-3.5" aria-hidden />} onClick={onCheck}>
          Check again
        </Button>
        <Button size="sm" variant="ghost" onClick={onOpenAccess}>
          Access settings
        </Button>
      </div>
    </div>
  );
}

/**
 * The one-sentence summary at the top of the Overview, with when it was last updated. With a
 * `scope`, it sums up only what the dashboard shows (the person hid something or chose to show
 * only one provider or bucket), and says so.
 */
export function Headline({
  data,
  now,
  scope,
}: {
  data: DashboardPayload | null;
  now: Date;
  scope?: { providers: ProviderSnapshot[]; partial: boolean };
}) {
  const providers = data?.providers ?? [];
  const latest = providers.map((p) => p.lastSuccessAt).filter((t): t is string => Boolean(t)).sort().pop() ?? null;
  const partial = Boolean(scope?.partial);
  const headline = data ? describeTightest(scope?.providers ?? providers, now, partial) : null;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
      <p
        className="t-headline max-w-[34ch] text-[clamp(22px,2.6vw,30px)] text-ink"
        data-testid="headline"
        data-level={headline?.level ?? 'none'}
        aria-live="polite"
      >
        {headline ? (
          <>
            {headline.level === 'crit' && <OctagonX className="mr-2 inline size-[0.8em] -translate-y-px text-crit" aria-hidden />}
            {headline.level === 'warn' && <CircleAlert className="mr-2 inline size-[0.8em] -translate-y-px text-warn" aria-hidden />}
            {headline.text}
            {/* Read out with the sentence, so a calm summary of part of the dashboard is never heard as the whole picture. */}
            {partial && <span className="sr-only"> This sums up only what is shown.</span>}
          </>
        ) : (
          <span className="skeleton inline-block h-8 w-[min(520px,80vw)] align-middle" />
        )}
      </p>
      <div className="flex flex-col gap-1.5 text-[13px] text-ink-3 lg:items-end">
        <span>
          {latest ? (
            <>
              Updated <time dateTime={latest}>{formatTimeWithZone(latest)}</time>
            </>
          ) : (
            'Not updated yet'
          )}
        </span>
        {data && (
          <span className="inline-flex items-center gap-1.5">
            {data.monitoring.enabled ? (
              <>Auto-refresh every {data.monitoring.intervalMinutes} min</>
            ) : (
              <>
                <Pause className="size-3.5" aria-hidden /> Monitoring paused
              </>
            )}
          </span>
        )}
        {data && partial && (
          <span className="inline-flex items-center gap-1.5" data-testid="headline-scope">
            <EyeOff className="size-3.5" aria-hidden /> Sums up only what is shown below
          </span>
        )}
      </div>
    </div>
  );
}

/** One chip per provider with its connection state; each jumps to that provider's card. */
export function ProviderStrip({ providers }: { providers: ProviderSnapshot[] }) {
  const connected = providers.filter((p) => p.connection === 'connected').length;
  return (
    <nav aria-label={`Providers: ${connected} of ${providers.length} live`} className="flex flex-wrap gap-2">
      {providers.map((p) => {
        const tone = connectionTone(p);
        return (
          <a
            key={p.provider}
            href={`#card-${p.provider}`}
            onClick={(e) => {
              e.preventDefault();
              document.getElementById(`card-${p.provider}-title`)?.closest('section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-line bg-surface px-3.5 text-[13px] text-ink-2 hover:border-line-strong hover:text-ink sm:min-h-8 sm:px-3"
          >
            <ProviderLogo provider={p.provider} size={14} />
            <span className="font-medium text-ink">{p.displayName}</span>
            <span aria-hidden className="size-1.5 rounded-full" style={{ background: TONE_COLOR[tone] }} />
            <span>{connectionLabel(p)}</span>
          </a>
        );
      })}
    </nav>
  );
}
