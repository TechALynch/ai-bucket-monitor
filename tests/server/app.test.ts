import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clientFrom, cookieFrom, rawRequest, setupAndLogin, startTestServer, type TestServer } from '../helpers.ts';

let s: TestServer;
beforeEach(async () => {
  s = await startTestServer();
});
afterEach(async () => {
  await s.close();
});

describe('first-time setup', () => {
  it('reports setup required and refuses protected routes', async () => {
    const health = await rawRequest(s.url, 'GET', '/api/health');
    expect(health.status).toBe(200);
    expect(health.json()).toMatchObject({ ok: true, setupRequired: true });
    const session = (await rawRequest(s.url, 'GET', '/api/session')).json();
    expect(session).toMatchObject({ authenticated: false, setupRequired: true });
    expect((await rawRequest(s.url, 'GET', '/api/dashboard')).status).toBe(401);
  });

  it('rejects a wrong setup code and a weak password', async () => {
    const wrong = await rawRequest(s.url, 'POST', '/api/setup', { body: { setupCode: 'nope', password: 'a long enough password' } });
    expect(wrong.status).toBe(403);
    const weak = await rawRequest(s.url, 'POST', '/api/setup', { body: { setupCode: s.setupCode, password: 'short' } });
    expect(weak.status).toBe(400);
    expect(weak.json().error).toMatch(/at least 10/);
  });

  it('creates the admin with a secure session cookie, then refuses a second setup', async () => {
    const res = await rawRequest(s.url, 'POST', '/api/setup', { body: { setupCode: s.setupCode, password: 'correct horse battery' } });
    expect(res.status).toBe(200);
    const cookie = res.headers['set-cookie']!.find((c) => c.startsWith('abm_session='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\//);
    const row = s.db.prepare('SELECT username, password_hash FROM admin').get() as { username: string; password_hash: string };
    expect(row.username).toBe('admin');
    expect(row.password_hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(row.password_hash).not.toContain('correct horse');
    const again = await rawRequest(s.url, 'POST', '/api/setup', { body: { setupCode: s.setupCode, password: 'another password!!' } });
    expect(again.status).toBe(409);
  });
});

describe('sign-in, sessions and throttling', () => {
  beforeEach(async () => {
    await setupAndLogin(s);
  });

  it('signs in with the right password and out again', async () => {
    const bad = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: 'wrong password' } });
    expect(bad.status).toBe(401);
    expect(bad.json().error).toBe('Incorrect username or password.');
    const badUser = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'root', password: 'correct horse battery' } });
    expect(badUser.status).toBe(401);

    const ok = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'ADMIN', password: 'correct horse battery' } });
    expect(ok.status).toBe(200);
    const c = clientFrom(s, cookieFrom(ok), ok.json().csrfToken);
    expect((await c.get('/api/dashboard')).status).toBe(200);
    expect((await c.post('/api/logout')).status).toBe(200);
    expect((await c.get('/api/dashboard')).status).toBe(401);
  });

  it('locks sign-in after repeated failures and escalates', async () => {
    for (let i = 0; i < 4; i++) {
      expect((await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: `bad-${i}-password` } })).status).toBe(401);
    }
    const fifth = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: 'bad-5-password' } });
    expect(fifth.status).toBe(429);
    expect(fifth.headers['retry-after']).toBe('60');
    // Even the right password is refused while locked.
    const locked = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: 'correct horse battery' } });
    expect(locked.status).toBe(429);
  });

  it('requires the CSRF token for state-changing requests', async () => {
    const ok = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: 'correct horse battery' } });
    const cookie = cookieFrom(ok);
    const noToken = await rawRequest(s.url, 'POST', '/api/refresh', { body: {}, headers: { cookie } });
    expect(noToken.status).toBe(403);
    const badToken = await rawRequest(s.url, 'POST', '/api/refresh', { body: {}, headers: { cookie, 'x-csrf-token': 'forged' } });
    expect(badToken.status).toBe(403);
  });

  it('changes the password, signing out other sessions', async () => {
    const a = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: 'correct horse battery' } });
    const b = await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: 'correct horse battery' } });
    const ca = clientFrom(s, cookieFrom(a), a.json().csrfToken);
    const cb = clientFrom(s, cookieFrom(b), b.json().csrfToken);

    const wrongCurrent = await ca.post('/api/account/password', { currentPassword: 'nope nope nope', newPassword: 'brand new password' });
    expect(wrongCurrent.status).toBe(400);
    const changed = await ca.post('/api/account/password', { currentPassword: 'correct horse battery', newPassword: 'brand new password' });
    expect(changed.status).toBe(200);
    const ca2 = clientFrom(s, cookieFrom(changed), changed.json().csrfToken);
    expect((await ca2.get('/api/dashboard')).status).toBe(200);
    expect((await cb.get('/api/dashboard')).status).toBe(401);

    expect((await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: 'correct horse battery' } })).status).toBe(401);
    expect((await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: 'brand new password' } })).status).toBe(200);
  });
});

describe('request hygiene', () => {
  it('rejects foreign Host headers (DNS rebinding)', async () => {
    const res = await rawRequest(s.url, 'GET', '/api/health', { headers: { host: 'evil.example.com' } });
    expect(res.status).toBe(403);
  });

  it('rejects cross-origin and non-JSON writes', async () => {
    const cross = await rawRequest(s.url, 'POST', '/api/login', {
      body: { username: 'admin', password: 'x' },
      headers: { origin: 'https://evil.example.com' },
    });
    expect(cross.status).toBe(403);
    const crossSite = await rawRequest(s.url, 'POST', '/api/login', {
      body: { username: 'admin', password: 'x' },
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSite.status).toBe(403);
    const form = await rawRequest(s.url, 'POST', '/api/login', {
      rawBody: 'username=admin&password=x',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(form.status).toBe(415);
  });

  it('sends strict security headers', async () => {
    const res = await rawRequest(s.url, 'GET', '/api/health');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('only shuts down with the local shutdown token', async () => {
    expect((await rawRequest(s.url, 'POST', '/api/internal/shutdown', { body: {} })).status).toBe(403);
    expect((await rawRequest(s.url, 'POST', '/api/internal/shutdown', { body: {}, headers: { 'x-shutdown-token': 'wrong' } })).status).toBe(403);
    const ok = await rawRequest(s.url, 'POST', '/api/internal/shutdown', { body: {}, headers: { 'x-shutdown-token': s.shutdownToken } });
    expect(ok.status).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    expect(s.shutdownCalls).toBe(1);
  });

  it('blocks path traversal on static files', async () => {
    const res = await rawRequest(s.url, 'GET', '/..%2f..%2fpackage.json');
    expect([404, 503]).toContain(res.status);
    expect(res.body).not.toContain('"dependencies"');
  });
});

describe('dashboard, settings and manual entries', () => {
  it('serves fixture data clearly marked as demo data', async () => {
    const c = await setupAndLogin(s);
    const d = (await c.post('/api/refresh')).json();
    expect(d.fixtureMode).toBe(true);
    expect(d.timezone).toBe('America/New_York');
    expect(d.providers.map((p: { provider: string }) => p.provider)).toEqual(['claude', 'openai', 'gemini']);
    const all = d.providers.flatMap((p: { allowances: { verification: string }[] }) => p.allowances);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((a: { verification: string }) => a.verification === 'fixture')).toBe(true);
  });

  it('validates and saves settings', async () => {
    const c = await setupAndLogin(s);
    expect((await c.put('/api/settings', { refreshIntervalMinutes: 3 })).status).toBe(400);
    expect((await c.put('/api/settings', { theme: 'neon' })).status).toBe(400);
    const ok = await c.put('/api/settings', { refreshIntervalMinutes: 15, theme: 'light', monitoringEnabled: false });
    expect(ok.status).toBe(200);
    expect(ok.json()).toMatchObject({ refreshIntervalMinutes: 15, theme: 'light', monitoringEnabled: false, notificationsEnabled: false });
    const d = (await c.get('/api/dashboard')).json();
    expect(d.monitoring).toEqual({ enabled: false, intervalMinutes: 15 });
  });

  it('creates, edits and deletes manual values, labeled as manual', async () => {
    const c = await setupAndLogin(s);
    expect((await c.post('/api/manual', { provider: 'gemini', label: '', unit: 'credits', used: 1 })).status).toBe(400);
    expect((await c.post('/api/manual', { provider: 'gemini', label: 'Credits', unit: 'credits', used: 50, total: 10 })).status).toBe(400);
    const created = await c.post('/api/manual', { provider: 'gemini', label: 'Google AI credits', unit: 'credits', used: 250, total: 1000 });
    expect(created.status).toBe(200);
    const id = created.json().entry.id as string;
    let gemini = (await c.get('/api/dashboard')).json().providers.find((p: { provider: string }) => p.provider === 'gemini');
    const manual = gemini.allowances.find((a: { id: string }) => a.id === `manual.${id}`);
    expect(manual).toMatchObject({ verification: 'manual', usedPercent: 25, remaining: 750, total: 1000 });
    expect(manual.source.kind).toBe('manual');

    expect((await c.put(`/api/manual/${id}`, { provider: 'gemini', label: 'Google AI credits', unit: 'credits', remaining: 100, total: 1000 })).status).toBe(200);
    gemini = (await c.get('/api/dashboard')).json().providers.find((p: { provider: string }) => p.provider === 'gemini');
    expect(gemini.allowances.find((a: { id: string }) => a.id === `manual.${id}`).usedPercent).toBe(90);

    const delRes = await c.del(`/api/manual/${id}`);
    expect(delRes.status, delRes.body).toBe(200);
    expect((await c.del(`/api/manual/${id}`)).status).toBe(404);
  });

  it('turns a provider off and on without touching provider sign-in', async () => {
    const c = await setupAndLogin(s);
    await c.post('/api/refresh');
    const off = await c.post('/api/providers/openai/disconnect');
    expect(off.status).toBe(200);
    const openai = off.json().dashboard.providers.find((p: { provider: string }) => p.provider === 'openai');
    expect(openai.connection).toBe('disabled');
    expect(openai.allowances).toEqual([]);
    const on = await c.post('/api/providers/openai/connect');
    expect(on.json().dashboard.providers.find((p: { provider: string }) => p.provider === 'openai').connection).toBe('connected');
    expect((await c.post('/api/providers/nope/connect')).status).toBe(404);
  });
});
