#!/usr/bin/env node
// AI Bucket Monitor — Claude Code status-line bridge.
//
// Claude Code runs this command and passes its documented status-line JSON on stdin
// (https://code.claude.com/docs/en/statusline). We keep only `rate_limits` (5-hour and
// 7-day usage percentages + reset times) and write them to the monitor's data folder.
// Nothing else from the payload is stored, and nothing is sent over the network.
//
// If you had a status line before enabling the bridge, it is run with the same input, by the
// same shell Claude Code uses (on Windows: Git Bash, or PowerShell without it), and its output is
// shown unchanged.
// Otherwise, or if it prints nothing, a compact usage line is printed.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const dataDir = path.resolve(
  argValue('--data') ||
    (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'AIBucketMonitor') : path.join(import.meta.dirname, '..', 'data')),
);
const claudeDir = path.join(dataDir, 'claude');
const limitsFile = path.join(claudeDir, 'rate-limits.json');
const lastRunFile = path.join(claudeDir, 'statusline-last-run.json');
const chainFile = path.join(claudeDir, 'previous-statusline.json');

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  try {
    renameSync(tmp, file);
  } catch {
    // Another session may be writing at the same moment; a plain write is fine as a fallback.
    writeFileSync(file, JSON.stringify(value, null, 2));
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

const raw = readStdin();
let input = null;
try {
  input = JSON.parse(raw);
} catch {
  input = null;
}

try {
  if (!existsSync(claudeDir)) mkdirSync(claudeDir, { recursive: true });
  const now = new Date().toISOString();
  const rl = input && typeof input.rate_limits === 'object' ? input.rate_limits : null;
  const version = input && typeof input.version === 'string' ? input.version : null;
  writeJsonAtomic(lastRunFile, { ranAt: now, hadRateLimits: Boolean(rl), claudeVersion: version });

  if (rl) {
    const previous = readJson(limitsFile);
    const windows = previous && typeof previous.windows === 'object' ? { ...previous.windows } : {};
    for (const key of ['five_hour', 'seven_day', 'spend_limit']) {
      const w = rl[key];
      if (w && isNum(w.used_percentage)) {
        windows[key] = {
          used_percentage: w.used_percentage,
          resets_at: isNum(w.resets_at) ? w.resets_at : null,
          observed_at: now,
        };
      }
    }
    writeJsonAtomic(limitsFile, { schema: 1, updatedAt: now, claudeVersion: version, windows });
  }
} catch {
  // Never break Claude Code's status line because of the monitor.
}

/**
 * Claude Code on Windows runs status-line commands with Git Bash, so a chained command written
 * for bash must run there too (not cmd.exe). Never the WSL bash in System32.
 */
function findGitBash() {
  const candidates = [];
  if (process.env.CLAUDE_CODE_GIT_BASH_PATH) candidates.push(process.env.CLAUDE_CODE_GIT_BASH_PATH);
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, 'git.exe'))) candidates.push(path.join(dir, '..', 'bin', 'bash.exe'));
  }
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
    if (root) candidates.push(path.join(root, 'Git', 'bin', 'bash.exe'));
  }
  const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32').toLowerCase();
  return candidates.map((c) => path.resolve(c)).find((c) => existsSync(c) && !c.toLowerCase().startsWith(system32)) || null;
}

function runChained(prev) {
  const opts = { input: raw, encoding: 'utf8', timeout: 5000, windowsHide: true };
  if (process.platform === 'win32') {
    // Like Claude Code: Git Bash when it is installed, otherwise PowerShell.
    const bash = prev.shell === 'powershell' ? null : findGitBash();
    if (bash) return spawnSync(bash, ['-c', prev.command], opts);
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', prev.command], opts);
  }
  return spawnSync(prev.command, { ...opts, shell: true });
}

// Output: chain to the user's previous status line when there was one.
const chain = readJson(chainFile);
const prev = chain && chain.statusLine;
let printed = false;
if (prev && prev.type === 'command' && typeof prev.command === 'string' && prev.command.trim()) {
  const res = runChained(prev);
  if (res.stdout) {
    process.stdout.write(res.stdout);
    printed = true;
  }
}
if (printed) {
  // The previous status line handled it.
} else if (input && input.rate_limits) {
  const fmt = (w) => (w && isNum(w.used_percentage) ? `${Math.round(w.used_percentage)}%` : '—');
  process.stdout.write(`5h ${fmt(input.rate_limits.five_hour)} · week ${fmt(input.rate_limits.seven_day)}`);
} else if (input && input.model && input.model.display_name) {
  process.stdout.write(String(input.model.display_name));
}
