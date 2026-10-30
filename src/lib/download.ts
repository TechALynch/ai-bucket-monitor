import { csrfHeaders } from './csrf.ts';

/**
 * Downloads the CSV export. It is fetched rather than linked so the session's token travels in a
 * header: in a link it would end up in the browser's history and download list. Throws with a
 * message to show when the server refuses (another export running, for example).
 */
export async function downloadCsv(url: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { headers: csrfHeaders(), credentials: 'same-origin' });
  } catch {
    throw new Error("Can't reach the local server. Is AI Bucket Monitor still running?");
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
    throw new Error(typeof data?.error === 'string' ? data.error : `The download failed (${res.status}).`);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'ai-bucket-monitor.csv';
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Long enough for the browser to start saving the file.
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}
