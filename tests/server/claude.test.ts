import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig, type AppConfig } from '../../server/config.ts';
import { openDb } from '../../server/db.ts';
import { clearResolveCache } from '../../server/lib/exec.ts';
import { claudeAdapter, clearClaudeAuthCache } from '../../server/providers/claude.ts';
import { BRIDGE_SCRIPT, getBridgeState, installBridge, uninstallBridge } from '../../server/providers/claudeBridge.ts';
import { FIXTURES_DIR, tempDir } from '../helpers.ts';

let config: AppConfig;
let settingsFile: string;

beforeEach(() => {
  const claudeDir = tempDir('abm-claude-');
  config = loadConfig({ dataDir: tempDir('abm-data-'), claudeConfigDir: claudeDir, fixtureScenario: null, disableProviderProcesses: false });
  settingsFile = path.join(claudeDir, 'settings.json');
  process.env.ABM_CLAUDE_PATH = path.join(FIXTURES_DIR, 'fake-claude.mjs');
  clearResolveCache();
  clearClaudeAuthCache();
});
afterEach(() => {
  delete process.env.ABM_CLAUDE_PATH;
  delete process.env.FAKE_CLAUDE_MODE;
  clearResolveCache();
  clearClaudeAuthCache();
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
  it.skipIf(process.platform !== 'win32')('runs a chained PowerShell status line with PowerShell', () => {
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
    expect(r.info.find((i) => i.label === 'Claude Code in terminals')?.value).toBe('Signed out');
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
    const r = await claudeAdapter.refresh(ctx());
    expect(r.connection).toBe('needs_setup');
    expect(r.plan).toBe('Max');
    expect(r.allowances).toEqual([]);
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
    try {
      expect((await claudeAdapter.refresh(ctx())).connection).toBe('not_installed');
    } finally {
      process.env.PATH = saved;
    }
  });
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
