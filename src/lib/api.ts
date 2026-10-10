import type {
  AccessInfo,
  AppSettings,
  DashboardPayload,
  HistorySeries,
  InfoItem,
  ManualEntry,
  ProviderId,
  SessionInfo,
  SourceDetail,
} from '../../shared/types.ts';

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null | undefined) {
  csrfToken = token ?? null;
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
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  }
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
  access: () => request<AccessInfo>('GET', '/api/access'),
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
  history: (days = 7) => request<{ series: HistorySeries[] }>('GET', `/api/history?days=${days}`),
  clearHistory: () => request<{ ok: true; deleted: number }>('DELETE', '/api/history'),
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
