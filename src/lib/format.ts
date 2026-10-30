import type { Allowance, ConnectionState, ProviderSnapshot } from '../../shared/types.ts';

// Everything here is pure (no DOM), because the aiusage command-line tool imports it too.

/**
 * The time zone of the device that is looking at the dashboard. Times are always shown in it, so a
 * phone in another city shows its own local times, not the monitoring computer's.
 */
export const TZ: string = (() => {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const dayTimeFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const fullFmt = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});
const zonedTimeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const dayKey = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });

export function formatTime(iso: string): string {
  return timeFmt.format(new Date(iso));
}

/** "4:55 PM EDT": a clock time that says which zone it is in. */
export function formatTimeWithZone(iso: string): string {
  return zonedTimeFmt.format(new Date(iso));
}

export function formatFull(iso: string): string {
  return fullFmt.format(new Date(iso));
}

/** "4:55 PM" today, "Tomorrow 9:00 AM", "Sat 9:00 AM" within a week, otherwise "Mon, Oct 20, 9:00 AM". */
export function formatWhen(iso: string, now: Date): string {
  const d = new Date(iso);
  const today = dayKey.format(now);
  const target = dayKey.format(d);
  if (today === target) return timeFmt.format(d);
  const tomorrow = dayKey.format(new Date(now.getTime() + 86400000));
  if (target === tomorrow) return `Tomorrow ${timeFmt.format(d)}`;
  if (Math.abs(d.getTime() - now.getTime()) < 6 * 86400000) return dayTimeFmt.format(d);
  return dateTimeFmt.format(d);
}

/** Human countdown: "38m", "2h 14m", "3d 5h". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return 'less than a minute';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export function formatAgo(iso: string | null, now: Date): string {
  if (!iso) return 'never';
  const ms = now.getTime() - new Date(iso).getTime();
  if (ms < 45 * 1000) return 'just now';
  return `${formatDuration(ms)} ago`;
}

export function formatPercent(n: number | null): string {
  if (n === null) return '—';
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
}

const numberFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
export function formatAmount(n: number | null, unit: Allowance['unit']): string {
  if (n === null) return '—';
  if (unit === 'usd') return `$${n.toFixed(2)}`;
  if (unit === 'percent') return formatPercent(n);
  return `${numberFmt.format(n)} ${unit === 'count' ? '' : unit}`.trim();
}

export type Tone = 'ok' | 'warn' | 'crit' | 'exhausted' | 'manual' | 'empty';

export function toneFor(a: Allowance): Tone {
  if (a.status === 'expired' || a.status === 'unavailable' || a.status === 'unsupported') return 'empty';
  if (a.usedPercent === null) return 'empty';
  if (a.verification === 'manual') return 'manual';
  if (a.usedPercent >= 100) return 'exhausted';
  if (a.usedPercent >= 90) return 'crit';
  if (a.usedPercent >= 70) return 'warn';
  return 'ok';
}

/** Severity of the usage itself (ignores staleness), for the headline. */
export function severity(a: Allowance): number {
  if (a.usedPercent === null || a.status === 'expired') return -1;
  return a.usedPercent;
}

export const CONNECTION_LABEL: Record<ConnectionState, string> = {
  connected: 'Live',
  waiting: 'Waiting for data',
  checking: 'Checking…',
  needs_setup: 'Needs setup',
  signed_out: 'Signed out',
  not_installed: 'Not installed',
  error: 'Refresh failed',
  manual_only: 'Links only',
  disabled: 'Off',
};

/** Connection label that also reflects stale readings from a connected source. */
export function connectionLabel(p: ProviderSnapshot): string {
  if (p.connection === 'connected') {
    const provided = p.allowances.filter((a) => a.verification !== 'manual');
    if (provided.length > 0 && provided.every((a) => a.status === 'stale' || a.status === 'expired')) return 'Stale';
  }
  return CONNECTION_LABEL[p.connection];
}

export type ConnectionTone = 'live' | 'pending' | 'problem' | 'neutral';

export function connectionTone(p: ProviderSnapshot): ConnectionTone {
  switch (p.connection) {
    case 'connected':
      return p.allowances.some((a) => a.verification !== 'manual' && a.status === 'stale') ? 'pending' : 'live';
    case 'waiting':
    case 'checking':
    case 'needs_setup':
      return 'pending';
    case 'error':
    case 'signed_out':
    case 'not_installed':
      return 'problem';
    default:
      return 'neutral';
  }
}

/** Fraction (0-1) of a rolling window that has elapsed, or null when unknown. */
export function windowElapsed(a: Allowance, now: Date): number | null {
  if (!a.windowMinutes || !a.resetsAt || a.status === 'expired') return null;
  const end = new Date(a.resetsAt).getTime();
  const len = a.windowMinutes * 60000;
  const start = end - len;
  const f = (now.getTime() - start) / len;
  return f >= 0 && f <= 1 ? f : null;
}

/**
 * What a provider's card can offer to improve its readings, if anything. The same rules decide
 * the buttons on the card and the steps in the first-run checklist.
 */
export type NextStep =
  | { kind: 'connect'; label: string }
  | { kind: 'signIn'; label: string }
  | { kind: 'turnOn'; label: string }
  | null;

export function nextStepFor(p: ProviderSnapshot): NextStep {
  if (p.connection === 'disabled') return { kind: 'turnOn', label: 'Turn on monitoring' };
  if (p.connection === 'needs_setup' && p.provider === 'claude') return { kind: 'connect', label: 'Connect Claude Code' };
  if (p.connection === 'signed_out' && (p.provider === 'claude' || p.provider === 'openai')) {
    return { kind: 'signIn', label: `Sign in with ${p.provider === 'claude' ? 'Claude' : 'ChatGPT'}` };
  }
  if (p.provider === 'gemini' && p.connection === 'signed_out') return { kind: 'signIn', label: 'Sign in to Antigravity CLI' };
  if (p.provider === 'gemini' && p.connection === 'manual_only' && !p.liveCapable) return { kind: 'signIn', label: 'Set up live Gemini quotas' };
  if (p.provider === 'grok' && p.connection === 'signed_out') return { kind: 'signIn', label: 'Sign in to Grok' };
  if (p.provider === 'grok' && p.connection === 'not_installed') return { kind: 'signIn', label: 'Set up the Grok CLI' };
  return null;
}
