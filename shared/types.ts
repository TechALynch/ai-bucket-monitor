// Shared contract between the local server and the dashboard UI.
// Unknown values are always `null` — never coerced to zero.

export type ProviderId = 'claude' | 'openai' | 'gemini' | 'grok';

export const PROVIDER_IDS: readonly ProviderId[] = ['claude', 'openai', 'gemini', 'grok'];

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
  /** An estimate of when this window may fill up at the recent pace (provider-reported values only). */
  pace?: PaceEstimate | null;
}

/**
 * An estimate, never a promise. It is computed from this dashboard's own recent readings of a
 * provider-reported window, and only when enough of them exist.
 */
export interface PaceEstimate {
  /** `idle`: no meaningful change lately. `on_track`: not expected to fill before the reset. `may_reach`: expected to fill before the reset. */
  state: 'idle' | 'on_track' | 'may_reach';
  /** Percentage points of this window used per hour, over the lookback. */
  ratePerHour: number;
  /** When the window would reach 100% at this rate; null when idle. */
  projectedFullAt: string | null;
  /** Where the window would be at its reset at this rate (may exceed 100); null when the reset time is unknown or idle. */
  projectedAtReset: number | null;
  confidence: 'low' | 'medium' | 'high';
  /** How much time the estimate looked at, and how many readings it used. */
  basedOnMinutes: number;
  samples: number;
}

export type ConnectionState =
  | 'connected' // live source configured and answering
  | 'waiting' // configured, waiting for first reading
  | 'checking' // the first check hasn't finished, or hasn't been answered yet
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
  recommendation?: Recommendation | null;
  /** Whether a phone can reach the dashboard through Tailscale, while phone access is on (else null). */
  phone?: PhoneConnection | null;
}

/** The last check of phone access through Tailscale (server/phoneWatch.ts). */
export interface PhoneConnection {
  checkedAt: string;
  /** Tailscale is running and signed in on this PC. */
  tailscaleRunning: boolean;
  /** A phone (iOS / android) has joined the tailnet. */
  phoneJoined: boolean;
  /** Phones connected to the tailnet at that check. */
  phonesOnline: number;
  /** The phones were asked to answer a ping at that check (else Tailscale's device list, which lags). */
  verified: boolean;
  /** Since when no phone has been able to reach the dashboard (null while one can). */
  offlineSince: string | null;
  /** Whether Tailscale still sends the phone link to this dashboard, from the last check that could tell. */
  forward?: PhoneForward | null;
}

/**
 * Tailscale's forward for the phone link (server/access.ts, checkPhoneForward):
 * - `ok`: it points at this dashboard;
 * - `repaired`: it was gone, or pointed at a program on this PC that had stopped, and the app put it back;
 * - `other`: another program on this PC that is running gets the phone link now (`target`), so the app left it;
 * - `funnel`: Tailscale Funnel is on for the phone link's address, so the app left it;
 * - `renamed`: this PC's name in Tailscale changed, so the phone link is a new one;
 * - `failed`: putting the forward back didn't work (`error`).
 */
export interface PhoneForward {
  state: 'ok' | 'repaired' | 'other' | 'funnel' | 'renamed' | 'failed';
  checkedAt: string;
  target?: string | null;
  error?: string | null;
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
  /** Which kind of limit this is, when the person said (a Gemini app 5-hour or weekly limit, for example). */
  windowType?: 'five_hour' | 'daily' | 'weekly' | 'monthly' | null;
  updatedAt: string;
}

export type ThemePreference = 'dark' | 'light' | 'system';

export interface AppSettings {
  monitoringEnabled: boolean;
  refreshIntervalMinutes: number;
  theme: ThemePreference;
  alerts: AlertSettings;
  providers: Record<ProviderId, { enabled: boolean }>;
  /** The first-run checklist was finished or dismissed. */
  onboardingCompleted: boolean;
}

export interface AlertSettings {
  enabled: boolean;
  /** Percent-used levels that raise an alert once per window, ascending (for example 80 and 95). */
  thresholds: number[];
  /** Also alert when a window is used up. */
  onLimit: boolean;
  /** Also alert when a window that was high has reset. */
  onReset: boolean;
  /** Show a Windows desktop notification on the computer running the monitor. */
  desktop: boolean;
}

/** `phone`: phone access stopped working (no phone connected to Tailscale). */
export type AlertKind = 'threshold' | 'limit' | 'reset' | 'phone';

export interface AlertEvent {
  id: number;
  at: string;
  /** Null for alerts about the app itself rather than one provider's usage (phone access). */
  provider: ProviderId | null;
  allowanceId: string;
  label: string;
  kind: AlertKind;
  /** The threshold crossed, for `threshold` alerts. */
  level: number | null;
  title: string;
  body: string;
  acknowledged: boolean;
}

export interface AlertsPayload {
  alerts: AlertEvent[];
  unacknowledged: number;
}

// ---------- Recommendation ----------

export interface RecommendationRow {
  provider: ProviderId;
  /** Room left in this provider's tightest reliable window; null when nothing reliable is known. */
  headroomPercent: number | null;
  /** The window that limits it right now, e.g. "5-hour window". */
  bindingLabel: string | null;
  resetsAt: string | null;
  /** True when the reading is current and from a connected, provider-reported source. */
  reliable: boolean;
  /** Why it isn't (more) reliable: stale, signed out, manual only, and so on. */
  note: string | null;
}

export interface Recommendation {
  /** The provider with the most room right now, or null when nothing can be compared. */
  provider: ProviderId | null;
  title: string;
  /** Plain-language reasons, in order. */
  reasons: string[];
  /** Things that make the comparison less certain. */
  caveats: string[];
  ranking: RecommendationRow[];
}

// ---------- Activity (heat map) and weekly summary ----------

export interface ActivityDay {
  /** Local calendar day on the monitoring computer, YYYY-MM-DD. */
  day: string;
  /** The highest reading seen that day (percent of the window used). Exact, as observed. */
  peak: number;
  /** The sum of increases seen between readings that day. A lower bound: use between readings and resets is not seen. */
  gain: number;
  /** How many readings were recorded that day. */
  samples: number;
  /** How many resets (large drops) were seen that day. */
  resets: number;
}

export interface ActivitySeries {
  allowanceId: string;
  provider: ProviderId;
  label: string;
  windowType: WindowType;
  /** Only days with at least one reading appear. A missing day means "not observed", never zero use. */
  days: ActivityDay[];
}

export interface ActivityPayload {
  timezone: string;
  /** First and last day of the range, YYYY-MM-DD. */
  from: string;
  to: string;
  /** The earliest day with any reading, or null when there is no history yet. */
  firstDay: string | null;
  retentionDays: number;
  series: ActivitySeries[];
}

export interface WeeklyBucketSummary {
  allowanceId: string;
  label: string;
  windowType: WindowType;
  peak: number | null;
  previousPeak: number | null;
  /** Days with a reading, in this and the previous period. */
  daysObserved: number;
  previousDaysObserved: number;
  /** Days where use rose between readings. */
  activeDays: number;
  previousActiveDays: number;
  resets: number;
  previousResets: number;
  /** Day with the largest observed increase, or null. */
  busiestDay: string | null;
}

export interface WeeklySummary {
  timezone: string;
  /** The seven days ending today (inclusive), and the seven before them. */
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  daysWithData: number;
  providers: { provider: ProviderId; buckets: WeeklyBucketSummary[] }[];
  notes: string[];
}

// ---------- Devices, remote policy, updates ----------

export interface DeviceSession {
  /** Opaque id for revoking; not the session token. */
  id: string;
  kind: 'password' | 'local';
  /** Signed in through Tailscale or the home Wi-Fi rather than on this PC. */
  remote: boolean;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string | null;
  /** Null when it couldn't be determined. */
  upToDate: boolean | null;
  url: string | null;
  checkedAt: string;
  error: string | null;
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
  /** This device may change settings and manual values: always on this PC, on other devices only if allowed. */
  canEdit?: boolean;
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
  /** Other devices may change settings and manual values. Off by default: they are view-only. */
  remoteEdits: boolean;
  onThisPc: boolean;
  tailscale: {
    installed: boolean;
    running: boolean;
    dnsName: string | null;
    peerOses: string[];
    /** Phones (iOS / android) connected to the tailnet right now; a phone with Tailscale switched off isn't. */
    phonesOnline: number;
    /** `phonesOnline` counts phones that answered a ping just now ("Check again"), not Tailscale's lagging device list. */
    phonesVerified?: boolean;
    /** Tailscale Funnel (public internet exposure) is on for this PC's dashboard. Should never be true. */
    funnel: boolean;
    /** Tailscale is running, but whether Funnel is on couldn't be checked. */
    funnelUnknown: boolean;
    /** The Tailscale account this PC is signed in to. Filled in on this PC only, never for other devices. */
    account: string | null;
    /**
     * HTTPS certificates are turned on for the tailnet (its owner approves this once in Tailscale).
     * Sharing the dashboard over HTTPS needs it, so the dashboard waits for it to become true.
     */
    httpsEnabled: boolean;
    /** Tailscale gave no answer just now (the PC may be very busy): `running` is false, but whether it runs is unknown. */
    unknown?: boolean;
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
