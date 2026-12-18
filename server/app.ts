import { closeSync, existsSync, fstatSync, openSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, setCookie } from 'hono/cookie';
import { secureHeaders } from 'hono/secure-headers';
import type { ProviderId, SessionInfo, SourceDetail } from '../shared/types.ts';
import { PROVIDER_IDS } from '../shared/types.ts';
import { hashPassword, validateNewPassword, verifyPassword } from './auth/password.ts';
import {
  createAdmin,
  createSession,
  deleteLocalSessions,
  deleteOtherSessions,
  deleteRemoteSessions,
  deleteSession,
  getAdmin,
  getSession,
  touchSession,
  listSessions,
  randomToken,
  revokeSessionById,
  recordAuthFailure,
  resetThrottle,
  setAdminPassword,
  throttleRemainingMs,
  type SessionRecord,
  type SessionKind,
  type ThrottleBucket,
} from './auth/store.ts';
import {
  allowedHosts,
  allowedOrigins,
  disablePhoneAccess,
  enablePhoneAccess,
  getAccess,
  hasForwardingHeaders,
  invalidateTailscaleStatus,
  isDirectLocalRequest,
  isWifiRequest,
  maskAccount,
  NO_PHONE,
  NO_WIFI,
  remoteAccessOn,
  setAccess,
  tailscaleStatus,
  verifyPhones,
  type TailscaleStatus,
} from './access.ts';
import { dataPaths, DISPLAY_TIMEZONE, type AppConfig } from './config.ts';
import { acknowledgeAlerts, listAlerts } from './alerts.ts';
import { csvChunks, parseExportOptions } from './export.ts';
import { activity, RAW_RETENTION_DAYS } from './history.ts';
import { desktopToast } from './lib/toast.ts';
import { weeklySummary } from './summary.ts';
import { checkForUpdate } from './updates.ts';
import { kvSet, type Db } from './db.ts';
import { diagnosticsEnabled, timeRequests } from './lib/diagnostics.ts';
import { log } from './lib/log.ts';
import { clearResolveCache, openLoginTerminal } from './lib/exec.ts';
import type { Monitor } from './monitor.ts';
import { PhoneWatch } from './phoneWatch.ts';
import type { WifiController } from './wifi.ts';
import { connectClaude, removePlugin, uninstallBridge } from './providers/claudeBridge.ts';
import { CLAUDE_USAGE_LATCH_KEY, clearClaudeAuthCache, clearClaudeUsageCache } from './providers/claude.ts';
import { NO_ANSWER_KEY, TURN_LATCH_KEY } from './providers/gemini.ts';
import { clearGrokCache } from './providers/grok.ts';
import {
  countManualEntries,
  deleteManualEntry,
  getSettings,
  listManualEntries,
  MAX_MANUAL_ENTRIES,
  saveManualEntry,
  updateSettings,
  validateManualEntry,
} from './settings.ts';

export const SESSION_COOKIE = 'abm_session';

/** Least time between two provider checks that a Refresh from another device can start. */
export const REMOTE_REFRESH_COOLDOWN_MS = 60 * 1000;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A drive path written with either kind of slash (C:\Users\…, C:/Users/…, and so file:///C:/…),
// or a network path (\\server\share\…), up to the end of its line.
const LOCAL_PATH = /\b[A-Za-z]:[\\/][^\r\n"]*|\\\\[^\\/\s"]+\\[^\r\n"]*/g;

/**
 * What other devices see of the provider accounts and this PC's folders: e-mail addresses only
 * as "a…@example.com", and no local paths (they are of use only on the laptop itself).
 */
export function forOtherDevices<T>(payload: T): T {
  return JSON.parse(JSON.stringify(payload), (_key, value: unknown) =>
    typeof value === 'string' ? value.replace(EMAIL, (m) => maskAccount(m)).replace(LOCAL_PATH, '(a folder on the laptop)') : value,
  ) as T;
}

/** The launcher's server check: HMAC of the challenge, keyed by the shutdown token, bound to the port. */
export function healthProof(shutdownToken: string, port: number, challenge: string): string {
  return createHmac('sha256', shutdownToken).update(`abm-health:${port}:${challenge}`).digest('hex');
}

export interface AppDeps {
  db: Db;
  config: AppConfig;
  monitor: Monitor;
  /** Current first-run setup code, or null once an admin exists. */
  getSetupCode: () => string | null;
  clearSetupCode: () => void;
  shutdownToken: string | null;
  /**
   * Proof that a no-password sign-in comes from the owner's own Windows account: a random token
   * written to the owner's data folder at startup, handed to the browser by the launcher.
   */
  localToken: string | null;
  /**
   * The data folder (which holds the tokens) is readable only by the owner's Windows account.
   * No-password sign-in is refused when this could not be ensured.
   */
  dataDirPrivate: boolean;
  /** The home Wi-Fi HTTPS listener (absent in tests that don't need it). */
  wifi?: WifiController;
  /** How long a CSV export may take before it is ended (default five minutes; tests shorten it). */
  exportTimeoutMs?: number;
  /** Check every few minutes whether a phone can still reach the dashboard (the real server only). */
  watchPhone?: boolean;
  /** Stops the server; `by` says what asked, for the log. */
  onShutdown?: (by: string) => void;
}

type Env = { Variables: { session: SessionRecord; sessionToken: string } };

const safeEqual = (a: string, b: string) => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

async function readBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

export function createApp(deps: AppDeps) {
  const { db, config, monitor } = deps;
  const app = new Hono<Env>();

  // 0. Timing for diagnosing a slow server (ABM_DIAGNOSTICS=1 only).
  if (diagnosticsEnabled) app.use('*', timeRequests);

  // 1. Host allow-list: blocks DNS-rebinding attacks. Loopback always; the owner's tailnet
  //    name only while phone access is on (read per request, so turning it off takes effect at once).
  app.use('*', async (c, next) => {
    // Tailscale marks requests that came from the public internet through Funnel. The dashboard is
    // for the owner's own devices only, so those are refused whatever else they carry.
    if (c.req.header('tailscale-funnel-request') !== undefined) return c.text('Forbidden', 403);
    const host = (c.req.header('host') ?? '').toLowerCase();
    if (!allowedHosts(config, db).has(host)) return c.text('Forbidden host', 403);
    // A relayed request (proxy/Tailscale headers) is only ever accepted for the phone host.
    if (hasForwardingHeaders(c)) {
      const phone = getAccess(db).phone;
      if (!phone.enabled || host !== phone.host) return c.text('Forbidden host', 403);
    }
    await next();
  });

  app.onError((err, c) => {
    log.error(`${c.req.method} ${c.req.path}: ${err.message}`);
    return c.text('Internal Server Error', 500);
  });

  // 2. Security headers (strict CSP: everything is served locally; no third-party origins).
  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: 'no-referrer',
      xFrameOptions: 'DENY',
      strictTransportSecurity: false,
    }),
  );

  // 3. API request hygiene: small JSON bodies only, same-origin only, never cached.
  app.use('/api/*', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'Request too large.' }, 413) }));
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (origin && !allowedOrigins(config, db).has(origin.toLowerCase())) return c.json({ error: 'Cross-origin request blocked.' }, 403);
      if (c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'Cross-site request blocked.' }, 403);
      const ct = c.req.header('content-type') ?? '';
      if (!ct.toLowerCase().startsWith('application/json')) return c.json({ error: 'Expected application/json.' }, 415);
    }
    await next();
  });

  // ---------- public endpoints ----------

  app.get('/api/health', (c) => {
    const body: Record<string, unknown> = { ok: true, app: 'ai-bucket-monitor', setupRequired: !getAdmin(db) };
    // Lets the launcher confirm it is talking to the server its own account started (it knows the
    // shutdown token from the owner's data folder) before handing the browser a setup code or a
    // sign-in link. Anything else listening on the port can't produce this, and the port is part of
    // the proof, so a program on another port can't relay our answer.
    const challenge = c.req.query('challenge') ?? '';
    if (deps.shutdownToken && /^[0-9a-f]{32,128}$/.test(challenge)) {
      body.proof = healthProof(deps.shutdownToken, config.port, challenge);
    }
    return c.json(body);
  });

  /** Starts a session for this browser; null when a relayed (phone) request arrives after phone access was turned off. */
  const startSession = (c: Context, opts: { remember?: boolean; kind?: SessionKind } = {}) => {
    const remote = !isDirectLocalRequest(c, config.port);
    const phone = getAccess(db).phone;
    const viaPhoneHost = phone.enabled && (c.req.header('host') ?? '').toLowerCase() === phone.host;
    const viaWifi = isWifiRequest(c, db);
    // Re-checked here, after the password check: remote access may have been turned off meanwhile.
    if (remote && !viaPhoneHost && !viaWifi) return null;
    const { token, csrfToken, expiresAt } = createSession(db, Date.now(), { ...opts, remote });
    const viaHttpsPhone = (viaPhoneHost && phone.scheme === 'https') || viaWifi;
    const persistent = opts.remember || opts.kind === 'local';
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Strict',
      path: '/',
      secure: viaHttpsPhone,
      // Without "keep me signed in" the cookie ends with the browser session (server limits still apply).
      ...(persistent ? { maxAge: Math.floor((expiresAt - Date.now()) / 1000) } : {}),
    });
    return { token, csrfToken };
  };

  /**
   * A session is usable on this request only on the kind of channel it was created on: a session
   * made on this PC never works through Tailscale or the home Wi-Fi, and a session made on another
   * device never works when its cookie is replayed straight to this PC (which would otherwise
   * count as "this PC" and get its rights). `local` (no-password) sessions also need that mode on.
   */
  const usable = (c: Context, session: SessionRecord | null): SessionRecord | null => {
    if (!session) return null;
    const local = isDirectLocalRequest(c, config.port);
    if (session.remote === local) return null;
    if (session.kind === 'local' && (!getAccess(db).passwordless || !local)) return null;
    return session;
  };

  /**
   * The session's CSRF token is a second credential, not just a guard on writes. The dashboard keeps
   * it in its own origin's storage (browsers scope that by port), so a session cookie that leaked to
   * another server on this computer (browsers send 127.0.0.1 cookies to every port) is useless on
   * its own.
   */
  const presentedCsrf = (c: Context): string => c.req.header('x-csrf-token') ?? '';

  /** Every session cookie the browser sent, in order (another site on this host can plant extra ones). */
  const sessionCookies = (c: Context): string[] =>
    (c.req.header('cookie') ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${SESSION_COOKIE}=`))
      .map((part) => {
        try {
          return decodeURIComponent(part.slice(SESSION_COOKIE.length + 1));
        } catch {
          return '';
        }
      })
      .filter(Boolean)
      .slice(0, 5);

  /**
   * The session this request proves: a session cookie together with that session's CSRF token.
   * A cookie planted by another site on this host can't hide the real one, and a cookie on its own
   * neither counts as signed in nor keeps its session alive. `cookieOnly` says a usable session
   * cookie came without its token.
   */
  const provenSession = (c: Context): { session: SessionRecord; token: string } | { session: null; cookieOnly: boolean } => {
    if (!getAdmin(db)) return { session: null, cookieOnly: false };
    const presented = presentedCsrf(c);
    let cookieOnly = false;
    for (const token of sessionCookies(c)) {
      const session = usable(c, getSession(db, token, Date.now(), { touch: false }));
      if (!session) continue;
      if (presented && safeEqual(presented, session.csrfToken)) {
        touchSession(db, token);
        return { session, token };
      }
      cookieOnly = true;
    }
    return { session: null, cookieOnly };
  };

  app.get('/api/session', (c) => {
    const admin = getAdmin(db);
    const access = getAccess(db);
    const local = isDirectLocalRequest(c, config.port);
    // Signed in only when the browser also shows the token it was given at sign-in. The token is
    // never handed out here, so a cookie on its own reveals nothing.
    const { session } = provenSession(c);
    const info: SessionInfo = {
      authenticated: Boolean(session),
      setupRequired: !admin,
      username: session ? admin!.username : null,
      setupCodeRequired: !admin,
      csrfToken: null,
      passwordless: Boolean(session && session.kind === 'local'),
      // The UI may sign in without a password using the launcher's sign-in link.
      passwordlessAvailable: Boolean(admin && access.passwordless && local && deps.dataDirPrivate && deps.localToken),
      onThisPc: local,
      canEdit: local || access.remoteEdits,
    };
    return c.json(info);
  });

  // ---- throttling: per source, one password check at a time ----

  // Separate counters per way in, so guesses on the home Wi-Fi can't lock out the phone through
  // Tailscale, and neither can lock out this PC.
  const bucketOf = (c: Context): ThrottleBucket => (isDirectLocalRequest(c, config.port) ? 'local' : isWifiRequest(c, db) ? 'wifi' : 'relayed');

  const throttled = (c: Context) => {
    const ms = throttleRemainingMs(db, Date.now(), bucketOf(c));
    if (ms <= 0) return null;
    const seconds = Math.ceil(ms / 1000);
    c.header('Retry-After', String(seconds));
    return c.json({ error: `Too many attempts. Try again in ${seconds} seconds.`, retryAfterSeconds: seconds }, 429);
  };

  const lockedOut = (c: Context, lockedForMs: number) => {
    const seconds = Math.ceil(lockedForMs / 1000);
    c.header('Retry-After', String(seconds));
    return c.json({ error: `Too many attempts. Try again in ${seconds} seconds.`, retryAfterSeconds: seconds }, 429);
  };

  const BUCKET_NAME: Record<ThrottleBucket, string> = { local: 'this PC', wifi: 'home Wi-Fi', relayed: 'phone access' };

  /** Counts a failed attempt and logs it: what failed and from where, never what was typed. */
  const noteAuthFailure = (c: Context, what: string) => {
    const bucket = bucketOf(c);
    const r = recordAuthFailure(db, Date.now(), bucket);
    log.warn(`${what} failed (from ${BUCKET_NAME[bucket]})${r.lockedForMs > 0 ? `: too many attempts, locked for ${Math.ceil(r.lockedForMs / 1000)} seconds` : ''}`);
    return r;
  };

  // Password and code checks run strictly one after another, and each re-checks the lockout
  // once it is its turn, so a burst of parallel guesses can't slip past the attempt limit.
  // The waiting places are counted per source, so another device that keeps signing in (even with
  // the right password) can't fill the queue and block password checks on this PC.
  let authQueue: Promise<unknown> = Promise.resolve();
  const authWaiting: Record<ThrottleBucket, number> = { local: 0, relayed: 0, wifi: 0 };
  const MAX_AUTH_WAITING = 3;
  const withAuthLock = async (c: Context, fn: () => Promise<Response>): Promise<Response> => {
    const bucket = bucketOf(c);
    if (authWaiting[bucket] >= MAX_AUTH_WAITING) {
      c.header('Retry-After', '2');
      return c.json({ error: 'Too many sign-in attempts at once. Try again in a moment.', retryAfterSeconds: 2 }, 429);
    }
    authWaiting[bucket] += 1;
    const turn = authQueue.then(async () => {
      const blocked = throttled(c);
      return blocked ?? (await fn());
    });
    authQueue = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      authWaiting[bucket] -= 1;
    }
  };

  // Single-use sign-in links for the launcher, so the long-lived token itself never lands in the
  // browser's address bar or history.
  const LAUNCH_LINK_MS = 2 * 60 * 1000;
  const launchNonces = new Map<string, number>();
  const pruneNonces = (now: number) => {
    for (const [n, exp] of launchNonces) if (exp <= now) launchNonces.delete(n);
  };
  const passwordlessReady = (c: Context) =>
    Boolean(getAdmin(db)) && getAccess(db).passwordless && deps.dataDirPrivate && Boolean(deps.localToken) && isDirectLocalRequest(c, config.port);

  app.post('/api/internal/launch-link', (c) => {
    // Only the launcher on this PC, which reads the token from the owner's data folder.
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Forbidden' }, 403);
    const token = c.req.header('x-local-token') ?? '';
    if (!deps.localToken || !token || !safeEqual(token, deps.localToken)) return c.json({ error: 'Forbidden' }, 403);
    if (!passwordlessReady(c)) return c.json({ error: 'No-password mode is off.', passwordless: false }, 409);
    const now = Date.now();
    pruneNonces(now);
    if (launchNonces.size >= 20) launchNonces.delete(launchNonces.keys().next().value!);
    const nonce = randomToken(24);
    launchNonces.set(nonce, now + LAUNCH_LINK_MS);
    return c.json({ ok: true, nonce, expiresInSeconds: LAUNCH_LINK_MS / 1000 });
  });

  app.post('/api/session/local', async (c) => {
    const body = await readBody(c);
    if (!passwordlessReady(c)) return c.json({ error: 'No-password sign-in is not available here.' }, 403);
    const provided = typeof body.token === 'string' ? body.token : '';
    const now = Date.now();
    pruneNonces(now);
    // A launcher link (single use) or the token itself. Neither can be guessed, so a mismatch is
    // not counted against the password lockout: a stale link left in a tab must never lock you out.
    const viaLink = Boolean(provided) && launchNonces.has(provided);
    if (viaLink) launchNonces.delete(provided);
    if (!viaLink && !(provided && safeEqual(provided, deps.localToken!))) {
      return c.json({ error: 'Open the dashboard from the AI Bucket Monitor icon to sign in without a password.' }, 403);
    }
    const started = startSession(c, { kind: 'local' });
    if (!started) return c.json({ error: 'No-password sign-in is not available here.' }, 403);
    return c.json({ ok: true, csrfToken: started.csrfToken });
  });

  app.post('/api/setup', async (c) => {
    if (getAdmin(db)) return c.json({ error: 'Setup is already complete. Sign in instead.' }, 409);
    const body = await readBody(c);
    return withAuthLock(c, async () => {
      if (getAdmin(db)) return c.json({ error: 'Setup is already complete. Sign in instead.' }, 409);
      const expected = deps.getSetupCode();
      const provided = typeof body.setupCode === 'string' ? body.setupCode.trim() : '';
      if (!expected || !provided || !safeEqual(provided, expected)) {
        const r = noteAuthFailure(c, 'setup code');
        if (r.lockedForMs > 0) return lockedOut(c, r.lockedForMs);
        return c.json(
          {
            error: 'That setup code is not correct. It is shown in the launcher window and saved as setup-code.txt in %LOCALAPPDATA%\\AIBucketMonitor.',
            attemptsLeft: r.attemptsLeft,
          },
          403,
        );
      }
      const problem = validateNewPassword(body.password);
      if (problem) return c.json({ error: problem }, 400);
      createAdmin(db, await hashPassword(body.password as string));
      resetThrottle(db, bucketOf(c));
      deps.clearSetupCode();
      const started = startSession(c);
      log.info('admin account created');
      if (!started) return c.json({ error: 'Phone access is turned off. Sign in on the laptop itself.' }, 403);
      return c.json({ ok: true, csrfToken: started.csrfToken });
    });
  });

  app.post('/api/login', async (c) => {
    if (!getAdmin(db)) return c.json({ error: 'Finish first-time setup before signing in.' }, 409);
    const body = await readBody(c);
    return withAuthLock(c, async () => {
      const admin = getAdmin(db)!;
      const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      // Always run the hash check so timing doesn't reveal whether the username matched.
      const ok = (await verifyPassword(password, admin.password_hash)) && username === admin.username.toLowerCase();
      if (!ok) {
        const r = noteAuthFailure(c, 'sign-in');
        if (r.lockedForMs > 0) return lockedOut(c, r.lockedForMs);
        return c.json({ error: 'Incorrect username or password.', attemptsLeft: r.attemptsLeft }, 401);
      }
      resetThrottle(db, bucketOf(c));
      const started = startSession(c, { remember: body.remember === true });
      if (!started) return c.json({ error: 'Phone access is turned off. Sign in on the laptop itself.' }, 403);
      return c.json({ ok: true, csrfToken: started.csrfToken });
    });
  });

  app.post('/api/logout', (c) => {
    // The cookie is always cleared; the session itself ends only when its token came with it, so a
    // leaked cookie on its own can't sign the owner out.
    const proven = provenSession(c);
    if (proven.session) deleteSession(db, proven.token);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.post('/api/internal/shutdown', async (c) => {
    // Only the tray program and the stop script on this PC (they read the token from the owner's data folder).
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Forbidden' }, 403);
    const token = c.req.header('x-shutdown-token') ?? '';
    if (!deps.shutdownToken || !token || !safeEqual(token, deps.shutdownToken)) return c.json({ error: 'Forbidden' }, 403);
    const { by } = await readBody(c);
    const who = by === 'tray' ? 'the tray menu (Exit)' : by === 'exit-command' ? 'AIBucketMonitor.exe --exit (the Stop shortcut, the installer or the uninstaller)' : 'the local stop script';
    log.info(`shutdown requested by ${who}`);
    setTimeout(() => deps.onShutdown?.(who), 50);
    return c.json({ ok: true });
  });

  app.get('/api/internal/summary', async (c) => {
    // For the /aiusage Claude Code skill on this PC. Like the stop script, it reads the token from
    // the owner's data folder, which already holds everything this returns.
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Forbidden' }, 403);
    const token = c.req.header('x-shutdown-token') ?? '';
    if (!deps.shutdownToken || !token || !safeEqual(token, deps.shutdownToken)) return c.json({ error: 'Forbidden' }, 403);
    const access = getAccess(db);
    const tailscale = c.req.query('tailscale') === '1' ? (simulateTailscale() ? DEMO_TAILSCALE : await tailscaleStatus(config.port)) : null;
    return c.json({ dashboard: monitor.dashboard(), setupRequired: !getAdmin(db), passwordless: access.passwordless, phone: access.phone, wifi: access.wifi, tailscale });
  });

  /** Token-authenticated, loopback-only endpoints used by the tray app on this PC. */
  const trayAuth = (c: Context): Response | null => {
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Forbidden' }, 403);
    const token = c.req.header('x-shutdown-token') ?? '';
    if (!deps.shutdownToken || !token || !safeEqual(token, deps.shutdownToken)) return c.json({ error: 'Forbidden' }, 403);
    return null;
  };

  app.post('/api/internal/monitoring', async (c) => {
    const denied = trayAuth(c);
    if (denied) return denied;
    const body = await readBody(c);
    if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled must be true or false.' }, 400);
    monitor.setMonitoring(body.enabled);
    return c.json({ ok: true, enabled: getSettings(db).monitoringEnabled });
  });

  app.post('/api/internal/alerts/pending', (c) => {
    const denied = trayAuth(c);
    if (denied) return denied;
    return c.json({ notices: monitor.takePendingDesktopNotices() });
  });

  // ---------- authenticated endpoints ----------

  const PUBLIC = new Set(['/api/health', '/api/session', '/api/session/local', '/api/setup', '/api/login', '/api/logout', '/api/internal/shutdown', '/api/internal/launch-link', '/api/internal/summary', '/api/internal/wifi', '/api/internal/monitoring', '/api/internal/alerts/pending']);
  app.use('/api/*', async (c, next) => {
    if (PUBLIC.has(c.req.path)) return next();
    const proven = provenSession(c);
    if (!proven.session) {
      if (!proven.cookieOnly || c.req.method === 'GET' || c.req.method === 'HEAD') return c.json({ error: 'Sign in to continue.' }, 401);
      return c.json({ error: 'Your session token is out of date. Reload the page.' }, 403);
    }
    c.set('session', proven.session);
    c.set('sessionToken', proven.token);
    await next();
  });

  // Other devices (a phone through Tailscale, the home Wi-Fi) are view-only. They may refresh and
  // dismiss alerts; changing settings or manual values needs the owner to allow it on this PC,
  // and everything about accounts, providers, access and history stays on this PC.
  const REMOTE_ALWAYS = new Set(['/api/refresh', '/api/alerts/ack']);
  app.use('/api/*', async (c, next) => {
    const m = c.req.method;
    if (m === 'GET' || m === 'HEAD' || PUBLIC.has(c.req.path)) return next();
    if (isDirectLocalRequest(c, config.port)) return next();
    if (REMOTE_ALWAYS.has(c.req.path)) return next();
    const editable = c.req.path === '/api/settings' || c.req.path === '/api/manual' || c.req.path.startsWith('/api/manual/');
    if (editable && getAccess(db).remoteEdits) return next();
    return c.json({ error: "This device can view the dashboard but can't change it. Make the change on the laptop, or allow changes from other devices in Settings → Access." }, 403);
  });

  /** Verifies the admin password inside the auth lock; returns an error response, or null when correct. */
  const checkPassword = async (c: Context, password: unknown): Promise<Response | null> => {
    if (typeof password !== 'string' || !(await verifyPassword(password, getAdmin(db)!.password_hash))) {
      const r = noteAuthFailure(c, 'password confirmation');
      if (r.lockedForMs > 0) return lockedOut(c, r.lockedForMs);
      return c.json({ error: 'Your password is not correct.' }, 400);
    }
    resetThrottle(db, bucketOf(c));
    return null;
  };

  app.post('/api/account/password', async (c) => {
    const body = await readBody(c);
    return withAuthLock(c, async () => {
      const bad = await checkPassword(c, body.currentPassword);
      if (bad) return bad.status === 400 ? c.json({ error: 'Your current password is not correct.' }, 400) : bad;
      const problem = validateNewPassword(body.newPassword);
      if (problem) return c.json({ error: problem }, 400);
      if (body.newPassword === body.currentPassword) return c.json({ error: 'Choose a password different from the current one.' }, 400);
      setAdminPassword(db, await hashPassword(body.newPassword as string)); // signs out all sessions
      const started = startSession(c); // keep this browser signed in
      if (!started) return c.json({ ok: true, signedOut: true });
      return c.json({ ok: true, csrfToken: started.csrfToken });
    });
  });

  app.post('/api/account/sign-out-others', (c) => {
    deleteOtherSessions(db, c.get('sessionToken'));
    return c.json({ ok: true });
  });

  // ---------- access: phone (Tailscale) and no-password mode ----------

  // Demo mode never touches the real Tailscale (tests can still point ABM_TAILSCALE_PATH at a fake).
  const simulateTailscale = () => Boolean(config.fixtureScenario) && !process.env.ABM_TAILSCALE_PATH;
  const DEMO_TAILSCALE: TailscaleStatus = { installed: true, running: true, dnsName: 'demo-laptop.example.ts.net', peerOses: ['iOS'], phonesOnline: 1, funnel: false, funnelUnknown: false, account: 'demo@example.com', httpsEnabled: true, detail: 'Demo mode.' };

  // Whether a phone can still reach the dashboard while phone access is on (alerts when it can't).
  const phoneWatch = new PhoneWatch(db, {
    port: config.port,
    simulated: () => (simulateTailscale() ? DEMO_TAILSCALE : null),
    notify: (notice) => {
      if (!config.fixtureScenario && !config.disableProviderProcesses) monitor.queueDesktopNotice(notice);
    },
  });
  if (deps.watchPhone) phoneWatch.start();

  app.get('/api/access', async (c) => {
    const access = getAccess(db);
    const onThisPc = isDirectLocalRequest(c, config.port);
    // "Check again" on the laptop skips the few-seconds cache and asks each phone to answer a ping;
    // other devices always get the cached status.
    const fresh = onThisPc && c.req.query('fresh') === '1';
    if (fresh) invalidateTailscaleStatus();
    let status = simulateTailscale() ? DEMO_TAILSCALE : await tailscaleStatus(config.port);
    if (fresh && !simulateTailscale() && getAccess(db).phone.enabled) {
      // Check again also makes sure Tailscale still sends the phone link to this dashboard.
      if (status.running) await phoneWatch.checkForward(status.dnsName);
      status = await verifyPhones(status);
    }
    phoneWatch.observe(status);
    // The account's name is shown on this PC only; other devices don't need to see it.
    return c.json({ ...access, onThisPc, tailscale: onThisPc ? status : { ...status, account: null } });
  });

  app.post('/api/access/passwordless', async (c) => {
    const body = await readBody(c);
    if (body.enabled === true) {
      if (!isDirectLocalRequest(c, config.port)) {
        return c.json({ error: 'Turn this on from the laptop itself, at http://127.0.0.1.' }, 403);
      }
      return withAuthLock(c, async () => {
        const bad = await checkPassword(c, body.currentPassword);
        if (bad) return bad;
        // Re-read after the password check: phone access may have changed meanwhile.
        const current = getAccess(db);
        if (remoteAccessOn(current) || current.phone.cleanupPending) {
          return c.json({ error: 'Turn off phone and Wi-Fi access first. A password is always required while other devices can reach the dashboard.' }, 409);
        }
        if (!deps.dataDirPrivate) {
          return c.json({ error: "No-password mode needs the data folder to be private to your Windows account, and that couldn't be set up. The server log has details." }, 409);
        }
        setAccess(db, { ...current, passwordless: true });
        log.info('no-password mode turned on (this PC only)');
        return c.json({ ok: true, access: getAccess(db) });
      });
    }
    setAccess(db, { ...getAccess(db), passwordless: false });
    deleteLocalSessions(db);
    // A browser signed in without a password is signed out too; it never gets a password session for free.
    const signedOut = c.get('session').kind === 'local';
    if (signedOut) deleteCookie(c, SESSION_COOKIE, { path: '/' });
    log.info('no-password mode turned off');
    return c.json({ ok: true, access: getAccess(db), signedOut });
  });

  app.post('/api/access/phone', async (c) => {
    // Runs Tailscale on the laptop: only from the laptop itself.
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Do this on the laptop itself, at http://127.0.0.1.' }, 403);
    const body = await readBody(c);
    if (body.enabled === true) {
      return withAuthLock(c, async () => {
        const bad = await checkPassword(c, body.currentPassword);
        if (bad) return bad;
        const result = simulateTailscale()
          ? ({
              ok: true,
              phone: { enabled: true, host: DEMO_TAILSCALE.dnsName, scheme: 'https', url: `https://${DEMO_TAILSCALE.dnsName}/`, enabledAt: new Date().toISOString(), cleanupPending: null },
            } as const)
          : await enablePhoneAccess(config);
        if (!result.ok) return c.json({ error: result.error, enableUrl: result.enableUrl ?? null }, 400);
        // Phone access and no-password mode are never on together (state re-read after the awaits).
        const wasPasswordless = getAccess(db).passwordless;
        setAccess(db, { ...getAccess(db), passwordless: false, phone: { ...result.phone, cleanupPending: null } });
        deleteLocalSessions(db);
        deleteRemoteSessions(db); // a fresh start for phones, whatever happened before
        // The password was just confirmed, so a browser on a no-password session keeps a normal one.
        const csrfToken = c.get('session').kind === 'local' ? startSession(c)?.csrfToken : undefined;
        log.info(`phone access turned on (${result.phone.scheme})`);
        return c.json({ ok: true, access: getAccess(db), passwordlessTurnedOff: wasPasswordless, csrfToken });
      });
    }
    // Remove the host from the allow-list and sign out every phone session first, so phone
    // requests stop immediately; then ask Tailscale to remove its forward.
    const before = getAccess(db);
    const scheme = before.phone.scheme ?? before.phone.cleanupPending ?? null;
    setAccess(db, { ...before, phone: { ...NO_PHONE, cleanupPending: scheme } });
    deleteRemoteSessions(db);
    const warning = simulateTailscale() ? null : await disablePhoneAccess(config, scheme);
    const after = getAccess(db);
    setAccess(db, { ...after, phone: { ...after.phone, cleanupPending: warning ? scheme : null } });
    log.info(warning ? `phone access turned off; Tailscale cleanup pending: ${warning}` : 'phone access turned off');
    return c.json({ ok: true, access: getAccess(db), warning });
  });

  app.post('/api/access/remote-edits', async (c) => {
    // Widening what other devices may do is decided on this PC, with the password.
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Do this on the laptop itself, at http://127.0.0.1.' }, 403);
    const body = await readBody(c);
    if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled must be true or false.' }, 400);
    if (body.enabled) {
      return withAuthLock(c, async () => {
        const bad = await checkPassword(c, body.currentPassword);
        if (bad) return bad;
        setAccess(db, { ...getAccess(db), remoteEdits: true });
        log.info('other devices may now change settings and manual values');
        return c.json({ ok: true, access: getAccess(db) });
      });
    }
    setAccess(db, { ...getAccess(db), remoteEdits: false });
    log.info('other devices are view-only again');
    return c.json({ ok: true, access: getAccess(db) });
  });

  // Home Wi-Fi access: an HTTPS listener on the local network (server/wifi.ts).
  const DEMO_WIFI = { port: 4843, hosts: ['192.168.1.20:4843'], fingerprint: 'DE:MO:00:00' };

  const turnWifiOn = async (c: Context, how: string) => {
    const result = config.fixtureScenario
      ? ({ ok: true, ...DEMO_WIFI } as const)
      : deps.wifi
        ? await deps.wifi.start()
        : ({ ok: false, error: 'Home Wi-Fi access is not available in this build.' } as const);
    if (!result.ok) {
      log.warn(`home Wi-Fi access could not be turned on: ${result.error}`);
      return c.json({ error: result.error }, 400);
    }
    const wasPasswordless = getAccess(db).passwordless;
    setAccess(db, {
      ...getAccess(db),
      passwordless: false,
      wifi: { enabled: true, port: result.port, hosts: result.hosts, url: `https://${result.hosts[0]}/`, enabledAt: new Date().toISOString(), fingerprint: result.fingerprint },
    });
    deleteLocalSessions(db);
    const session = c.get('session') as SessionRecord | undefined;
    const csrfToken = session?.kind === 'local' ? startSession(c)?.csrfToken : undefined;
    log.info(`home Wi-Fi access turned on ${how} (${result.hosts.join(', ')})`);
    return c.json({ ok: true, access: getAccess(db), passwordlessTurnedOff: wasPasswordless, csrfToken });
  };

  const turnWifiOff = async (c: Context) => {
    // Stop accepting Wi-Fi requests and sign out every other device first, then close the listener.
    setAccess(db, { ...getAccess(db), wifi: NO_WIFI });
    deleteRemoteSessions(db);
    await deps.wifi?.stop();
    log.info('home Wi-Fi access turned off');
    return c.json({ ok: true, access: getAccess(db) });
  };

  app.post('/api/access/wifi', async (c) => {
    // Opens a listener on the laptop: only from the laptop itself.
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Do this on the laptop itself, at http://127.0.0.1.' }, 403);
    const body = await readBody(c);
    if (body.enabled !== true) return turnWifiOff(c);
    return withAuthLock(c, async () => {
      const bad = await checkPassword(c, body.currentPassword);
      return bad ?? (await turnWifiOn(c, 'from the dashboard on this PC, password confirmed'));
    });
  });

  // `/aiusage wifi` on this PC. Same trust as the reset-password tool: it runs as the owner's
  // Windows account and proves it with the token in the owner's data folder. Phones still sign in
  // with the password.
  app.post('/api/internal/wifi', async (c) => {
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Forbidden' }, 403);
    const token = c.req.header('x-shutdown-token') ?? '';
    if (!deps.shutdownToken || !token || !safeEqual(token, deps.shutdownToken)) return c.json({ error: 'Forbidden' }, 403);
    if (!getAdmin(db)) return c.json({ error: 'Finish first-time setup (create your password) before turning on Wi-Fi access.' }, 409);
    const body = await readBody(c);
    if (body.enabled !== true) return turnWifiOff(c);
    // The token alone proves only that the caller can read the data folder. If that folder isn't
    // private to this Windows account, another account could read it too: ask for the password.
    if (!deps.dataDirPrivate) {
      return c.json({ error: "The data folder isn't private to your Windows account, so Wi-Fi access can't be turned on from here. Turn it on in Settings → Access on the laptop, with your password." }, 409);
    }
    return withAuthLock(c, () => turnWifiOn(c, 'by /aiusage wifi on this PC'));
  });

  const dashboardFor = (c: Context) => {
    const phone = phoneWatch.summary();
    const payload = { ...monitor.dashboard(), phone };
    if (isDirectLocalRequest(c, config.port)) return payload;
    // Where Tailscale's forward points, and what Tailscale said, are for this PC's flag only.
    const forward = phone?.forward ? { state: phone.forward.state, checkedAt: phone.forward.checkedAt } : (phone?.forward ?? null);
    return forOtherDevices({ ...payload, phone: phone ? { ...phone, forward } : phone });
  };

  app.get('/api/dashboard', (c) => c.json(dashboardFor(c)));

  app.post('/api/refresh', async (c) => {
    const body = await readBody(c);
    const provider = body.provider as ProviderId | undefined;
    if (provider && !PROVIDER_IDS.includes(provider)) return c.json({ error: 'Unknown provider.' }, 400);
    // A tool installed since the last look is found now, not when the remembered answer runs out.
    clearResolveCache();
    // Another device may refresh, but can't make the laptop start provider tools more than once a minute.
    const cooldown = isDirectLocalRequest(c, config.port) ? undefined : REMOTE_REFRESH_COOLDOWN_MS;
    await (provider ? monitor.refresh(provider, true, cooldown) : monitor.refreshAll(true, cooldown));
    // Refresh all on the laptop also checks again, at once, whether a phone can reach the dashboard.
    if (!provider && cooldown === undefined) await phoneWatch.check(true).catch((err) => log.warn(`phone access check failed: ${(err as Error).message}`));
    return c.json(dashboardFor(c));
  });

  app.get('/api/history', (c) => {
    const days = Math.min(RAW_RETENTION_DAYS, Math.max(1, Number(c.req.query('days')) || 7));
    return c.json({ series: monitor.history(days) });
  });

  app.delete('/api/history', (c) => c.json({ ok: true, deleted: monitor.clearHistory() }));

  // ---------- activity calendar, weekly summary, export ----------

  app.get('/api/activity', (c) => c.json(activity(db, Number(c.req.query('days')) || 365, DISPLAY_TIMEZONE)));

  app.get('/api/summary/weekly', (c) => c.json(weeklySummary(db, DISPLAY_TIMEZONE)));

  let activeExports = 0;
  const MAX_EXPORTS = 2;
  app.get('/api/export.csv', (c) => {
    const opts = parseExportOptions({
      from: c.req.query('from'),
      to: c.req.query('to'),
      provider: c.req.query('provider'),
      granularity: c.req.query('granularity'),
    });
    if (typeof opts === 'string') return c.json({ error: opts }, 400);
    // HEAD runs this handler too, but reads no body: answer it without taking an export's place.
    if (c.req.method === 'HEAD') return new Response(null, { headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store' } });
    // Sent a page of rows at a time as the client reads, and at most two at once, so exports
    // (which any signed-in device may request) can't pile up in memory or stall the server.
    if (activeExports >= MAX_EXPORTS) {
      c.header('Retry-After', '5');
      return c.json({ error: 'Another export is still downloading. Try again in a moment.' }, 429);
    }
    activeExports += 1;
    let finished = false;
    let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
    const finish = () => {
      if (!finished) {
        finished = true;
        activeExports -= 1;
        clearTimeout(timer);
      }
    };
    // A client that stops reading can't hold its place for ever: after five minutes the download
    // ends and its connection closes, so it can't take a new place while the old one stays open.
    const timer = setTimeout(
      () => {
        finish();
        try {
          stream?.error(new Error('The export took too long.'));
        } catch {
          /* already closed */
        }
        (c.env as { outgoing?: { destroy?: () => void } } | undefined)?.outgoing?.destroy?.();
      },
      deps.exportTimeoutMs ?? 5 * 60 * 1000,
    );
    timer.unref();
    const chunks = csvChunks(db, opts);
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
      },
      async pull(controller) {
        // Let other requests in between pages, even when the client reads as fast as it can.
        await new Promise((resolve) => setImmediate(resolve));
        if (finished) return;
        try {
          const next = chunks.next();
          if (next.done) {
            finish();
            controller.close();
          } else {
            controller.enqueue(encoder.encode(next.value));
          }
        } catch (err) {
          finish();
          controller.error(err);
        }
      },
      cancel() {
        finish();
      },
    });
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(body, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="ai-bucket-monitor-${opts.granularity}-${stamp}.csv"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  // ---------- alerts ----------

  app.get('/api/alerts', (c) => c.json(listAlerts(db, Math.trunc(Number(c.req.query('limit'))) || 50)));

  app.post('/api/alerts/ack', async (c) => {
    const body = await readBody(c);
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n) => Number.isInteger(n)) : undefined;
    return c.json({ ok: true, changed: acknowledgeAlerts(db, ids) });
  });

  app.post('/api/alerts/test', async (c) => {
    if (config.fixtureScenario || config.disableProviderProcesses) return c.json({ ok: true, shown: false, message: 'Demo mode: no desktop notification is shown.' });
    // With the tray app running, the test goes the way real alerts go: the tray shows it.
    if (monitor.trayActive()) {
      monitor.queueDesktopNotice({ title: 'AI Bucket Monitor', body: 'Desktop notifications are working.' });
      return c.json({
        ok: true,
        shown: true,
        message: 'A test notification was handed to the AI Bucket Monitor tray app. It appears within about 10 seconds, unless Focus assist or Windows notification settings hide it.',
      });
    }
    const shown = await desktopToast('AI Bucket Monitor', 'Desktop notifications are working.');
    return c.json({
      ok: true,
      shown,
      message: shown ? 'A test notification was sent to this PC.' : "Windows didn't show the notification. Check that notifications and Focus assist allow it.",
    });
  });

  // ---------- devices ----------

  app.get('/api/sessions', (c) => {
    const rows = listSessions(db, c.get('sessionToken'));
    return c.json({
      sessions: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        remote: r.remote,
        createdAt: new Date(r.createdAt).toISOString(),
        lastSeenAt: new Date(r.lastSeenAt).toISOString(),
        expiresAt: new Date(r.expiresAt).toISOString(),
        current: r.current,
      })),
    });
  });

  app.delete('/api/sessions/:id', (c) => {
    const rows = listSessions(db, c.get('sessionToken'));
    const target = rows.find((r) => r.id === c.req.param('id'));
    if (target?.current) return c.json({ error: 'That is this device. Use Sign out instead.' }, 400);
    return c.json({ ok: revokeSessionById(db, c.req.param('id')) });
  });

  // ---------- updates ----------

  app.post('/api/update-check', async (c) => c.json(await checkForUpdate(db)));

  app.get('/api/settings', (c) => c.json(getSettings(db)));

  app.put('/api/settings', async (c) => {
    const body = await readBody(c);
    // Turning providers on or off makes the laptop run (or stop running) their CLIs: laptop only,
    // like Connect and Disconnect.
    if (body.providers !== undefined && !isDirectLocalRequest(c, config.port)) {
      return c.json({ error: 'Do this on the laptop itself, at http://127.0.0.1.' }, 403);
    }
    const before = getSettings(db);
    const result = updateSettings(db, body);
    if (typeof result === 'string') return c.json({ error: result }, 400);
    if (!before.monitoringEnabled && result.monitoringEnabled) {
      // From another device, switching monitoring back on is one more way to start provider checks,
      // so it keeps the limit that device's Refresh has.
      void (isDirectLocalRequest(c, config.port) ? monitor.refreshAll(false) : monitor.refreshAll(true, REMOTE_REFRESH_COOLDOWN_MS));
    }
    for (const id of PROVIDER_IDS) {
      if (before.providers[id].enabled !== result.providers[id].enabled) {
        log.info(`${id} monitoring turned ${result.providers[id].enabled ? 'on' : 'off'} (a switch in the dashboard on this PC)`);
      }
    }
    return c.json(result);
  });

  app.get('/api/sources', (c) => {
    const admin = getAdmin(db)!;
    const details: SourceDetail[] = PROVIDER_IDS.map((id) => ({
      provider: id,
      title: monitor.snapshot(id).displayName,
      lines: monitor.sourceDetails(id),
    }));
    const sources = {
      providers: details,
      app: [
        { label: 'Data folder', value: config.dataDir },
        { label: 'Listening on', value: `http://${config.host}:${config.port}` },
        { label: 'Mode', value: config.fixtureScenario ? `Demo data (${config.fixtureScenario})` : 'Live' },
        { label: 'Password last changed', value: admin.password_changed_at },
      ],
    };
    return c.json(isDirectLocalRequest(c, config.port) ? sources : forOtherDevices(sources));
  });

  // Provider connection management.
  app.post('/api/providers/:id/connect', async (c) => {
    const id = c.req.param('id') as ProviderId;
    if (!PROVIDER_IDS.includes(id)) return c.json({ error: 'Unknown provider.' }, 404);
    // Connecting installs a Claude Code plugin, or runs a provider's CLI on the laptop: only from the laptop itself.
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Do this on the laptop itself, at http://127.0.0.1.' }, 403);
    if (id === 'claude') {
      // Reconnecting lifts a safety pause on live usage checks, whatever happens with the plugin below.
      kvSet(db, CLAUDE_USAGE_LATCH_KEY, null);
      clearClaudeAuthCache();
      clearClaudeUsageCache();
    }
    let message = 'Monitoring turned on.';
    if (id === 'claude' && !config.fixtureScenario) {
      try {
        // The plugin, which runs in the desktop app and the terminal, plus a status line for terminal
        // sessions where its command can run.
        const r = await connectClaude(config, { runCli: !config.disableProviderProcesses });
        if ('error' in r) return c.json({ error: r.error }, 400);
        message =
          'Claude Code connected (desktop app and terminal). Usage appears after your next Claude Code reply in a newly started session.' +
          (r.chained ? ' Your existing status line still shows.' : '');
      } catch (err) {
        return c.json({ error: (err as Error).message }, 400);
      }
    }
    if (id === 'gemini') {
      // Reconnecting lifts a safety pause and starts counting failures afresh.
      kvSet(db, TURN_LATCH_KEY, null);
      kvSet(db, NO_ANSWER_KEY, null);
    }
    // Reconnecting asks the Grok CLI afresh, without waiting out an earlier back-off.
    if (id === 'grok') clearGrokCache();
    const s = getSettings(db);
    updateSettings(db, { providers: { ...s.providers, [id]: { enabled: true } } });
    log.info(`${id} monitoring turned on${s.providers[id].enabled ? ' again' : ''} (Connect or Turn on monitoring, on this PC)`);
    await monitor.refresh(id, false);
    return c.json({ ok: true, message, dashboard: monitor.dashboard() });
  });

  app.post('/api/providers/:id/disconnect', async (c) => {
    const id = c.req.param('id') as ProviderId;
    if (!PROVIDER_IDS.includes(id)) return c.json({ error: 'Unknown provider.' }, 404);
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Do this on the laptop itself, at http://127.0.0.1.' }, 403);
    let message = 'Monitoring turned off and cached readings cleared. Your provider sign-in was not changed.';
    if (id === 'claude' && !config.fixtureScenario) {
      try {
        const r = uninstallBridge(config);
        await removePlugin(config, { runCli: !config.disableProviderProcesses });
        message = r.restored
          ? 'Claude Code disconnected and your previous status line restored. Cached readings cleared.'
          : 'Claude Code disconnected (plugin and status line removed). Cached readings cleared.';
      } catch (err) {
        return c.json({ error: (err as Error).message }, 400);
      }
    }
    const s = getSettings(db);
    updateSettings(db, { providers: { ...s.providers, [id]: { enabled: false } } });
    log.info(`${id} monitoring turned off (Disconnect, on this PC)`);
    if (id === 'gemini') kvSet(db, NO_ANSWER_KEY, null);
    monitor.clear(id);
    return c.json({ ok: true, message, dashboard: monitor.dashboard() });
  });

  app.post('/api/providers/:id/sign-in', (c) => {
    // Opens a window and runs programs on the laptop: never from another device.
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Do this on the laptop itself, at http://127.0.0.1.' }, 403);
    const id = c.req.param('id') as ProviderId;
    const commands: Record<ProviderId, string> = {
      claude: 'claude auth login',
      openai: 'codex login',
      gemini: "Google's Antigravity CLI installer, then agy",
      grok: "xAI's Grok CLI installer, then grok login",
    };
    if (!PROVIDER_IDS.includes(id)) return c.json({ error: 'Unknown provider.' }, 404);
    const command = commands[id];
    if (config.fixtureScenario || config.disableProviderProcesses) {
      return c.json({ ok: true, message: `Demo mode: would open a terminal running ${command}.` });
    }
    openLoginTerminal(id);
    if (id === 'claude') {
      clearClaudeAuthCache();
      clearClaudeUsageCache();
    }
    if (id === 'grok') clearGrokCache();
    clearResolveCache();
    return c.json({
      ok: true,
      message:
        id === 'gemini'
          ? 'A terminal window opened. It installs the Antigravity CLI if needed, then starts it so you can sign in with Google. When you are done, type /exit and press Refresh on the Gemini card.'
          : id === 'grok'
            ? 'A terminal window opened. It installs the Grok CLI if needed, then runs "grok login" so you can sign in with your Grok account in the browser. When you are done, press Refresh on the Grok card.'
            : `A terminal window opened running "${command}". Finish signing in with your browser, then press Refresh.`,
    });
  });

  // Manual entries (clearly labeled values the user types in).
  app.get('/api/manual', (c) => c.json({ entries: listManualEntries(db) }));
  app.post('/api/manual', async (c) => {
    const v = validateManualEntry(await readBody(c));
    if (typeof v === 'string') return c.json({ error: v }, 400);
    if (countManualEntries(db) >= MAX_MANUAL_ENTRIES) {
      return c.json({ error: `You can keep up to ${MAX_MANUAL_ENTRIES} manual values. Delete one you no longer need first.` }, 400);
    }
    const entry = saveManualEntry(db, v);
    log.info(`manual value added for ${v.provider}`);
    return c.json({ entry });
  });
  app.put('/api/manual/:id', async (c) => {
    const id = c.req.param('id');
    if (!listManualEntries(db).some((e) => e.id === id)) return c.json({ error: 'Entry not found.' }, 404);
    const v = validateManualEntry(await readBody(c));
    if (typeof v === 'string') return c.json({ error: v }, 400);
    const entry = saveManualEntry(db, v, id);
    log.info(`manual value changed for ${v.provider}`);
    return c.json({ entry });
  });
  app.delete('/api/manual/:id', (c) => {
    const ok = deleteManualEntry(db, c.req.param('id'));
    if (ok) log.info('manual value deleted');
    return ok ? c.json({ ok: true }) : c.json({ error: 'Entry not found.' }, 404);
  });

  app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404));

  // ---------- static UI ----------

  const distRoot = path.resolve(config.distDir);
  app.get('*', (c) => {
    let rel: string;
    try {
      rel = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return c.text('Bad request', 400);
    }
    if (!existsSync(path.join(distRoot, 'index.html'))) {
      return c.text('The dashboard has not been built yet. Run "npm run build" or start it with the launcher.', 503);
    }
    if (rel === '/' || !path.extname(rel)) rel = '/index.html';
    const file = path.resolve(distRoot, '.' + rel);
    const ext = path.extname(file).toLowerCase();
    // Only the built dashboard's own kinds of file, never a hidden (dot) file, and never anything a
    // link or junction inside the folder points to outside it.
    if (!file.startsWith(distRoot + path.sep) || !MIME[ext] || rel.split('/').some((part) => part.startsWith('.'))) {
      return c.text('Not found', 404);
    }
    const body = readDashboardFile(distRoot, file);
    if (!body) return c.text('Not found', 404);
    c.header('Content-Type', MIME[ext]);
    // Phone access over plain HTTP (a tailnet without HTTPS certificates) never gets long-lived
    // caching: a phone that leaves Tailscale could otherwise keep a spoofed copy under this address.
    const plainHttpPhone = hasForwardingHeaders(c) && getAccess(db).phone.scheme === 'http';
    c.header('Cache-Control', rel.startsWith('/assets/') && !plainHttpPhone ? 'public, max-age=31536000, immutable' : 'no-cache');
    return c.body(body);
  });

  return app;
}

/**
 * A built dashboard file's bytes, or null when the file is missing, is not a regular file, or is
 * reached through a link or junction that leads outside the dashboard folder. The type check and
 * the read go through one open handle, so nothing can be swapped in between them.
 */
function readDashboardFile(distRoot: string, file: string) {
  try {
    const real = realpathSync(file);
    if (!real.startsWith(realpathSync(distRoot) + path.sep)) return null;
    const fd = openSync(real, 'r');
    try {
      return fstatSync(fd).isFile() ? readFileSync(fd) : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function removeSetupCodeFile(config: AppConfig): void {
  const file = dataPaths(config.dataDir).setupCode;
  try {
    if (existsSync(file)) unlinkSync(file);
  } catch {
    /* ignore */
  }
}
