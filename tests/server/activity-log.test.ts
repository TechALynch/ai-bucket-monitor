import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { log } from '../../server/lib/log.ts';
import { rawRequest, setupAndLogin, startTestServer, type TestServer } from '../helpers.ts';

const PASSWORD = 'correct horse battery';

let s: TestServer;
let info: MockInstance<(msg: string) => void>;
beforeEach(async () => {
  s = await startTestServer();
  info = vi.spyOn(log, 'info');
});
afterEach(async () => {
  info.mockRestore();
  await s.close();
});

const logged = () => info.mock.calls.map((a) => String(a[0])).join('\n');

// server.log is what tells a tester (or a bug report) whether a provider or Wi-Fi access was turned
// on by a click, a switch or the /aiusage command.
describe('the server log records what turned things on, and how', () => {
  it('providers: a switch, Turn on monitoring and Disconnect', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    const providers = (await c.get('/api/settings')).json().providers;
    expect((await c.put('/api/settings', { providers: { ...providers, grok: { enabled: true } } })).status).toBe(200);
    expect(logged()).toMatch(/grok monitoring turned on \(a switch in the dashboard on this PC\)/);
    expect((await c.post('/api/providers/grok/disconnect')).status).toBe(200);
    expect(logged()).toMatch(/grok monitoring turned off \(Disconnect, on this PC\)/);
    expect((await c.post('/api/providers/grok/connect')).status).toBe(200);
    expect(logged()).toMatch(/grok monitoring turned on \(Connect or Turn on monitoring, on this PC\)/);
    // A settings change that leaves the providers alone logs nothing about them.
    info.mockClear();
    expect((await c.put('/api/settings', { theme: 'light' })).status).toBe(200);
    expect(logged()).not.toMatch(/monitoring turned/);
  });

  it('manual values: which provider, never the value or its name', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    const created = await c.post('/api/manual', { provider: 'gemini', label: 'My private label', unit: 'percent', used: 30 });
    expect(created.status).toBe(200);
    const id = created.json().entry.id as string;
    expect((await c.put(`/api/manual/${id}`, { provider: 'gemini', label: 'My private label', unit: 'percent', used: 40 })).status).toBe(200);
    expect((await c.del(`/api/manual/${id}`)).status).toBe(200);
    const lines = logged()
      .split('\n')
      .filter((l) => /manual value/.test(l));
    expect(lines).toEqual(['manual value added for gemini', 'manual value changed for gemini', 'manual value deleted']);
  });

  it('Wi-Fi access: from the dashboard with the password, or by /aiusage wifi', async () => {
    const c = await setupAndLogin(s, PASSWORD);
    expect((await c.post('/api/access/wifi', { enabled: true, currentPassword: PASSWORD })).status).toBe(200);
    expect(logged()).toMatch(/home Wi-Fi access turned on from the dashboard on this PC, password confirmed/);
    expect((await c.post('/api/access/wifi', { enabled: false })).status).toBe(200);
    const cli = await rawRequest(s.url, 'POST', '/api/internal/wifi', { body: { enabled: true }, headers: { 'x-shutdown-token': s.shutdownToken } });
    expect(cli.status).toBe(200);
    expect(logged()).toMatch(/home Wi-Fi access turned on by \/aiusage wifi on this PC/);
  });
});
