import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { clearResolveCache } from '../../server/lib/exec.ts';
import { getAccess, invalidateTailscaleStatus, maskAccount } from '../../server/access.ts';
import { log } from '../../server/lib/log.ts';
import { healthProof } from '../../server/app.ts';
import { loadConfig } from '../../server/config.ts';
import { guardWifiFetch, lanAddresses, limitWifiServer } from '../../server/wifi.ts';
import {
  FIXTURES_DIR,
  TEST_LOCAL_TOKEN,
  clientFrom,
  cookieFrom,
  rawRequest,
  setupAndLogin,
  startTestServer,
  tempDir,
  type TestServer,
} from '../helpers.ts';

const PASSWORD = 'correct horse battery';
const PHONE_HOST = 'laptop.tail1234.ts.net';

let s: TestServer;
let tsLog: string;

beforeEach(async () => {
  tsLog = path.join(tempDir(), 'ts.log');
  process.env.ABM_TAILSCALE_PATH = path.join(FIXTURES_DIR, 'fake-tailscale.mjs');
  process.env.FAKE_TS_LOG = tsLog;
  clearResolveCache();
  invalidateTailscaleStatus();
  s = await startTestServer();
  // Tailscale's forward for the phone link points at this test server, as turning phone access on
  // sets it; otherwise the check at Check again would find it pointing elsewhere (at 4829).
  process.env.FAKE_TS_PORT = String(s.port);
});
afterEach(async () => {
  delete process.env.ABM_TAILSCALE_PATH;
  delete process.env.FAKE_TS_LOG;
  delete process.env.FAKE_TS_MODE;
  delete process.env.FAKE_TS_PORT;
  delete process.env.FAKE_TS_SERVE_TARGET;
  clearResolveCache();
  invalidateTailscaleStatus();
  await s.close();
});

const newestSession = () =>
  s.db.prepare('SELECT idle_ms, kind, remote, expires_at, created_at FROM sessions ORDER BY rowid DESC LIMIT 1').get() as {
    idle_ms: number;
    kind: string;
    remote: number;
    expires_at: number;
    created_at: number;
  };

const signInLocal = (token = TEST_LOCAL_TOKEN, headers: Record<string, string> = {}) =>
  rawRequest(s.url, 'POST', '/api/session/local', { body: { token }, headers });

const enablePhone = async (c: ReturnType<typeof clientFrom>) => {
  const on = await c.post('/api/access/phone', { enabled: true, currentPassword: PASSWORD });
  expect(on.status).toBe(200);
  return on;
};

describe('keep me signed in', () => {
  it('gives a persistent 30-day cookie only when asked', async () => {
    await setupAndLogin(s, PASSWORD);
    const short = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD } });
    expect(newestSession().idle_ms).toBe(24 * 60 * 60 * 1000);
    expect(short.headers['set-cookie']!.join(';')).not.toMatch(/Max-Age/i); // browser-session cookie
    const long = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD, remember: true } });
    const row = newestSession();
    expect(row.idle_ms).toBe(30 * 24 * 60 * 60 * 1000);
    expect(row.expires_at - row.created_at).toBe(30 * 24 * 60 * 60 * 1000);
    expect(long.headers['set-cookie']!.join(';')).toMatch(/Max-Age=259\d{4}/);
  });
});

describe('no password on this PC', () => {
  it('requires the password and a request made on this PC to turn on', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    expect((await c.post('/api/access/passwordless', { enabled: true, currentPassword: 'wrong' })).status).toBe(400);
    expect((await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD })).status).toBe(200);
    expect(getAccess(s.db).passwordless).toBe(true);
  });

  it('signs in only with the launcher token, never automatically', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD });

    const plain = (await rawRequest(s.url, 'GET', '/api/session')).json();
    expect(plain).toMatchObject({ authenticated: false, passwordlessAvailable: true, onThisPc: true });

    expect((await signInLocal('not-the-token')).status).toBe(403);
    const ok = await signInLocal();
    expect(ok.status).toBe(200);
    const localCookie = cookieFrom(ok);
    expect(newestSession()).toMatchObject({ kind: 'local', remote: 0 });
    // The cookie on its own is not enough (it may have leaked to another server on this computer).
    expect((await rawRequest(s.url, 'GET', '/api/session', { headers: { cookie: localCookie } })).json()).toMatchObject({ authenticated: false });
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: { cookie: localCookie } })).status).toBe(401);
    const token = ok.json().csrfToken as string;
    const session = (await rawRequest(s.url, 'GET', '/api/session', { headers: { cookie: localCookie, 'x-csrf-token': token } })).json();
    expect(session).toMatchObject({ authenticated: true, passwordless: true, csrfToken: null });
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: { cookie: localCookie, 'x-csrf-token': token } })).status).toBe(200);
  });

  it('a relayed request (proxy or Tailscale headers) with a loopback Host is refused outright', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD });
    const local = cookieFrom(await signInLocal());
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: { cookie: local, 'tailscale-user-login': 'me@example.com' } })).status).toBe(403);
    expect((await rawRequest(s.url, 'GET', '/api/session', { headers: { 'x-forwarded-for': '100.64.0.7' } })).status).toBe(403);
    expect((await signInLocal(TEST_LOCAL_TOKEN, { 'x-forwarded-for': '100.64.0.7' })).status).toBe(403);
  });

  it('turning it off from a no-password session signs that browser out instead of upgrading it', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD });
    const ok = await signInLocal();
    const local = clientFrom(s, cookieFrom(ok), ok.json().csrfToken);
    const off = await local.post('/api/access/passwordless', { enabled: false });
    expect(off.status).toBe(200);
    expect(off.json()).toMatchObject({ signedOut: true });
    expect(off.json().csrfToken).toBeUndefined();
    expect(off.headers['set-cookie']!.join(';')).toMatch(/abm_session=;/);
    expect((await local.get('/api/dashboard')).status).toBe(401);
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE kind = 'local'").get()).toEqual({ n: 0 });
    // The password session that turned it on is unaffected.
    expect((await c.get('/api/dashboard')).status).toBe(200);
  });

  it('keeps at most five no-password sessions', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD });
    for (let i = 0; i < 8; i++) expect((await signInLocal()).status).toBe(200);
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE kind = 'local'").get()).toEqual({ n: 5 });
  });
});

describe('sign-in throttling', () => {
  it('a burst of parallel wrong passwords cannot get past the attempt limit', async () => {
    await setupAndLogin(s, PASSWORD);
    const burst = await Promise.all(
      Array.from({ length: 20 }, (_, i) => rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: `wrong-${i}-guess` } })),
    );
    // Only a few are ever checked (one at a time); the rest are refused at the door.
    const checked = burst.filter((r) => r.status === 401).length;
    expect(checked).toBeLessThanOrEqual(3);
    expect(burst.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(17);
    expect(burst.every((r) => r.status === 401 || r.status === 429)).toBe(true);
    // Repeated bursts still accumulate failures and trigger the normal lockout.
    for (let round = 0; round < 3; round++) {
      await Promise.all(
        Array.from({ length: 5 }, (_, i) => rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: `r${round}-${i}-guess` } })),
      );
    }
    expect((await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD } })).status).toBe(429);
  });

  it('lockouts from tailnet devices do not lock out the laptop', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await enablePhone(c);
    const phone = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' };
    for (let i = 0; i < 5; i++) {
      await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: `bad-${i}-pass` }, headers: phone });
    }
    expect((await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD }, headers: phone })).status).toBe(429);
    expect((await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD } })).status).toBe(200);
  });
});

describe('phone access through Tailscale', () => {
  it('rejects the tailnet host until phone access is on, and again after it is off', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    expect((await rawRequest(s.url, 'GET', '/api/health', { headers: { host: PHONE_HOST } })).status).toBe(403);

    expect((await c.post('/api/access/phone', { enabled: true, currentPassword: 'nope' })).status).toBe(400);
    const on = await enablePhone(c);
    expect(on.json().access.phone).toMatchObject({ enabled: true, host: PHONE_HOST, scheme: 'https', url: `https://${PHONE_HOST}/` });
    expect((await rawRequest(s.url, 'GET', '/api/health', { headers: { host: PHONE_HOST } })).status).toBe(200);

    // The phone must still sign in with the password; its session is marked as remote.
    const phone = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' };
    expect((await rawRequest(s.url, 'GET', '/api/session', { headers: phone })).json()).toMatchObject({ authenticated: false, passwordlessAvailable: false });
    const phoneLogin = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD }, headers: phone });
    expect(phoneLogin.status).toBe(200);
    expect(phoneLogin.headers['set-cookie']!.join(';')).toMatch(/Secure/i);
    expect(newestSession().remote).toBe(1);
    const phoneCookie = cookieFrom(phoneLogin);

    const off = await c.post('/api/access/phone', { enabled: false });
    expect(off.status).toBe(200);
    expect(off.json().access.phone.cleanupPending).toBeNull();
    expect((await rawRequest(s.url, 'GET', '/api/health', { headers: { host: PHONE_HOST } })).status).toBe(403);
    // Phone sessions are revoked, so turning phone access back on doesn't revive them.
    await enablePhone(c);
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: { ...phone, cookie: phoneCookie } })).status).toBe(401);

    const calls = readFileSync(tsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    expect(calls).toContainEqual(['serve', '--bg', '--https=443', `http://127.0.0.1:${s.port}`]);
    expect(calls).toContainEqual(['serve', '--https=443', 'off']);
  });

  it('phones cannot run programs on the laptop or stop the server', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await enablePhone(c);
    const phone = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' };
    const login = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD }, headers: phone });
    const h = { ...phone, cookie: cookieFrom(login), 'x-csrf-token': login.json().csrfToken };
    for (const p of ['/api/providers/gemini/sign-in', '/api/providers/claude/sign-in', '/api/providers/claude/connect', '/api/providers/claude/disconnect']) {
      expect((await rawRequest(s.url, 'POST', p, { body: {}, headers: h })).status).toBe(403);
    }
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: h })).status).toBe(200);
    const shutdown = await rawRequest(s.url, 'POST', '/api/internal/shutdown', { body: {}, headers: { ...phone, 'x-shutdown-token': s.shutdownToken } });
    expect(shutdown.status).toBe(403);
  });

  it('phones cannot turn phone access on or off, or connect and disconnect providers', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await enablePhone(c);
    const phone = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' };
    const login = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD }, headers: phone });
    const h = { ...phone, cookie: cookieFrom(login), 'x-csrf-token': login.json().csrfToken };
    expect((await rawRequest(s.url, 'POST', '/api/access/phone', { body: { enabled: false }, headers: h })).status).toBe(403);
    expect((await rawRequest(s.url, 'POST', '/api/access/phone', { body: { enabled: true, currentPassword: PASSWORD }, headers: h })).status).toBe(403);
    for (const id of ['openai', 'gemini']) {
      for (const action of ['connect', 'disconnect']) {
        expect((await rawRequest(s.url, 'POST', `/api/providers/${id}/${action}`, { body: {}, headers: h })).status).toBe(403);
      }
    }
    expect((await rawRequest(s.url, 'PUT', '/api/settings', { body: { providers: { openai: { enabled: false } } }, headers: h })).status).toBe(403);
    // Other devices are view-only until the owner allows changes on this PC.
    expect((await rawRequest(s.url, 'PUT', '/api/settings', { body: { monitoringEnabled: true }, headers: h })).status).toBe(403);
    expect((await rawRequest(s.url, 'POST', '/api/refresh', { body: {}, headers: h })).status).toBe(200);
    expect(getAccess(s.db).phone.enabled).toBe(true);
    const calls = readFileSync(tsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    expect(calls.filter((a) => a.includes('off'))).toEqual([]);
  });

  it('a phone sign-in still being checked when phone access is turned off gets no session', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await enablePhone(c);
    const phone = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' };
    const pending = rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD, remember: true }, headers: phone });
    await new Promise((r) => setTimeout(r, 10));
    expect((await c.post('/api/access/phone', { enabled: false })).status).toBe(200);
    const res = await pending;
    expect(res.status).toBe(403);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE remote = 1').get()).toEqual({ n: 0 });
  });

  it('treats any proxy or Tailscale header as a relayed request', async () => {
    const relayed: Record<string, string>[] = [{ via: '1.1 someproxy' }, { 'x-real-ip': '10.0.0.5' }, { 'tailscale-user-profile-pic': 'x' }, { 'x-forwarded-port': '443' }];
    for (const h of relayed) {
      expect((await rawRequest(s.url, 'GET', '/api/session', { headers: h })).status).toBe(403);
    }
  });

  it('never runs together with no-password mode', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD });
    const local = cookieFrom(await signInLocal());
    const on = await enablePhone(c);
    expect(on.json()).toMatchObject({ ok: true, passwordlessTurnedOff: true });
    expect(getAccess(s.db).passwordless).toBe(false);
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: { cookie: local } })).status).toBe(401);
    expect((await signInLocal()).status).toBe(403);
    expect((await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD })).status).toBe(409);
  });

  it('falls back to http inside the tailnet when HTTPS certificates are off', async () => {
    process.env.FAKE_TS_MODE = 'no-https';
    const c = await setupAndLogin(s, PASSWORD);
    const on = await enablePhone(c);
    expect(on.json().access.phone).toMatchObject({ scheme: 'http', host: `${PHONE_HOST}:${s.port}` });
  });

  it('records the forward when the owner approves while Tailscale is still waiting, and tries plain HTTP only for certificate errors', async () => {
    process.env.FAKE_TS_MODE = 'approved-quickly';
    const c = await setupAndLogin(s, PASSWORD);
    const on = await c.post('/api/access/phone', { enabled: true, currentPassword: PASSWORD });
    expect(on.status).toBe(200);
    expect(getAccess(s.db).phone).toMatchObject({ enabled: true, scheme: 'https', host: PHONE_HOST });
    expect((await c.post('/api/access/phone', { enabled: false })).status).toBe(200);

    // Another error whose message happens to contain a link is not a certificate problem.
    process.env.FAKE_TS_MODE = 'other-error';
    writeFileSync(tsLog, '');
    const failed = await c.post('/api/access/phone', { enabled: true, currentPassword: PASSWORD });
    expect(failed.status).toBe(400);
    const serveCalls = readFileSync(tsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]).filter((a) => a[0] === 'serve' && a[1] === '--bg');
    expect(serveCalls.map((a) => a[2])).toEqual(['--https=443']);
  }, 40000);

  it("explains how to turn on Serve, with Tailscale's own link, when it is off for the tailnet", async () => {
    process.env.FAKE_TS_MODE = 'serve-disabled';
    const warned = vi.spyOn(log, 'warn');
    const c = await setupAndLogin(s, PASSWORD);
    const on = await c.post('/api/access/phone', { enabled: true, currentPassword: PASSWORD });
    expect(on.status).toBe(400);
    expect(on.json().enableUrl).toBe('https://login.tailscale.com/f/serve?node=TESTNODE');
    expect(getAccess(s.db).phone.enabled).toBe(false);
    expect(existsSync(tsLog)).toBe(true);
    // The log (which people paste into bug reports) names the account only in part, and not the link.
    const lines = warned.mock.calls.map((a) => String(a[0])).join('\n');
    warned.mockRestore();
    expect(lines).toMatch(/one-time approval for the account o…@example\.com/);
    expect(lines).not.toMatch(/owner@example|TESTNODE/);
    expect([maskAccount(null), maskAccount('someone@example.org'), maskAccount('someone@github'), maskAccount('x')]).toEqual(['unknown', 's…@example.org', 's…@github', 'x…']);
  }, 40000);

  it('keeps a cleanup pending when Tailscale cannot confirm removing its forward', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await enablePhone(c);
    process.env.ABM_TAILSCALE_PATH = path.join(FIXTURES_DIR, 'missing-tailscale.mjs');
    clearResolveCache();
    invalidateTailscaleStatus();
    const off = await c.post('/api/access/phone', { enabled: false });
    expect(off.json().warning).toMatch(/could not be removed/);
    expect(getAccess(s.db).phone).toMatchObject({ enabled: false, cleanupPending: 'https' });
    expect((await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD })).status).toBe(409);
    process.env.ABM_TAILSCALE_PATH = path.join(FIXTURES_DIR, 'fake-tailscale.mjs');
    clearResolveCache();
    invalidateTailscaleStatus();
    await c.post('/api/access/phone', { enabled: false });
    expect(getAccess(s.db).phone.cleanupPending).toBeNull();
  });

  it('reports Tailscale status', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    const a = (await c.get('/api/access')).json();
    expect(a.tailscale).toMatchObject({ installed: true, running: true, dnsName: PHONE_HOST, peerOses: ['iOS', 'windows'], phonesOnline: 1, httpsEnabled: true, account: 'owner@example.com' });
    expect(a.onThisPc).toBe(true);
  });

  it('tells a phone that joined the tailnet apart from one that is connected right now', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    process.env.FAKE_TS_MODE = 'phone-offline';
    invalidateTailscaleStatus();
    // The phone is still listed, but has Tailscale switched off; the online Windows PC is not a phone.
    expect((await c.get('/api/access')).json().tailscale).toMatchObject({ peerOses: ['iOS', 'windows'], phonesOnline: 0 });
  });

  it('checks the phone again on "Check again" and on Refresh all, and reports it on the dashboard', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    // Phone access off: nothing about phones on the dashboard.
    expect((await c.get('/api/dashboard')).json().phone).toBeNull();
    await enablePhone(c);
    expect((await c.get('/api/access?fresh=1')).json().tailscale.phonesOnline).toBe(1);
    expect((await c.get('/api/dashboard')).json().phone).toMatchObject({ tailscaleRunning: true, phoneJoined: true, phonesOnline: 1, offlineSince: null });

    // The phone switches Tailscale off. Tailscale's status is cached for a few seconds...
    process.env.FAKE_TS_MODE = 'phone-offline';
    expect((await c.get('/api/access')).json().tailscale.phonesOnline).toBe(1);
    // ...but "Check again" asks it again at once,
    expect((await c.get('/api/access?fresh=1')).json().tailscale.phonesOnline).toBe(0);
    expect((await c.get('/api/dashboard')).json().phone).toMatchObject({ phonesOnline: 0, offlineSince: expect.any(String) });
    // and so does Refresh all on the laptop.
    delete process.env.FAKE_TS_MODE;
    expect((await c.post('/api/refresh', {})).json().phone).toMatchObject({ phonesOnline: 1, verified: true, offlineSince: null });
  });

  it('counts a phone as connected only when it answers, not on the device list\'s word', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await enablePhone(c);
    // Just switched off: Tailscale's device list still calls the phone online, but it doesn't answer.
    process.env.FAKE_TS_MODE = 'phone-stale';
    invalidateTailscaleStatus();
    expect((await c.get('/api/access')).json().tailscale).toMatchObject({ phonesOnline: 1 });
    expect((await c.get('/api/access?fresh=1')).json().tailscale).toMatchObject({ phonesOnline: 0, phonesVerified: true });
    expect((await c.post('/api/refresh', {})).json().phone).toMatchObject({ phonesOnline: 0, verified: true, offlineSince: expect.any(String) });
    const pings = readFileSync(tsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]).filter((a) => a[0] === 'ping');
    expect(pings.length).toBeGreaterThanOrEqual(2);
    expect(pings[0]).toEqual(['ping', '-c', '1', '--timeout', '4s', '--until-direct=false', '100.64.0.9']);
    // Other devices never make the PC ping (they get the cached status).
    const before = pings.length;
    const phone = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' };
    const login = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD }, headers: phone });
    await rawRequest(s.url, 'GET', '/api/access?fresh=1', { headers: { ...phone, cookie: cookieFrom(login), 'x-csrf-token': login.json().csrfToken as string } });
    expect(readFileSync(tsLog, 'utf8').split('\n').filter((l) => l.startsWith('["ping"')).length).toBe(before);
  });

  it("puts Tailscale's forward for the phone link back at Refresh all, and tells only this PC where it pointed", async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await enablePhone(c);
    // Another program pointed the phone link at itself, then stopped: nothing answers there now.
    const gone = net.createServer();
    await new Promise<void>((resolve) => gone.listen(0, '127.0.0.1', resolve));
    const deadPort = (gone.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => gone.close(() => resolve()));
    process.env.FAKE_TS_SERVE_TARGET = `http://127.0.0.1:${deadPort}`;
    writeFileSync(tsLog, '');
    expect((await c.post('/api/refresh', {})).json().phone.forward).toMatchObject({ state: 'repaired', target: `http://127.0.0.1:${deadPort}` });
    const repairs = readFileSync(tsLog, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as string[])
      .filter((a) => a[0] === 'serve' && a[1] === '--bg');
    expect(repairs).toEqual([['serve', '--bg', '--https=443', `http://127.0.0.1:${s.port}`]]);
    // The phone's dashboard says it was put back, but not where it pointed.
    const phone = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' };
    const login = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD }, headers: phone });
    const remote = await rawRequest(s.url, 'GET', '/api/dashboard', { headers: { ...phone, cookie: cookieFrom(login), 'x-csrf-token': login.json().csrfToken as string } });
    expect(remote.json().phone.forward).toEqual({ state: 'repaired', checkedAt: expect.any(String) });
  });

  it('says whether HTTPS certificates are on for the tailnet, so the dashboard can wait for the approval', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    process.env.FAKE_TS_MODE = 'serve-disabled';
    clearResolveCache();
    invalidateTailscaleStatus();
    expect((await c.get('/api/access')).json().tailscale).toMatchObject({ running: true, httpsEnabled: false });
    // The owner approves it in Tailscale: the very next status shows it, and phone access can proceed.
    process.env.FAKE_TS_MODE = 'ok';
    clearResolveCache();
    invalidateTailscaleStatus();
    expect((await c.get('/api/access')).json().tailscale.httpsEnabled).toBe(true);
    expect((await c.post('/api/access/phone', { enabled: true, currentPassword: PASSWORD })).status).toBe(200);
  }, 40000);
});

describe('home Wi-Fi access (demo mode simulates the listener)', () => {
  const WIFI_HOST = '192.168.1.20:4843';
  const wifiHeaders = { host: WIFI_HOST, origin: `https://${WIFI_HOST}` };

  it('is laptop-only and needs the password; Wi-Fi devices then sign in with the password and get Secure cookies', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    expect((await rawRequest(s.url, 'GET', '/api/health', { headers: wifiHeaders })).status).toBe(403);
    expect((await c.post('/api/access/wifi', { enabled: true, currentPassword: 'wrong' })).status).toBe(400);
    const on = await c.post('/api/access/wifi', { enabled: true, currentPassword: PASSWORD });
    expect(on.status).toBe(200);
    expect(on.json().access.wifi).toMatchObject({ enabled: true, hosts: [WIFI_HOST], url: `https://${WIFI_HOST}/` });

    expect((await rawRequest(s.url, 'GET', '/api/session', { headers: wifiHeaders })).json()).toMatchObject({ authenticated: false, onThisPc: false, passwordlessAvailable: false });
    const login = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD }, headers: wifiHeaders });
    expect(login.status).toBe(200);
    expect(login.headers['set-cookie']!.join(';')).toMatch(/Secure/i);
    expect(newestSession().remote).toBe(1);
    const h = { ...wifiHeaders, cookie: cookieFrom(login), 'x-csrf-token': login.json().csrfToken };
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: h })).status).toBe(200);
    for (const p of ['/api/access/wifi', '/api/access/phone', '/api/providers/gemini/connect', '/api/providers/claude/sign-in']) {
      expect((await rawRequest(s.url, 'POST', p, { body: { enabled: false }, headers: h })).status).toBe(403);
    }

    // No-password mode stays unavailable while Wi-Fi access is on.
    expect((await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD })).status).toBe(409);

    // Turning it off signs Wi-Fi devices out and stops accepting the address.
    expect((await c.post('/api/access/wifi', { enabled: false })).status).toBe(200);
    expect((await rawRequest(s.url, 'GET', '/api/health', { headers: wifiHeaders })).status).toBe(403);
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE remote = 1').get()).toEqual({ n: 0 });
  });

  it('the Wi-Fi listener serves only requests addressed to it, so a device there cannot pose as this PC or the phone', async () => {
    const seen: string[] = [];
    const inner = async (req: Request) => {
      seen.push(req.headers.get('host') ?? '');
      return new Response('ok');
    };
    const guarded = guardWifiFetch('192.168.1.20', 4843, () => inner);
    const ask = (host: string) => guarded(new Request('https://192.168.1.20:4843/api/login', { method: 'POST', headers: { host } }), {});
    // This PC's own address and the phone's tailnet name, sent to the Wi-Fi port: refused before the app sees them.
    for (const host of ['127.0.0.1:4829', 'localhost:4829', '[::1]:4829', 'my-pc.example-tailnet.ts.net', '192.168.1.21:4843', '192.168.1.20:4829', '']) {
      expect((await ask(host)).status).toBe(403);
    }
    expect(seen).toEqual([]);
    expect((await ask('192.168.1.20:4843')).status).toBe(200);
    expect(seen).toEqual(['192.168.1.20:4843']);

    const server = createHttpServer();
    limitWifiServer(server);
    expect(server).toMatchObject({ headersTimeout: 10_000, requestTimeout: 30_000, keepAliveTimeout: 5_000, maxConnections: 64, timeout: 120_000 });
  });

  it('opens only on physical adapters, never on VPN or virtual ones whatever their names', () => {
    const nic = (address: string) => [{ address, family: 'IPv4' as const, internal: false, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null }];
    const interfaces = {
      'Wi-Fi': nic('192.168.1.20'),
      'Ethernet 3': nic('10.20.30.40'), // a corporate VPN client's adapter
      NordLynx: nic('10.5.0.2'),
      'wg-office': nic('10.8.0.2'),
      Tailscale: nic('100.101.102.103'),
      'vEthernet (WSL)': nic('172.20.0.1'),
      Ethernet: nic('192.168.1.30'),
    };
    expect(lanAddresses(new Set(['wi-fi', 'ethernet']), interfaces)).toEqual(['192.168.1.20', '192.168.1.30']);
    // If Windows can't list its physical adapters, the name check still drops the ones it recognises.
    expect(lanAddresses(null, interfaces)).not.toContain('172.20.0.1');
    expect(lanAddresses(null, interfaces)).not.toContain('100.101.102.103');
  });

  it('turns no-password mode off when it is turned on', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD });
    const local = cookieFrom(await signInLocal());
    const on = await c.post('/api/access/wifi', { enabled: true, currentPassword: PASSWORD });
    expect(on.json()).toMatchObject({ ok: true, passwordlessTurnedOff: true });
    expect(getAccess(s.db).passwordless).toBe(false);
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: { cookie: local } })).status).toBe(401);
  });
});

describe('launcher sign-in links and checks', () => {
  const launchLink = (headers: Record<string, string> = {}) =>
    rawRequest(s.url, 'POST', '/api/internal/launch-link', { body: {}, headers: { 'x-local-token': TEST_LOCAL_TOKEN, ...headers } });

  it('trades the launcher token for a single-use link, only while no-password mode is on', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    expect((await launchLink()).status).toBe(409);
    await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD });
    expect((await launchLink({ 'x-local-token': 'wrong-token-value-1234' })).status).toBe(403);
    expect((await launchLink({ 'x-forwarded-for': '100.64.0.7' })).status).toBe(403);
    const link = await launchLink();
    expect(link.status).toBe(200);
    const nonce = link.json().nonce as string;
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(nonce).not.toBe(TEST_LOCAL_TOKEN);
    expect((await signInLocal(nonce)).status).toBe(200);
    expect((await signInLocal(nonce)).status).toBe(403); // used up
  });

  it('a stale sign-in link never counts against the password lockout', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD });
    for (let i = 0; i < 12; i++) expect((await signInLocal(`stale-link-${i}-from-an-old-tab`)).status).toBe(403);
    expect((await signInLocal()).status).toBe(200);
    expect((await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD } })).status).toBe(200);
  });

  it('answers the launcher health challenge with proof of the shutdown token', async () => {
    const challenge = 'ab'.repeat(32);
    const r = (await rawRequest(s.url, 'GET', `/api/health?challenge=${challenge}`)).json();
    expect(r.proof).toBe(createHmac('sha256', s.shutdownToken).update(`abm-health:${s.port}:${challenge}`).digest('hex'));
    expect(r.proof).toBe(healthProof(s.shutdownToken, s.port, challenge));
    expect((await rawRequest(s.url, 'GET', '/api/health?challenge=not-hex')).json().proof).toBeUndefined();
    expect((await rawRequest(s.url, 'GET', '/api/health')).json().proof).toBeUndefined();
  });

  it('is unavailable when the data folder could not be made private', async () => {
    const p = await startTestServer({ dataDirPrivate: false });
    try {
      const c = await setupAndLogin(p, PASSWORD);
      const on = await c.post('/api/access/passwordless', { enabled: true, currentPassword: PASSWORD });
      expect(on.status).toBe(409);
      expect(on.json().error).toMatch(/private/);
      expect((await rawRequest(p.url, 'POST', '/api/session/local', { body: { token: TEST_LOCAL_TOKEN } })).status).toBe(403);
      // The /aiusage token can't open the Wi-Fi listener either (other accounts may read the token),
      // but it can still turn Wi-Fi access off.
      const wifi = (enabled: boolean) => rawRequest(p.url, 'POST', '/api/internal/wifi', { body: { enabled }, headers: { 'x-shutdown-token': p.shutdownToken } });
      const refused = await wifi(true);
      expect(refused.status).toBe(409);
      expect(refused.json().error).toMatch(/private/);
      expect(getAccess(p.db).wifi.enabled).toBe(false);
      expect((await wifi(false)).status).toBe(200);
    } finally {
      await p.close();
    }
  });
});

describe('configuration guards', () => {
  it('ignores non-loopback extra hosts', () => {
    process.env.ABM_EXTRA_HOSTS = 'localhost:5173,evil.example.com,0.0.0.0:80,127.0.0.1:5173';
    try {
      expect(loadConfig().extraAllowedHosts).toEqual(['localhost:5173', '127.0.0.1:5173']);
    } finally {
      delete process.env.ABM_EXTRA_HOSTS;
    }
  });

  it('keeps demo data in its own folder, even with a custom data folder', () => {
    const custom = tempDir();
    process.env.ABM_DATA_DIR = custom;
    process.env.ABM_FIXTURES = 'mixed';
    try {
      expect(loadConfig().dataDir).toBe(path.join(custom, 'demo'));
    } finally {
      delete process.env.ABM_DATA_DIR;
      delete process.env.ABM_FIXTURES;
    }
  });

  it('answers a malformed path with 400, not a crash', async () => {
    expect((await rawRequest(s.url, 'GET', '/%E0%A4%A')).status).toBe(400);
  });
});
