import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { getAccess, invalidateTailscaleStatus, NO_PHONE, setAccess, tailscaleStatus, unansweredStatus, type TailscaleStatus } from '../../server/access.ts';
import { listAlerts } from '../../server/alerts.ts';
import { openDb } from '../../server/db.ts';
import { clearResolveCache } from '../../server/lib/exec.ts';
import { log } from '../../server/lib/log.ts';
import { MAX_REPAIRS_PER_HOUR, NO_ANSWER_GRACE_MS, PHONE_GRACE_MS, PhoneWatch } from '../../server/phoneWatch.ts';
import { getSettings, updateSettings } from '../../server/settings.ts';
import { FIXTURES_DIR, tempDir } from '../helpers.ts';

const status = (phonesOnline: number, running = true): TailscaleStatus => ({
  installed: true,
  running,
  dnsName: 'laptop.tail1234.ts.net',
  peerOses: ['android', 'windows'],
  phonesOnline,
  funnel: false,
  funnelUnknown: false,
  account: null,
  httpsEnabled: true,
  detail: '',
});

/** A check `tailscale status` gave no answer to in time (the PC very busy). */
const noAnswer = (): TailscaleStatus => unansweredStatus({ code: null, stdout: '', stderr: '', timedOut: true });

/** Checks every 2 minutes, from `fromMs` to `toMs` after `t0`, that all get no answer. */
const silence = (watch: PhoneWatch, t0: number, fromMs: number, toMs: number) => {
  for (let ms = fromMs; ms <= toMs; ms += 2 * 60_000) watch.observe(noAnswer(), at(t0, ms));
};

function setup({ phoneAccess = true, desktop = false } = {}) {
  const db = openDb(':memory:');
  if (phoneAccess) {
    setAccess(db, { ...getAccess(db), phone: { ...NO_PHONE, enabled: true, host: 'laptop.tail1234.ts.net', scheme: 'https', url: 'https://laptop.tail1234.ts.net/', enabledAt: new Date().toISOString() } });
  }
  if (desktop) updateSettings(db, { alerts: { ...getSettings(db).alerts, desktop: true } });
  const notices: { title: string; body: string }[] = [];
  const watch = new PhoneWatch(db, { port: 4829, simulated: () => null, notify: (n) => notices.push(n) });
  const alerts = () => listAlerts(db).alerts.filter((a) => a.kind === 'phone');
  return { db, watch, notices, alerts };
}

const at = (t0: number, ms: number) => new Date(t0 + ms);

describe('phone access watch', () => {
  it('raises one alert once a connected phone has been off Tailscale for the grace period', () => {
    const { watch, alerts } = setup();
    const t0 = Date.parse('2026-10-24T20:00:00Z');
    expect(watch.observe(status(1), at(t0, 0))).toMatchObject({ phonesOnline: 1, phoneJoined: true, offlineSince: null });
    // The phone switches Tailscale off. Nothing yet: it may only be blinking off.
    expect(watch.observe(status(0), at(t0, 60_000))?.offlineSince).toBe(at(t0, 60_000).toISOString());
    watch.observe(status(0), at(t0, 60_000 + PHONE_GRACE_MS - 1000));
    expect(alerts()).toHaveLength(0);
    watch.observe(status(0), at(t0, 60_000 + PHONE_GRACE_MS));
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ kind: 'phone', provider: null, label: 'Phone access', title: 'Your phone is not connected to Tailscale' });
    expect(alerts()[0]!.body).toMatch(/switch it on/);
    // Still off later: no second alert for the same disconnection.
    watch.observe(status(0), at(t0, 60 * 60_000));
    expect(alerts()).toHaveLength(1);
    // Back on, then off again for long enough: a new disconnection, a new alert.
    expect(watch.observe(status(1), at(t0, 61 * 60_000))?.offlineSince).toBeNull();
    watch.observe(status(0), at(t0, 62 * 60_000));
    watch.observe(status(0), at(t0, 62 * 60_000 + PHONE_GRACE_MS));
    expect(alerts()).toHaveLength(2);
  });

  it('says when Tailscale stopped on this PC instead', () => {
    const { watch, alerts } = setup();
    const t0 = Date.now();
    watch.observe(status(1), at(t0, 0));
    watch.observe(status(0, false), at(t0, 1000));
    watch.observe(status(0, false), at(t0, 1000 + PHONE_GRACE_MS));
    expect(alerts()[0]?.title).toMatch(/Tailscale isn't running on this PC/);
  });

  it('stays quiet until a phone has been connected, and while phone access is off', () => {
    const fresh = setup();
    const t0 = Date.now();
    fresh.watch.observe(status(0), at(t0, 0));
    fresh.watch.observe(status(0), at(t0, 2 * PHONE_GRACE_MS));
    silence(fresh.watch, t0, 3 * PHONE_GRACE_MS, 3 * PHONE_GRACE_MS + 2 * NO_ANSWER_GRACE_MS);
    expect(fresh.alerts()).toHaveLength(0);

    const off = setup({ phoneAccess: false });
    expect(off.watch.observe(status(1), at(t0, 0))).toBeNull();
    off.watch.observe(status(0), at(t0, 2 * PHONE_GRACE_MS));
    expect(off.alerts()).toHaveLength(0);
    expect(off.watch.summary()).toBeNull();
  });

  it('forgets a connected phone when phone access is turned off', () => {
    const { db, watch, alerts } = setup();
    const t0 = Date.now();
    watch.observe(status(1), at(t0, 0));
    setAccess(db, { ...getAccess(db), phone: NO_PHONE });
    expect(watch.observe(status(0), at(t0, 1000))).toBeNull();
    setAccess(db, { ...getAccess(db), phone: { ...NO_PHONE, enabled: true } });
    // Turned on again with the phone still off: nothing to report until it has been connected.
    watch.observe(status(0), at(t0, 2000));
    watch.observe(status(0), at(t0, 2000 + 2 * PHONE_GRACE_MS));
    expect(alerts()).toHaveLength(0);
  });

  // Each check starts the fake Tailscale, a Node.js script, up to four times: slow on a busy PC.
  it('counts a phone only when it answers on a check, and pings before believing the device list again', { timeout: 90_000 }, async () => {
    process.env.ABM_TAILSCALE_PATH = path.join(FIXTURES_DIR, 'fake-tailscale.mjs');
    clearResolveCache();
    invalidateTailscaleStatus();
    try {
      const { watch } = setup();
      expect(await watch.check(true)).toMatchObject({ phonesOnline: 1, verified: true });
      // Switched off just now: the device list still calls the phone online, but it doesn't answer.
      process.env.FAKE_TS_MODE = 'phone-stale';
      expect(await watch.check(true)).toMatchObject({ phonesOnline: 0, verified: true, offlineSince: expect.any(String) });
      invalidateTailscaleStatus();
      // The timed check believes "not connected" until the phone answers again.
      expect(await watch.check(false)).toMatchObject({ phonesOnline: 0, verified: true });
      delete process.env.FAKE_TS_MODE;
      invalidateTailscaleStatus();
      expect(await watch.check(false)).toMatchObject({ phonesOnline: 1, verified: true, offlineSince: null });
      // While connected, the timed check takes the device list's word (no ping every 2 minutes).
      invalidateTailscaleStatus();
      expect(await watch.check(false)).toMatchObject({ phonesOnline: 1, verified: false });
    } finally {
      delete process.env.ABM_TAILSCALE_PATH;
      delete process.env.FAKE_TS_MODE;
      clearResolveCache();
      invalidateTailscaleStatus();
    }
  });

  // 18 December 2026: during hours when this PC was very busy, `tailscale status` gave no answer in
  // time for minutes on end, and the app twice said "Tailscale isn't running on this PC" although
  // Tailscale ran throughout and the phone could reach it.
  it("doesn't take a check Tailscale gave no answer to as Tailscale stopping", () => {
    const { watch, alerts } = setup();
    const t0 = Date.parse('2026-12-18T07:30:00Z');
    const good = watch.observe(status(1), at(t0, 0));
    // The dashboard keeps the last check that could tell, with its time.
    for (let minute = 7; minute <= 20; minute += 2) expect(watch.observe(noAnswer(), at(t0, minute * 60_000))).toBe(good);
    expect(watch.summary()).toBe(good);
    expect(alerts()).toHaveLength(0);
    // Tailscale answers again, the phone still connected: nothing happened.
    expect(watch.observe(status(1), at(t0, 21 * 60_000))).toMatchObject({ tailscaleRunning: true, offlineSince: null });
    expect(alerts()).toHaveLength(0);
  });

  it('tells the owner once when Tailscale has given no answer for a long time, as just that', () => {
    const { watch, alerts, notices } = setup({ desktop: true });
    const t0 = Date.now();
    watch.observe(status(1), at(t0, 0));
    silence(watch, t0, 60_000, 60_000 + NO_ANSWER_GRACE_MS - 2 * 60_000);
    expect(alerts()).toHaveLength(0);
    silence(watch, t0, 60_000 + NO_ANSWER_GRACE_MS, 60_000 + 3 * NO_ANSWER_GRACE_MS);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ kind: 'phone', label: 'Phone access', title: "Tailscale on this PC isn't answering" });
    expect(alerts()[0]!.body).toMatch(/can't tell whether your phone can reach the dashboard/);
    expect(alerts()[0]!.body).not.toMatch(/isn't running/);
    expect(notices).toHaveLength(1);
    // An answer ends the silence; a new long one is news again.
    watch.observe(status(1), at(t0, 4 * NO_ANSWER_GRACE_MS));
    silence(watch, t0, 5 * NO_ANSWER_GRACE_MS, 5 * NO_ANSWER_GRACE_MS + 20 * 60_000);
    expect(alerts()).toHaveLength(2);
  });

  it('starts counting a silence afresh after a gap (the PC slept) and after a restart', () => {
    const { db, watch, alerts } = setup();
    const t0 = Date.now();
    watch.observe(status(1), at(t0, 0));
    // One check without an answer, then the PC sleeps for the night: the next one is no news yet.
    watch.observe(noAnswer(), at(t0, 60_000));
    watch.observe(noAnswer(), at(t0, 7 * 60 * 60_000));
    expect(alerts()).toHaveLength(0);
    silence(watch, t0, 7 * 60 * 60_000 + 2 * 60_000, 7 * 60 * 60_000 + NO_ANSWER_GRACE_MS - 2 * 60_000);
    expect(alerts()).toHaveLength(0);
    // The server restarts in the middle of a silence: the new one counts from its own first check.
    const restarted = new PhoneWatch(db, { port: 4829, simulated: () => null, notify: () => {} });
    silence(restarted, t0, 8 * 60 * 60_000, 8 * 60 * 60_000 + NO_ANSWER_GRACE_MS - 2 * 60_000);
    expect(alerts()).toHaveLength(0);
    restarted.observe(noAnswer(), at(t0, 8 * 60 * 60_000 + NO_ANSWER_GRACE_MS));
    expect(alerts()).toHaveLength(1);
  });

  it('keeps a disconnection it saw going while Tailscale gives no answer', () => {
    const { watch, alerts } = setup();
    const t0 = Date.now();
    watch.observe(status(1), at(t0, 0));
    const since = at(t0, 60_000).toISOString();
    expect(watch.observe(status(0), at(t0, 60_000))?.offlineSince).toBe(since);
    expect(watch.observe(noAnswer(), at(t0, 3 * 60_000))?.offlineSince).toBe(since);
    watch.observe(status(0), at(t0, 60_000 + PHONE_GRACE_MS));
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]!.title).toBe('Your phone is not connected to Tailscale');
  });

  // The fake Tailscale is a Node.js script: slow on a busy PC.
  it('reads no answer from the Tailscale command as unknown, and logs it once until it answers again', { timeout: 90_000 }, async () => {
    process.env.ABM_TAILSCALE_PATH = path.join(FIXTURES_DIR, 'fake-tailscale.mjs');
    clearResolveCache();
    invalidateTailscaleStatus();
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(log, 'info').mockImplementation(() => {});
    try {
      const { watch, alerts } = setup();
      const good = await watch.check();
      expect(good).toMatchObject({ tailscaleRunning: true, phonesOnline: 1 });
      process.env.FAKE_TS_MODE = 'no-answer';
      invalidateTailscaleStatus();
      expect(await tailscaleStatus(4829)).toMatchObject({ installed: true, running: false, unknown: true, detail: expect.stringMatching(/didn't report its status/) });
      expect(await watch.check(true)).toBe(good);
      expect(alerts()).toHaveLength(0);
      const noAnswerLines = warn.mock.calls.map(([line]) => line).filter((line) => line.startsWith('tailscale status'));
      expect(noAnswerLines).toEqual([expect.stringMatching(/^tailscale status gave no answer \(exit code 1: failed to connect to local tailscaled .*\); phone access is not judged until it answers$/)]);
      delete process.env.FAKE_TS_MODE;
      invalidateTailscaleStatus();
      expect(await watch.check()).toMatchObject({ tailscaleRunning: true, phonesOnline: 1 });
      expect(info.mock.calls.map(([line]) => line)).toContainEqual(expect.stringMatching(/^tailscale status answers again \(after \d+ min without\)$/));
    } finally {
      warn.mockRestore();
      info.mockRestore();
      delete process.env.ABM_TAILSCALE_PATH;
      delete process.env.FAKE_TS_MODE;
      clearResolveCache();
      invalidateTailscaleStatus();
    }
  });

  it('says how long Tailscale had to answer when it ran out of time', () => {
    expect(unansweredStatus({ code: null, stdout: '{"BackendSta', stderr: '', timedOut: true })).toMatchObject({
      installed: true,
      running: false,
      unknown: true,
      detail: "Tailscale didn't answer within 15 seconds. This PC may be very busy: check again in a minute.",
    });
  });

  it('shows a desktop notification only when those are on', () => {
    const t0 = Date.now();
    for (const desktop of [false, true]) {
      const { watch, notices, alerts } = setup({ desktop });
      watch.observe(status(1), at(t0, 0));
      watch.observe(status(0), at(t0, 1000));
      watch.observe(status(0), at(t0, 1000 + PHONE_GRACE_MS));
      expect(alerts()).toHaveLength(1);
      expect(notices).toHaveLength(desktop ? 1 : 0);
    }
  });
});

// Each check starts the fake Tailscale, a Node.js script, two or three times: slow on a busy PC.
describe("the phone link's forward, at each check", { timeout: 90_000 }, () => {
  let tsLog = '';
  const useFakeTailscale = () => {
    tsLog = path.join(tempDir(), 'ts.log');
    process.env.ABM_TAILSCALE_PATH = path.join(FIXTURES_DIR, 'fake-tailscale.mjs');
    process.env.FAKE_TS_LOG = tsLog;
    clearResolveCache();
    invalidateTailscaleStatus();
  };
  afterEach(() => {
    for (const k of ['ABM_TAILSCALE_PATH', 'FAKE_TS_LOG', 'FAKE_TS_MODE', 'FAKE_TS_SERVE_TARGET']) delete process.env[k];
    clearResolveCache();
    invalidateTailscaleStatus();
  });
  const repairs = () =>
    (existsSync(tsLog) ? readFileSync(tsLog, 'utf8').split('\n').filter(Boolean) : [])
      .map((line) => JSON.parse(line) as string[])
      .filter((args) => args[0] === 'serve' && args[1] === '--bg');
  const listen = async () => {
    const srv = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    return { port: (srv.address() as net.AddressInfo).port, close: () => new Promise<void>((resolve) => srv.close(() => resolve())) };
  };

  it('puts back a forward left pointing at nothing, quietly, and the dashboard shows it was put back', async () => {
    useFakeTailscale();
    const gone = await listen();
    await gone.close();
    process.env.FAKE_TS_SERVE_TARGET = `http://127.0.0.1:${gone.port}`;
    const { watch, alerts } = setup();
    expect((await watch.check())?.forward).toMatchObject({ state: 'repaired', target: `http://127.0.0.1:${gone.port}` });
    expect(repairs()).toEqual([['serve', '--bg', '--https=443', 'http://127.0.0.1:4829']]);
    expect(alerts()).toHaveLength(0);
    // Fine at the next check.
    delete process.env.FAKE_TS_SERVE_TARGET;
    expect((await watch.check())?.forward?.state).toBe('ok');
    expect(watch.summary()?.forward?.state).toBe('ok');
  });

  it('tells the owner once when a running program holds the phone link, and again for a new problem', async () => {
    useFakeTailscale();
    const other = await listen();
    try {
      process.env.FAKE_TS_SERVE_TARGET = `http://127.0.0.1:${other.port}`;
      const { watch, alerts, notices } = setup({ desktop: true });
      expect((await watch.check())?.forward).toMatchObject({ state: 'other', target: `http://127.0.0.1:${other.port}` });
      await watch.check();
      expect(repairs()).toEqual([]);
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]).toMatchObject({ kind: 'phone', label: 'Phone access', title: 'Your phone link opens another program' });
      expect(alerts()[0]!.body).toContain(`http://127.0.0.1:${other.port}`);
      expect(alerts()[0]!.body).toMatch(/turn phone access off and on in Settings → Access/);
      expect(notices).toHaveLength(1);
      // Taken back by the owner: fine again, and the same problem later is news again.
      delete process.env.FAKE_TS_SERVE_TARGET;
      expect((await watch.check())?.forward?.state).toBe('ok');
      process.env.FAKE_TS_SERVE_TARGET = `http://127.0.0.1:${other.port}`;
      await watch.check();
      expect(alerts()).toHaveLength(2);
    } finally {
      await other.close();
    }
  });

  it('stops putting the forward back when something keeps changing it, and says so', async () => {
    useFakeTailscale();
    // The fake never keeps a change, so every check finds the forward gone again.
    process.env.FAKE_TS_SERVE_TARGET = 'none';
    const { watch, alerts } = setup();
    for (let i = 0; i < MAX_REPAIRS_PER_HOUR; i++) expect((await watch.check())?.forward?.state).toBe('repaired');
    expect((await watch.check())?.forward).toMatchObject({ state: 'failed', error: expect.stringMatching(/keeps changing it/) });
    expect(repairs()).toHaveLength(MAX_REPAIRS_PER_HOUR);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]!.title).toBe("Phone access is down: Tailscale's forward couldn't be put back");
  });

  it('forgets the forward when phone access is turned off', async () => {
    useFakeTailscale();
    process.env.FAKE_TS_SERVE_TARGET = 'none';
    const { db, watch } = setup();
    expect((await watch.check())?.forward?.state).toBe('repaired');
    setAccess(db, { ...getAccess(db), phone: NO_PHONE });
    expect(await watch.check()).toBeNull();
    setAccess(db, { ...getAccess(db), phone: { ...NO_PHONE, enabled: true, host: 'laptop.tail1234.ts.net', scheme: 'https', url: 'https://laptop.tail1234.ts.net/', enabledAt: new Date().toISOString() } });
    expect(watch.observe(status(1))?.forward).toBeNull();
  });
});
