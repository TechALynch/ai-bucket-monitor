import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  checkPhoneForward,
  disablePhoneAccess,
  invalidateTailscaleStatus,
  isDashboardTarget,
  localTarget,
  NO_PHONE,
  phoneForwardFromServeConfig,
  tailscaleStatus,
  type PhoneAccess,
} from '../../server/access.ts';
import type { AppConfig } from '../../server/config.ts';
import { clearResolveCache } from '../../server/lib/exec.ts';
import { phoneForwardProblem } from '../../shared/phoneForward.ts';
import { FIXTURES_DIR, tempDir } from '../helpers.ts';

// Another program on the PC can change Tailscale's Serve settings, and on 2026-12-18 one left the
// phone link pointing at a port where nothing listened: the phone got "HTTP ERROR 502".

const NAME = 'laptop.tail1234.ts.net';
const ADDRESS = `${NAME}:443`;
const PHONE: PhoneAccess = { ...NO_PHONE, enabled: true, host: NAME, scheme: 'https', url: `https://${NAME}/`, enabledAt: '2026-12-18T00:00:00Z' };

let tsLog: string;
beforeEach(() => {
  tsLog = path.join(tempDir(), 'ts.log');
  process.env.ABM_TAILSCALE_PATH = path.join(FIXTURES_DIR, 'fake-tailscale.mjs');
  process.env.FAKE_TS_LOG = tsLog;
  clearResolveCache();
  invalidateTailscaleStatus();
});
afterEach(() => {
  for (const k of ['ABM_TAILSCALE_PATH', 'FAKE_TS_LOG', 'FAKE_TS_MODE', 'FAKE_TS_SERVE_TARGET']) delete process.env[k];
  clearResolveCache();
  invalidateTailscaleStatus();
});

/** The tailscale commands the fake was asked to run, in order. */
const calls = (): string[][] =>
  existsSync(tsLog)
    ? readFileSync(tsLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[])
    : [];
/** Only those that change Serve settings. */
const changes = () => calls().filter((args) => args[0] === 'serve' && args[1] !== 'status');

/** A port on this PC where nothing listens: a server listened there a moment ago. */
async function deadPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address() as net.AddressInfo;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

/** A port on this PC where another program listens, until it is closed. */
async function livePort(): Promise<{ port: number; close: () => Promise<void> }> {
  const srv = net.createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address() as net.AddressInfo;
  return { port, close: () => new Promise<void>((resolve) => srv.close(() => resolve())) };
}

describe("reading the phone link's forward from Tailscale's Serve settings", () => {
  const web = (target: string) => ({ Web: { [ADDRESS]: { Handlers: { '/': { Proxy: target } } } } });

  it('tells the dashboard, nothing, another program and Funnel apart', () => {
    expect(phoneForwardFromServeConfig(web('http://127.0.0.1:4829'), ADDRESS, 4829)).toEqual({ state: 'ours' });
    expect(phoneForwardFromServeConfig(web('http://localhost:4829/'), ADDRESS, 4829)).toEqual({ state: 'ours' });
    expect(phoneForwardFromServeConfig(web('http://127.0.0.1:56886'), ADDRESS, 4829)).toEqual({ state: 'other', target: 'http://127.0.0.1:56886' });
    expect(phoneForwardFromServeConfig(null, ADDRESS, 4829)).toEqual({ state: 'missing' });
    expect(phoneForwardFromServeConfig({}, ADDRESS, 4829)).toEqual({ state: 'missing' });
    // Another address doesn't count, and names are compared without regard to case.
    expect(phoneForwardFromServeConfig({ Web: { 'other.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:1' } } } } }, ADDRESS, 4829)).toEqual({ state: 'missing' });
    expect(phoneForwardFromServeConfig(web('http://127.0.0.1:4829'), ADDRESS.toUpperCase(), 4829)).toEqual({ state: 'ours' });
    // Only "/" is the phone link: another path beside it is left as it is.
    expect(
      phoneForwardFromServeConfig({ Web: { [ADDRESS]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4829' }, '/files': { Path: 'C:\\x' } } } } }, ADDRESS, 4829),
    ).toEqual({ state: 'ours' });
    // Files or text that Tailscale serves itself, a raw TCP forward, and a `tailscale serve` still
    // running in a terminal are other programs' too.
    expect(phoneForwardFromServeConfig({ Web: { [ADDRESS]: { Handlers: { '/': { Text: 'hello' } } } } }, ADDRESS, 4829).state).toBe('other');
    expect(phoneForwardFromServeConfig({ TCP: { 443: { TCPForward: '127.0.0.1:22' } } }, ADDRESS, 4829)).toEqual({ state: 'other', target: '127.0.0.1:22' });
    expect(phoneForwardFromServeConfig({ ...web('http://127.0.0.1:4829'), Foreground: { session: web('http://127.0.0.1:3000') } }, ADDRESS, 4829)).toEqual({
      state: 'other',
      target: 'http://127.0.0.1:3000',
    });
    // Funnel on that address comes first.
    expect(phoneForwardFromServeConfig({ ...web('http://127.0.0.1:3000'), AllowFunnel: { [ADDRESS]: true } }, ADDRESS, 4829)).toEqual({
      state: 'funnel',
      target: 'http://127.0.0.1:3000',
    });
  });

  it('knows which targets are on this PC', () => {
    expect(localTarget('http://127.0.0.1:56886')).toEqual({ hosts: ['127.0.0.1'], port: 56886 });
    expect(localTarget('3000')).toEqual({ hosts: ['127.0.0.1'], port: 3000 });
    expect(localTarget('https+insecure://localhost:8443/app')).toEqual({ hosts: ['127.0.0.1', '::1'], port: 8443 });
    expect(localTarget('http://[::1]:8080')).toEqual({ hosts: ['::1'], port: 8080 });
    expect(localTarget('http://10.0.0.5:3000')).toBeNull();
    expect(localTarget('http://127.0.0.1:99999')).toBeNull();
    expect(localTarget('files or text that Tailscale serves itself')).toBeNull();
    expect(isDashboardTarget('http://127.0.0.1:4829', 4829)).toBe(true);
    expect(isDashboardTarget('https://127.0.0.1:4829', 4829)).toBe(false);
    expect(isDashboardTarget('http://127.0.0.1:4830', 4829)).toBe(false);
  });
});

// Each check starts the fake Tailscale, a Node.js script, once or twice: slow on a busy PC.
describe('keeping the phone link pointed at the dashboard', { timeout: 90_000 }, () => {
  const check = (phone: PhoneAccess | null = PHONE, opts?: { repair: boolean }) => checkPhoneForward(4829, NAME, () => phone, opts);

  it('leaves a forward to the dashboard as it is', async () => {
    expect(await check()).toEqual({ result: 'ours' });
    expect(changes()).toEqual([]);
  });

  it('puts the forward back when it points at a port where nothing answers any more', async () => {
    const port = await deadPort();
    process.env.FAKE_TS_SERVE_TARGET = `http://127.0.0.1:${port}`;
    expect(await check()).toEqual({ result: 'repaired', was: `http://127.0.0.1:${port}` });
    expect(changes()).toEqual([['serve', '--bg', '--https=443', 'http://127.0.0.1:4829']]);
  });

  it('puts the forward back when it is gone', async () => {
    process.env.FAKE_TS_SERVE_TARGET = 'none';
    expect(await check()).toEqual({ result: 'repaired', was: null });
    expect(changes()).toEqual([['serve', '--bg', '--https=443', 'http://127.0.0.1:4829']]);
  });

  it('puts back the plain-HTTP forward when phone access had to use one', async () => {
    const phone: PhoneAccess = { ...PHONE, host: `${NAME}:4829`, scheme: 'http', url: `http://${NAME}:4829/` };
    expect(await check(phone)).toEqual({ result: 'repaired', was: null });
    expect(changes()).toEqual([['serve', '--bg', '--http=4829', 'http://127.0.0.1:4829']]);
  });

  it("leaves another program's forward alone while that program answers, or when it isn't on this PC", async () => {
    const other = await livePort();
    try {
      process.env.FAKE_TS_SERVE_TARGET = `http://127.0.0.1:${other.port}`;
      expect(await check()).toEqual({ result: 'other', target: `http://127.0.0.1:${other.port}` });
      process.env.FAKE_TS_SERVE_TARGET = 'http://10.0.0.5:3000';
      expect(await check()).toEqual({ result: 'other', target: 'http://10.0.0.5:3000' });
      expect(changes()).toEqual([]);
    } finally {
      await other.close();
    }
  });

  it('never touches an address that Funnel puts on the internet', async () => {
    process.env.FAKE_TS_MODE = 'funnel';
    process.env.FAKE_TS_SERVE_TARGET = `http://127.0.0.1:${await deadPort()}`;
    expect((await check()).result).toBe('funnel');
    expect(changes()).toEqual([]);
  });

  it('says when this PC was renamed in Tailscale, and runs nothing', async () => {
    expect(await checkPhoneForward(4829, 'newname.tail1234.ts.net', () => PHONE)).toEqual({ result: 'renamed', name: 'newname.tail1234.ts.net' });
    expect(calls()).toEqual([]);
  });

  it('changes nothing while phone access is off, when told not to, or when Serve settings cannot be read', async () => {
    process.env.FAKE_TS_SERVE_TARGET = 'none';
    expect(await check(null)).toEqual({ result: 'unknown' });
    expect(calls()).toEqual([]);
    expect(await check(PHONE, { repair: false })).toMatchObject({ result: 'failed', was: null });
    process.env.FAKE_TS_MODE = 'status-broken';
    expect(await check()).toEqual({ result: 'unknown' });
    expect(changes()).toEqual([]);
  });

  it('reports what Tailscale said when putting the forward back fails', async () => {
    process.env.FAKE_TS_SERVE_TARGET = 'none';
    process.env.FAKE_TS_MODE = 'other-error';
    expect(await check()).toMatchObject({ result: 'failed', was: null, error: expect.stringMatching(/something else went wrong/) });
  });

  it('takes turns with turning phone access off, so a forward is never left behind', async () => {
    process.env.FAKE_TS_SERVE_TARGET = 'none';
    const config = { port: 4829 } as AppConfig;
    // A check already under way finishes before the forward is removed.
    await Promise.all([check(), disablePhoneAccess(config, 'https')]);
    expect(changes()).toEqual([
      ['serve', '--bg', '--https=443', 'http://127.0.0.1:4829'],
      ['serve', '--https=443', 'off'],
    ]);
    // A check whose turn comes after phone access was turned off reads that, and changes nothing.
    let phone: PhoneAccess | null = PHONE;
    const checked = checkPhoneForward(4829, NAME, () => phone);
    phone = null;
    expect(await checked).toEqual({ result: 'unknown' });
    expect(changes()).toHaveLength(2);
  });
});

describe("the tests never run this PC's own Tailscale", () => {
  it('counts Tailscale as not installed once a test has removed the fake', async () => {
    // Set for every test file in vitest.config.ts. A test that timed out keeps running after its
    // cleanup removed the fake's path; it must not reach the real Tailscale then.
    expect(process.env.ABM_NO_REAL_TAILSCALE).toBe('1');
    delete process.env.ABM_TAILSCALE_PATH;
    clearResolveCache();
    invalidateTailscaleStatus();
    expect((await tailscaleStatus(4829)).installed).toBe(false);
    expect(await checkPhoneForward(4829, NAME, () => PHONE)).toEqual({ result: 'unknown' });
    expect(await disablePhoneAccess({ port: 4829 } as AppConfig, 'https')).not.toBeNull();
    expect(calls()).toEqual([]);
  });
});

describe('what the owner is told', () => {
  const checkedAt = '2026-12-18T00:00:00Z';
  it("keeps this PC's Tailscale name and Tailscale's own words out of the alert, which other devices see", () => {
    const renamed = { state: 'renamed' as const, checkedAt, target: 'newname.tail1234.ts.net' };
    expect(phoneForwardProblem(renamed)!.body).toContain('newname.tail1234.ts.net');
    expect(phoneForwardProblem(renamed, { forAlert: true })!.body).not.toContain('newname');
    const failed = { state: 'failed' as const, checkedAt, target: null, error: 'error: laptop.tail1234.ts.net is not ready' };
    expect(phoneForwardProblem(failed)!.body).toContain('is not ready');
    expect(phoneForwardProblem(failed, { forAlert: true })!.body).not.toContain('laptop.tail1234');
    // Nothing to tell when it points at the dashboard or was just put back.
    expect(phoneForwardProblem({ state: 'ok', checkedAt })).toBeNull();
    expect(phoneForwardProblem({ state: 'repaired', checkedAt, target: 'http://127.0.0.1:56886' })).toBeNull();
    expect(phoneForwardProblem(null)).toBeNull();
  });
});
