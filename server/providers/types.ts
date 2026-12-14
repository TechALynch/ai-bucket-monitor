import type {
  Allowance,
  ConnectionState,
  InfoItem,
  ProviderId,
  ProviderLink,
  ProviderSnapshot,
  ProviderSuggestion,
} from '../../shared/types.ts';
import type { AppConfig } from '../config.ts';
import type { Db } from '../db.ts';

export interface AdapterContext {
  config: AppConfig;
  db: Db;
  /** True when the user pressed Refresh (adapters may do slightly more work). */
  manual: boolean;
  now: Date;
}

/** What an adapter reports for one refresh. The monitor adds timing and staleness. */
export interface AdapterResult {
  connection: ConnectionState;
  connectionDetail: string;
  plan: string | null;
  accountLabel: string | null;
  liveCapable: boolean;
  allowances: Allowance[];
  info: InfoItem[];
  suggestion?: ProviderSuggestion | null;
  unsupported: ProviderSnapshot['unsupported'];
  links: ProviderLink[];
  /**
   * Set when the refresh failed. Previous verified allowances are kept and marked stale, unless
   * this result carries fresh allowances of its own, which are shown instead.
   */
  error: string | null;
  /** Technical details for the Settings → data sources panel. */
  sourceDetails: InfoItem[];
}

export interface ProviderAdapter {
  id: ProviderId;
  displayName: string;
  /** Default minimum minutes between automatic refreshes (cheap sources can be faster). */
  minIntervalMinutes: number;
  /** Links shown even when a refresh fails outright. */
  staticLinks: ProviderLink[];
  refresh(ctx: AdapterContext): Promise<AdapterResult>;
}

export const STALE_AFTER_MS: Record<string, number> = {
  five_hour: 20 * 60 * 1000,
  daily: 2 * 60 * 60 * 1000,
  weekly: 3 * 60 * 60 * 1000,
  monthly: 12 * 60 * 60 * 1000,
  rolling: 30 * 60 * 1000,
  balance: 6 * 60 * 60 * 1000,
  none: 24 * 60 * 60 * 1000,
};

export function clampPercent(n: unknown): number | null {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
}

export function epochToIso(sec: unknown): string | null {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return null;
  // Accept seconds or milliseconds.
  const ms = sec > 1e12 ? sec : sec * 1000;
  return new Date(ms).toISOString();
}

/**
 * A date-time string as ISO, or null when it is missing or is a placeholder for "not set".
 * Go and protobuf programs, such as the Antigravity and Grok CLIs, write an unset time as the
 * Unix epoch ("1970-01-01T00:00:00Z") or as Go's zero time ("0001-01-01T00:00:00Z"). Read as
 * dates, those look like resets long past, which would turn a fresh reading into "usage
 * unknown", so any time before 2001 (1e12 ms) counts as not reported.
 */
export function isoTimeOrNull(s: unknown): string | null {
  if (typeof s !== 'string') return null;
  const t = Date.parse(s);
  return Number.isFinite(t) && t > 1e12 ? new Date(t).toISOString() : null;
}

export function windowLabel(minutes: number | null): { label: string; type: Allowance['windowType'] } {
  if (minutes === 300) return { label: '5-hour window', type: 'five_hour' };
  if (minutes === 10080) return { label: 'Weekly', type: 'weekly' };
  if (minutes === 1440) return { label: 'Daily', type: 'daily' };
  if (minutes && minutes % 1440 === 0) return { label: `${minutes / 1440}-day window`, type: 'rolling' };
  if (minutes && minutes % 60 === 0) return { label: `${minutes / 60}-hour window`, type: 'rolling' };
  if (minutes) return { label: `${minutes}-minute window`, type: 'rolling' };
  return { label: 'Usage window', type: 'rolling' };
}

/**
 * Applies time-based status to a verified allowance:
 * - past its reset → `expired` (current usage unknown, never shown as 0)
 * - older than the freshness budget → `stale`
 */
export function applyTimeStatus(a: Allowance, now: Date, sourceFailing: boolean): Allowance {
  if (a.verification === 'manual' || a.status === 'unsupported' || a.status === 'unavailable') return a;
  const out = { ...a };
  // Balances (credits) have no window to expire.
  if (out.windowType !== 'balance' && out.resetsAt && new Date(out.resetsAt).getTime() <= now.getTime()) {
    out.status = 'expired';
    out.reason = 'This window has reset since the last reading. Current usage is unknown until the next reading.';
    out.usedPercent = null;
    out.remainingPercent = null;
    out.used = null;
    out.remaining = null;
    return out;
  }
  const budget = STALE_AFTER_MS[out.windowType] ?? STALE_AFTER_MS.rolling!;
  const observed = out.observedAt ? new Date(out.observedAt).getTime() : 0;
  if (sourceFailing) {
    // The card explains the failure once; meters just show the Stale tag.
    out.status = 'stale';
  } else if (!observed || now.getTime() - observed > budget) {
    out.status = 'stale';
    out.reason = out.reason ?? 'This reading is older than expected for this window.';
  } else {
    out.status = 'ok';
  }
  return out;
}
