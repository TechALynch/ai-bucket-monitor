// Shared contract between the local server and the dashboard UI.
// Unknown values are always `null` — never coerced to zero.

export type ProviderId = 'claude' | 'openai' | 'gemini';

export const PROVIDER_IDS: readonly ProviderId[] = ['claude', 'openai', 'gemini'];

/** How a value was obtained. Only `verified` values come from an official machine-readable source. */
export type Verification = 'verified' | 'manual' | 'fixture';

/**
 * - `ok`: current reading from a supported source
 * - `stale`: last known reading, older than the freshness budget or the source is failing
 * - `expired`: the window has reset since the last reading, so current usage is unknown
 * - `unavailable`: the source exists but could not supply this value right now
 * - `unsupported`: no supported machine-readable source exists for this value
 */
export type AllowanceStatus = 'ok' | 'stale' | 'expired' | 'unavailable' | 'unsupported';

export type WindowType = 'five_hour' | 'daily' | 'weekly' | 'monthly' | 'rolling' | 'balance' | 'none';

export type AllowanceUnit = 'percent' | 'requests' | 'credits' | 'usd' | 'count' | 'messages' | 'prompts';

export interface DataSource {
  /** Short name shown in the UI, e.g. "Claude Code status line". */
  name: string;
  kind: 'official-cli' | 'official-cli-protocol' | 'manual' | 'fixture';
  /** One sentence describing exactly where the number comes from. */
  detail: string;
}

export interface Allowance {
  /** Stable id, e.g. `claude.five_hour`. */
  id: string;
  provider: ProviderId;
  /** Human-readable allowance name, e.g. "5-hour session". */
  label: string;
  /** Product(s) drawing from this allowance, e.g. "Claude apps + Claude Code (shared)". */
  product: string;
  /** Model scope, e.g. "All models" or "GPT-5.5". */
  model: string | null;
  unit: AllowanceUnit;
  usedPercent: number | null;
  remainingPercent: number | null;
  used: number | null;
  remaining: number | null;
  total: number | null;
  windowType: WindowType;
  /** Length of the rolling window in minutes, when known. */
  windowMinutes: number | null;
  /** ISO timestamp of the next reset, when known. */
  resetsAt: string | null;
  /** ISO timestamp of when the provider produced this reading. */
  observedAt: string | null;
  source: DataSource;
  verification: Verification;
  status: AllowanceStatus;
  /** Why the value is stale / unavailable / unsupported. */
  reason: string | null;
  /** Optional short note shown beneath the meter. */
  note?: string | null;
}

export type ConnectionState =
  | 'connected' // live source configured and answering
  | 'waiting' // configured, waiting for first reading
  | 'needs_setup' // a one-time local step is required
  | 'signed_out' // provider CLI is installed but not signed in
  | 'not_installed' // provider CLI not found on this PC
  | 'error' // last refresh failed
  | 'manual_only' // no supported live source; manual entries + links
  | 'disabled'; // monitoring turned off by the user

export interface ProviderLink {
  label: string;
  url: string;
}

export interface InfoItem {
  label: string;
  value: string;
  hint?: string | null;
}

export interface ProviderSuggestion {
  text: string;
  /** The card action its button runs. */
  action: 'signIn';
  actionLabel: string;
}

export interface ProviderSnapshot {
  provider: ProviderId;
  displayName: string;
  connection: ConnectionState;
  /** Short plain-language connection summary. */
  connectionDetail: string;
  plan: string | null;
  accountLabel: string | null;
  /** Whether this provider has any supported automatic source. */
  liveCapable: boolean;
  monitoringEnabled: boolean;
  allowances: Allowance[];
  /** Extra facts that are not allowances (e.g. reset credits available). */
  info: InfoItem[];
  /** Things that cannot be read automatically, with where to see them. */
  unsupported: { label: string; why: string; link?: ProviderLink }[];
  /** An optional next step that would improve the readings (shown with its button on the laptop). */
  suggestion?: ProviderSuggestion | null;
  links: ProviderLink[];
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  nextRefreshAt: string | null;
  error: string | null;
  refreshing: boolean;
}

export interface HistoryPoint {
  t: string;
  usedPercent: number;
}

export interface HistorySeries {
  allowanceId: string;
  provider: ProviderId;
  label: string;
  points: HistoryPoint[];
}

export interface DashboardPayload {
  generatedAt: string;
  timezone: string;
  fixtureMode: boolean;
  monitoring: { enabled: boolean; intervalMinutes: number };
  providers: ProviderSnapshot[];
}

export interface ManualEntry {
  id: string;
  provider: ProviderId;
  label: string;
  unit: AllowanceUnit;
  used: number | null;
  total: number | null;
  remaining: number | null;
  resetsAt: string | null;
  note: string | null;
  updatedAt: string;
}

export type ThemePreference = 'dark' | 'light' | 'system';

export interface AppSettings {
  monitoringEnabled: boolean;
  refreshIntervalMinutes: number;
  theme: ThemePreference;
  notificationsEnabled: boolean;
  notifyThresholdPercent: number;
  providers: Record<ProviderId, { enabled: boolean }>;
}

export interface SessionInfo {
  authenticated: boolean;
  setupRequired: boolean;
  username: string | null;
  /** Present when a setup code is required (first run). */
  setupCodeRequired?: boolean;
  csrfToken?: string | null;
  /** Signed in automatically because "no password on this PC" is on. */
  passwordless?: boolean;
  /** No-password mode is on and this request is from this PC: the UI may sign in with the local token. */
  passwordlessAvailable?: boolean;
  /** The request came straight from this PC (not a phone through Tailscale). */
  onThisPc?: boolean;
}

export interface PhoneAccessInfo {
  enabled: boolean;
  host: string | null;
  scheme: 'https' | 'http' | null;
  url: string | null;
  enabledAt: string | null;
  cleanupPending?: 'https' | 'http' | null;
}

export interface WifiAccessInfo {
  enabled: boolean;
  port: number | null;
  hosts: string[];
  url: string | null;
  enabledAt: string | null;
  fingerprint: string | null;
}

export interface AccessInfo {
  passwordless: boolean;
  phone: PhoneAccessInfo;
  wifi: WifiAccessInfo;
  onThisPc: boolean;
  tailscale: {
    installed: boolean;
    running: boolean;
    dnsName: string | null;
    peerOses: string[];
    detail: string;
  };
}

/** GET /api/internal/summary: what the /aiusage Claude Code skill on this PC shows. */
export interface LocalSummary {
  dashboard: DashboardPayload;
  setupRequired: boolean;
  passwordless: boolean;
  phone: PhoneAccessInfo;
  wifi: WifiAccessInfo;
  /** Only when asked for (`?tailscale=1`). */
  tailscale: AccessInfo['tailscale'] | null;
}

export interface SourceDetail {
  provider: ProviderId;
  title: string;
  lines: InfoItem[];
}
