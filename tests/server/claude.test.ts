import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, type AppConfig } from '../../server/config.ts';
import { openDb } from '../../server/db.ts';
import { clearResolveCache, resolveClaudeCli } from '../../server/lib/exec.ts';
import { invalidateTailscaleStatus } from '../../server/access.ts';
import { CLAUDE_USAGE_LATCH_KEY, claudeAdapter, clearClaudeAuthCache, clearClaudeUsageCache } from '../../server/providers/claude.ts';
import { kvGet, kvSet } from '../../server/db.ts';
import {
  BRIDGE_SCRIPT,
  connectClaude,
  getBridgeState,
  installBridge,
  installPlugin,
  registeredMarketplaceDir,
  removePlugin,
  statusLineCanRun,
  uninstallBridge,
} from '../../server/providers/claudeBridge.ts';
import { FIXTURES_DIR, setupAndLogin, startTestServer, tempDir } from '../helpers.ts';

let config: AppConfig;
let settingsFile: string;

beforeEach(() => {
  const claudeDir = tempDir('abm-claude-');
  config = loadConfig({ dataDir: tempDir('abm-data-'), claudeConfigDir: claudeDir, fixtureScenario: null, disableProviderProcesses: false });
  settingsFile = path.join(claudeDir, 'settings.json');
  process.env.ABM_CLAUDE_PATH = path.join(FIXTURES_DIR, 'fake-claude.mjs');
  clearResolveCache();
  invalidateTailscaleStatus();
  clearClaudeAuthCache();
  clearClaudeUsageCache();
});
afterEach(() => {
  delete process.env.ABM_CLAUDE_PATH;
  delete process.env.FAKE_CLAUDE_MODE;
  delete process.env.FAKE_CLAUDE_USAGE;
  delete process.env.FAKE_CLAUDE_LOG;
  clearResolveCache();
  invalidateTailscaleStatus();
  clearClaudeAuthCache();
  clearClaudeUsageCache();
});

function runBridge(payload: unknown) {
  return spawnSync(process.execPath, [BRIDGE_SCRIPT, '--data', config.dataDir], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 15000,
  });
}

const payload = (five: number, week: number) => ({
  session_id: 'secret-session',
  cwd: 'C:/private/project',
  model: { id: 'claude-opus-5-5', display_name: 'Opus' },
  version: '2.1.280',
  rate_limits: {
    five_hour: { used_percentage: five, resets_at: Math.floor(Date.now() / 1000) + 3600 },
    seven_day: { used_percentage: week, resets_at: Math.floor(Date.now() / 1000) + 4 * 86400 },
  },
});

describe('status-line bridge installation', () => {
  it('installs into empty settings and removes cleanly', () => {
    installBridge(config);
    const s = JSON.parse(readFileSync(settingsFile, 'utf8'));
    expect(s.statusLine.type).toBe('command');
    expect(s.statusLine.command).toContain('claude-statusline.mjs');
    expect(getBridgeState(config).installed).toBe(true);
    uninstallBridge(config);
    expect(JSON.parse(readFileSync(settingsFile, 'utf8')).statusLine).toBeUndefined();
  });

  it('preserves other settings, chains an existing status line, backs up, and restores it', () => {
    const original = { model: 'opus', statusLine: { type: 'command', command: 'echo my-own-line' }, env: { A: '1' } };
    writeFileSync(settingsFile, JSON.stringify(original, null, 2));
    const r = installBridge(config);
    expect(r.chained).toBe(true);
    expect(r.backup && existsSync(r.backup)).toBeTruthy();
    // The backup never holds values that can be credentials.
    expect(JSON.parse(readFileSync(r.backup!, 'utf8')).env).toEqual({ A: '[removed by AI Bucket Monitor]' });
    const s = JSON.parse(readFileSync(settingsFile, 'utf8'));
    expect(s.model).toBe('opus');
    expect(s.env).toEqual({ A: '1' });
    expect(getBridgeState(config).installed).toBe(true);

    // The bridge shows the user's own status line output.
    const out = runBridge(payload(23.5, 41.2));
    expect(out.stdout.trim()).toBe('my-own-line');

    uninstallBridge(config);
    expect(JSON.parse(readFileSync(settingsFile, 'utf8'))).toEqual(original);
    expect(readdirSync(path.join(config.dataDir, 'backups')).length).toBeGreaterThanOrEqual(2);
  });

  it("treats another tool's status line with the same file name as someone else's, and chains it", () => {
    const theirs = { type: 'command', command: 'node C:/tools/my-hud/claude-statusline.mjs' };
    writeFileSync(settingsFile, JSON.stringify({ statusLine: theirs }, null, 2));
    expect(getBridgeState(config)).toMatchObject({ installed: false, otherStatusLine: true });
    expect(installBridge(config).chained).toBe(true);
    uninstallBridge(config);
    expect(JSON.parse(readFileSync(settingsFile, 'utf8')).statusLine).toEqual(theirs);
  });

  it.skipIf(process.platform !== 'win32' || !existsSync('C:/Program Files/Git/bin/bash.exe'))(
    'runs a chained status line with Git Bash on Windows, as Claude Code does',
    () => {
      writeFileSync(settingsFile, JSON.stringify({ statusLine: { type: 'command', command: 'echo "sum: $((2+3))"' } }, null, 2));
      installBridge(config);
      expect(runBridge(payload(1, 2)).stdout.trim()).toBe('sum: 5');
    },
  );

  // (Windows sets ProgramFiles itself for each process, so "Git Bash not installed" can't be faked
  // here; a status line marked for PowerShell goes through the same PowerShell runner.)
  // Retried: the bridge gives a chained status line 5 seconds, and a cold Windows PowerShell start
  // on a busy 2-core CI runner has taken longer (the bridge then shows its own line, as designed).
  it.skipIf(process.platform !== 'win32')('runs a chained PowerShell status line with PowerShell', { retry: 2 }, () => {
    writeFileSync(settingsFile, JSON.stringify({ statusLine: { type: 'command', shell: 'powershell', command: 'Write-Output "ps-$(2+3)"' } }, null, 2));
    installBridge(config);
    expect(runBridge(payload(1, 2)).stdout.trim()).toBe('ps-5');
  });

  it('falls back to the usage line when a chained status line prints nothing', () => {
    writeFileSync(settingsFile, JSON.stringify({ statusLine: { type: 'command', command: 'exit 0' } }, null, 2));
    installBridge(config);
    expect(runBridge(payload(23.5, 41.2)).stdout).toBe('5h 24% · week 41%');
  });

  it('refuses to touch invalid settings JSON', () => {
    writeFileSync(settingsFile, '{ "model": "opus", // comment\n}');
    expect(() => installBridge(config)).toThrow(/not valid JSON/);
    expect(readFileSync(settingsFile, 'utf8')).toBe('{ "model": "opus", // comment\n}');
  });

  it('reads settings saved with a byte-order mark, as Windows PowerShell and some editors save them', () => {
    const original = { model: 'opus', statusLine: { type: 'command', command: 'echo my-own-line' } };
    writeFileSync(settingsFile, '﻿' + JSON.stringify(original, null, 2));
    expect(getBridgeState(config)).toMatchObject({ installed: false, otherStatusLine: true, settingsError: null });
    expect(installBridge(config).chained).toBe(true);
    expect(getBridgeState(config).installed).toBe(true);
    uninstallBridge(config);
    expect(JSON.parse(readFileSync(settingsFile, 'utf8'))).toEqual(original);
  });
});

describe('Connect', () => {
  const saved = process.env.PATH;
  const settings = () => (existsSync(settingsFile) ? (JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, unknown>) : null);
  const ours = (s: Record<string, unknown> | null) => /bridge\/claude-statusline\.mjs/.test(String((s?.statusLine as { command?: string } | undefined)?.command ?? ''));

  beforeEach(() => {
    process.env.FAKE_CLAUDE_DIR = path.dirname(settingsFile);
  });
  afterEach(() => {
    process.env.PATH = saved;
    delete process.env.FAKE_CLAUDE_DIR;
    delete process.env.FAKE_CLAUDE_PLUGIN;
  });

  it('adds the plugin and, with Node.js on PATH, the status line', async () => {
    expect(await connectClaude(config, { runCli: true })).toEqual({ statusLine: true, chained: false });
    expect(getBridgeState(config)).toMatchObject({ installed: true, pluginInstalled: true });
  });

  it("leaves the status line out where its command can't run, so the person's own keeps showing", async () => {
    const own = { type: 'command', command: 'echo my-own-line' };
    writeFileSync(settingsFile, JSON.stringify({ statusLine: own }));
    process.env.PATH = '';
    expect(await connectClaude(config, { runCli: true })).toEqual({ statusLine: false, chained: false });
    expect(settings()?.statusLine).toEqual(own);
    expect(getBridgeState(config)).toMatchObject({ installed: false, pluginInstalled: true, otherStatusLine: true });
  });

  it('takes back a status line from an earlier Connect that can no longer run, and restores the one before it', async () => {
    const own = { type: 'command', command: 'echo my-own-line' };
    writeFileSync(settingsFile, JSON.stringify({ statusLine: own }));
    expect(await connectClaude(config, { runCli: true })).toEqual({ statusLine: true, chained: true });
    expect(ours(settings())).toBe(true);
    process.env.PATH = '';
    expect(await connectClaude(config, { runCli: true })).toEqual({ statusLine: false, chained: false });
    expect(settings()?.statusLine).toEqual(own);
  });

  it.runIf(process.platform === 'win32')('does not count the Node.js the app brought, which is never on a shell\'s PATH', async () => {
    const appRoot = tempDir('abm-app-');
    const bundled = path.join(appRoot, 'node');
    mkdirSync(bundled, { recursive: true });
    writeFileSync(path.join(bundled, 'node.exe'), '');
    process.env.PATH = bundled;
    expect(await statusLineCanRun(appRoot)).toBe(false);
    const elsewhere = tempDir('abm-nodejs-');
    writeFileSync(path.join(elsewhere, 'node.exe'), '');
    process.env.PATH = [bundled, elsewhere].join(path.delimiter);
    expect(await statusLineCanRun(appRoot)).toBe(true);
  });

  it('changes nothing when the plugin cannot be installed', async () => {
    process.env.FAKE_CLAUDE_PLUGIN = 'fail';
    expect(await connectClaude(config, { runCli: true })).toMatchObject({ error: expect.stringContaining('Could not register the plugin folder') });
    expect(settings()).toBeNull();
    const own = { model: 'opus', statusLine: { type: 'command', command: 'echo my-own-line' } };
    writeFileSync(settingsFile, JSON.stringify(own));
    expect(await connectClaude(config, { runCli: true })).toHaveProperty('error');
    expect(settings()).toEqual(own);
  });

  it('changes nothing when Claude Code is not installed', async () => {
    process.env.ABM_CLAUDE_PATH = path.join(FIXTURES_DIR, 'missing.mjs');
    clearResolveCache();
    expect(await connectClaude(config, { runCli: true })).toEqual({ error: 'Claude Code is not installed.' });
    expect(settings()).toBeNull();
  });

  it('stops at a settings file it cannot read, before the plugin step', async () => {
    writeFileSync(settingsFile, '{ "model": "opus", // comment\n}');
    await expect(connectClaude(config, { runCli: true })).rejects.toThrow(/not valid JSON/);
    expect(readFileSync(settingsFile, 'utf8')).toBe('{ "model": "opus", // comment\n}');
    expect(existsSync(path.join(path.dirname(settingsFile), 'plugins'))).toBe(false);
  });
});

describe('bridge script', () => {
  it('records only rate limits and prints a compact line', () => {
    const out = runBridge(payload(23.5, 41.2));
    expect(out.status).toBe(0);
    expect(out.stdout).toBe('5h 24% · week 41%');
    const saved = readFileSync(path.join(config.dataDir, 'claude', 'rate-limits.json'), 'utf8');
    expect(saved).not.toContain('secret-session');
    expect(saved).not.toContain('private');
    const data = JSON.parse(saved);
    expect(data.windows.five_hour.used_percentage).toBe(23.5);
    expect(data.windows.seven_day.used_percentage).toBe(41.2);
    expect(data.claudeVersion).toBe('2.1.280');
  });

  it('keeps the last values when a payload has no rate limits, and survives garbage input', () => {
    runBridge(payload(10, 20));
    const noLimits = runBridge({ model: { display_name: 'Sonnet' } });
    expect(noLimits.status).toBe(0);
    expect(noLimits.stdout).toBe('Sonnet');
    const data = JSON.parse(readFileSync(path.join(config.dataDir, 'claude', 'rate-limits.json'), 'utf8'));
    expect(data.windows.five_hour.used_percentage).toBe(10);
    expect(runBridge('not json at all').status).toBe(0);
  });
});

describe('Claude Code plugin support', () => {
  const db = openDb(':memory:');

  it('detects the plugin from enabledPlugins and treats it as connected', async () => {
    writeFileSync(settingsFile, JSON.stringify({ enabledPlugins: { 'ai-bucket-monitor-usage@ai-bucket-monitor': true } }));
    expect(getBridgeState(config)).toMatchObject({ pluginInstalled: true, installed: false });
    const waiting = await claudeAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(waiting.connection).toBe('waiting');
    expect(waiting.connectionDetail).toMatch(/desktop app or terminal/);
  });

  it('shows plugin readings from the desktop app even when the terminal CLI is signed out', async () => {
    process.env.FAKE_CLAUDE_MODE = 'signed_out';
    writeFileSync(settingsFile, JSON.stringify({ enabledPlugins: { 'ai-bucket-monitor-usage@ai-bucket-monitor': true } }));
    const now = new Date().toISOString();
    mkdirSync(path.join(config.dataDir, 'claude'), { recursive: true });
    writeFileSync(
      path.join(config.dataDir, 'claude', 'rate-limits.json'),
      JSON.stringify({
        schema: 1,
        updatedAt: now,
        claudeVersion: '2.1.293',
        source: 'claude-code-plugin',
        windows: { seven_day: { used_percentage: 7, resets_at: Math.floor(Date.now() / 1000) + 86400, observed_at: now } },
      }),
    );
    const r = await claudeAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(r.connection).toBe('connected');
    expect(r.allowances.map((a) => a.usedPercent)).toEqual([7]);
    expect(r.suggestion).toMatchObject({ action: 'signIn', actionLabel: 'Sign in to Claude Code' });
  });

  it('labels readings written by the plugin with their source', async () => {
    writeFileSync(settingsFile, JSON.stringify({ enabledPlugins: { 'ai-bucket-monitor-usage@ai-bucket-monitor': true } }));
    const now = new Date().toISOString();
    mkdirSync(path.join(config.dataDir, 'claude'), { recursive: true });
    writeFileSync(
      path.join(config.dataDir, 'claude', 'rate-limits.json'),
      JSON.stringify({
        schema: 1,
        updatedAt: now,
        claudeVersion: '2.1.293',
        source: 'claude-code-plugin',
        windows: { five_hour: { used_percentage: 12, resets_at: Math.floor(Date.now() / 1000) + 3600, observed_at: now } },
      }),
    );
    const r = await claudeAdapter.refresh({ config, db, manual: true, now: new Date() });
    expect(r.connection).toBe('connected');
    expect(r.allowances[0]).toMatchObject({ id: 'claude.five_hour', usedPercent: 12 });
    expect(r.allowances[0]!.source.name).toBe('Claude Code plugin');
  });
});

describe('Claude adapter', () => {
  const db = openDb(':memory:');
  const ctx = () => ({ config, db, manual: true, now: new Date() });

  it('asks for setup until the bridge is on', async () => {
    process.env.FAKE_CLAUDE_USAGE = 'unavailable';
    const r = await claudeAdapter.refresh(ctx());
    expect(r.connection).toBe('needs_setup');
    expect(r.plan).toBe('Max');
    expect(r.allowances).toEqual([]);
  });

  it('says it is still checking while Claude Code has not answered, and asks for setup only after that', async () => {
    const start = Date.now();
    const first = await claudeAdapter.refresh(ctx());
    expect(first.connection).toBe('checking');
    expect(first.connectionDetail).toMatch(/^Checking Claude Code/);
    clearClaudeUsageCache({ keepLastLive: true });
    expect((await claudeAdapter.refresh({ ...ctx(), now: new Date(start + 4 * 60 * 1000) })).connection).toBe('checking');
    clearClaudeUsageCache({ keepLastLive: true });
    expect((await claudeAdapter.refresh({ ...ctx(), now: new Date(start + 6 * 60 * 1000) })).connection).toBe('needs_setup');
  });

  it('goes straight to live when the check is answered after all', async () => {
    expect((await claudeAdapter.refresh(ctx())).connection).toBe('checking');
    process.env.FAKE_CLAUDE_USAGE = 'ok';
    clearClaudeUsageCache({ keepLastLive: true });
    expect((await claudeAdapter.refresh(ctx())).connection).toBe('connected');
  });

  it('waits for the first reading, then reports verified 5-hour and weekly usage', async () => {
    installBridge(config);
    expect((await claudeAdapter.refresh(ctx())).connection).toBe('waiting');
    runBridge(payload(64, 81));
    const r = await claudeAdapter.refresh(ctx());
    expect(r.connection).toBe('connected');
    expect(r.allowances.map((a) => [a.id, a.usedPercent, a.verification])).toEqual([
      ['claude.five_hour', 64, 'verified'],
      ['claude.seven_day', 81, 'verified'],
    ]);
    expect(r.allowances[0]!.product).toMatch(/shared/);
    expect(r.unsupported.some((u) => /Opus/.test(u.label))).toBe(true);
  });

  it('handles signed-out and API-key Claude Code', async () => {
    process.env.FAKE_CLAUDE_MODE = 'signed_out';
    expect((await claudeAdapter.refresh(ctx())).connection).toBe('signed_out');
    clearClaudeAuthCache();
    process.env.FAKE_CLAUDE_MODE = 'api_key';
    const r = await claudeAdapter.refresh(ctx());
    expect(r.connection).toBe('manual_only');
    expect(r.liveCapable).toBe(false);
  });

  it('reports not installed', async () => {
    process.env.ABM_CLAUDE_PATH = path.join(FIXTURES_DIR, 'missing.mjs');
    const saved = process.env.PATH;
    process.env.PATH = '';
    clearResolveCache();
    invalidateTailscaleStatus();
    try {
      expect((await claudeAdapter.refresh(ctx())).connection).toBe('not_installed');
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe('live Claude usage from Claude Code (get_usage)', () => {
  const db = () => openDb(':memory:');
  const logLines = (file: string) =>
    existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];

  it('reads every window Claude Code reports, with no prompt and without the desktop session variables', async () => {
    process.env.FAKE_CLAUDE_USAGE = 'ok';
    process.env.FAKE_CLAUDE_LOG = path.join(tempDir(), 'claude.log');
    process.env.CLAUDE_CODE_SIMPLE = '1'; // as inside a Claude desktop session
    try {
      const r = await claudeAdapter.refresh({ config, db: db(), manual: true, now: new Date() });
      expect(r.connection).toBe('connected');
      expect(r.plan).toBe('Pro');
      // As in Claude Code's own /usage on Pro: no Sonnet-only, Opus or third-party-app rows.
      expect(r.allowances.map((a) => [a.id, a.usedPercent])).toEqual([
        ['claude.five_hour', 22],
        ['claude.seven_day', 46],
        ['claude.model_fable', 12],
        ['claude.cinder_cove', 40],
        ['claude.extra_usage', 25],
      ]);
      expect(r.allowances.find((a) => a.id === 'claude.extra_usage')).toMatchObject({ unit: 'usd', used: 12.5, total: 50, remaining: 37.5 });
      expect(r.allowances.find((a) => a.id === 'claude.model_fable')?.label).toBe('Weekly · Fable');
      expect(r.allowances.every((a) => a.source.name === 'Claude Code /usage data' && a.verification === 'verified')).toBe(true);
      expect(r.unsupported.map((u) => u.label)).toEqual(['Saved one-time limit resets']);
      // The reply lists a Fable window, so no contradicting "no Fable allowance" note.
      expect(r.info.find((i) => i.label === 'Fable models')).toBeUndefined();
      const log = logLines(process.env.FAKE_CLAUDE_LOG);
      expect(log[0]).toMatchObject({ spawn: true, simpleEnv: null });
      expect((log[0]!.args as string[]).slice(0, 5)).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json']);
      expect(log.slice(1).map((l) => [l.type, l.subtype])).toEqual([
        ['control_request', 'initialize'],
        ['control_request', 'get_usage'],
      ]);
    } finally {
      delete process.env.CLAUDE_CODE_SIMPLE;
    }
  });

  it('shows the Sonnet-only weekly row on Max, as Claude Code does', async () => {
    process.env.FAKE_CLAUDE_USAGE = 'ok';
    process.env.FAKE_CLAUDE_PLAN = 'max';
    try {
      const r = await claudeAdapter.refresh({ config, db: db(), manual: true, now: new Date() });
      expect(r.allowances.map((a) => a.id)).toContain('claude.seven_day_sonnet');
      expect(r.allowances.map((a) => a.id)).not.toContain('claude.seven_day_opus');
    } finally {
      delete process.env.FAKE_CLAUDE_PLAN;
    }
  });

  it("does not present an answer from Claude Code's saved copy as fresh", async () => {
    const d = db();
    process.env.FAKE_CLAUDE_USAGE = 'ok';
    await claudeAdapter.refresh({ config, db: d, manual: true, now: new Date() });
    clearClaudeUsageCache();
    process.env.FAKE_CLAUDE_USAGE = 'saved';
    const r = await claudeAdapter.refresh({ config, db: d, manual: true, now: new Date() });
    expect(r.allowances.length).toBeGreaterThan(0);
    expect(r.allowances.every((a) => a.observedAt === null && /saved copy/.test(a.reason ?? ''))).toBe(true);
  });

  it('keeps the last live reading when a later check fails, instead of older plugin numbers', async () => {
    installBridge(config);
    runBridge(payload(10, 20)); // an older plugin reading
    const d = db();
    process.env.FAKE_CLAUDE_USAGE = 'ok';
    expect((await claudeAdapter.refresh({ config, db: d, manual: true, now: new Date() })).allowances[0]!.usedPercent).toBe(22);
    clearClaudeUsageCache({ keepLastLive: true });
    process.env.FAKE_CLAUDE_USAGE = 'unavailable';
    const failed = await claudeAdapter.refresh({ config, db: d, manual: true, now: new Date() });
    expect(failed.error).toMatch(/Live check failed/);
    expect(failed.allowances).toEqual([]); // the monitor keeps the last live values, marked stale
  });

  it('asks at most every 5 minutes on automatic refreshes', async () => {
    process.env.FAKE_CLAUDE_USAGE = 'ok';
    process.env.FAKE_CLAUDE_LOG = path.join(tempDir(), 'claude.log');
    const d = db();
    await claudeAdapter.refresh({ config, db: d, manual: false, now: new Date() });
    await claudeAdapter.refresh({ config, db: d, manual: false, now: new Date() });
    expect(logLines(process.env.FAKE_CLAUDE_LOG).filter((l) => l.spawn).length).toBe(1);
  });

  it('falls back to the plugin readings when Claude Code has no plan limits to report', async () => {
    process.env.FAKE_CLAUDE_USAGE = 'unavailable';
    installBridge(config);
    runBridge(payload(64, 81));
    const r = await claudeAdapter.refresh({ config, db: db(), manual: true, now: new Date() });
    expect(r.connection).toBe('connected');
    expect(r.allowances.map((a) => a.usedPercent)).toEqual([64, 81]);
    expect(r.sourceDetails.find((x) => x.label === 'Live usage check')?.value).toMatch(/not available/);
    expect(r.unsupported.some((u) => /Opus/.test(u.label))).toBe(true);
  });

  for (const usage of ['spent', 'assistant', 'late-result']) {
    it(`pauses itself if a check ever shows model use (${usage}), until Claude is reconnected`, async () => {
      process.env.FAKE_CLAUDE_USAGE = usage;
      process.env.FAKE_CLAUDE_LOG = path.join(tempDir(), 'claude.log');
      const d = db();
      const first = await claudeAdapter.refresh({ config, db: d, manual: true, now: new Date() });
      expect(kvGet(d, CLAUDE_USAGE_LATCH_KEY)).not.toBeNull();
      expect(first.allowances.some((a) => a.source.name === 'Claude Code /usage data')).toBe(false);
      clearClaudeUsageCache();
      process.env.FAKE_CLAUDE_USAGE = 'ok';
      const second = await claudeAdapter.refresh({ config, db: d, manual: true, now: new Date() });
      expect(second.info.find((i) => i.label === 'Live usage checks')?.value).toBe('Paused');
      expect(logLines(process.env.FAKE_CLAUDE_LOG).filter((l) => l.spawn).length).toBe(1); // not asked again
      kvSet(d, CLAUDE_USAGE_LATCH_KEY, null); // what reconnecting does
      expect((await claudeAdapter.refresh({ config, db: d, manual: true, now: new Date() })).connection).toBe('connected');
    });
  }
});

describe('data folder layout', () => {
  it('bridge creates its folder on demand', () => {
    const fresh = tempDir('abm-fresh-');
    mkdirSync(fresh, { recursive: true });
    const out = spawnSync(process.execPath, [BRIDGE_SCRIPT, '--data', fresh], { input: JSON.stringify(payload(1, 2)), encoding: 'utf8' });
    expect(out.status).toBe(0);
    expect(existsSync(path.join(fresh, 'claude', 'rate-limits.json'))).toBe(true);
  });
});

describe.runIf(process.platform === 'win32')('finding Claude Code', () => {
  const saved = { PATH: process.env.PATH, USERPROFILE: process.env.USERPROFILE };
  let installed: string;

  beforeEach(() => {
    const home = tempDir('abm-home-');
    installed = path.join(home, '.local', 'bin', 'claude.exe');
    mkdirSync(path.dirname(installed), { recursive: true });
    writeFileSync(installed, '');
    delete process.env.ABM_CLAUDE_PATH;
    process.env.USERPROFILE = home;
    process.env.PATH = '';
    clearResolveCache();
  });
  afterEach(() => {
    process.env.PATH = saved.PATH;
    process.env.USERPROFILE = saved.USERPROFILE;
  });

  it("uses the native installer's folder when that folder is not on PATH", async () => {
    expect((await resolveClaudeCli())?.file).toBe(installed);
  });

  it('prefers PATH', async () => {
    const folder = tempDir('abm-path-');
    const onPath = path.join(folder, 'claude.exe');
    writeFileSync(onPath, '');
    process.env.PATH = folder;
    // Real paths: the temporary folder may be named in its short form (CI: RUNNER~1).
    const found = await resolveClaudeCli();
    expect(found).not.toBeNull();
    expect(realpathSync.native(found!.file)).toBe(realpathSync.native(onPath));
  });

  // A Windows user folder is named after the person: C:\Users\José Müller. Tools install under it.
  const PERSON_FOLDERS = ['José Müller', 'Łukasz', 'Иван', '田中'];

  it.each(PERSON_FOLDERS)('finds it on PATH in a folder named %s', async (name) => {
    rmSync(installed);
    const folder = path.join(tempDir('abm-path-'), name, '.local', 'bin');
    mkdirSync(folder, { recursive: true });
    const onPath = path.join(folder, 'claude.exe');
    writeFileSync(onPath, '');
    process.env.PATH = folder;
    const found = await resolveClaudeCli();
    expect(found).not.toBeNull();
    expect(existsSync(found!.file)).toBe(true);
    expect(realpathSync.native(found!.file)).toBe(realpathSync.native(onPath));
  });

  it('searches the absolute folders on PATH only, never the working folder', async () => {
    rmSync(installed);
    const folder = tempDir('abm-path-');
    writeFileSync(path.join(folder, 'claude.exe'), '');
    const cwd = process.cwd();
    process.chdir(folder);
    try {
      for (const value of ['', '.', ';;', `.${path.delimiter}`, path.relative(path.dirname(folder), folder)]) {
        process.env.PATH = value;
        clearResolveCache();
        expect(await resolveClaudeCli(), `PATH=${JSON.stringify(value)}`).toBeNull();
      }
    } finally {
      process.chdir(cwd);
    }
  });

  it('never falls back from ABM_CLAUDE_PATH', async () => {
    process.env.ABM_CLAUDE_PATH = path.join(FIXTURES_DIR, 'missing.exe');
    expect(await resolveClaudeCli()).toBeNull();
  });

  describe('installed with npm, which puts only shims on PATH', () => {
    const npmFolder = (entry: string) => {
      const folder = tempDir('abm-npm-');
      for (const shim of ['claude', 'claude.cmd', 'claude.ps1']) writeFileSync(path.join(folder, shim), '');
      const file = path.join(folder, 'node_modules', '@anthropic-ai', 'claude-code', entry);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, '');
      process.env.PATH = folder;
      rmSync(installed);
      return file;
    };

    it('runs the native program of the current package', async () => {
      const file = npmFolder('bin/claude.exe');
      const found = await resolveClaudeCli();
      expect(found?.prefixArgs).toEqual([]);
      expect(realpathSync.native(found!.file)).toBe(realpathSync.native(file));
    });

    it('runs cli.js with Node for an older package', async () => {
      const file = npmFolder('cli.js');
      const found = await resolveClaudeCli();
      expect(found?.file).toBe(process.execPath);
      expect(realpathSync.native(found!.prefixArgs[0]!)).toBe(realpathSync.native(file));
    });

    it.each(PERSON_FOLDERS)("finds the shims in npm's folder under a user folder named %s", async (name) => {
      rmSync(installed);
      const folder = path.join(tempDir('abm-npm-'), name, 'AppData', 'Roaming', 'npm');
      const file = path.join(folder, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      mkdirSync(path.dirname(file), { recursive: true });
      for (const shim of ['claude', 'claude.cmd', 'claude.ps1']) writeFileSync(path.join(folder, shim), '');
      writeFileSync(file, '');
      process.env.PATH = folder;
      const found = await resolveClaudeCli();
      expect(found?.prefixArgs).toEqual([]);
      expect(realpathSync.native(found!.file)).toBe(realpathSync.native(file));
    });
  });

  it('looks again when Refresh is pressed, without waiting for the remembered answer to run out', async () => {
    rmSync(installed);
    expect(await resolveClaudeCli()).toBeNull();
    writeFileSync(installed, '');
    expect(await resolveClaudeCli()).toBeNull();
    const s = await startTestServer();
    try {
      await (await setupAndLogin(s)).post('/api/refresh');
      expect((await resolveClaudeCli())?.file).toBe(installed);
    } finally {
      await s.close();
    }
  });
});

describe('Disconnect removes what Connect added', () => {
  const claudeDir = () => path.dirname(settingsFile);
  const settings = () => JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, unknown>;
  const json = (name: string) => JSON.parse(readFileSync(path.join(claudeDir(), 'plugins', name), 'utf8')) as Record<string, Record<string, unknown>>;

  beforeEach(() => {
    process.env.FAKE_CLAUDE_DIR = claudeDir();
  });
  afterEach(() => {
    delete process.env.FAKE_CLAUDE_DIR;
    delete process.env.FAKE_CLAUDE_PLUGIN;
  });

  it("removes the plugin and its marketplace, and keeps the user's own", async () => {
    const own = { model: 'opus', enabledPlugins: { 'other@market': true }, extraKnownMarketplaces: { market: { source: { source: 'github' } } } };
    writeFileSync(settingsFile, JSON.stringify(own));
    expect(await installPlugin()).toBeNull();
    expect(getBridgeState(config).pluginInstalled).toBe(true);
    expect(registeredMarketplaceDir(config)).not.toBeNull();

    await removePlugin(config, { runCli: true });
    expect(settings()).toEqual(own);
    expect(registeredMarketplaceDir(config)).toBeNull();
  });

  it('leaves no empty keys behind', async () => {
    expect(await installPlugin()).toBeNull();
    await removePlugin(config, { runCli: true });
    expect(settings()).toEqual({});
  });

  it("still removes everything when Claude Code's CLI fails", async () => {
    expect(await installPlugin()).toBeNull();
    process.env.FAKE_CLAUDE_PLUGIN = 'fail';
    await removePlugin(config, { runCli: true });
    expect(settings()).toEqual({});
    expect(json('known_marketplaces.json')).toEqual({});
    expect(json('installed_plugins.json').plugins).toEqual({});
  });

  it("still works when Claude Code's CLI has gone", async () => {
    expect(await installPlugin()).toBeNull();
    process.env.ABM_CLAUDE_PATH = path.join(FIXTURES_DIR, 'missing.mjs');
    clearResolveCache();
    const saved = process.env.PATH;
    process.env.PATH = '';
    try {
      await removePlugin(config, { runCli: true });
    } finally {
      process.env.PATH = saved;
    }
    expect(settings()).toEqual({});
    expect(json('known_marketplaces.json')).toEqual({});
    expect(json('installed_plugins.json').plugins).toEqual({});
  });

  it('copes with a second Disconnect, and leaves a key that was never its own', async () => {
    writeFileSync(settingsFile, JSON.stringify({ enabledPlugins: {} }));
    await removePlugin(config, { runCli: true });
    expect(settings()).toEqual({ enabledPlugins: {} });
  });
});
