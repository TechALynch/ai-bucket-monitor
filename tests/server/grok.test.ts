import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { loadConfig } from '../../server/config.ts';
import { openDb } from '../../server/db.ts';
import { clearResolveCache } from '../../server/lib/exec.ts';
import { Monitor } from '../../server/monitor.ts';
import { clearGrokCache, grokAdapter, mapGrokBilling } from '../../server/providers/grok.ts';
import { classifyGrokError, grokChildEnv, scrubSecrets, type GrokBillingResponse } from '../../server/providers/grokClient.ts';
import { applyTimeStatus } from '../../server/providers/types.ts';
import { FIXTURES_DIR, tempDir } from '../helpers.ts';

const NOW = new Date('2026-10-20T18:00:00Z');
const OBSERVED = NOW.toISOString();

describe('Grok billing mapping', () => {
  // Shape from xai-org/grok-build extensions/billing.rs (GetGrokCreditsConfig through the CLI).
  const credits: GrokBillingResponse = {
    config: {
      creditUsagePercent: 42.5,
      currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: '2026-10-18T00:00:00Z', end: '2026-10-25T00:00:00Z' },
      onDemandCap: { val: 5000 },
      onDemandUsed: { val: 300 },
      prepaidBalance: { val: 1250 },
      isUnifiedBillingUser: true,
    },
    onDemandEnabled: true,
    subscriptionTier: 'SuperGrok Heavy',
  };

  it('maps the shared weekly pool, its reset, credits, on-demand spend and plan', () => {
    const m = mapGrokBilling(credits, OBSERVED)!;
    expect(m.plan).toBe('SuperGrok Heavy');
    expect(m.noAllowance).toBe(false);
    expect(m.allowances.map((a) => a.id)).toEqual(['grok.pool', 'grok.credits', 'grok.on_demand']);
    const pool = m.allowances[0]!;
    expect(pool).toMatchObject({
      label: 'Weekly usage',
      unit: 'percent',
      usedPercent: 42.5,
      remainingPercent: 57.5,
      windowType: 'weekly',
      windowMinutes: 10080,
      resetsAt: '2026-10-25T00:00:00.000Z',
      verification: 'verified',
      provider: 'grok',
    });
    expect(pool.source.kind).toBe('official-cli-protocol');
    // One pool, never split by product.
    expect(m.allowances.filter((a) => a.unit === 'percent' && a.id !== 'grok.on_demand')).toHaveLength(1);
    expect(m.allowances[1]).toMatchObject({ unit: 'usd', windowType: 'balance', remaining: 12.5, usedPercent: null });
    expect(m.allowances[2]).toMatchObject({ unit: 'usd', used: 3, total: 50, remaining: 47, usedPercent: 6 });
    expect(m.info.find((i) => i.label === 'Allowance')?.value).toBe('One shared pool');
  });

  it('leaves missing values unknown instead of zero', () => {
    const m = mapGrokBilling({ config: { creditUsagePercent: 12 } }, OBSERVED)!;
    expect(m.plan).toBeNull();
    expect(m.allowances).toHaveLength(1);
    expect(m.allowances[0]).toMatchObject({ usedPercent: 12, resetsAt: null, windowType: 'none', used: null, remaining: null, total: null });
    // Whether the pool is shared or Grok Build's own is unknown, so the label claims neither.
    expect(m.allowances[0]).toMatchObject({ label: 'Current period usage', note: null, product: 'Your Grok plan, as the Grok CLI reports it' });
    expect(m.shared).toBe(false);
    expect(m.info.some((i) => i.label === 'Allowance')).toBe(false);
    // No credits row is invented when the balance is absent, and no on-demand row without a cap.
    expect(m.allowances.some((a) => a.id === 'grok.credits' || a.id === 'grok.on_demand')).toBe(false);
  });

  it('reads proto3-omitted zeros only where the reply has the current shape', () => {
    const zero = mapGrokBilling({ config: { currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: '2026-10-26T00:00:00Z' }, prepaidBalance: {} } }, OBSERVED)!;
    expect(zero.allowances.find((a) => a.id === 'grok.pool')).toMatchObject({ usedPercent: 0, resetsAt: '2026-10-26T00:00:00.000Z' });
    expect(zero.allowances.find((a) => a.id === 'grok.credits')).toMatchObject({ remaining: 0, note: 'No purchased credits' });
  });

  it('reads an unset period end (proto3 writes the Unix epoch) as not reported and uses the billing period end', () => {
    const m = mapGrokBilling(
      { config: { creditUsagePercent: 10, currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY', end: '1970-01-01T00:00:00Z' }, billingPeriodEnd: '2026-11-01T00:00:00Z' } },
      OBSERVED,
    )!;
    expect(m.allowances[0]).toMatchObject({ id: 'grok.pool', usedPercent: 10, resetsAt: '2026-11-01T00:00:00.000Z' });
    expect(applyTimeStatus(m.allowances[0]!, NOW, false).status).toBe('ok');
  });

  it('falls back to the legacy used/limit pair with its monthly period end', () => {
    const m = mapGrokBilling({ config: { monthlyLimit: { val: 2000 }, used: { val: 1234 }, billingPeriodEnd: '2026-11-01T00:00:00Z' } }, OBSERVED)!;
    expect(m.allowances[0]).toMatchObject({ id: 'grok.pool', usedPercent: 61.7, windowType: 'monthly', resetsAt: '2026-11-01T00:00:00.000Z' });
    // That older shape is Grok Build's own billing configuration.
    expect(m.allowances[0]!.label).toBe('Monthly Grok Build credits');
  });

  it('labels a Grok Build-only allowance as such, and monthly periods as monthly', () => {
    const m = mapGrokBilling({ config: { creditUsagePercent: 80, currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY', end: '2026-11-01T00:00:00Z' }, isUnifiedBillingUser: false } }, OBSERVED)!;
    expect(m.allowances[0]).toMatchObject({ label: 'Monthly Grok Build credits', windowType: 'monthly', product: 'Grok Build (coding CLI)' });
    expect(m.allowances[0]!.note).toMatch(/Grok Build allowance only/);
  });

  it('treats a passed reset as expired, never as a current reading', () => {
    const pool = mapGrokBilling(credits, OBSERVED)!.allowances[0]!;
    const later = applyTimeStatus(pool, new Date('2026-10-25T00:05:00Z'), false);
    expect(later.status).toBe('expired');
    expect(later.usedPercent).toBeNull();
    // Credits have no window to expire.
    const balance = mapGrokBilling(credits, OBSERVED)!.allowances[1]!;
    expect(applyTimeStatus(balance, new Date('2026-10-20T19:00:00Z'), false).status).toBe('ok');
  });

  it('refuses unknown shapes and reports accounts without an allowance', () => {
    expect(mapGrokBilling({ config: { usageV2: { pct: 50 } } } as unknown as GrokBillingResponse, OBSERVED)).toBeNull();
    expect(mapGrokBilling({} as GrokBillingResponse, OBSERVED)).toBeNull();
    expect(mapGrokBilling({ config: { creditUsagePercent: '50' } } as unknown as GrokBillingResponse, OBSERVED)).toBeNull();
    const none = mapGrokBilling({ config: null, subscriptionTier: 'Free' }, OBSERVED)!;
    expect(none).toMatchObject({ noAllowance: true, plan: 'Free', allowances: [] });
  });
});

describe('Grok error handling helpers', () => {
  it('classifies the CLI billing errors', () => {
    expect(classifyGrokError(-32000, 'Authentication required to fetch billing data').kind).toBe('signed_out');
    expect(classifyGrokError(-32000, 'Billing data requires auth with grok.com. Run `grok login` to authenticate.').kind).toBe('api_key');
    expect(classifyGrokError(-32603, 'Billing service error: HTTP 401').kind).toBe('expired');
    expect(classifyGrokError(-32603, 'Billing service error: token expired').kind).toBe('expired');
    expect(classifyGrokError(-32603, 'Billing service error: HTTP 429').kind).toBe('rate_limited');
    expect(classifyGrokError(-32603, 'Billing service error: Too Many Requests').kind).toBe('rate_limited');
    expect(classifyGrokError(-32601, '').kind).toBe('unsupported_version');
    expect(classifyGrokError(-32603, 'Failed to parse billing data: missing field').kind).toBe('format');
    expect(classifyGrokError(-32603, 'Failed to fetch billing data: dns error').kind).toBe('unreachable');
  });

  it('removes credentials and emails from CLI text', () => {
    const out = scrubSecrets('HTTP 401 Bearer abc.def-123 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2ln key xai-AbCdEfGh12345678 for me@example.com');
    expect(out).not.toMatch(/abc\.def|eyJ|xai-AbC|me@example/);
    expect(out).toContain('HTTP 401');
  });

  it('keeps API keys out of the CLI environment, so only the grok.com sign-in is used', () => {
    process.env.XAI_API_KEY = 'xai-test-key';
    try {
      const env = grokChildEnv();
      expect(env.XAI_API_KEY).toBeUndefined();
      expect(env.GROK_TELEMETRY_ENABLED).toBe('0');
    } finally {
      delete process.env.XAI_API_KEY;
    }
  });
});

describe('Grok adapter against a fake CLI', () => {
  const config = loadConfig({ dataDir: tempDir(), fixtureScenario: null, disableProviderProcesses: false });
  const db = openDb(':memory:');
  let logFile = '';
  const run = (manual = true) => grokAdapter.refresh({ config, db, manual, now: new Date() });
  const sent = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean) : []);

  beforeEach(() => {
    process.env.ABM_GROK_PATH = path.join(FIXTURES_DIR, 'fake-grok.mjs');
    logFile = path.join(tempDir('abm-grok-log-'), 'methods.log');
    process.env.FAKE_GROK_LOG = logFile;
    clearResolveCache();
    clearGrokCache();
  });
  afterEach(() => {
    delete process.env.ABM_GROK_PATH;
    delete process.env.FAKE_GROK_MODE;
    delete process.env.FAKE_GROK_LOG;
    clearResolveCache();
    clearGrokCache();
  });

  it('reads valid usage with only initialize and the billing request', async () => {
    const r = await run();
    expect(r.error).toBeNull();
    expect(r.connection).toBe('connected');
    expect(r.plan).toBe('SuperGrok Heavy');
    expect(r.allowances.map((a) => a.id)).toEqual(['grok.pool', 'grok.credits', 'grok.on_demand']);
    expect(r.allowances[0]!.usedPercent).toBe(42.5);
    expect(r.allowances[0]!.resetsAt).not.toBeNull();
    expect(sent()).toEqual(['initialize', '_x.ai/billing']);
    // The per-product figure the backend may send is not passed on by the CLI's own parser either; it is never shown.
    expect(r.allowances.some((a) => /build/i.test(a.id))).toBe(false);
  });

  it('never sends anything that could start a model turn', async () => {
    for (const mode of ['ok', 'plain-only', 'signed-out', 'rate-limited']) {
      process.env.FAKE_GROK_MODE = mode;
      clearGrokCache();
      await run();
    }
    for (const m of sent()) expect(m).toMatch(/^(initialize|_?x\.ai\/billing|reply:.*)$/);
    expect(sent().some((m) => /session|prompt|authenticate/.test(m))).toBe(false);
  });

  it('falls back to the unprefixed method name for CLI builds that expect it', async () => {
    process.env.FAKE_GROK_MODE = 'plain-only';
    const r = await run();
    expect(r.connection).toBe('connected');
    expect(sent()).toEqual(['initialize', '_x.ai/billing', 'x.ai/billing']);
  });

  it('reads legacy and zero-valued replies', async () => {
    process.env.FAKE_GROK_MODE = 'legacy';
    const legacy = await run();
    expect(legacy.allowances[0]).toMatchObject({ id: 'grok.pool', usedPercent: 61.7, windowType: 'monthly' });
    clearGrokCache();
    process.env.FAKE_GROK_MODE = 'zero';
    const zero = await run();
    expect(zero.allowances[0]).toMatchObject({ usedPercent: 0 });
  });

  it('reports a signed-out or expired sign-in as signed out, without data', async () => {
    process.env.FAKE_GROK_MODE = 'signed-out';
    const out = await run();
    expect(out.connection).toBe('signed_out');
    expect(out.allowances).toEqual([]);
    clearGrokCache();
    process.env.FAKE_GROK_MODE = 'expired';
    const expired = await run();
    expect(expired.connection).toBe('signed_out');
    expect(expired.connectionDetail).toMatch(/expired/);
    expect(JSON.stringify(expired)).not.toMatch(/eyJ/);
  });

  it('never presents API-key billing as subscription usage', async () => {
    process.env.FAKE_GROK_MODE = 'api-key';
    const r = await run();
    expect(r.connection).toBe('manual_only');
    expect(r.liveCapable).toBe(false);
    expect(r.allowances).toEqual([]);
    expect(r.connectionDetail).toMatch(/API key/);
  });

  it('backs off after a rate limit and does not ask again until the cooldown ends', async () => {
    process.env.FAKE_GROK_MODE = 'rate-limited';
    const first = await run();
    expect(first.connection).toBe('error');
    expect(first.error).toMatch(/rate-limiting/);
    expect(sent().filter((m) => /billing/.test(m))).toHaveLength(1);
    process.env.FAKE_GROK_MODE = 'ok';
    const second = await run(true);
    expect(second.error).toMatch(/rate-limiting/);
    // Still one billing request: the cooldown kept the CLI from being asked.
    expect(sent().filter((m) => /billing/.test(m))).toHaveLength(1);
  });

  it('reports network failures, old CLIs, changed formats, hangs and crashes as errors', async () => {
    const cases: [string, RegExp][] = [
      ['network', /Couldn't reach Grok/],
      ['old-version', /does not report usage/],
      ['unknown-shape', /changed format/],
      ['bad-reply', /Couldn't reach Grok|changed format/],
      ['crash', /exited early/],
    ];
    for (const [mode, expected] of cases) {
      clearGrokCache();
      process.env.FAKE_GROK_MODE = mode;
      const r = await run();
      expect(r.connection, mode).toBe('error');
      expect(r.connectionDetail, mode).toMatch(expected);
      expect(r.allowances, mode).toEqual([]);
    }
  });

  it('reports an account without an allowance honestly', async () => {
    process.env.FAKE_GROK_MODE = 'no-config';
    const r = await run();
    expect(r.connection).toBe('manual_only');
    expect(r.plan).toBe('Free');
    expect(r.allowances).toEqual([]);
  });

  it('reports not installed when the CLI is missing', async () => {
    process.env.ABM_GROK_PATH = path.join(tempDir(), 'missing-grok.exe');
    clearResolveCache();
    const r = await run();
    expect(r.connection).toBe('not_installed');
    expect(r.links[0]?.label).toBe('Install the Grok CLI');
  });

  it('links to xAI API usage for whoever is signed in, kept apart from the subscription', async () => {
    const r = await run();
    const api = 'https://console.x.ai/team/default/usage';
    expect(r.links).toContainEqual({ label: 'xAI API usage', url: api });
    // The Credits tab shows this item (it is about billing), with the same link.
    expect(r.unsupported.find((u) => /xAI API/.test(u.label))?.link).toEqual({ label: 'xAI API usage', url: api });
    // No team id is built in: "default" opens the signed-in person's own team.
    expect(JSON.stringify([r.links, r.unsupported])).not.toMatch(/team\/[0-9a-f]{8}-/);
  });

  it('keeps the last successful reading, marked stale, when a refresh fails', async () => {
    const monitorDb = openDb(':memory:');
    const monitorConfig = loadConfig({ dataDir: tempDir(), fixtureScenario: null, disableProviderProcesses: false });
    const monitor = new Monitor(monitorDb, monitorConfig, [grokAdapter]);
    // Grok is off until the person connects it.
    expect(monitor.snapshot('grok').connection).toBe('disabled');
    const { updateSettings, getSettings } = await import('../../server/settings.ts');
    updateSettings(monitorDb, { providers: { ...getSettings(monitorDb).providers, grok: { enabled: true } } });
    await monitor.refresh('grok', true);
    expect(monitor.snapshot('grok').allowances[0]).toMatchObject({ usedPercent: 42.5, status: 'ok' });
    clearGrokCache();
    process.env.FAKE_GROK_MODE = 'network';
    await monitor.refresh('grok', false);
    const snap = monitor.snapshot('grok');
    expect(snap.connection).toBe('error');
    expect(snap.allowances[0]).toMatchObject({ usedPercent: 42.5, status: 'stale' });
    expect(snap.lastSuccessAt).not.toBeNull();
  }, 30_000);
});
