import type {
  AccessInfo,
  ActivityPayload,
  AlertsPayload,
  AppSettings,
  DashboardPayload,
  DeviceSession,
  HistorySeries,
  InfoItem,
  ManualEntry,
  ProviderId,
  SessionInfo,
  SourceDetail,
  UpdateInfo,
  WeeklySummary,
} from '../../shared/types.ts';
import { csrfHeaders, storeCsrfToken, withCsrf } from './csrf.ts';

/** Keeps the token the server gave at sign-in (see csrf.ts). */
export function setCsrfToken(token: string | null | undefined) {
  storeCsrfToken(token);
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();
export function onUnauthorized(fn: Listener) {
  unauthorizedListeners.add(fn);
  return () => {
    unauthorizedListeners.delete(fn);
  };
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  // Every request carries the token, reads included: the cookie alone is not enough (csrf.ts).
  const headers: Record<string, string> = { Accept: 'application/json', ...csrfHeaders() };
  if (method !== 'GET') headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError(0, "Can't reach the local server. Is AI Bucket Monitor still running?", {});
  }
  let data: Record<string, unknown> = {};
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  if (!res.ok) {
    if (res.status === 401 && !url.endsWith('/login') && !url.endsWith('/setup') && !url.endsWith('/session/local')) {
      unauthorizedListeners.forEach((fn) => fn());
    }
    throw new ApiError(res.status, (data.error as string) ?? `Request failed (${res.status}).`, data);
  }
  return data as T;
}

export const api = {
  session: () => request<SessionInfo>('GET', '/api/session'),
  setup: (setupCode: string, password: string) =>
    request<{ ok: true; csrfToken: string }>('POST', '/api/setup', { setupCode, password }),
  login: (username: string, password: string, remember = false) =>
    request<{ ok: true; csrfToken: string }>('POST', '/api/login', { username, password, remember }),
  logout: () => request<{ ok: true }>('POST', '/api/logout'),
  signInLocal: (token: string) => request<{ ok: true; csrfToken: string }>('POST', '/api/session/local', { token }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: true; csrfToken: string }>('POST', '/api/account/password', { currentPassword, newPassword }),
  signOutOthers: () => request<{ ok: true }>('POST', '/api/account/sign-out-others'),
  /** `fresh`: ask Tailscale again now instead of using its status from the last few seconds (this PC only). */
  access: (fresh = false) => request<AccessInfo>('GET', fresh ? '/api/access?fresh=1' : '/api/access'),
  setPasswordless: (enabled: boolean, currentPassword?: string) =>
    request<{ ok: true; csrfToken?: string; signedOut?: boolean }>('POST', '/api/access/passwordless', { enabled, currentPassword }),
  setWifiAccess: (enabled: boolean, currentPassword?: string) =>
    request<{ ok: true; csrfToken?: string; passwordlessTurnedOff?: boolean }>('POST', '/api/access/wifi', { enabled, currentPassword }),
  setPhoneAccess: (enabled: boolean, currentPassword?: string) =>
    request<{ ok: true; csrfToken?: string; passwordlessTurnedOff?: boolean; warning?: string | null }>('POST', '/api/access/phone', {
      enabled,
      currentPassword,
    }),
  dashboard: () => request<DashboardPayload>('GET', '/api/dashboard'),
  refresh: (provider?: ProviderId) => request<DashboardPayload>('POST', '/api/refresh', provider ? { provider } : {}),
  /** Recorded readings for the line charts. The server keeps raw readings for 90 days. */
  history: (days = 7) => request<{ series: HistorySeries[] }>('GET', `/api/history?days=${days}`),
  clearHistory: () => request<{ ok: true; deleted: number }>('DELETE', '/api/history'),
  /** Day-by-day activity for the calendar view. */
  activity: (days = 365) => request<ActivityPayload>('GET', `/api/activity?days=${days}`),
  weeklySummary: () => request<WeeklySummary>('GET', '/api/summary/weekly'),
  /** A link for `<a href download>`: the server sends the file as an attachment. */
  exportUrl: (opts: { from?: string; to?: string; provider?: ProviderId; granularity?: 'daily' | 'readings' } = {}) => {
    const q = new URLSearchParams();
    if (opts.from) q.set('from', opts.from);
    if (opts.to) q.set('to', opts.to);
    if (opts.provider) q.set('provider', opts.provider);
    if (opts.granularity) q.set('granularity', opts.granularity);
    const s = q.toString();
    return withCsrf(`/api/export.csv${s ? `?${s}` : ''}`);
  },
  alerts: (limit = 50) => request<AlertsPayload>('GET', `/api/alerts?limit=${limit}`),
  /** Marks alerts as read: the given ids, or every alert when none are given. Allowed from any device. */
  ackAlerts: (ids?: number[]) => request<{ ok: true; changed: number }>('POST', '/api/alerts/ack', ids ? { ids } : {}),
  /** Sends a test desktop notification to the monitoring computer (laptop only). */
  testAlert: () => request<{ ok: true; shown: boolean; message: string }>('POST', '/api/alerts/test'),
  sessions: () => request<{ sessions: DeviceSession[] }>('GET', '/api/sessions'),
  revokeSession: (id: string) => request<{ ok: boolean }>('DELETE', `/api/sessions/${encodeURIComponent(id)}`),
  /** Let other devices change settings and manual values (laptop only; the password is needed to turn it on). */
  setRemoteEdits: (enabled: boolean, currentPassword?: string) =>
    request<{ ok: true; access: AccessInfo }>('POST', '/api/access/remote-edits', { enabled, currentPassword }),
  updateCheck: () => request<UpdateInfo>('POST', '/api/update-check'),
  settings: () => request<AppSettings>('GET', '/api/settings'),
  saveSettings: (patch: Partial<AppSettings>) => request<AppSettings>('PUT', '/api/settings', patch),
  sources: () => request<{ providers: SourceDetail[]; app: InfoItem[] }>('GET', '/api/sources'),
  connect: (id: ProviderId) =>
    request<{ ok: true; message: string; dashboard: DashboardPayload }>('POST', `/api/providers/${id}/connect`),
  disconnect: (id: ProviderId) =>
    request<{ ok: true; message: string; dashboard: DashboardPayload }>('POST', `/api/providers/${id}/disconnect`),
  signIn: (id: ProviderId) => request<{ ok: true; message: string }>('POST', `/api/providers/${id}/sign-in`),
  manualList: () => request<{ entries: ManualEntry[] }>('GET', '/api/manual'),
  manualCreate: (entry: Partial<ManualEntry>) => request<{ entry: ManualEntry }>('POST', '/api/manual', entry),
  manualUpdate: (id: string, entry: Partial<ManualEntry>) => request<{ entry: ManualEntry }>('PUT', `/api/manual/${id}`, entry),
  manualDelete: (id: string) => request<{ ok: true }>('DELETE', `/api/manual/${id}`),
};
