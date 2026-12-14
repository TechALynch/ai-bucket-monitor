import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { loadConfig } from '../../server/config.ts';
import { openDb } from '../../server/db.ts';
import { clearResolveCache, resolveCli, restrictToOwner, windowsPowerShellEnv } from '../../server/lib/exec.ts';
import { invalidateTailscaleStatus } from '../../server/access.ts';
import { bucketDisplayName, mapCodexRateLimits, openaiAdapter } from '../../server/providers/openai.ts';
import {
  geminiAdapter,
  interruptedBySleep,
  offlineError,
  parseAgyCredits,
  parseAgyCreditsCommand,
  parseAgyTsv,
  parseAgyUsage,
  parseAgyUsageCommand,
  spentTurn,
  NO_ANSWER_KEY, NO_ANSWER_RETRY_MS, TURN_LATCH_KEY,
} from '../../server/providers/gemini.ts';
import { kvGet, kvSet } from '../../server/db.ts';
import { copyFileSync, readFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { applyTimeStatus, isoTimeOrNull, windowLabel, type ProviderAdapter } from '../../server/providers/types.ts';
import { Monitor } from '../../server/monitor.ts';
import type { Allowance } from '../../shared/types.ts';
import { getSettings, manualToAllowance, updateSettings } from '../../server/settings.ts';
import { FIXTURES_DIR, tempDir } from '../helpers.ts';

const NOW = new Date('2026-10-08T18:00:00Z');
const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);

describe('Codex rate-limit mapping', () => {
  // Shape captured from Codex CLI 0.159.2 `account/rateLimits/read` (identifiers removed).
  const response = {
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: 'codex',
      limitName: null,
      normalModelSlug: null,
      primary: { usedPercent: 28, windowDurationMins: 300, resetsAt: sec('2026-10-08T19:30:00Z') },
      secondary: { usedPercent: 11, windowDurationMins: 10080, resetsAt: sec('2026-10-14T19:38:51Z') },
      credits: { hasCredits: false, unlimited: false, balance: '0' },
      individualLimit: null,
      spendControlReached: false,
      planType: 'plus',
      rateLimitReachedType: null,
    },
    rateLimitsByLimitId: null,
    rateLimitResetCredits: {
      availableCount: 3,
      credits: [
        { id: 'a', title: 'Full reset', status: 'available', expiresAt: sec('2026-10-23T10:00:00Z') },
        { id: 'b', title: 'Full reset', status: 'available', expiresAt: sec('2026-11-01T10:00:00Z') },
      ],
    },
  };

  it('maps windows by duration, credits as a balance, and banked resets as info', () => {
    const { allowances, info, plan } = mapCodexRateLimits(response, NOW.toISOString());
    expect(plan).toBe('Plus');
    const five = allowances.find((a) => a.id === 'openai.codex.300')!;
    expect(five).toMatchObject({ label: '5-hour window', windowType: 'five_hour', usedPercent: 28, remainingPercent: 72, verification: 'verified' });
    expect(five.resetsAt).toBe('2026-10-08T19:30:00.000Z');
    expect(allowances.find((a) => a.id === 'openai.codex.10080')).toMatchObject({ label: 'Weekly', windowType: 'weekly', usedPercent: 11 });
    expect(allowances.find((a) => a.id === 'openai.credits')).toMatchObject({ remaining: 0, usedPercent: null, windowType: 'balance' });
    expect(info.find((i) => i.label === 'Banked resets')?.value).toBe('3 available');
    expect(info.find((i) => i.label === 'Banked resets')?.hint).toContain('Oct 23');
  });

  it('identifies a weekly-only plan by window length, not by slot', () => {
    const pro = {
      ...response,
      rateLimits: { ...response.rateLimits, planType: 'pro', primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: sec('2026-10-12T00:00:00Z') }, secondary: null },
    };
    const { allowances } = mapCodexRateLimits(pro, NOW.toISOString());
    const windows = allowances.filter((a) => a.unit === 'percent');
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({ label: 'Weekly', windowType: 'weekly' });
  });

  it('never invents numbers for missing windows', () => {
    const none = { ...response, rateLimits: { ...response.rateLimits, primary: null, secondary: null, credits: null }, rateLimitResetCredits: null };
    const { allowances, info } = mapCodexRateLimits(none, NOW.toISOString());
    expect(allowances).toEqual([]);
    expect(info).toEqual([]);
  });
});

describe('Codex adapter against a fake app-server', () => {
  const config = loadConfig({ dataDir: tempDir(), fixtureScenario: null, disableProviderProcesses: false });
  const db = openDb(':memory:');
  beforeEach(() => {
    process.env.ABM_CODEX_PATH = path.join(FIXTURES_DIR, 'fake-codex.mjs');
    clearResolveCache();
    invalidateTailscaleStatus();
  });
  afterEach(() => {
    delete process.env.ABM_CODEX_PATH;
    delete process.env.FAKE_CODEX_MODE;
    clearResolveCache();
    invalidateTailscaleStatus();
  });

  it('reads multiple buckets, credits and plan using only read methods', async () => {
    const r = await openaiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(r.error).toBeNull();
    expect(r.connection).toBe('connected');
    expect(r.plan).toBe('Pro');
    expect(r.accountLabel).toBe('tester@example.com');
    const ids = r.allowances.map((a) => a.id);
    expect(ids).toEqual(['openai.codex.300', 'openai.codex.10080', 'openai.codex_other.10080', 'openai.credits']);
    expect(r.allowances.find((a) => a.id === 'openai.codex_other.10080')?.label).toBe('GPT-5.5 Spark · Weekly');
    expect(r.allowances.find((a) => a.id === 'openai.credits')?.remaining).toBe(125.5);
  });

  it('reports signed-out, API-key and failing states without inventing data', async () => {
    process.env.FAKE_CODEX_MODE = 'signed_out';
    expect((await openaiAdapter.refresh({ config, db, manual: false, now: new Date() })).connection).toBe('signed_out');
    process.env.FAKE_CODEX_MODE = 'api_key';
    const apiKey = await openaiAdapter.refresh({ config, db, manual: false, now: new Date() });
    expect(apiKey.connection).toBe('manual_only');
    expect(apiKey.allowances).toEqual([]);
    process.env.FAKE_CODEX_MODE = 'limits_error';
    const err = await openaiAdapter.refresh({ config, db, manual: false, now: new Date() });
    expect(err.connection).toBe('error');
    expect(err.error).toContain('usage endpoint unavailable');
    expect(err.allowances).toEqual([]);
    process.env.FAKE_CODEX_MODE = 'crash';
    const crash = await openaiAdapter.refresh({ config, db, manual: false, now: new Date() });
    expect(crash.connection).toBe('error');
    expect(crash.error).toMatch(/exited early/);
  });

  it('reports not installed when Codex is missing', async () => {
    process.env.ABM_CODEX_PATH = path.join(FIXTURES_DIR, 'does-not-exist.mjs');
    // Resolution falls back to PATH; simulate a machine without Codex by clearing PATH.
    const savedPath = process.env.PATH;
    process.env.PATH = '';
    clearResolveCache();
    invalidateTailscaleStatus();
    try {
      const r = await openaiAdapter.refresh({ config, db, manual: false, now: new Date() });
      expect(r.connection).toBe('not_installed');
      expect(r.connectionDetail).toMatch(/separate install from the Codex app in the Microsoft Store/);
    } finally {
      process.env.PATH = savedPath;
    }
  });

  it("finds Codex in the folder OpenAI's installer uses, which may not be on PATH yet", async () => {
    delete process.env.ABM_CODEX_PATH;
    const saved = { PATH: process.env.PATH, LOCALAPPDATA: process.env.LOCALAPPDATA };
    const local = tempDir('abm-local-');
    const installed = path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
    mkdirSync(path.dirname(installed), { recursive: true });
    writeFileSync(installed, '');
    process.env.PATH = '';
    process.env.LOCALAPPDATA = local;
    clearResolveCache();
    try {
      const r = await openaiAdapter.refresh({ config, db, manual: false, now: new Date() });
      expect(r.sourceDetails.find((d) => d.label === 'Codex CLI')?.value).toBe(installed);
    } finally {
      process.env.PATH = saved.PATH;
      process.env.LOCALAPPDATA = saved.LOCALAPPDATA;
    }
  });
});

describe('Antigravity CLI print-mode commands (agy 1.3.2 shapes)', () => {
  const usageReply = {
    num_turns: 0,
    usage: { total_tokens: 0 },
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini Flash, Gemini Pro',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.989953339099884, reset_time: '2026-10-16T20:29:06Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9897201061248779, reset_time: '2026-10-10T01:29:06Z' },
            ],
          },
          { name: 'Claude and GPT models', buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-10-10T01:31:10Z' }] },
        ],
      },
    },
  };

  it('maps each group and window to a verified allowance', () => {
    const rows = parseAgyUsageCommand(usageReply, NOW.toISOString());
    expect(rows.map((r) => [r.id, r.label, r.windowType, r.usedPercent])).toEqual([
      ['gemini.gemini_weekly', 'Weekly', 'weekly', 1],
      ['gemini.gemini_5h', '5-hour window', 'five_hour', 1],
      ['gemini.3p_5h', 'Claude and GPT · 5-hour window', 'five_hour', 0],
    ]);
    expect(rows[0]!.resetsAt).toBe('2026-10-16T20:29:06.000Z');
    // The model list is the CLI's own description of the group, so it follows Google's changes.
    expect(rows[0]!.model).toBe('Gemini Flash, Gemini Pro');
    expect(rows[2]!.model).toBe('Claude and GPT models in Antigravity');
  });

  it('names a separate model group (Gemini 4 Argon) by its own name, not as another "Gemini models" row', () => {
    const rows = parseAgyUsageCommand(
      {
        num_turns: 0,
        command: {
          name: 'usage',
          data: {
            groups: [
              { name: 'Gemini Models', description: 'Models within this group: Gemini Flash, Gemini Pro', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '2026-10-23T19:10:44Z' }] },
              {
                name: 'Gemini 4 Argon',
                description: 'For paid Pro plans, Argon quota is separate.',
                buckets: [{ id: 'gemini-argon-wtu-weekly', name: 'Gemini 4 Argon Weekly Limit', window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-10-23T19:10:44Z' }],
              },
            ],
          },
        },
      },
      NOW.toISOString(),
    );
    expect(rows.map((r) => [r.id, r.label, r.model, r.usedPercent])).toEqual([
      ['gemini.gemini_weekly', 'Weekly', 'Gemini Flash, Gemini Pro', 0],
      ['gemini.gemini_argon_wtu_weekly', 'Gemini 4 Argon · Weekly', 'Gemini 4 Argon', 25],
    ]);
  });

  it('reads a placeholder reset time as not reported, so a window that has not started stays readable', () => {
    // The CLI's reply on 14 December 2026, when the Claude and GPT group's windows hadn't started:
    // it sent the Unix epoch as both reset times. The 5-hour row here uses Go's zero time instead,
    // the other placeholder a Go program writes.
    const rows = parseAgyUsageCommand(
      {
        num_turns: 0,
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Claude and GPT models',
                buckets: [
                  { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
                  { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '0001-01-01T00:00:00Z' },
                ],
              },
            ],
          },
        },
      },
      NOW.toISOString(),
    );
    expect(rows.map((r) => [r.id, r.resetsAt, r.remainingPercent])).toEqual([
      ['gemini.3p_weekly', null, 100],
      ['gemini.3p_5h', null, 100],
    ]);
    // Read as a date, 1970 is a reset long past: the card showed "usage unknown" for both rows.
    for (const r of rows) expect(applyTimeStatus(r, NOW, false)).toMatchObject({ status: 'ok', remainingPercent: 100 });
  });

  it('accepts only real date-time strings as times', () => {
    expect(isoTimeOrNull('2026-12-21T17:19:41Z')).toBe('2026-12-21T17:19:41.000Z');
    expect(isoTimeOrNull('1970-01-01T00:00:00Z')).toBeNull();
    expect(isoTimeOrNull('0001-01-01T00:00:00Z')).toBeNull();
    expect(isoTimeOrNull('not a date')).toBeNull();
    expect(isoTimeOrNull(1797268372)).toBeNull();
    expect(isoTimeOrNull(undefined)).toBeNull();
  });

  it('names model-specific Codex buckets readably', () => {
    expect(bucketDisplayName('gpt-6-astra')).toBe('GPT-6 Astra');
    expect(bucketDisplayName('gpt-reserve')).toBe('Luna Reserve');
    expect(bucketDisplayName('codex_other')).toBe('Codex Other');
  });

  it('reads the AI credits balance, including zero', () => {
    const c = parseAgyCreditsCommand({ num_turns: 0, command: { name: 'credits', data: { remaining_credits: 0 } } }, NOW.toISOString());
    expect(c).toMatchObject({ remaining: 0, windowType: 'balance', note: 'No AI credits' });
    expect(parseAgyCreditsCommand({ command: { name: 'usage' } }, NOW.toISOString())).toBeNull();
  });

  it('recognizes a reply that spent a model turn', () => {
    expect(spentTurn(usageReply)).toBeNull();
    expect(spentTurn({ num_turns: 1, usage: { total_tokens: 2299 } })).toBe('1 turn, 2299 tokens');
    expect(spentTurn({ num_turns: 0, usage: { total_tokens: 12 } })).toBe('0 turns, 12 tokens');
  });
});

describe('Gemini adapter against a fake agy', () => {
  const config = loadConfig({ dataDir: tempDir(), fixtureScenario: null, disableProviderProcesses: false });
  let log: string;
  beforeEach(() => {
    log = path.join(tempDir(), 'agy-calls.log');
    process.env.ABM_AGY_PATH = path.join(FIXTURES_DIR, 'fake-agy.mjs');
    process.env.FAKE_AGY_LOG = log;
    clearResolveCache();
    invalidateTailscaleStatus();
  });
  afterEach(() => {
    delete process.env.ABM_AGY_PATH;
    delete process.env.FAKE_AGY_LOG;
    delete process.env.FAKE_AGY_MODE;
    clearResolveCache();
    invalidateTailscaleStatus();
  });

  it('reads quotas and credits live, passing "/usage" through untouched', async () => {
    const db = openDb(':memory:');
    const r = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(r.connection).toBe('connected');
    expect(r.allowances.map((a) => a.id)).toEqual(['gemini.gemini_weekly', 'gemini.gemini_5h', 'gemini.3p_weekly', 'gemini.3p_5h', 'gemini.ai_credits']);
    expect(r.allowances.find((a) => a.id === 'gemini.gemini_5h')?.usedPercent).toBe(75);
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    expect(calls.map((c) => c[1])).toEqual(['/usage', '/credits']);
    expect(calls[0]).toContain('--print-timeout');
  });

  it("turns off agy's background updater, whose child gets a visible console on Windows", async () => {
    const envLog = path.join(tempDir(), 'agy-env.log');
    process.env.FAKE_AGY_ENV_LOG = envLog;
    try {
      const r = await geminiAdapter.refresh({ config, db: openDb(':memory:'), manual: true, now: new Date() });
      expect(r.connection).toBe('connected');
      expect(readFileSync(envLog, 'utf8').trim().split('\n')).toEqual(['"true"', '"true"']);
    } finally {
      delete process.env.FAKE_AGY_ENV_LOG;
    }
  });

  it('pauses itself after a reply that spent a model turn, and stops calling the CLI', async () => {
    const db = openDb(':memory:');
    process.env.FAKE_AGY_MODE = 'turn';
    const first = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(first.connection).toBe('error');
    expect(first.error).toMatch(/paused/);
    expect(first.allowances).toEqual([]);
    expect(kvGet(db, TURN_LATCH_KEY)).not.toBeNull();
    const callsAfterFirst = readFileSync(log, 'utf8').trim().split('\n').length;
    expect(callsAfterFirst).toBe(1); // /credits was never attempted
    delete process.env.FAKE_AGY_MODE;
    const second = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(second.error).toMatch(/paused/);
    expect(readFileSync(log, 'utf8').trim().split('\n').length).toBe(callsAfterFirst);
    expect(existsSync(log)).toBe(true);
  });

  it('asks for credits only after a clean /usage answer, and pauses after repeated non-answers', async () => {
    const db = openDb(':memory:');
    process.env.FAKE_AGY_MODE = 'fail';
    for (let i = 1; i <= 3; i++) {
      const r = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
      expect(r.connection).toBe('error');
      expect(kvGet(db, TURN_LATCH_KEY) !== null).toBe(i === 3);
    }
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
    expect(calls.map((c) => c[1])).toEqual(['/usage', '/usage', '/usage']);
    delete process.env.FAKE_AGY_MODE;
    const paused = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(paused.error).toMatch(/paused/);
    // It says what happened: no answer, not a model turn.
    expect(paused.error).toMatch(/gave no answer \(3 checks in a row ended without an answer\)/);
    expect(paused.error).not.toMatch(/model turn/);
    expect(readFileSync(log, 'utf8').trim().split('\n').length).toBe(3);
  });

  it('describes a pause saved by an earlier version by what caused it', async () => {
    const db = openDb(':memory:');
    const at = '2026-10-28T10:00:00.000Z';
    // An hour after the pause, before a pause after non-answers is tried again.
    const now = new Date(Date.parse(at) + 60 * 60 * 1000);
    kvSet(db, TURN_LATCH_KEY, { at, detail: '3 checks in a row ended without an answer' });
    expect((await geminiAdapter.refresh({ config, db, manual: true, now })).error).toMatch(/gave no answer/);
    kvSet(db, TURN_LATCH_KEY, { at, detail: 'unrecognized reply' });
    expect((await geminiAdapter.refresh({ config, db, manual: true, now })).error).toMatch(/didn't recognize/);
    kvSet(db, TURN_LATCH_KEY, { at, detail: 'num_turns 1' });
    expect((await geminiAdapter.refresh({ config, db, manual: true, now })).error).toMatch(/started a model turn/);
    expect(existsSync(log)).toBe(false);
  });

  it("doesn't count failures where agy couldn't reach Google, so a lost connection never pauses checks", async () => {
    const db = openDb(':memory:');
    process.env.FAKE_AGY_MODE = 'offline';
    for (let i = 1; i <= 4; i++) {
      const r = await geminiAdapter.refresh({ config, db, manual: false, now: new Date() });
      expect(r.connection).toBe('error');
      expect(r.error).toMatch(/couldn't reach Google's servers/);
      expect(r.error).toMatch(/no such host/);
    }
    expect(kvGet(db, TURN_LATCH_KEY)).toBeNull();
    expect(kvGet(db, NO_ANSWER_KEY)).toBeNull();
    // Back online, the next check reads quotas as usual.
    delete process.env.FAKE_AGY_MODE;
    expect((await geminiAdapter.refresh({ config, db, manual: false, now: new Date() })).connection).toBe('connected');
  });

  it('still counts a failure that says nothing about the connection', async () => {
    const db = openDb(':memory:');
    process.env.FAKE_AGY_MODE = 'offline';
    await geminiAdapter.refresh({ config, db, manual: false, now: new Date() });
    process.env.FAKE_AGY_MODE = 'fail';
    for (let i = 1; i <= 2; i++) await geminiAdapter.refresh({ config, db, manual: false, now: new Date() });
    expect(kvGet(db, NO_ANSWER_KEY)).toBe(2);
    expect(kvGet(db, TURN_LATCH_KEY)).toBeNull();
    await geminiAdapter.refresh({ config, db, manual: false, now: new Date() });
    expect(kvGet(db, TURN_LATCH_KEY)).not.toBeNull();
  });

  it('never pauses for error replies that show no model turn, since they spent nothing', async () => {
    const db = openDb(':memory:');
    process.env.FAKE_AGY_MODE = 'silent';
    await geminiAdapter.refresh({ config, db, manual: false, now: new Date() });
    expect(kvGet(db, NO_ANSWER_KEY)).toBe(1);
    process.env.FAKE_AGY_MODE = 'json-error';
    for (let i = 1; i <= 4; i++) {
      const r = await geminiAdapter.refresh({ config, db, manual: false, now: new Date() });
      expect(r.error).toMatch(/ETIMEDOUT/);
    }
    expect(kvGet(db, TURN_LATCH_KEY)).toBeNull();
    // An answer, even an error, also ends the run of checks without one.
    expect(kvGet(db, NO_ANSWER_KEY)).toBeNull();
  });

  it('tries a pause after non-answers again once it is 6 hours old, and lifts it when agy answers', async () => {
    const db = openDb(':memory:');
    const at = '2026-11-23T09:24:39.887Z';
    kvSet(db, TURN_LATCH_KEY, { at, detail: '3 checks in a row ended without an answer', reason: 'no-answer' });
    const early = await geminiAdapter.refresh({ config, db, manual: true, now: new Date(Date.parse(at) + NO_ANSWER_RETRY_MS - 60000) });
    expect(early.error).toMatch(/paused/);
    expect(early.error).toMatch(/tried again automatically 6 hours after the pause/);
    expect(existsSync(log)).toBe(false);
    const due = await geminiAdapter.refresh({ config, db, manual: false, now: new Date(Date.parse(at) + NO_ANSWER_RETRY_MS) });
    expect(due.connection).toBe('connected');
    expect(due.error).toBeNull();
    expect(kvGet(db, TURN_LATCH_KEY)).toBeNull();
  });

  it('stays paused when that check gets no answer either, counting the next 6 hours from it', async () => {
    const db = openDb(':memory:');
    const at = '2026-11-23T09:24:39.887Z';
    kvSet(db, TURN_LATCH_KEY, { at, detail: '3 checks in a row ended without an answer', reason: 'no-answer' });
    process.env.FAKE_AGY_MODE = 'silent';
    const now = new Date();
    const r = await geminiAdapter.refresh({ config, db, manual: false, now });
    expect(r.connection).toBe('error');
    const latch = kvGet<{ at: string; reason: string }>(db, TURN_LATCH_KEY)!;
    expect(latch.reason).toBe('no-answer');
    expect(Date.parse(latch.at)).toBeGreaterThan(Date.parse(at));
    const calls = () => readFileSync(log, 'utf8').trim().split('\n').length;
    expect(calls()).toBe(1);
    // Within the next 6 hours the CLI isn't called again.
    const later = await geminiAdapter.refresh({ config, db, manual: true, now: new Date(now.getTime() + 60 * 60 * 1000) });
    expect(later.error).toMatch(/the check 6 hours after an earlier pause ended without an answer too/);
    expect(calls()).toBe(1);
  });

  it('keeps a paused check paused while offline, and tries again when the connection is back', async () => {
    const db = openDb(':memory:');
    const at = '2026-11-23T09:24:39.887Z';
    const pauseAt = { at, detail: '3 checks in a row ended without an answer', reason: 'no-answer' };
    kvSet(db, TURN_LATCH_KEY, pauseAt);
    process.env.FAKE_AGY_MODE = 'offline';
    const offline = await geminiAdapter.refresh({ config, db, manual: false, now: new Date() });
    expect(offline.error).toMatch(/couldn't reach Google's servers/);
    expect(kvGet(db, TURN_LATCH_KEY)).toEqual(pauseAt);
    delete process.env.FAKE_AGY_MODE;
    expect((await geminiAdapter.refresh({ config, db, manual: false, now: new Date() })).connection).toBe('connected');
    expect(kvGet(db, TURN_LATCH_KEY)).toBeNull();
  });

  it('never tries a model-turn or unrecognized-reply pause again on its own', async () => {
    const db = openDb(':memory:');
    const longAgo = '2026-10-01T00:00:00.000Z';
    kvSet(db, TURN_LATCH_KEY, { at: longAgo, detail: '1 turn, 2299 tokens', reason: 'turn' });
    expect((await geminiAdapter.refresh({ config, db, manual: true, now: new Date() })).error).toMatch(/started a model turn/);
    kvSet(db, TURN_LATCH_KEY, { at: longAgo, detail: 'unrecognized reply', reason: 'unrecognized' });
    expect((await geminiAdapter.refresh({ config, db, manual: true, now: new Date() })).error).toMatch(/didn't recognize/);
    expect(existsSync(log)).toBe(false);
  });

  it('takes only a real sign-in message as signed out, so a crash trace still counts toward the pause', async () => {
    const db = openDb(':memory:');
    process.env.FAKE_AGY_MODE = 'abort-trace';
    for (let i = 1; i <= 3; i++) {
      const r = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
      expect(r.connection).toBe('error');
      expect(kvGet(db, TURN_LATCH_KEY) !== null).toBe(i === 3);
    }
    kvSet(db, TURN_LATCH_KEY, null);
    process.env.FAKE_AGY_MODE = 'signed-out';
    const out = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(out.connection).toBe('signed_out');
    delete process.env.FAKE_AGY_MODE;
  });

  it("retries an error reply that shows no model turn without counting it, explains an empty failure, and resets the count when it pauses", async () => {
    const db = openDb(':memory:');
    process.env.FAKE_AGY_MODE = 'json-error';
    const first = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(first.error).toMatch(/ETIMEDOUT/);
    expect(kvGet(db, TURN_LATCH_KEY)).toBeNull();
    expect(kvGet(db, NO_ANSWER_KEY)).toBeNull();
    process.env.FAKE_AGY_MODE = 'silent';
    const second = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(second.error).toMatch(/exit code 1/);
    expect(kvGet(db, NO_ANSWER_KEY)).toBe(1);
    process.env.FAKE_AGY_MODE = 'turn';
    await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(kvGet(db, TURN_LATCH_KEY)).not.toBeNull();
    expect(kvGet(db, NO_ANSWER_KEY)).toBeNull();
  });

  it('reports a pause at once when /credits spends a turn, keeping the quotas it just read', async () => {
    const db = openDb(':memory:');
    process.env.FAKE_AGY_MODE = 'credits-turn';
    const r = await geminiAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(r.connection).toBe('error');
    expect(r.error).toMatch(/model turn for \/credits/);
    expect(r.allowances.map((a) => a.id)).toEqual(['gemini.gemini_weekly', 'gemini.gemini_5h', 'gemini.3p_weekly', 'gemini.3p_5h']);
    expect(kvGet(db, TURN_LATCH_KEY)).not.toBeNull();
  });
});

describe('Gemini check helpers', () => {
  it('recognizes a call that sleep or hibernation cut short', () => {
    expect(interruptedBySleep(46000)).toBe(false);
    expect(interruptedBySleep(45000 + 59000)).toBe(false);
    expect(interruptedBySleep(45000 + 61000)).toBe(true);
  });

  it("recognizes errors that mean agy never reached Google, and only those", () => {
    // What agy said on this PC during an outage on 19 November 2026.
    expect(offlineError('/usage failed: retrieving quota summary: failed to get load code assist response: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": dial tcp: lookup daily-cloudcode-pa.googleapis.com: no such host')).toBe(true);
    expect(offlineError('dial tcp 142.250.72.10:443: connectex: A socket operation was attempted to an unreachable network.')).toBe(true);
    expect(offlineError('Post "https://example.googleapis.com/": net/http: TLS handshake timeout')).toBe(true);
    expect(offlineError('getaddrinfo ENOTFOUND daily-cloudcode-pa.googleapis.com')).toBe(true);
    // A connection was made, or the error doesn't say: these may follow a request.
    expect(offlineError('read tcp 10.0.0.2:51234->142.250.72.10:443: i/o timeout')).toBe(false);
    expect(offlineError('context deadline exceeded')).toBe(false);
    expect(offlineError('Could not reach the quota service (ETIMEDOUT)')).toBe(false);
    expect(offlineError('network error')).toBe(false);
    expect(offlineError('')).toBe(false);
  });
});

describe('Antigravity output parsing', () => {
  it('reads the documented status-line quota shape', () => {
    const usage = parseAgyUsage(
      { plan_tier: 'Pro', quota: { 'gemini-weekly': { remaining_fraction: 0.9378, reset_time: '2026-10-12T07:50:32Z', reset_in_seconds: 1 } } },
      NOW.toISOString(),
    );
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ label: 'Gemini weekly', windowType: 'weekly', usedPercent: 6.2, resetsAt: '2026-10-12T07:50:32.000Z' });
  });

  it('shows nothing rather than guessing when the format is unknown', () => {
    expect(parseAgyUsage({ status: 'ok', models: ['a', 'b'], count: 12 }, NOW.toISOString())).toEqual([]);
    expect(parseAgyUsage(null, NOW.toISOString())).toEqual([]);
    expect(parseAgyUsage({ quota: { x: { remaining_fraction: 7 } } }, NOW.toISOString())).toEqual([]);
    expect(parseAgyCredits({ something: 'else' }, NOW.toISOString())).toBeNull();
  });

  it('reads tab-separated print-mode output only when used/remaining is labeled', () => {
    const withHeader = 'Model\tRemaining\tResets\nGemini weekly\t93.8%\t2026-10-12T07:50:32Z\nGemini 5h\t40%\t2026-10-09T20:00:00Z\n';
    const rows = parseAgyTsv(withHeader, NOW.toISOString());
    expect(rows.map((r) => [r.label, r.usedPercent, r.windowType])).toEqual([
      ['Gemini weekly', 6.2, 'weekly'],
      ['Gemini 5h', 60, 'five_hour'],
    ]);
    expect(rows[0]!.resetsAt).toBe('2026-10-12T07:50:32.000Z');
    expect(parseAgyTsv('Flash\t12% used', NOW.toISOString())[0]!.usedPercent).toBe(12);
    // A bare percentage could mean used or remaining: never guess.
    expect(parseAgyTsv('Flash\t12%\nPro\t40%', NOW.toISOString())).toEqual([]);
    expect(parseAgyTsv('no tabs here', NOW.toISOString())).toEqual([]);
  });

  it('reads a clearly named credit balance', () => {
    const c = parseAgyCredits({ credits: { balance: 820, monthly_credits: 1000 } }, NOW.toISOString());
    expect(c).toMatchObject({ remaining: 820, total: 1000, used: 180, usedPercent: 18 });
  });
});

describe('time-based status', () => {
  const base: Allowance = {
    id: 'x',
    provider: 'claude',
    label: '5-hour session',
    product: '',
    model: null,
    unit: 'percent',
    usedPercent: 40,
    remainingPercent: 60,
    used: null,
    remaining: null,
    total: null,
    windowType: 'five_hour',
    windowMinutes: 300,
    resetsAt: '2026-10-08T19:00:00Z',
    observedAt: '2026-10-08T17:55:00Z',
    source: { name: 's', kind: 'official-cli', detail: '' },
    verification: 'verified',
    status: 'ok',
    reason: null,
  };

  it('keeps fresh readings ok', () => {
    expect(applyTimeStatus(base, NOW, false).status).toBe('ok');
  });
  it('marks old readings stale but keeps the values', () => {
    const a = applyTimeStatus({ ...base, observedAt: '2026-10-08T16:00:00Z' }, NOW, false);
    expect(a.status).toBe('stale');
    expect(a.usedPercent).toBe(40);
  });
  it('marks readings stale while the source is failing', () => {
    expect(applyTimeStatus(base, NOW, true).status).toBe('stale');
  });
  it('treats a passed reset as unknown usage, never zero', () => {
    const a = applyTimeStatus({ ...base, resetsAt: '2026-10-08T17:59:00Z' }, NOW, false);
    expect(a.status).toBe('expired');
    expect(a.usedPercent).toBeNull();
    expect(a.remainingPercent).toBeNull();
  });
  it('never expires a balance', () => {
    const a = applyTimeStatus({ ...base, windowType: 'balance', resetsAt: '2026-10-01T00:00:00Z', observedAt: NOW.toISOString() }, NOW, false);
    expect(a.status).toBe('ok');
  });
  it('labels windows by duration', () => {
    expect(windowLabel(300).label).toBe('5-hour window');
    expect(windowLabel(10080).label).toBe('Weekly');
    expect(windowLabel(1440).label).toBe('Daily');
    expect(windowLabel(null).label).toBe('Usage window');
  });
});

describe('manual entries', () => {
  it('derives percentages only from what the user entered', () => {
    const now = new Date();
    const a = manualToAllowance(
      { id: '1', provider: 'claude', label: 'Weekly Opus', unit: 'percent', used: 35, total: null, remaining: null, resetsAt: null, note: null, updatedAt: now.toISOString() },
      now,
    );
    expect(a).toMatchObject({ verification: 'manual', usedPercent: 35, remainingPercent: 65, status: 'ok' });
    const b = manualToAllowance(
      { id: '2', provider: 'gemini', label: 'Credits', unit: 'credits', used: null, total: null, remaining: 40, resetsAt: null, note: null, updatedAt: now.toISOString() },
      now,
    );
    expect(b.usedPercent).toBeNull();
    expect(b.remaining).toBe(40);
    const c = manualToAllowance(
      { id: '3', provider: 'gemini', label: 'Credits', unit: 'credits', used: 10, total: 100, remaining: null, resetsAt: '2020-01-01T00:00:00Z', note: null, updatedAt: now.toISOString() },
      now,
    );
    expect(c.status).toBe('stale');
    expect(c.reason).toMatch(/reset date has passed/);
  });
});

describe('monitor with a partly failed check', () => {
  it('shows fresh readings that came back with an error, instead of older ones', async () => {
    const config = loadConfig({ dataDir: tempDir(), fixtureScenario: null, disableProviderProcesses: true });
    const db = openDb(':memory:');
    let used = 75;
    let fail = false;
    const allowance = (pct: number): Allowance => ({
      id: 'gemini.test_5h', provider: 'gemini', label: '5-hour window', product: 'Gemini', model: null, unit: 'percent',
      usedPercent: pct, remainingPercent: 100 - pct, used: null, remaining: null, total: null, windowType: 'five_hour',
      windowMinutes: 300, resetsAt: new Date(Date.now() + 3600000).toISOString(), observedAt: new Date().toISOString(),
      source: { kind: 'official-cli', name: 'test', detail: 'test' }, verification: 'verified', status: 'ok', reason: null,
    }) as Allowance;
    const adapter: ProviderAdapter = {
      id: 'gemini', displayName: 'Gemini', minIntervalMinutes: 10, staticLinks: [],
      refresh: async () => ({
        connection: fail ? 'error' : 'connected', connectionDetail: '', plan: null, accountLabel: null, liveCapable: true,
        allowances: [allowance(used)], info: [], unsupported: [], links: [], error: fail ? 'paused after this check' : null, sourceDetails: [],
      }),
    };
    const monitor = new Monitor(db, config, [adapter]);
    // Gemini is off on a new install until the person turns it on.
    updateSettings(db, { providers: { ...getSettings(db).providers, gemini: { enabled: true } } });
    await monitor.refresh('gemini', false);
    used = 90;
    fail = true;
    await monitor.refresh('gemini', false);
    const snap = monitor.snapshot('gemini');
    expect(snap.error).toBe('paused after this check');
    expect(snap.allowances[0]!.usedPercent).toBe(90);
    expect(snap.allowances[0]!.status).toBe('ok');
  });
});

describe('finding provider tools', () => {
  it('finds a tool on PATH (and only searches PATH, never its working folder)', async () => {
    const dir = tempDir('abm-path-');
    // Any small program will do; only .exe files on PATH are taken as they are.
    copyFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), path.join(dir, 'abm-path-probe.exe'));
    const before = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${before ?? ''}`;
    try {
      clearResolveCache();
      const found = await resolveCli('abm-path-probe');
      expect(found).not.toBeNull();
      // Compare real paths: the temporary folder can be named in its short 8.3 form (RUNNER~1),
      // while where.exe reports the long one.
      expect(realpathSync.native(path.dirname(found!.display)).toLowerCase()).toBe(realpathSync.native(dir).toLowerCase());
    } finally {
      process.env.PATH = before;
      clearResolveCache();
    }
  });
});

describe('Windows PowerShell children', () => {
  it('still work when PowerShell 7 module folders are on PSModulePath (a PowerShell 7 terminal, or CI)', () => {
    // A Microsoft.PowerShell.Security module that only PowerShell 7 can load, first on the path, as
    // PowerShell 7 puts its own: without the fix, Get-Acl fails to load and the data folder can't be
    // made private (no-password mode is then refused).
    const root = tempDir('abm-psmod-');
    const mod = path.join(root, 'Modules', 'Microsoft.PowerShell.Security', '7.0.0.0');
    mkdirSync(mod, { recursive: true });
    writeFileSync(
      path.join(mod, 'Microsoft.PowerShell.Security.psd1'),
      "@{ ModuleVersion = '7.0.0.0'; GUID = 'a94c8c7e-9810-47c0-b8af-65089c13a35a'; PowerShellVersion = '7.0'; CompatiblePSEditions = @('Core'); CmdletsToExport = @('Get-Acl','Set-Acl') }",
    );
    const target = path.join(root, 'data');
    mkdirSync(target);
    const before = process.env.PSModulePath;
    process.env.PSModulePath = `${path.join(root, 'Modules')};${before ?? ''}`;
    try {
      expect(Object.keys(windowsPowerShellEnv()).some((k) => k.toLowerCase() === 'psmodulepath')).toBe(false);
      expect(windowsPowerShellEnv({ ABM_X: '1' }).ABM_X).toBe('1');
      if (process.platform === 'win32') expect(restrictToOwner(target)).toBeNull();
    } finally {
      if (before === undefined) delete process.env.PSModulePath;
      else process.env.PSModulePath = before;
    }
  }, 60000);
});
