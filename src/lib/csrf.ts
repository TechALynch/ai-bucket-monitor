// The session's CSRF token is a second credential next to the session cookie. Browsers send a
// 127.0.0.1 cookie to every port on this computer, but they keep localStorage per origin (and so
// per port), so a cookie that leaked to another local server is useless without this token. It is
// read again on every request, so a sign-in in one tab is picked up by the others.

const KEY = 'abm.csrf';
let memory: string | null = null;

export function getCsrfToken(): string | null {
  try {
    return localStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function storeCsrfToken(token: string | null | undefined): void {
  memory = token ?? null;
  try {
    if (memory) localStorage.setItem(KEY, memory);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the in-memory copy lasts until the page is reloaded */
  }
}

/** Headers that authenticate an API request (with the session cookie). */
export function csrfHeaders(): Record<string, string> {
  const token = getCsrfToken();
  return token ? { 'X-CSRF-Token': token } : {};
}

/** Adds the token to a download link, which can't carry a header. */
export function withCsrf(url: string): string {
  const token = getCsrfToken();
  if (!token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}csrf=${encodeURIComponent(token)}`;
}
