import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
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
  randomToken,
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
  isDirectLocalRequest,
  isWifiRequest,
  NO_PHONE,
  NO_WIFI,
  remoteAccessOn,
  setAccess,
  tailscaleStatus,
  type TailscaleStatus,
} from './access.ts';
import { dataPaths, type AppConfig } from './config.ts';
import { kvSet, type Db } from './db.ts';
import { log } from './lib/log.ts';
import { clearResolveCache, openLoginTerminal } from './lib/exec.ts';
import type { Monitor } from './monitor.ts';
import type { WifiController } from './wifi.ts';
import { getBridgeState, installBridge, setPluginInstalled, uninstallBridge } from './providers/claudeBridge.ts';
import { CLAUDE_USAGE_LATCH_KEY, clearClaudeAuthCache, clearClaudeUsageCache } from './providers/claude.ts';
import { NO_ANSWER_KEY, TURN_LATCH_KEY } from './providers/gemini.ts';
import {
  deleteManualEntry,
  getSettings,
  listManualEntries,
  saveManualEntry,
  updateSettings,
  validateManualEntry,
} from './settings.ts';

export const SESSION_COOKIE = 'abm_session';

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
  onShutdown?: () => void;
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

  // 1. Host allow-list: blocks DNS-rebinding attacks. Loopback always; the owner's tailnet
  //    name only while phone access is on (read per request, so turning it off takes effect at once).
  app.use('*', async (c, next) => {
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

  /** A session is usable on this request: `local` (no-password) sessions only on this PC, only while allowed. */
  const usable = (c: Context, session: SessionRecord | null): SessionRecord | null => {
    if (!session) return null;
    if (session.kind === 'local' && (!getAccess(db).passwordless || !isDirectLocalRequest(c, config.port))) return null;
    return session;
  };

  app.get('/api/session', (c) => {
    const admin = getAdmin(db);
    const access = getAccess(db);
    const local = isDirectLocalRequest(c, config.port);
    const session = admin ? usable(c, getSession(db, getCookie(c, SESSION_COOKIE))) : null;
    const info: SessionInfo = {
      authenticated: Boolean(session),
      setupRequired: !admin,
      username: session ? admin!.username : null,
      setupCodeRequired: !admin,
      csrfToken: session?.csrfToken ?? null,
      passwordless: Boolean(session && session.kind === 'local'),
      // The UI may sign in without a password using the launcher's sign-in link.
      passwordlessAvailable: Boolean(admin && access.passwordless && local && deps.dataDirPrivate && deps.localToken),
      onThisPc: local,
    };
    return c.json(info);
  });

  // ---- throttling: per source, one password check at a time ----

  const bucketOf = (c: Context): ThrottleBucket => (isDirectLocalRequest(c, config.port) ? 'local' : 'relayed');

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

  // Password and code checks run strictly one after another, and each re-checks the lockout
  // once it is its turn, so a burst of parallel guesses can't slip past the attempt limit.
  let authQueue: Promise<unknown> = Promise.resolve();
  let authWaiting = 0;
  const MAX_AUTH_WAITING = 3;
  const withAuthLock = async (c: Context, fn: () => Promise<Response>): Promise<Response> => {
    if (authWaiting >= MAX_AUTH_WAITING) {
      c.header('Retry-After', '2');
      return c.json({ error: 'Too many sign-in attempts at once. Try again in a moment.', retryAfterSeconds: 2 }, 429);
    }
    authWaiting += 1;
    const turn = authQueue.then(async () => {
      const blocked = throttled(c);
      return blocked ?? (await fn());
    });
    authQueue = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      authWaiting -= 1;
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
        const r = recordAuthFailure(db, Date.now(), bucketOf(c));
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
        const r = recordAuthFailure(db, Date.now(), bucketOf(c));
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
    deleteSession(db, getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.post('/api/internal/shutdown', (c) => {
    // Only the stop script on this PC (it reads the token from the owner's data folder).
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Forbidden' }, 403);
    const token = c.req.header('x-shutdown-token') ?? '';
    if (!deps.shutdownToken || !token || !safeEqual(token, deps.shutdownToken)) return c.json({ error: 'Forbidden' }, 403);
    log.info('shutdown requested by local stop script');
    setTimeout(() => deps.onShutdown?.(), 50);
    return c.json({ ok: true });
  });

  app.get('/api/internal/summary', async (c) => {
    // For the /aiusage Claude Code skill on this PC. Like the stop script, it reads the token from
    // the owner's data folder, which already holds everything this returns.
    if (!isDirectLocalRequest(c, config.port)) return c.json({ error: 'Forbidden' }, 403);
    const token = c.req.header('x-shutdown-token') ?? '';
    if (!deps.shutdownToken || !token || !safeEqual(token, deps.shutdownToken)) return c.json({ error: 'Forbidden' }, 403);
    const access = getAccess(db);
    const tailscale = c.req.query('tailscale') === '1' ? (simulateTailscale() ? DEMO_TAILSCALE : await tailscaleStatus()) : null;
    return c.json({ dashboard: monitor.dashboard(), setupRequired: !getAdmin(db), passwordless: access.passwordless, phone: access.phone, wifi: access.wifi, tailscale });
  });

  // ---------- authenticated endpoints ----------

  const PUBLIC = new Set(['/api/health', '/api/session', '/api/session/local', '/api/setup', '/api/login', '/api/logout', '/api/internal/shutdown', '/api/internal/launch-link', '/api/internal/summary', '/api/internal/wifi']);
  app.use('/api/*', async (c, next) => {
    if (PUBLIC.has(c.req.path)) return next();
    const token = getCookie(c, SESSION_COOKIE);
    const session = getAdmin(db) ? usable(c, getSession(db, token)) : null;
    if (!session || !token) return c.json({ error: 'Sign in to continue.' }, 401);
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const csrf = c.req.header('x-csrf-token') ?? '';
      if (!csrf || !safeEqual(csrf, session.csrfToken)) return c.json({ error: 'Your session token is out of date. Reload the page.' }, 403);
    }
    c.set('session', session);
    c.set('sessionToken', token);
    await next();
  });

  /** Verifies the admin password inside the auth lock; returns an error response, or null when correct. */
  const checkPassword = async (c: Context, password: unknown): Promise<Response | null> => {
    if (typeof password !== 'string' || !(await verifyPassword(password, getAdmin(db)!.password_hash))) {
      const r = recordAuthFailure(db, Date.now(), bucketOf(c));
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
  const DEMO_TAILSCALE: TailscaleStatus = { installed: true, running: true, dnsName: 'demo-laptop.example.ts.net', peerOses: ['iOS'], detail: 'Demo mode.' };

  app.get('/api/access', async (c) => {
    const access = getAccess(db);
    const tailscale = simulateTailscale() ? DEMO_TAILSCALE : await tailscaleStatus();
    return c.json({ ...access, onThisPc: isDirectLocalRequest(c, config.port), tailscale });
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

  // Home Wi-Fi access: an HTTPS listener on the local network (server/wifi.ts).
  const DEMO_WIFI = { port: 4843, hosts: ['192.168.1.20:4843'], fingerprint: 'DE:MO:00:00' };

  const turnWifiOn = async (c: Context) => {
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
    log.info(`home Wi-Fi access turned on (${result.hosts.join(', ')})`);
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
      return bad ?? (await turnWifiOn(c));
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
    return body.enabled === true ? withAuthLock(c, () => turnWifiOn(c)) : turnWifiOff(c);
  });

  app.get('/api/dashboard', (c) => c.json(monitor.dashboard()));

  app.post('/api/refresh', async (c) => {
    const body = await readBody(c);
    const provider = body.provider as ProviderId | undefined;
    if (provider && !PROVIDER_IDS.includes(provider)) return c.json({ error: 'Unknown provider.' }, 400);
    await (provider ? monitor.refresh(provider, true) : monitor.refreshAll(true));
    return c.json(monitor.dashboard());
  });

  app.get('/api/history', (c) => {
    const days = Math.min(35, Math.max(1, Number(c.req.query('days')) || 7));
    return c.json({ series: monitor.history(days) });
  });

  app.delete('/api/history', (c) => c.json({ ok: true, deleted: monitor.clearHistory() }));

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
    if (!before.monitoringEnabled && result.monitoringEnabled) void monitor.refreshAll(false);
    return c.json(result);
  });

  app.get('/api/sources', (c) => {
    const admin = getAdmin(db)!;
    const details: SourceDetail[] = PROVIDER_IDS.map((id) => ({
      provider: id,
      title: monitor.snapshot(id).displayName,
      lines: monitor.sourceDetails(id),
    }));
    return c.json({
      providers: details,
      app: [
        { label: 'Data folder', value: config.dataDir },
        { label: 'Listening on', value: `http://${config.host}:${config.port}` },
        { label: 'Mode', value: config.fixtureScenario ? `Demo data (${config.fixtureScenario})` : 'Live' },
        { label: 'Password last changed', value: admin.password_changed_at },
      ],
    });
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
        // Status line for terminal sessions, plus the plugin, which also runs in the desktop app.
        const r = installBridge(config);
        const pluginError = config.disableProviderProcesses ? null : await setPluginInstalled(true);
        if (pluginError) return c.json({ error: pluginError }, 400);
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
    const s = getSettings(db);
    updateSettings(db, { providers: { ...s.providers, [id]: { enabled: true } } });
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
        const pluginError = config.disableProviderProcesses ? null : await setPluginInstalled(false);
        if (pluginError) return c.json({ error: pluginError }, 400);
        message = r.restored
          ? 'Claude Code disconnected and your previous status line restored. Cached readings cleared.'
          : 'Claude Code disconnected (plugin and status line removed). Cached readings cleared.';
      } catch (err) {
        return c.json({ error: (err as Error).message }, 400);
      }
    }
    const s = getSettings(db);
    updateSettings(db, { providers: { ...s.providers, [id]: { enabled: false } } });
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
    clearResolveCache();
    return c.json({
      ok: true,
      message:
        id === 'gemini'
          ? 'A terminal window opened. It installs the Antigravity CLI if needed, then starts it so you can sign in with Google. When you are done, type /exit and press Refresh on the Gemini card.'
          : `A terminal window opened running "${command}". Finish signing in with your browser, then press Refresh.`,
    });
  });

  app.get('/api/providers/claude/bridge', (c) => c.json(getBridgeState(config)));

  // Manual entries (clearly labeled values the user types in).
  app.get('/api/manual', (c) => c.json({ entries: listManualEntries(db) }));
  app.post('/api/manual', async (c) => {
    const v = validateManualEntry(await readBody(c));
    if (typeof v === 'string') return c.json({ error: v }, 400);
    return c.json({ entry: saveManualEntry(db, v) });
  });
  app.put('/api/manual/:id', async (c) => {
    const id = c.req.param('id');
    if (!listManualEntries(db).some((e) => e.id === id)) return c.json({ error: 'Entry not found.' }, 404);
    const v = validateManualEntry(await readBody(c));
    if (typeof v === 'string') return c.json({ error: v }, 400);
    return c.json({ entry: saveManualEntry(db, v, id) });
  });
  app.delete('/api/manual/:id', (c) => {
    const ok = deleteManualEntry(db, c.req.param('id'));
    return ok ? c.json({ ok: true }) : c.json({ error: 'Entry not found.' }, 404);
  });

  app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404));

  // ---------- static UI ----------

  const distRoot = path.resolve(config.distDir);
  app.get('*', (c) => {
    if (!existsSync(path.join(distRoot, 'index.html'))) {
      return c.text('The dashboard has not been built yet. Run "npm run build" or start it with the launcher.', 503);
    }
    let rel: string;
    try {
      rel = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return c.text('Bad request', 400);
    }
    if (rel === '/' || !path.extname(rel)) rel = '/index.html';
    const file = path.resolve(distRoot, '.' + rel);
    if (!file.startsWith(distRoot + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
      return c.text('Not found', 404);
    }
    const ext = path.extname(file).toLowerCase();
    c.header('Content-Type', MIME[ext] ?? 'application/octet-stream');
    c.header('Cache-Control', rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    return c.body(readFileSync(file));
  });

  return app;
}

export function removeSetupCodeFile(config: AppConfig): void {
  const file = dataPaths(config.dataDir).setupCode;
  try {
    if (existsSync(file)) unlinkSync(file);
  } catch {
    /* ignore */
  }
}
