import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { UpdateInfo } from '../shared/types.ts';
import { APP_ROOT, APP_VERSION } from './config.ts';
import { kvGet, kvSet, type Db } from './db.ts';

// "Is there a newer version?" Only when the person presses the button. One GET to GitHub's
// public releases API (so GitHub sees an ordinary request from this PC); nothing is downloaded
// or run, and the result is a link to the release page. Cached for an hour.

const CACHE_KEY = 'updateCheck';
const CACHE_MS = 60 * 60 * 1000;

/** `owner/repo` from package.json's repository field, only for github.com. */
export function repositorySlug(): string | null {
  try {
    const pkg = JSON.parse(readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')) as { repository?: string | { url?: string } };
    const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    const m = url ? /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url) : null;
    return m ? `${m[1]}/${m[2]}` : null;
  } catch {
    return null;
  }
}

/** Compares version numbers the way Semantic Versioning orders them: pre-release suffixes sort before the release, and their dot-separated parts compare numerically when both are numbers (beta.2 < beta.10). Returns <0, 0, >0. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(v.trim());
    return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : null } : null;
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i]! - y.n[i]!;
  if (!x.pre || !y.pre) return x.pre ? -1 : y.pre ? 1 : 0;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

interface ReleaseEntry {
  tag_name?: unknown;
  html_url?: unknown;
  draft?: unknown;
}

export async function checkForUpdate(db: Db, now = new Date(), fetchImpl: typeof fetch = fetch, currentVersion = APP_VERSION): Promise<UpdateInfo> {
  const cached = kvGet<{ at: number; info: UpdateInfo }>(db, CACHE_KEY);
  if (cached && now.getTime() - cached.at < CACHE_MS && cached.info.currentVersion === currentVersion) return cached.info;
  const base: UpdateInfo = { currentVersion, latestVersion: null, upToDate: null, url: null, checkedAt: now.toISOString(), error: null };
  const slug = repositorySlug();
  if (!slug) return { ...base, error: 'This copy of the app does not say where its releases are published.' };
  // GitHub's "latest release" skips pre-releases, so a beta asks for the recent list instead and
  // takes the highest version in it (a beta is offered the next beta, or the final release).
  const prerelease = /^v?\d+\.\d+\.\d+-/.test(currentVersion);
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${slug}/releases${prerelease ? '?per_page=30' : '/latest'}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': `AIBucketMonitor/${currentVersion}` },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404) {
      return { ...base, error: 'No published release was found yet.' };
    }
    if (!res.ok) return { ...base, error: `GitHub answered ${res.status}.` };
    const body = (await res.json()) as ReleaseEntry | ReleaseEntry[];
    let release: ReleaseEntry | null = Array.isArray(body) ? null : body;
    if (Array.isArray(body)) {
      for (const entry of body) {
        if (entry?.draft === true || typeof entry?.tag_name !== 'string' || !/^v?\d+\.\d+\.\d+/.test(entry.tag_name)) continue;
        if (!release || compareVersions(entry.tag_name, release.tag_name as string) > 0) release = entry;
      }
      if (!release) return { ...base, error: 'No published release was found yet.' };
    }
    const tag = typeof release?.tag_name === 'string' ? release.tag_name : null;
    const url = typeof release?.html_url === 'string' && release.html_url.startsWith(`https://github.com/${slug}/`) ? release.html_url : null;
    if (!tag) return { ...base, error: 'The release information was not readable.' };
    const info: UpdateInfo = {
      ...base,
      latestVersion: tag.replace(/^v/, ''),
      upToDate: compareVersions(currentVersion, tag) >= 0,
      url,
    };
    kvSet(db, CACHE_KEY, { at: now.getTime(), info });
    return info;
  } catch (err) {
    return { ...base, error: `Couldn't reach GitHub: ${(err as Error).message}` };
  }
}
