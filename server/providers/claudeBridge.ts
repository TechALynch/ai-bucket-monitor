import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { APP_ROOT, dataPaths, ensureDir, type AppConfig } from '../config.ts';
import { findOnPath, resolveClaudeCli, runCommand } from '../lib/exec.ts';

// Installs / removes the Claude Code status-line bridge. Claude Code passes a documented JSON
// payload (including `rate_limits`) to the configured `statusLine` command on stdin; the bridge
// records the rate limits to a local file and prints a status line. Any status line the user
// already had is preserved and chained, and restored on disconnect.

export const BRIDGE_SCRIPT = path.join(APP_ROOT, 'bridge', 'claude-statusline.mjs');
/**
 * The exact shape of the command this app writes (see bridgeCommand), so another tool's status
 * line that happens to use the same file name is never mistaken for ours.
 */
const OUR_COMMAND = /^node "([^"]*[\\/]bridge[\\/]claude-statusline\.mjs)" --data "[^"]*"$/;

const fwd = (p: string) => p.replace(/\\/g, '/');

/** Characters that would change the meaning of the double-quoted status-line command in a shell. */
const UNSAFE_PATH = /["`$%!]/;

export function bridgeCommand(config: AppConfig): string {
  for (const p of [BRIDGE_SCRIPT, config.dataDir]) {
    if (UNSAFE_PATH.test(p)) {
      throw new Error(`The folder path "${p}" contains a character (" \` $ % !) that can't be used safely in Claude Code's status line. Move the app or data folder to a plainer path.`);
    }
  }
  return `node "${fwd(BRIDGE_SCRIPT)}" --data "${fwd(config.dataDir)}"`;
}

export function claudeSettingsPath(config: AppConfig): string {
  return path.join(config.claudeConfigDir, 'settings.json');
}

interface StatusLineConfig {
  type?: string;
  command?: string;
  padding?: number;
  [key: string]: unknown;
}

/**
 * A JSON file's text without the byte-order mark some editors and Windows PowerShell's
 * `Set-Content -Encoding UTF8` put in front: JSON.parse refuses it, and the file looks fine to its owner.
 */
function readJsonText(file: string): string {
  return readFileSync(file, 'utf8').replace(/^﻿/, '');
}

function readSettings(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  const raw = readJsonText(file);
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error(`${file} is not valid JSON, so it was left unchanged. Fix the file and try again.`);
  }
}

function writeSettings(file: string, settings: Record<string, unknown>): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.abm-${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  try {
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* already gone */
    }
    throw err;
  }
}

const KEEP_BACKUPS = 10;

const REDACTED = '[removed by AI Bucket Monitor]';
/** Settings keys whose values can be or produce credentials. */
const SECRET_KEYS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper'];

/** A copy of Claude Code's settings without values that can hold credentials. Exported for tests. */
export function redactSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...settings };
  if (out.env && typeof out.env === 'object' && !Array.isArray(out.env)) {
    out.env = Object.fromEntries(Object.keys(out.env as Record<string, unknown>).map((k) => [k, REDACTED]));
  }
  for (const k of SECRET_KEYS) if (k in out) out[k] = REDACTED;
  return out;
}

function backupSettings(config: AppConfig, file: string): string | null {
  if (!existsSync(file)) return null;
  const dir = ensureDir(dataPaths(config.dataDir).backupsDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(dir, `claude-settings-${stamp}.json`);
  // The app only ever changes `statusLine` and the plugin's entries, so the copy never needs the values
  // Claude Code may hold credentials in (`env`, the key and credential helpers): those are replaced.
  // A file that isn't valid JSON is copied as it is, so it can still be restored.
  try {
    const settings = JSON.parse(readJsonText(file)) as Record<string, unknown>;
    writeFileSync(dest, `${JSON.stringify(redactSettings(settings), null, 2)}\n`);
  } catch {
    copyFileSync(file, dest);
  }
  // Keep only the newest few copies.
  const old = readdirSync(dir)
    .filter((n) => /^claude-settings-.*\.json$/.test(n))
    .sort()
    .slice(0, -KEEP_BACKUPS);
  for (const n of old) {
    try {
      unlinkSync(path.join(dir, n));
    } catch {
      /* ignore */
    }
  }
  return dest;
}

export function isOurStatusLine(statusLine: unknown): boolean {
  const cmd = (statusLine as StatusLineConfig | undefined)?.command;
  return typeof cmd === 'string' && OUR_COMMAND.test(cmd.trim());
}

export interface BridgeState {
  /** The status-line bridge (terminal sessions) is configured. */
  installed: boolean;
  /** The Claude Code plugin (desktop app and terminal) is installed and enabled. */
  pluginInstalled: boolean;
  /** A different status line is configured (will be chained if the bridge is enabled). */
  otherStatusLine: boolean;
  settingsPath: string;
  settingsError: string | null;
}

// The Claude Code plugin shipped in ./claude-plugin. Mods run in the desktop app's Code tab
// as well as the terminal, which a status-line command does not.
export const PLUGIN_MARKETPLACE_DIR = path.join(APP_ROOT, 'claude-plugin');
export const PLUGIN_ID = 'ai-bucket-monitor-usage@ai-bucket-monitor';

export function getBridgeState(config: AppConfig): BridgeState {
  const file = claudeSettingsPath(config);
  try {
    const settings = readSettings(file);
    const sl = settings.statusLine as StatusLineConfig | undefined;
    const enabled = settings.enabledPlugins as Record<string, unknown> | undefined;
    return {
      installed: isOurStatusLine(sl),
      pluginInstalled: Boolean(enabled && enabled[PLUGIN_ID] === true),
      otherStatusLine: Boolean(sl && !isOurStatusLine(sl)),
      settingsPath: file,
      settingsError: null,
    };
  } catch (err) {
    return { installed: false, pluginInstalled: false, otherStatusLine: false, settingsPath: file, settingsError: (err as Error).message };
  }
}

/**
 * Installs the plugin with Claude Code's own CLI, at user scope, from the local marketplace
 * folder in this app. Returns an error message, or null on success.
 */
export async function installPlugin(): Promise<string | null> {
  const cli = await resolveClaudeCli();
  if (!cli) return 'Claude Code is not installed.';
  const add = await runCommand(cli, ['plugin', 'marketplace', 'add', PLUGIN_MARKETPLACE_DIR], 60000);
  if (add.code !== 0 && !/already/i.test(add.stdout + add.stderr)) {
    return `Could not register the plugin folder: ${(add.stderr || add.stdout).trim().slice(0, 300)}`;
  }
  const inst = await runCommand(cli, ['plugin', 'install', PLUGIN_ID, '--scope', 'user', '--json'], 60000);
  if (inst.code !== 0 && !/already/i.test(inst.stdout + inst.stderr)) {
    return `Could not install the Claude Code plugin: ${(inst.stderr || inst.stdout).trim().slice(0, 300)}`;
  }
  return null;
}

const MARKETPLACE_NAME = 'ai-bucket-monitor';

/** The keys of Claude Code's settings that hold this app's plugin, and the entry it adds to each. */
const PLUGIN_SETTINGS: [key: string, entry: string][] = [
  ['enabledPlugins', PLUGIN_ID],
  ['extraKnownMarketplaces', MARKETPLACE_NAME],
];

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Removes one entry from a JSON file of Claude Code's: from the top level, or from `inKey` in it. */
function deleteJsonEntry(file: string, name: string, inKey?: string): void {
  if (!existsSync(file)) return;
  try {
    const json = JSON.parse(readJsonText(file)) as Record<string, unknown>;
    const holder = inKey ? json[inKey] : json;
    if (!isRecord(holder) || !(name in holder)) return;
    delete holder[name];
    writeSettings(file, json);
  } catch {
    /* not ours to repair: Claude Code reports a damaged file itself */
  }
}

/**
 * Removes the plugin and its marketplace with Claude Code's own CLI, then what that leaves behind:
 * `plugin uninstall` keeps an empty `enabledPlugins` and the marketplace, and `marketplace remove`
 * keeps an empty `extraKnownMarketplaces`. The entries are removed from the files directly either
 * way, so a CLI that is missing, failing or hung (or `runCli` off) doesn't leave anything pointing
 * at this app's folder after an uninstall.
 */
export async function removePlugin(config: AppConfig, opts: { runCli: boolean }): Promise<void> {
  const file = claudeSettingsPath(config);
  const before = readSettings(file);
  // Empty keys are removed only when this app's entries were there, so a user's own are left alone.
  const ours = PLUGIN_SETTINGS.some(([key, entry]) => isRecord(before[key]) && entry in before[key]);

  const cli = opts.runCli ? await resolveClaudeCli() : null;
  if (cli) {
    const rm = await runCommand(cli, ['plugin', 'uninstall', PLUGIN_ID, '--json'], 60000);
    if (!rm.timedOut) await runCommand(cli, ['plugin', 'marketplace', 'remove', MARKETPLACE_NAME], 60000);
  }

  if (ours) {
    const settings = readSettings(file);
    let changed = false;
    for (const [key, entry] of PLUGIN_SETTINGS) {
      const value = settings[key];
      if (!isRecord(value)) continue;
      if (entry in value) {
        delete value[entry];
        changed = true;
      }
      if (Object.keys(value).length === 0) {
        delete settings[key];
        changed = true;
      }
    }
    if (changed) {
      backupSettings(config, file);
      writeSettings(file, settings);
    }
  }
  const pluginsDir = path.join(config.claudeConfigDir, 'plugins');
  deleteJsonEntry(path.join(pluginsDir, 'known_marketplaces.json'), MARKETPLACE_NAME);
  deleteJsonEntry(path.join(pluginsDir, 'installed_plugins.json'), PLUGIN_ID, 'plugins');
}

/** Where Claude Code thinks this app's plugin folder is, or null when it is not registered. */
export function registeredMarketplaceDir(config: AppConfig): string | null {
  const file = path.join(config.claudeConfigDir, 'plugins', 'known_marketplaces.json');
  if (!existsSync(file)) return null;
  try {
    const all = JSON.parse(readJsonText(file)) as Record<string, { installLocation?: string; source?: { path?: string } }>;
    const entry = all[MARKETPLACE_NAME];
    return entry?.source?.path ?? entry?.installLocation ?? null;
  } catch {
    return null;
  }
}

const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/**
 * Keeps this app's own Claude Code integration pointing at the folder it now lives in (after
 * the app folder is moved or renamed). Only touches the status line and plugin this app
 * installed; returns a description of each repair made.
 */
export async function repairClaudeIntegration(config: AppConfig): Promise<string[]> {
  const repairs: string[] = [];
  const file = claudeSettingsPath(config);
  let settings: Record<string, unknown>;
  try {
    settings = readSettings(file);
  } catch {
    return repairs; // invalid settings JSON: never touch it
  }
  // Only repair what is actually broken (the folder it points at is gone), so a second copy of
  // the app (a clone, a worktree) never takes over the owner's working integration.
  const sl = settings.statusLine as StatusLineConfig | undefined;
  const scriptInCommand = typeof sl?.command === 'string' ? OUR_COMMAND.exec(sl.command.trim())?.[1] : undefined;
  if (isOurStatusLine(sl) && scriptInCommand && !existsSync(scriptInCommand)) {
    // A problem here (e.g. a new folder path that can't be used in a command) must not stop the
    // plugin repair below, which is the main live source.
    try {
      const command = bridgeCommand(config);
      if (sl!.command !== command) {
        backupSettings(config, file);
        settings.statusLine = { ...sl, command };
        writeSettings(file, settings);
        repairs.push('Claude Code status line now points at the current app folder');
      }
    } catch (err) {
      repairs.push(`Claude Code status line could not be re-pointed: ${(err as Error).message}`);
    }
  }

  const registered = registeredMarketplaceDir(config);
  const enabled = (settings.enabledPlugins as Record<string, unknown> | undefined)?.[PLUGIN_ID] === true;
  if (registered && !existsSync(registered) && !samePath(registered, PLUGIN_MARKETPLACE_DIR)) {
    const cli = await resolveClaudeCli();
    if (cli) {
      await runCommand(cli, ['plugin', 'marketplace', 'remove', MARKETPLACE_NAME], 60000);
      // Re-register the folder; reinstall the plugin only if it was enabled before.
      const error = enabled
        ? await installPlugin()
        : (await runCommand(cli, ['plugin', 'marketplace', 'add', PLUGIN_MARKETPLACE_DIR], 60000)).code === 0
          ? null
          : 'marketplace add failed';
      repairs.push(error ? `Claude Code plugin could not be re-registered: ${error}` : 'Claude Code plugin re-registered from the current app folder');
    }
  }
  return repairs;
}

export function installBridge(config: AppConfig): { backup: string | null; chained: boolean } {
  const file = claudeSettingsPath(config);
  const settings = readSettings(file);
  const paths = dataPaths(config.dataDir);
  ensureDir(paths.claudeDir);
  const existing = settings.statusLine as StatusLineConfig | undefined;
  let chained = false;
  if (existing && !isOurStatusLine(existing)) {
    writeFileSync(paths.claudeChain, JSON.stringify({ savedAt: new Date().toISOString(), statusLine: existing }, null, 2));
    chained = existing.type === 'command' && typeof existing.command === 'string';
  }
  const backup = backupSettings(config, file);
  settings.statusLine = { type: 'command', command: bridgeCommand(config), padding: 0 };
  writeSettings(file, settings);
  return { backup, chained };
}

export function uninstallBridge(config: AppConfig): { backup: string | null; restored: boolean } {
  const file = claudeSettingsPath(config);
  const settings = readSettings(file);
  const paths = dataPaths(config.dataDir);
  if (!isOurStatusLine(settings.statusLine)) return { backup: null, restored: false };
  const backup = backupSettings(config, file);
  let restored = false;
  if (existsSync(paths.claudeChain)) {
    try {
      const saved = JSON.parse(readFileSync(paths.claudeChain, 'utf8')) as { statusLine?: StatusLineConfig };
      if (saved.statusLine) {
        settings.statusLine = saved.statusLine;
        restored = true;
      }
    } catch {
      /* fall through to removal */
    }
  }
  if (!restored) delete settings.statusLine;
  writeSettings(file, settings);
  // Only forget the saved status line once settings.json has been written successfully.
  try {
    if (existsSync(paths.claudeChain)) unlinkSync(paths.claudeChain);
  } catch {
    /* ignore */
  }
  return { backup, restored };
}

/**
 * Whether the shell that runs a status line will find `node`: some Node.js on PATH other than the
 * runtime this app brought. An installed copy keeps its own Node.js in its program folder and never
 * puts it on PATH, so on a PC without Node.js the status-line command cannot start.
 */
export async function statusLineCanRun(appRoot: string = APP_ROOT): Promise<boolean> {
  const own = (path.join(appRoot, 'node') + path.sep).toLowerCase();
  return (await findOnPath('node')).some((file) => !file.toLowerCase().startsWith(own));
}

/**
 * Connect. The plugin comes first: it reads usage in the desktop app and in terminal sessions, and
 * when it cannot be installed nothing is changed. The status line is an extra for terminal
 * sessions. Where its command could not run, or the folder paths can't be written into it safely,
 * it is left out (and one from an earlier Connect is taken back, which restores the status line the
 * person had before): a command that fails would hide their own status line, which the bridge runs.
 */
export async function connectClaude(config: AppConfig, opts: { runCli: boolean }): Promise<{ error: string } | { statusLine: boolean; chained: boolean }> {
  // An unreadable settings file stops everything here, before anything is changed.
  readSettings(claudeSettingsPath(config));
  if (opts.runCli) {
    const pluginError = await installPlugin();
    if (pluginError) return { error: pluginError };
  }
  let usable = await statusLineCanRun();
  if (usable) {
    try {
      bridgeCommand(config);
    } catch {
      usable = false;
    }
  }
  if (!usable) {
    uninstallBridge(config);
    return { statusLine: false, chained: false };
  }
  return { statusLine: true, chained: installBridge(config).chained };
}

export interface BridgeWindow {
  used_percentage: number;
  resets_at: number | null;
  observed_at: string;
}

export interface BridgeData {
  schema: number;
  updatedAt: string;
  claudeVersion: string | null;
  /** 'claude-code-plugin' when written by the plugin; absent when written by the status line. */
  source?: string;
  windows: Record<string, BridgeWindow>;
}

export function readBridgeData(config: AppConfig): BridgeData | null {
  const file = dataPaths(config.dataDir).claudeRateLimits;
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as BridgeData;
    if (!data || typeof data !== 'object' || typeof data.windows !== 'object') return null;
    return data;
  } catch {
    return null;
  }
}

export function readBridgeLastRun(config: AppConfig): { ranAt: string; hadRateLimits: boolean; claudeVersion: string | null } | null {
  const file = dataPaths(config.dataDir).claudeLastRun;
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
