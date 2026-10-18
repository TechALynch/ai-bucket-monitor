// Typed helpers for the settings sheet's endpoints that src/lib/api.ts does not cover.
// Same rules as api.ts: same-origin cookie, JSON bodies, and the session's token on every request
// (kept in csrf.ts and shared with api.ts, so a token received after a password change is used here too).

import type { AlertSettings, AppSettings, DeviceSession, ProviderId, UpdateInfo } from '../../shared/types.ts';
import { repository as packageRepository, version as packageVersion } from '../../package.json';
import { ApiError } from './api.ts';
import { csrfHeaders, withCsrf } from './csrf.ts';

export const APP_VERSION: string = packageVersion;
export const PUBLISHER = 'AJACE Holdings LLC';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

async function request<T>(method: Method, url: string, body?: unknown, retried = false): Promise<T> {
  // Read on every call, so a token another part of the page just received is used.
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
    /* empty body */
  }
  if (!res.ok) {
    const message = typeof data.error === 'string' ? data.error : `Request failed (${res.status}).`;
    if (res.status === 403 && !retried && method !== 'GET' && /out of date/i.test(message)) {
      return request<T>(method, url, body, true);
    }
    throw new ApiError(res.status, message, data);
  }
  return data as T;
}

export interface TestAlertResult {
  ok: boolean;
  shown: boolean;
  message: string;
}

export const settingsApi = {
  /** Saves part of the alert settings; the server merges it and answers with the full settings. */
  saveAlerts: (patch: Partial<AlertSettings>) => request<AppSettings>('PUT', '/api/settings', { alerts: patch }),
  /** Laptop only. In demo mode nothing is shown and the message says so. */
  testAlert: () => request<TestAlertResult>('POST', '/api/alerts/test'),
  sessions: async (): Promise<DeviceSession[]> => (await request<{ sessions: DeviceSession[] }>('GET', '/api/sessions')).sessions,
  /** Laptop only. Refuses the current device. */
  revokeSession: (id: string) => request<{ ok: boolean }>('DELETE', `/api/sessions/${encodeURIComponent(id)}`),
  /** Laptop only. The password is required to turn it on. */
  setRemoteEdits: (enabled: boolean, currentPassword?: string) =>
    request<{ ok: true }>('POST', '/api/access/remote-edits', { enabled, currentPassword }),
  /** Laptop only. Contacts GitHub, and only when called. */
  checkForUpdate: () => request<UpdateInfo>('POST', '/api/update-check'),
};

export type ExportGranularity = 'daily' | 'readings';

export interface ExportChoice {
  provider: ProviderId | 'all';
  granularity: ExportGranularity;
  /** YYYY-MM-DD or empty for "from the beginning". */
  from: string;
  /** YYYY-MM-DD or empty for "up to today". */
  to: string;
}

/** The address of the CSV download for these choices (a plain link; the browser saves the file). */
export function exportUrl(choice: ExportChoice): string {
  const q = new URLSearchParams();
  if (choice.from) q.set('from', choice.from);
  if (choice.to) q.set('to', choice.to);
  if (choice.provider !== 'all') q.set('provider', choice.provider);
  q.set('granularity', choice.granularity);
  return withCsrf(`/api/export.csv?${q.toString()}`);
}

/** The project's GitHub address, from package.json's "repository" field (fixed when the app is built). */
export const REPOSITORY_URL: string | null = (() => {
  const url = typeof packageRepository === 'string' ? packageRepository : packageRepository?.url;
  const m = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url ?? '');
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
})();

export interface HelpLinks {
  reportBug: string;
  requestFeature: string;
  knownIssues: string;
  documentation: string;
  security: string;
}

/**
 * Where to report problems and find help: the project's GitHub issue forms, open bug reports, the
 * README and the security policy (which explains private vulnerability reporting). Null when this
 * build doesn't say where the project lives.
 */
export function helpLinks(repository: string | null = REPOSITORY_URL): HelpLinks | null {
  if (!repository) return null;
  return {
    reportBug: `${repository}/issues/new?template=bug_report.yml`,
    requestFeature: `${repository}/issues/new?template=feature_request.yml`,
    knownIssues: `${repository}/issues?q=${encodeURIComponent('is:issue is:open label:bug')}`,
    documentation: `${repository}#readme`,
    security: `${repository}/security/policy`,
  };
}

export interface ProjectLinks {
  repository: string;
  release: string;
  license: string;
  security: string;
}

/**
 * Project links derived from the release address an update check returned. Nothing is hard-coded:
 * without a GitHub release address there are no links at all.
 */
export function projectLinks(releaseUrl: string | null | undefined): ProjectLinks | null {
  if (!releaseUrl) return null;
  let u: URL;
  try {
    u = new URL(releaseUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== 'github.com') return null;
  const [owner, repo] = u.pathname.split('/').filter(Boolean);
  const safe = /^[A-Za-z0-9_.-]+$/;
  if (!owner || !repo || !safe.test(owner) || !safe.test(repo)) return null;
  const repository = `https://github.com/${owner}/${repo}`;
  return {
    repository,
    release: u.href,
    license: `${repository}/blob/HEAD/LICENSE`,
    security: `${repository}/security/policy`,
  };
}
