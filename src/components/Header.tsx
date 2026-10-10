import { FlaskConical, LogOut, Pause, RefreshCw, Settings } from 'lucide-react';
import type { Allowance, DashboardPayload, ProviderSnapshot } from '../../shared/types.ts';
import {
  connectionLabel,
  connectionTone,
  formatDuration,
  formatPercent,
  formatTime,
  formatWhen,
  severity,
} from '../lib/format.ts';
import { ProviderLogo } from './ProviderLogo.tsx';
import { Button, IconButton, Tip } from './ui.tsx';

/** The app mark: a bucket with its fill line. */
export function AppMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect x="0.5" y="0.5" width="31" height="31" rx="9" fill="var(--surface-2)" stroke="var(--line-strong)" />
      <path d="M8.5 10.5h15l-1.6 12.2a2 2 0 0 1-2 1.8h-7.8a2 2 0 0 1-2-1.8z" fill="none" stroke="var(--text)" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M10.2 16.2h11.6l-.86 6.4a1 1 0 0 1-1 .9h-7.9a1 1 0 0 1-1-.9z" fill="var(--ok)" />
      <path d="M11 10.5c0-2.6 2.2-4.5 5-4.5s5 1.9 5 4.5" fill="none" stroke="var(--text-3)" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

const PROVIDER_NAMES = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini' } as const;

function describeTightest(providers: ProviderSnapshot[], now: Date): { text: string; level: 'calm' | 'warn' | 'crit' | 'none' } {
  const candidates: Allowance[] = providers
    .flatMap((p) => p.allowances)
    .filter((a) => a.usedPercent !== null && (a.status === 'ok' || a.status === 'stale') && a.verification !== 'manual');
  if (candidates.length === 0) {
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
      text: `${name} is used up${stale}.${resetText ? ` Available again ${soon ? resetText : `${resetText}`}.` : ''}`,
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

export function Header({
  data,
  now,
  refreshing,
  onRefreshAll,
  onOpenSettings,
  onLogout,
  canSignOut = true,
}: {
  data: DashboardPayload | null;
  now: Date;
  refreshing: boolean;
  onRefreshAll: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
  /** False in no-password mode, where signing out would sign straight back in. */
  canSignOut?: boolean;
}) {
  const providers = data?.providers ?? [];
  const latest = providers.map((p) => p.lastSuccessAt).filter((t): t is string => Boolean(t)).sort().pop() ?? null;
  const headline = data ? describeTightest(providers, now) : null;
  const connected = providers.filter((p) => p.connection === 'connected').length;

  return (
    <header>
      {data?.fixtureMode && (
        <div
          role="status"
          className="mb-5 flex items-center gap-2.5 rounded-xl border border-[color-mix(in_oklab,var(--warn)_45%,transparent)] bg-[color-mix(in_oklab,var(--warn)_10%,transparent)] px-4 py-2.5 text-[13.5px] text-ink"
        >
          <FlaskConical className="size-4 shrink-0 text-warn" aria-hidden />
          Demo data. These numbers are test fixtures, not your accounts. Restart without demo mode to see real usage.
        </div>
      )}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <AppMark size={36} />
          <div>
            <h1 className="t-wordmark text-[17px] leading-tight text-ink sm:text-[21px]">AI Bucket Monitor</h1>
            <p className="text-[12.5px] text-ink-3 sm:text-[13.5px]">Your AI subscriptions. One place.</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="primary"
            onClick={onRefreshAll}
            busy={refreshing}
            icon={<RefreshCw className="size-4" aria-hidden />}
            className="max-sm:px-2.5"
            aria-label="Refresh all"
          >
            <span className="max-sm:hidden">Refresh all</span>
          </Button>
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

      <div className="mt-8 grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <p
          className="t-headline max-w-[34ch] text-[clamp(22px,2.6vw,30px)] text-ink"
          data-testid="headline"
          data-level={headline?.level ?? 'none'}
          aria-live="polite"
        >
          {headline ? headline.text : <span className="skeleton inline-block h-8 w-[min(520px,80vw)] align-middle" />}
        </p>
        <div className="flex flex-col gap-2 text-[13px] text-ink-3 lg:items-end">
          <span>
            {latest ? (
              <>
                Updated <time dateTime={latest}>{formatTime(latest)}</time> ET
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
        </div>
      </div>

      <nav aria-label={`Providers: ${connected} of ${providers.length} live`} className="mt-5 flex flex-wrap gap-2">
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
              className="inline-flex h-8 items-center gap-2 rounded-full border border-line bg-surface px-3 text-[13px] text-ink-2 hover:border-line-strong hover:text-ink"
            >
              <ProviderLogo provider={p.provider} size={14} />
              <span className="font-medium text-ink">{p.displayName}</span>
              <span aria-hidden className="size-1.5 rounded-full" style={{ background: TONE_COLOR[tone] }} />
              <span>{connectionLabel(p)}</span>
            </a>
          );
        })}
      </nav>
    </header>
  );
}
