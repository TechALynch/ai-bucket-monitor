import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import { openDb } from '../../server/db.ts';
import { clearResolveCache } from '../../server/lib/exec.ts';
import { funnelExposesConfig, funnelFromServeStatus, invalidateTailscaleStatus } from '../../server/access.ts';
import { readFileSync } from 'node:fs';
import { exportPageSql } from '../../server/export.ts';
import { fixtureAdapters } from '../../server/providers/fixtures.ts';
import type { ProviderAdapter } from '../../server/providers/types.ts';
import { checkForUpdate, compareVersions } from '../../server/updates.ts';
import { FIXTURES_DIR, cookieFrom, rawRequest, setupAndLogin, startTestServer, tempDir, type TestServer } from '../helpers.ts';

const PASSWORD = 'correct horse battery';
const PHONE_HOST = 'laptop.tail1234.ts.net';

let s: TestServer;

beforeEach(async () => {
  process.env.ABM_TAILSCALE_PATH = path.join(FIXTURES_DIR, 'fake-tailscale.mjs');
  process.env.FAKE_TS_LOG = path.join(tempDir(), 'ts.log');
  clearResolveCache();
  invalidateTailscaleStatus();
  s = await startTestServer();
  process.env.FAKE_TS_PORT = String(s.port);
});
afterEach(async () => {
  for (const k of ['ABM_TAILSCALE_PATH', 'FAKE_TS_LOG', 'FAKE_TS_MODE', 'FAKE_TS_PORT']) delete process.env[k];
  clearResolveCache();
  invalidateTailscaleStatus();
  await s.close();
});

/** Turns phone access on and signs a "phone" in; returns headers for its requests. */
async function phone(server: TestServer = s) {
  process.env.FAKE_TS_PORT = String(server.port);
  const laptop = await setupAndLogin(server, PASSWORD);
  expect((await laptop.post('/api/access/phone', { enabled: true, currentPassword: PASSWORD })).status).toBe(200);
  const base = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' };
  const login = await rawRequest(server.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD }, headers: base });
  expect(login.status).toBe(200);
  const headers = { ...base, cookie: cookieFrom(login), 'x-csrf-token': login.json().csrfToken as string };
  const call = (method: string, p: string, body: unknown = {}) => rawRequest(server.url, method, p, { body, headers });
  return { laptop, headers, call };
}

describe('other devices are view-only by default', () => {
  it('can read everything, refresh and dismiss alerts, but change nothing', async () => {
    const { call } = await phone();
    for (const p of ['/api/dashboard', '/api/activity', '/api/summary/weekly', '/api/alerts', '/api/settings', '/api/history']) {
      expect((await call('GET', p)).status, p).toBe(200);
    }
    expect((await call('GET', '/api/export.csv')).status).toBe(200);
    expect((await call('POST', '/api/refresh')).status).toBe(200);
    expect((await call('POST', '/api/alerts/ack', { ids: [] })).status).toBe(200);

    expect((await call('PUT', '/api/settings', { theme: 'light' })).status).toBe(403);
    expect((await call('POST', '/api/manual', { provider: 'gemini', label: 'x', unit: 'percent', used: 1 })).status).toBe(403);
    expect((await call('DELETE', '/api/history')).status).toBe(403);
    expect((await call('POST', '/api/account/password', { currentPassword: PASSWORD, newPassword: 'another long password' })).status).toBe(403);
    expect((await call('POST', '/api/account/sign-out-others')).status).toBe(403);
    expect((await call('POST', '/api/alerts/test')).status).toBe(403);
    const info = (await call('GET', '/api/session')).json();
    expect(info).toMatchObject({ authenticated: true, onThisPc: false, canEdit: false });
  });

  it('is turned on only on the laptop, with the password, and still never covers accounts or providers', async () => {
    const { laptop, call } = await phone();
    expect((await call('POST', '/api/access/remote-edits', { enabled: true, currentPassword: PASSWORD })).status).toBe(403);
    expect((await laptop.post('/api/access/remote-edits', { enabled: true, currentPassword: 'wrong' })).status).toBe(400);
    expect((await laptop.post('/api/access/remote-edits', { enabled: true, currentPassword: PASSWORD })).status).toBe(200);

    expect((await call('PUT', '/api/settings', { theme: 'light' })).status).toBe(200);
    const created = await call('POST', '/api/manual', { provider: 'gemini', label: 'Gemini app 5-hour', unit: 'percent', used: 40, windowType: 'five_hour' });
    expect(created.status).toBe(200);
    expect(created.json().entry.windowType).toBe('five_hour');
    expect((await call('GET', '/api/session')).json()).toMatchObject({ canEdit: true });

    // Still laptop-only.
    expect((await call('PUT', '/api/settings', { providers: { openai: { enabled: false } } })).status).toBe(403);
    expect((await call('DELETE', '/api/history')).status).toBe(403);
    expect((await call('POST', '/api/account/password', { currentPassword: PASSWORD, newPassword: 'another long password' })).status).toBe(403);
    expect((await call('POST', '/api/access/phone', { enabled: false })).status).toBe(403);

    // Switching it off needs no password and takes effect at once.
    expect((await laptop.post('/api/access/remote-edits', { enabled: false })).status).toBe(200);
    expect((await call('PUT', '/api/settings', { theme: 'dark' })).status).toBe(403);
  });
});

describe('devices', () => {
  it('lists signed-in devices and revokes another one, but not the current one', async () => {
    const { laptop, call } = await phone();
    const list = (await laptop.get('/api/sessions')).json().sessions as { id: string; remote: boolean; current: boolean; kind: string }[];
    expect(list).toHaveLength(2);
    expect(list.filter((x) => x.current)).toHaveLength(1);
    const remote = list.find((x) => x.remote)!;
    expect(remote.id).toMatch(/^[0-9a-f]{16}$/);
    const self = list.find((x) => x.current)!;
    expect((await laptop.del(`/api/sessions/${self.id}`)).status).toBe(400);

    expect((await call('GET', '/api/dashboard')).status).toBe(200);
    expect((await call('DELETE', `/api/sessions/${remote.id}`)).status).toBe(403); // a phone can't revoke
    expect((await laptop.del(`/api/sessions/${remote.id}`)).json()).toEqual({ ok: true });
    expect((await call('GET', '/api/dashboard')).status).toBe(401);
    expect(((await laptop.get('/api/sessions')).json().sessions as unknown[]).length).toBe(1);
    expect((await laptop.del('/api/sessions/not-an-id')).json()).toEqual({ ok: false });
  });
});

describe('what other devices see and can start', () => {
  const ACCOUNT = 'someone@example.com';
  const CLI_PATH = 'C:\\Users\\someone\\AppData\\Roaming\\npm\\codex.cmd';
  let checks = 0;
  const codex: ProviderAdapter = {
    id: 'openai',
    displayName: 'OpenAI',
    minIntervalMinutes: 2,
    staticLinks: [],
    refresh: async () => {
      checks += 1;
      return {
        connection: 'connected',
        connectionDetail: `Signed in as ${ACCOUNT}`,
        plan: 'Plus',
        accountLabel: ACCOUNT,
        liveCapable: true,
        allowances: [],
        info: [],
        unsupported: [],
        links: [],
        error: null,
        sourceDetails: [
          { label: 'Codex CLI', value: CLI_PATH },
          // The same folder as other programs write it: with forward slashes, as a file address, on a network share.
          { label: 'Config', value: 'C:/Users/someone/.codex/config.toml' },
          { label: 'Last error', value: 'Error: boom\n    at file:///C:/Users/someone/AppData/Roaming/npm/x.js:1:1' },
          { label: 'Share', value: '\\\\nas\\someone\\codex' },
        ],
      };
    },
  };
  let p: TestServer;
  beforeEach(async () => {
    checks = 0;
    // The demo adapters for the other providers, and this one for OpenAI.
    p = await startTestServer({ adapters: fixtureAdapters('mixed').map((a) => (a.id === 'openai' ? codex : a)) });
  });
  afterEach(async () => {
    vi.useRealTimers();
    await p.close();
  });

  it('shows the provider account only masked and no local paths, while this PC sees both', async () => {
    const { laptop, call } = await phone(p);
    await laptop.post('/api/refresh', {});
    const mine = JSON.stringify([(await laptop.get('/api/dashboard')).json(), (await laptop.get('/api/sources')).json()]);
    expect(mine).toContain(ACCOUNT);
    expect(mine).toContain(JSON.stringify(CLI_PATH).slice(1, -1));
    expect(mine).toContain(JSON.stringify(p.config.dataDir).slice(1, -1));

    const dashboard = (await call('GET', '/api/dashboard')).json();
    const openai = (dashboard.providers as { provider: string; accountLabel: string | null }[]).find((x) => x.provider === 'openai')!;
    expect(openai.accountLabel).toBe('s…@example.com');
    const theirs = JSON.stringify([dashboard, (await call('GET', '/api/sources')).json(), (await call('POST', '/api/refresh')).json()]);
    expect(theirs).not.toContain(ACCOUNT);
    expect(theirs).not.toContain('someone\\\\AppData');
    expect(theirs).not.toContain(JSON.stringify(p.config.dataDir).slice(1, -1));
    expect(theirs).toContain('(a folder on the laptop)');
    // Whichever way a path is written, the account's folder name does not leave the PC.
    expect(mine).toContain('C:/Users/someone/.codex');
    expect(mine).toContain('nas\\\\someone');
    expect(theirs).not.toContain('someone');
    // Links are not paths.
    expect(theirs).toContain('https://');
  });

  it('gives another device no local path from any page it can read', async () => {
    const { laptop, call } = await phone(p);
    await laptop.post('/api/refresh', {});
    const pages = ['/api/dashboard', '/api/sources', '/api/settings', '/api/access', '/api/sessions', '/api/alerts', '/api/history', '/api/activity', '/api/summary/weekly', '/api/manual', '/api/session'];
    for (const page of pages) {
      const res = await call('GET', page);
      expect(res.status, page).toBe(200);
      expect(res.body, page).not.toMatch(/[A-Za-z]:[\\/]{1,2}Users|\\\\AppData|\.claude/);
      expect(res.body, page).not.toContain(JSON.stringify(p.config.dataDir).slice(1, -1));
    }
    // The address that used to answer with the path of Claude Code's settings file is gone, for everyone.
    expect((await call('GET', '/api/providers/claude/bridge')).status).toBe(404);
    expect((await laptop.get('/api/providers/claude/bridge')).status).toBe(404);
  });

  it('can press Refresh, but starts a provider check at most once a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { laptop, call } = await phone(p);
    expect((await call('POST', '/api/refresh')).status).toBe(200);
    expect(checks).toBe(1);
    vi.setSystemTime(Date.now() + 30_000);
    await call('POST', '/api/refresh', { provider: 'openai' });
    expect(checks).toBe(1); // within a minute of the last check: nothing new is started
    await laptop.post('/api/refresh', {});
    expect(checks).toBe(2); // the laptop keeps its short cooldown
    vi.setSystemTime(Date.now() + 61_000);
    await call('POST', '/api/refresh');
    expect(checks).toBe(3);
  });

  it('keeps that limit when a device that may make changes switches monitoring off and on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { laptop, call } = await phone(p);
    expect((await laptop.post('/api/access/remote-edits', { enabled: true, currentPassword: PASSWORD })).status).toBe(200);
    const offAndOn = async (put: (body: unknown) => Promise<{ status: number }>) => {
      expect((await put({ monitoringEnabled: false })).status).toBe(200);
      expect((await put({ monitoringEnabled: true })).status).toBe(200);
      // The check it may have started runs after the answer is sent.
      await new Promise((r) => setTimeout(r, 50));
    };
    const fromPhone = (body: unknown) => call('PUT', '/api/settings', body);
    for (let i = 0; i < 5; i += 1) await offAndOn(fromPhone);
    expect(checks).toBe(1);
    vi.setSystemTime(Date.now() + 61_000);
    await offAndOn(fromPhone);
    expect(checks).toBe(2);
    // On the laptop itself the switch starts a check every time, as before.
    await offAndOn((body) => laptop.put('/api/settings', body));
    await offAndOn((body) => laptop.put('/api/settings', body));
    expect(checks).toBe(4);
  });
});

describe('sessions are bound to how they were made', () => {
  it('a phone session replayed straight to this PC is refused, and a PC session does not work through the phone address', async () => {
    const { laptop, headers } = await phone();
    // The phone's own cookie and token, sent directly on loopback as another local program could.
    const direct = { cookie: headers.cookie, 'x-csrf-token': headers['x-csrf-token'] };
    expect((await rawRequest(s.url, 'GET', '/api/session', { headers: direct })).json()).toMatchObject({ authenticated: false });
    expect((await rawRequest(s.url, 'POST', '/api/account/sign-out-others', { body: {}, headers: direct })).status).toBe(401);
    expect((await rawRequest(s.url, 'DELETE', '/api/history', { body: {}, headers: direct })).status).toBe(401);
    // The laptop's session sent through the phone address.
    const relayed = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9', cookie: laptop.cookie, 'x-csrf-token': laptop.csrf };
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: relayed })).status).toBe(401);
    // Both still work on their own channel.
    expect((await laptop.get('/api/dashboard')).status).toBe(200);
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers })).status).toBe(200);
  });

  it('the cookie alone never signs anyone in; reads need the token too, and only in a header', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    const cookieOnly = { cookie: c.cookie };
    expect((await rawRequest(s.url, 'GET', '/api/session', { headers: cookieOnly })).json()).toMatchObject({ authenticated: false, csrfToken: null });
    expect((await rawRequest(s.url, 'GET', '/api/dashboard', { headers: cookieOnly })).status).toBe(401);
    expect((await rawRequest(s.url, 'GET', '/api/export.csv', { headers: cookieOnly })).status).toBe(401);
    // A token in an address ends up in the browser's history, so none is accepted there, not even for the download.
    expect((await rawRequest(s.url, 'GET', `/api/export.csv?csrf=${encodeURIComponent(c.csrf)}`, { headers: cookieOnly })).status).toBe(401);
    expect((await rawRequest(s.url, 'GET', `/api/dashboard?csrf=${encodeURIComponent(c.csrf)}`, { headers: cookieOnly })).status).toBe(401);
    expect((await rawRequest(s.url, 'GET', '/api/export.csv', { headers: { cookie: c.cookie, 'x-csrf-token': c.csrf } })).status).toBe(200);
    expect((await rawRequest(s.url, 'GET', '/api/session', { headers: { cookie: c.cookie, 'x-csrf-token': c.csrf } })).json()).toMatchObject({ authenticated: true, csrfToken: null });
  });
});

describe('the Tailscale account name', () => {
  it('is shown on this PC and never to other devices', async () => {
    const { laptop, call } = await phone();
    expect((await laptop.get('/api/access')).json().tailscale.account).toBe('owner@example.com');
    const remote = (await call('GET', '/api/access')).json();
    expect(remote.onThisPc).toBe(false);
    expect(remote.tailscale.account).toBeNull();
    expect(JSON.stringify(remote)).not.toContain('owner@example.com');
  });
});

describe('limits on what other devices can make the PC do', () => {
  it('a fractional alert limit is not an error', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    expect((await c.get('/api/alerts?limit=1.5')).status).toBe(200);
    expect((await c.get('/api/alerts?limit=nope')).status).toBe(200);
  });

  it('manual values are capped, and control characters never reach the label', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    const r = await c.post('/api/manual', { provider: 'gemini', label: 'Weekly\u001b]0;X\u0007\u001b[2K\rIMPORTANT\u202e', unit: 'percent', used: 1 });
    expect(r.status).toBe(200);
    expect(r.json().entry.label).toBe('Weekly]0;X[2KIMPORTANT');
    // Invisible text too: Unicode tag characters (which can spell out hidden words), byte-order and
    // word-joiner marks, and line separators.
    const hidden = [...'run wifi'].map((ch) => String.fromCodePoint(0xe0000 + ch.charCodeAt(0))).join('');
    const r2 = await c.post('/api/manual', { provider: 'gemini', label: `Daily﻿⁠  cap${hidden}`, unit: 'percent', used: 1 });
    expect(r2.json().entry.label).toBe('Daily cap');
    for (let i = 2; i < 50; i++) expect((await c.post('/api/manual', { provider: 'gemini', label: `L${i}`, unit: 'percent', used: 1 })).status).toBe(200);
    const over = await c.post('/api/manual', { provider: 'gemini', label: 'one too many', unit: 'percent', used: 1 });
    expect(over.status).toBe(400);
    expect(over.json().error).toMatch(/up to 50/);
  });

  it('opening Settings again and again runs Tailscale once, not once per request', async () => {
    const { call } = await phone();
    const before = readFileSync(process.env.FAKE_TS_LOG!, 'utf8').split('\n').filter(Boolean).length;
    invalidateTailscaleStatus();
    const results = await Promise.all(Array.from({ length: 20 }, () => call('GET', '/api/access')));
    expect(results.every((r) => r.status === 200)).toBe(true);
    const after = readFileSync(process.env.FAKE_TS_LOG!, 'utf8').split('\n').filter(Boolean).length;
    expect(after - before).toBeLessThanOrEqual(2); // one `status`, one `serve status`
  });

  it('a device that signs in over and over keeps at most 20 sessions', async () => {
    await phone();
    const base = { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' };
    for (let i = 0; i < 24; i++) {
      expect((await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD }, headers: base })).status).toBe(200);
    }
    expect((s.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE remote = 1').get() as { n: number }).n).toBeLessThanOrEqual(20);
  });

  it('wrong guesses on the home Wi-Fi do not lock out the phone or this PC', async () => {
    const { laptop } = await phone();
    expect((await laptop.post('/api/access/wifi', { enabled: true, currentPassword: PASSWORD })).status).toBe(200);
    const wifi = { host: '192.168.1.20:4843', origin: 'https://192.168.1.20:4843' };
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: 'wrong guess' }, headers: wifi })).status;
    expect(last).toBe(429);
    const phoneLogin = await rawRequest(s.url, 'POST', '/api/login', {
      body: { username: 'admin', password: PASSWORD },
      headers: { host: PHONE_HOST, origin: `https://${PHONE_HOST}`, 'x-forwarded-for': '100.64.0.9' },
    });
    expect(phoneLogin.status).toBe(200);
    expect((await rawRequest(s.url, 'POST', '/api/login', { body: { username: 'admin', password: PASSWORD } })).status).toBe(200);
  });
});

describe('Tailscale Funnel', () => {
  it('is found in foreground sessions, services and raw TCP forwards, and an unreadable Funnel counts', () => {
    const P = [4829, 4843];
    const web = (proxy: string) => ({ 'h:443': { Handlers: { '/': { Proxy: proxy } } } });
    expect(funnelExposesConfig({}, P)).toBe(false);
    expect(funnelExposesConfig({ AllowFunnel: { 'h:443': true }, Web: web('http://127.0.0.1:9000') }, P)).toBe(false);
    expect(funnelExposesConfig({ AllowFunnel: { 'h:443': false }, Web: web('http://127.0.0.1:4829') }, P)).toBe(false);
    expect(funnelExposesConfig({ AllowFunnel: { 'h:443': true }, Web: web('http://127.0.0.1:4829') }, P)).toBe(true);
    expect(funnelExposesConfig({ Foreground: { s1: { AllowFunnel: { 'h:443': true }, Web: web('http://127.0.0.1:4829') } } }, P)).toBe(true);
    expect(funnelExposesConfig({ Services: { 'svc:x': { AllowFunnel: { 'h:443': true }, Web: web('http://localhost:4829/') } } }, P)).toBe(true);
    expect(funnelExposesConfig({ AllowFunnel: { 'h:10000': true }, TCP: { '10000': { TCPForward: '127.0.0.1:4829' } } }, P)).toBe(true);
    expect(funnelExposesConfig({ AllowFunnel: { 'h:8443': true }, Web: { 'h:8443': { Handlers: { '/': { Proxy: 'https+insecure://127.0.0.1:4843' } } } } }, P)).toBe(true);
    expect(funnelExposesConfig({ AllowFunnel: { 'h:443': true } }, P)).toBe(true);
  });

  it('is reported when it exposes this dashboard, and not when it does not', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    expect((await c.get('/api/access')).json().tailscale.funnel).toBe(false);
    process.env.FAKE_TS_MODE = 'funnel';
    clearResolveCache();
    invalidateTailscaleStatus();
    expect((await c.get('/api/access')).json().tailscale.funnel).toBe(true);
    process.env.FAKE_TS_PORT = '9'; // a Funnel handler for some other service is not this dashboard
    invalidateTailscaleStatus();
    expect((await c.get('/api/access')).json().tailscale.funnel).toBe(false);
  });

  it('reports a Funnel check it could not make as unknown, never as "not exposed"', async () => {
    const P = [4829];
    const ok = (stdout: string) => ({ code: 0, stdout, timedOut: false });
    expect(funnelFromServeStatus(ok('null'), P)).toBe('clear');
    expect(funnelFromServeStatus(ok('{}'), P)).toBe('clear');
    expect(funnelFromServeStatus(ok(JSON.stringify({ AllowFunnel: { 'h:443': true } })), P)).toBe('exposed');
    expect(funnelFromServeStatus(ok(''), P)).toBe('unknown');
    expect(funnelFromServeStatus(ok('No serve config'), P)).toBe('unknown');
    expect(funnelFromServeStatus(ok('[]'), P)).toBe('unknown');
    expect(funnelFromServeStatus({ code: 1, stdout: '{}', timedOut: false }, P)).toBe('unknown');
    expect(funnelFromServeStatus({ code: null, stdout: '', timedOut: true }, P)).toBe('unknown');

    const c = await setupAndLogin(s, PASSWORD);
    process.env.FAKE_TS_MODE = 'status-broken';
    clearResolveCache();
    invalidateTailscaleStatus();
    expect((await c.get('/api/access')).json().tailscale).toMatchObject({ running: true, funnel: false, funnelUnknown: true });
  });

  it('refuses requests Tailscale marks as coming from the internet through Funnel, and won\'t turn phone access on under Funnel', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    // Even a request that is otherwise fine (this PC, signed in) is refused when it carries the Funnel mark.
    expect((await c.get('/api/session')).status).toBe(200);
    expect((await rawRequest(s.url, 'GET', '/api/session', { headers: { 'tailscale-funnel-request': '?1' } })).status).toBe(403);
    expect((await rawRequest(s.url, 'GET', '/', { headers: { 'Tailscale-Funnel-Request': '?1' } })).status).toBe(403);

    process.env.FAKE_TS_MODE = 'funnel';
    clearResolveCache();
    invalidateTailscaleStatus();
    const on = await c.post('/api/access/phone', { enabled: true, currentPassword: PASSWORD });
    expect(on.status).toBe(400);
    expect(on.json().error).toMatch(/Funnel is on for this dashboard/);
    expect((await c.get('/api/access')).json().phone.enabled).toBe(false);
  });
});

describe('tray app endpoints', () => {
  const tray = (method: string, p: string, body: unknown, token = s.shutdownToken, extra: Record<string, string> = {}) =>
    rawRequest(s.url, method, p, { body, headers: { 'x-shutdown-token': token, ...extra } });

  it('pause and resume monitoring with the token, on this PC only', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    expect((await tray('POST', '/api/internal/monitoring', { enabled: false }, 'nope')).status).toBe(403);
    expect((await tray('POST', '/api/internal/monitoring', { enabled: false }, s.shutdownToken, { 'x-forwarded-for': '100.64.0.1' })).status).toBe(403);
    expect((await tray('POST', '/api/internal/monitoring', { enabled: 'no' })).status).toBe(400);
    expect((await tray('POST', '/api/internal/monitoring', { enabled: false })).json()).toEqual({ ok: true, enabled: false });
    expect((await c.get('/api/dashboard')).json().monitoring.enabled).toBe(false);
    expect((await tray('POST', '/api/internal/monitoring', { enabled: true })).json()).toEqual({ ok: true, enabled: true });
  });

  it('hands over pending desktop notices only with the token', async () => {
    expect((await tray('POST', '/api/internal/alerts/pending', {}, 'nope')).status).toBe(403);
    expect((await tray('POST', '/api/internal/alerts/pending', {})).json()).toEqual({ notices: [] });
  });

  it('sends the test notification through the tray app while the tray is collecting', async () => {
    const live = await startTestServer({ demo: false });
    try {
      const c = await setupAndLogin(live, PASSWORD);
      const poll = () => rawRequest(live.url, 'POST', '/api/internal/alerts/pending', { body: {}, headers: { 'x-shutdown-token': live.shutdownToken } });
      // The tray asks first, which marks it as running. (Without it the server would show a
      // PowerShell notification itself, which a test must not do.)
      expect((await poll()).json()).toEqual({ notices: [] });
      const r = (await c.post('/api/alerts/test')).json();
      expect(r).toMatchObject({ ok: true, shown: true });
      expect(r.message).toMatch(/tray app/);
      expect((await poll()).json()).toEqual({ notices: [{ title: 'AI Bucket Monitor', body: 'Desktop notifications are working.' }] });
      expect((await poll()).json()).toEqual({ notices: [] });
    } finally {
      await live.close();
    }
  });
});

describe('export and alerts endpoints', () => {
  it('serves CSV as an attachment and rejects bad input', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    const ok = await c.get('/api/export.csv?granularity=daily&provider=claude');
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toMatch(/text\/csv/);
    expect(ok.headers['content-disposition']).toMatch(/attachment; filename="ai-bucket-monitor-daily-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(ok.body.split('\r\n')[0]).toMatch(/^day,provider,allowance_id/);
    expect((await c.get('/api/export.csv?from=nope')).status).toBe(400);
    expect((await c.get('/api/export.csv?provider=bing')).status).toBe(400);
    expect((await rawRequest(s.url, 'GET', '/api/export.csv')).status).toBe(401);
  });

  it('pages readings through an index instead of sorting the whole table for every page', () => {
    const plan = (sql: string, args: unknown[]) =>
      (s.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as string[])) as { detail: string }[]).map((r) => r.detail).join(' | ');
    for (const o of [
      { from: null, to: null, provider: null, granularity: 'readings' as const },
      { from: '2026-01-01', to: '2026-02-01', provider: 'claude' as const, granularity: 'readings' as const },
    ]) {
      const fixed = [o.from, o.to].filter(Boolean).map(() => '2026-01-01T00:00:00.000Z').concat(o.provider ? [o.provider] : []);
      const first = plan(exportPageSql(o, false), [...fixed, 2000]);
      const next = plan(exportPageSql(o, true), [...fixed, '2026-01-01T00:00:00.000Z', 'a', 1, 2000]);
      for (const p of [first, next]) {
        expect(p).toMatch(/usage_samples_time/);
        expect(p).not.toMatch(/TEMP B-TREE/);
      }
    }
  });

  it('ends a download nobody is reading once its time is up, and gives its place back', async () => {
    const short = await startTestServer({ exportTimeoutMs: 600 });
    try {
      const c = await setupAndLogin(short, PASSWORD);
      // Far more readings than the connection buffers hold, so a client that stops reading stalls the download.
      const insert = short.db.prepare('INSERT INTO usage_samples (provider, allowance_id, label, used_percent, observed_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?)');
      short.db.exec('BEGIN');
      for (let i = 0; i < 150_000; i++) {
        const t = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
        insert.run('claude', 'claude:five_hour:a-long-allowance-id-to-make-each-line-longer', 'Five-hour session, all models', i % 100, t, t);
      }
      short.db.exec('COMMIT');
      const stall = () =>
        new Promise<http.IncomingMessage>((resolve, reject) => {
          const req = http.get(`${short.url}/api/export.csv?granularity=readings`, { headers: { cookie: c.cookie, 'x-csrf-token': c.csrf } }, (res) => {
            res.pause();
            resolve(res);
          });
          req.on('error', reject);
        });
      const stalled = [await stall(), await stall()];
      expect(stalled.map((r) => r.statusCode)).toEqual([200, 200]);
      expect((await c.get('/api/export.csv')).status).toBe(429);
      await new Promise((r) => setTimeout(r, 1500));
      // Their places are given back...
      expect((await c.get('/api/export.csv')).status).toBe(200);
      // ...and the server cut both downloads off rather than leaving them open. (A paused client only
      // notices once it reads again.)
      const outcome = (res: http.IncomingMessage) =>
        new Promise<string>((done) => {
          res.on('end', () => done('completed'));
          res.on('error', () => done('cut off'));
          res.resume();
        });
      expect(await Promise.all(stalled.map(outcome))).toEqual(['cut off', 'cut off']);
    } finally {
      await short.close();
    }
  }, 30_000);

  it('serves the alert log, and reports that a demo-mode test notification is not shown', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    expect((await c.get('/api/alerts')).json()).toEqual({ alerts: [], unacknowledged: 0 });
    expect((await c.post('/api/alerts/test')).json()).toMatchObject({ ok: true, shown: false });
  });
});

describe('update check', () => {
  const release = (tag: string, status = 200) =>
    (async () => new Response(JSON.stringify({ tag_name: tag, html_url: `https://github.com/example/repo/releases/tag/${tag}` }), { status })) as unknown as typeof fetch;

  it('compares versions the way people expect', () => {
    expect(compareVersions('1.0.0', 'v1.0.1')).toBeLessThan(0);
    expect(compareVersions('1.2.0', '1.1.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0-beta.1')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', 'v1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBeLessThan(0);
    expect(compareVersions('1.0.0-beta', '1.0.0-beta.1')).toBeLessThan(0);
    expect(compareVersions('1.0.0-alpha.9', '1.0.0-beta.1')).toBeLessThan(0);
    expect(compareVersions('1.0.0-rc.1', '1.0.0-beta.9')).toBeGreaterThan(0);
    expect(compareVersions('v1.0.0-beta.1', '1.0.0-beta.1')).toBe(0);
  });

  it('offers a beta the newest release including pre-releases, and a final release only final releases', async () => {
    const asked: string[] = [];
    const list = (async (url: string) => {
      asked.push(url);
      return new Response(
        JSON.stringify([
          { tag_name: 'v1.0.0-beta.10', html_url: 'https://github.com/x/y/releases/tag/v1.0.0-beta.10', draft: true },
          { tag_name: 'v1.0.0-beta.2', html_url: 'https://github.com/x/y/releases/tag/v1.0.0-beta.2', draft: false },
          { tag_name: 'not-a-version', draft: false },
          { tag_name: 'v1.0.0-beta.1', draft: false },
        ]),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const beta = await checkForUpdate(openDb(':memory:'), new Date(), list, '1.0.0-beta.1');
    expect(asked[0]).toMatch(/\/releases\?per_page=30$/);
    // A draft is never offered; beta.2 is the newest published one.
    expect(beta.latestVersion).toBe('1.0.0-beta.2');
    expect(beta.upToDate).toBe(false);
    expect((await checkForUpdate(openDb(':memory:'), new Date(), list, '1.0.0-beta.2')).upToDate).toBe(true);

    asked.length = 0;
    await checkForUpdate(openDb(':memory:'), new Date(), release('v1.0.0'), '1.0.0');
    const stable = await checkForUpdate(openDb(':memory:'), new Date(), (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ tag_name: 'v1.0.1' }), { status: 200 });
    }) as unknown as typeof fetch, '1.0.0');
    expect(asked[0]).toMatch(/\/releases\/latest$/);
    expect(stable.upToDate).toBe(false);

    const empty = await checkForUpdate(openDb(':memory:'), new Date(), (async () => new Response('[]', { status: 200 })) as unknown as typeof fetch, '1.0.0-beta.1');
    expect(empty.error).toBe('No published release was found yet.');
  });

  it('reports newer, current and missing releases, and never throws', async () => {
    const db = openDb(':memory:');
    const cur = (await checkForUpdate(db, new Date(), (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch)).currentVersion;
    expect(cur).toMatch(/^\d+\.\d+\.\d+/);
    const newer = await checkForUpdate(openDb(':memory:'), new Date(), release('v99.0.0'));
    // The repository must be set in package.json for a real answer; without it the reason is explicit.
    expect([null, false]).toContain(newer.upToDate);
    const failing = await checkForUpdate(openDb(':memory:'), new Date(), (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch);
    expect(failing.upToDate).toBeNull();
    expect(failing.error).toBeTruthy();
  });
});
