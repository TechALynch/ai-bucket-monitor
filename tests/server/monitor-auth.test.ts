import { monitorEventLoopDelay } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { hashPassword, validateNewPassword, verifyPassword } from '../../server/auth/password.ts';
import {
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  createSession,
  getSession,
  recordAuthFailure,
  setAdminPassword,
  throttleRemainingMs,
} from '../../server/auth/store.ts';
import { loadConfig } from '../../server/config.ts';
import { openDb } from '../../server/db.ts';
import { Monitor } from '../../server/monitor.ts';
import type { AdapterResult, ProviderAdapter } from '../../server/providers/types.ts';
import { updateSettings } from '../../server/settings.ts';
import type { Allowance, ProviderId } from '../../shared/types.ts';
import { tempDir } from '../helpers.ts';

describe('password hashing', () => {
  it('hashes with Argon2id and verifies', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('correct horse batterz', h)).toBe(false);
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
    expect(await hashPassword('same input')).not.toBe(await hashPassword('same input'));
  });
  it('keeps the event loop free while it hashes and verifies', async () => {
    // Node before 24.16 runs a whole Argon2 derivation on the calling thread inside the async
    // crypto.argon2() (nodejs/node#62863), which held up every request for a few hundred ms.
    const lag = monitorEventLoopDelay({ resolution: 5 });
    lag.enable();
    const started = performance.now();
    const h = await hashPassword('correct horse battery');
    const hashMs = performance.now() - started;
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    lag.disable();
    // Windows timers tick every ~16 ms, so an idle loop already shows that much; the floor keeps a
    // fast machine's short hash from making that tick look like a stall.
    expect(lag.max / 1e6).toBeLessThan(Math.max(hashMs / 4, 50));
  });
  it('validates new passwords', () => {
    expect(validateNewPassword('short')).toMatch(/at least/);
    expect(validateNewPassword('admin')).toMatch(/at least/);
    expect(validateNewPassword('aaaaaaaaaaaa')).toMatch(/repeated/);
    expect(validateNewPassword('x'.repeat(300))).toMatch(/at most/);
    expect(validateNewPassword('a sensible passphrase')).toBeNull();
    expect(validateNewPassword(undefined)).toMatch(/Enter/);
  });
});

describe('sessions and throttle', () => {
  it('expires sessions on idle and absolute limits', () => {
    const db = openDb(':memory:');
    const t0 = 1_000_000_000_000;
    const { token } = createSession(db, t0);
    expect(getSession(db, token, t0 + 1000)).not.toBeNull();
    expect(getSession(db, token, t0 + SESSION_IDLE_MS + 5000)).toBeNull();
    const second = createSession(db, t0);
    // Keep it active, then cross the absolute limit.
    let t = t0;
    while (t < t0 + SESSION_ABSOLUTE_MS - SESSION_IDLE_MS) {
      t += SESSION_IDLE_MS - 60_000;
      expect(getSession(db, second.token, t)).not.toBeNull();
    }
    expect(getSession(db, second.token, t0 + SESSION_ABSOLUTE_MS + 1)).toBeNull();
    expect(getSession(db, 'unknown-token', t0)).toBeNull();
  });

  it('password reset signs out every session', () => {
    const db = openDb(':memory:');
    const a = createSession(db);
    setAdminPassword(db, '$argon2id$v=19$m=65536,t=3,p=1$AAAA$BBBB');
    expect(getSession(db, a.token)).toBeNull();
  });

  it('escalates lockouts: 1 min, then 2 min', () => {
    const db = openDb(':memory:');
    const t0 = 2_000_000_000_000;
    for (let i = 0; i < 4; i++) expect(recordAuthFailure(db, t0).lockedForMs).toBe(0);
    expect(recordAuthFailure(db, t0).lockedForMs).toBe(60_000);
    expect(throttleRemainingMs(db, t0 + 30_000)).toBe(30_000);
    const t1 = t0 + 61_000;
    for (let i = 0; i < 4; i++) recordAuthFailure(db, t1);
    expect(recordAuthFailure(db, t1).lockedForMs).toBe(120_000);
  });
});

function allowance(provider: ProviderId, used: number, observedAt: string): Allowance {
  return {
    id: `${provider}.w`,
    provider,
    label: 'Weekly',
    product: '',
    model: null,
    unit: 'percent',
    usedPercent: used,
    remainingPercent: 100 - used,
    used: null,
    remaining: null,
    total: null,
    windowType: 'weekly',
    windowMinutes: 10080,
    resetsAt: new Date(Date.now() + 86400000).toISOString(),
    observedAt,
    source: { name: 'test', kind: 'official-cli', detail: '' },
    verification: 'verified',
    status: 'ok',
    reason: null,
  };
}

function scripted(id: ProviderId, steps: (() => Promise<AdapterResult>)[]) {
  let calls = 0;
  const adapter: ProviderAdapter = {
    id,
    displayName: id,
    minIntervalMinutes: 1,
    staticLinks: [{ label: 'Usage page', url: 'https://example.com' }],
    refresh: async () => {
      const step = steps[Math.min(calls, steps.length - 1)]!;
      calls += 1;
      return step();
    },
  };
  return { adapter, calls: () => calls };
}

const ok = (used: number, observedAt = new Date().toISOString()): AdapterResult => ({
  connection: 'connected',
  connectionDetail: 'ok',
  plan: 'Plus',
  accountLabel: null,
  liveCapable: true,
  allowances: [allowance('openai', used, observedAt)],
  info: [],
  unsupported: [],
  links: [],
  error: null,
  sourceDetails: [],
});

describe('monitor', () => {
  const config = loadConfig({ dataDir: tempDir(), fixtureScenario: null });

  it('shares one in-flight refresh between concurrent callers', async () => {
    const db = openDb(':memory:');
    const s = scripted('openai', [() => new Promise((r) => setTimeout(() => r(ok(10)), 100))]);
    const m = new Monitor(db, config, [s.adapter]);
    await Promise.all([m.refresh('openai', false), m.refresh('openai', true), m.refresh('openai', true)]);
    expect(s.calls()).toBe(1);
  });

  it('keeps the last known reading as stale when a refresh fails, and never zeroes it', async () => {
    const db = openDb(':memory:');
    const s = scripted('openai', [async () => ok(73), async () => { throw new Error('network down'); }]);
    const m = new Monitor(db, config, [s.adapter]);
    await m.refresh('openai', false);
    expect(m.snapshot('openai').allowances[0]!.status).toBe('ok');
    // bypass the manual cooldown
    await m.refresh('openai', false);
    const snap = m.snapshot('openai');
    expect(snap.connection).toBe('error');
    expect(snap.error).toBe('network down');
    expect(snap.allowances[0]).toMatchObject({ status: 'stale', usedPercent: 73 });
    expect(snap.lastSuccessAt).not.toBeNull();
  });

  it('shows provider links even when the first refresh throws', async () => {
    const db = openDb(':memory:');
    const s = scripted('openai', [async () => { throw new Error('boom'); }]);
    const m = new Monitor(db, config, [s.adapter]);
    await m.refresh('openai', false);
    const snap = m.snapshot('openai');
    expect(snap.connection).toBe('error');
    expect(snap.allowances).toEqual([]);
    expect(snap.links).toEqual([{ label: 'Usage page', url: 'https://example.com' }]);
  });

  it('does not refresh disabled providers and survives restarts with persisted data', async () => {
    const db = openDb(':memory:');
    const s = scripted('openai', [async () => ok(40)]);
    const m = new Monitor(db, config, [s.adapter]);
    await m.refresh('openai', false);
    updateSettings(db, { providers: { openai: { enabled: false } } });
    await m.refresh('openai', false);
    expect(s.calls()).toBe(1);
    expect(m.snapshot('openai').connection).toBe('disabled');
    updateSettings(db, { providers: { openai: { enabled: true } } });
    const restarted = new Monitor(db, config, [scripted('openai', [async () => ok(1)]).adapter]);
    expect(restarted.snapshot('openai').allowances[0]!.usedPercent).toBe(40);
  });

  it('records history only for new provider readings', async () => {
    const db = openDb(':memory:');
    const t1 = new Date(Date.now() - 60_000).toISOString();
    const t2 = new Date().toISOString();
    const s = scripted('openai', [async () => ok(10, t1), async () => ok(10, t1), async () => ok(25, t2)]);
    const m = new Monitor(db, config, [s.adapter]);
    await m.refresh('openai', false);
    await m.refresh('openai', false);
    await m.refresh('openai', false);
    const series = m.history(7);
    expect(series).toHaveLength(1);
    expect(series[0]!.points.map((p) => p.usedPercent)).toEqual([10, 25]);
    expect(m.clearHistory()).toBe(2);
    expect(m.history(7)).toEqual([]);
  });
});
