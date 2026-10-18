import type { ActivityPayload, ProviderId, WeeklySummary } from '../../shared/types.ts';
import { csrfHeaders, withCsrf } from './csrf.ts';

// Typed fetch helpers for the Activity view: the daily history, the weekly summary and the CSV
// export link. All three are read-only GET requests, so they work the same on a view-only device.

export class InsightsApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'GET', headers: { Accept: 'application/json', ...csrfHeaders() }, credentials: 'same-origin', signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new InsightsApiError(0, "Can't reach the local server. Is AI Bucket Monitor still running?");
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const message = data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string' ? (data as { error: string }).error : `Request failed (${res.status}).`;
    throw new InsightsApiError(res.status, message);
  }
  return data as T;
}

/** Days of daily history to ask for. The server keeps about 400 days and clamps larger values. */
export const ACTIVITY_DAYS = 400;

export function fetchActivity(days: number = ACTIVITY_DAYS, signal?: AbortSignal): Promise<ActivityPayload> {
  return getJson<ActivityPayload>(`/api/activity?days=${encodeURIComponent(String(days))}`, signal);
}

export function fetchWeeklySummary(signal?: AbortSignal): Promise<WeeklySummary> {
  return getJson<WeeklySummary>('/api/summary/weekly', signal);
}

export type ExportGranularity = 'daily' | 'readings';

export interface ExportRequest {
  /** YYYY-MM-DD, or empty for no lower bound. */
  from: string;
  /** YYYY-MM-DD, or empty for no upper bound. */
  to: string;
  provider: ProviderId | 'all';
  granularity: ExportGranularity;
}

/** The download link for the CSV export. A link can't carry a header, so it carries the session token (csrf.ts). */
export function exportCsvUrl(r: ExportRequest): string {
  const q = new URLSearchParams();
  if (r.from) q.set('from', r.from);
  if (r.to) q.set('to', r.to);
  if (r.provider !== 'all') q.set('provider', r.provider);
  q.set('granularity', r.granularity);
  return withCsrf(`/api/export.csv?${q.toString()}`);
}
