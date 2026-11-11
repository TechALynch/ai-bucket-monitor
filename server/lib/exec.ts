import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const isWindows = process.platform === 'win32';

// Windows looks in the current folder before PATH, so system tools are named by absolute path
// and child processes start in the home folder, never in the (possibly synced) app folder.
const SYSTEM32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const sys = (exe: string) => (isWindows ? path.join(SYSTEM32, exe) : exe);
export const POWERSHELL = path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/**
 * The environment for a Windows PowerShell (5.1) child process. PowerShell 7 puts its own module
 * folders on PSModulePath, and a Windows PowerShell started from it (a PowerShell 7 terminal, or a
 * GitHub Actions step) would pick up PowerShell 7's built-in modules and fail, for example "The
 * 'Get-Acl' command was found in the module 'Microsoft.PowerShell.Security', but the module could not
 * be loaded". Without PSModulePath, Windows PowerShell uses its own default module folders.
 */
export function windowsPowerShellEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  return env;
}

export interface ResolvedCommand {
  /** Executable to spawn. */
  file: string;
  /** Arguments that must precede the caller's arguments (e.g. a JS entry point). */
  prefixArgs: string[];
  /** Human-readable location, for the data-source details panel. */
  display: string;
}

const cache = new Map<string, { at: number; value: ResolvedCommand | null }>();
const CACHE_MS = 5 * 60 * 1000;

/**
 * Every program called `name` in a PATH folder, in PATH order (Windows). The folders are read from
 * this process's own environment, which is Unicode: where.exe prints in the console's code page,
 * so a folder such as C:\Users\José Müller came back garbled and the tool could not be started.
 * Only absolute folders are searched: an empty or relative entry means the working folder, where a
 * file dropped by something else would win.
 */
function onWindowsPath(name: string): string[] {
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.startsWith('.'));
  const found: string[] = [];
  const seen = new Set<string>();
  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    const folder = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!folder || !path.isAbsolute(folder)) continue;
    for (const ext of extensions) {
      const file = path.join(folder, name + ext);
      const key = file.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (statSync(file).isFile()) found.push(file);
      } catch {
        /* not in this folder */
      }
    }
  }
  return found;
}

/** Every program called `name` that PATH leads to, in PATH order. */
export function findOnPath(name: string): Promise<string[]> {
  return which(name);
}

function which(name: string): Promise<string[]> {
  if (isWindows) return Promise.resolve(onWindowsPath(name));
  return new Promise((resolve) => {
    execFile('which', ['-a', name], { windowsHide: true, timeout: 5000, cwd: homedir() }, (err, stdout) => {
      if (err) return resolve([]);
      resolve(
        stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
      );
    });
  });
}

/**
 * Finds a CLI on PATH without using a shell. npm-installed CLIs on Windows are `.cmd`
 * shims; for those we run what the shim points at: the package's own .exe, or its JS entry
 * point with this Node binary.
 */
export async function resolveCli(
  name: string,
  opts: { envOverride?: string; npmEntry?: string | string[]; fallbacks?: string[] } = {},
): Promise<ResolvedCommand | null> {
  const key = `${name}|${opts.envOverride ? process.env[opts.envOverride] ?? '' : ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  let value: ResolvedCommand | null = null;
  const override = opts.envOverride ? process.env[opts.envOverride] : undefined;
  if (override) {
    // An explicit override is used as given, or not at all (no silent fallback to PATH).
    value = !existsSync(override)
      ? null
      : override.endsWith('.js') || override.endsWith('.mjs')
        ? { file: process.execPath, prefixArgs: [override], display: override }
        : { file: override, prefixArgs: [], display: override };
  } else {
    const candidates = await which(name);
    for (const c of candidates) {
      const lower = c.toLowerCase();
      if (!isWindows || lower.endsWith('.exe')) {
        value = { file: c, prefixArgs: [], display: c };
        break;
      }
      if (lower.endsWith('.cmd') && opts.npmEntry) {
        const entry = [opts.npmEntry]
          .flat()
          .map((e) => path.join(path.dirname(c), 'node_modules', ...e.split('/')))
          .find((e) => existsSync(e));
        if (entry) {
          value = entry.endsWith('.exe') ? { file: entry, prefixArgs: [], display: c } : { file: process.execPath, prefixArgs: [entry], display: c };
          break;
        }
      }
    }
    // Installers that put the CLI on PATH only for new processes: look where they install it.
    if (!value) {
      const found = (opts.fallbacks ?? []).find((p) => existsSync(p));
      if (found) value = { file: found, prefixArgs: [], display: found };
    }
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * Claude Code: on PATH, or in the folder its native installer uses, which is not always on PATH.
 * The npm package runs a native claude.exe now, and cli.js in older versions.
 */
export function resolveClaudeCli(): Promise<ResolvedCommand | null> {
  return resolveCli('claude', {
    envOverride: 'ABM_CLAUDE_PATH',
    npmEntry: ['@anthropic-ai/claude-code/bin/claude.exe', '@anthropic-ai/claude-code/cli.js'],
    fallbacks: isWindows ? [path.join(process.env.USERPROFILE ?? homedir(), '.local', 'bin', 'claude.exe')] : [],
  });
}

export function clearResolveCache(): void {
  cache.clear();
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs a command (no shell) and collects output, with a hard timeout. */
export function runCommand(cmd: ResolvedCommand, args: string[], timeoutMs = 15000, opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd.file, [...cmd.prefixArgs, ...args], {
      windowsHide: true,
      cwd: opts.cwd ?? homedir(),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: opts.env ?? { ...process.env, NO_COLOR: '1' },
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const limit = 2 * 1024 * 1024;
    child.stdout!.on('data', (d) => {
      if (stdout.length < limit) stdout += d.toString();
    });
    child.stderr!.on('data', (d) => {
      if (stderr.length < limit) stderr += d.toString();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: stderr + String(err), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/** Kills a process and its children (npm shims spawn the real binary as a child). */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (isWindows) {
    execFile(sys('taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, cwd: homedir() }, () => {});
  } else {
    child.kill('SIGTERM');
  }
}

export type SignInFlow = 'claude' | 'openai' | 'gemini' | 'grok';

// Fixed PowerShell scripts, one per provider. Nothing from a request is ever interpolated.
const SIGN_IN_SCRIPTS: Record<SignInFlow, string> = {
  claude: [
    `$claude = Join-Path $env:USERPROFILE '.local\\bin\\claude.exe'`,
    `$onPath = Get-Command claude -ErrorAction SilentlyContinue`,
    `if ($onPath) { $claude = $onPath.Source }`,
    `if (Test-Path $claude) {`,
    `  Write-Host 'Running: claude auth login' -ForegroundColor Cyan`,
    `  & $claude auth login`,
    `} else {`,
    `  Write-Host "Claude Code's command-line tool (claude) isn't installed on this PC." -ForegroundColor Yellow`,
    `  Write-Host 'This app needs it even if you use the Claude desktop app. Install it from https://code.claude.com/docs/en/setup'`,
    `}`,
  ].join('\n'),
  openai: [
    `$codex = Join-Path $env:LOCALAPPDATA 'Programs\\OpenAI\\Codex\\bin\\codex.exe'`,
    `$onPath = Get-Command codex -ErrorAction SilentlyContinue`,
    `if ($onPath) { $codex = $onPath.Source }`,
    `if (Test-Path $codex) {`,
    `  Write-Host 'Running: codex login' -ForegroundColor Cyan`,
    `  & $codex login`,
    `} else {`,
    `  Write-Host "The Codex CLI isn't installed on this PC." -ForegroundColor Yellow`,
    `  Write-Host 'It is a separate install from the Codex app in the Microsoft Store. Install it from https://developers.openai.com/codex/cli'`,
    `}`,
  ].join('\n'),
  // Google's official Antigravity CLI installer, then the CLI itself for its first-run Google sign-in.
  gemini: [
    `$agy = Join-Path $env:LOCALAPPDATA 'agy\\bin\\agy.exe'`,
    `$onPath = Get-Command agy -ErrorAction SilentlyContinue`,
    `if ($onPath) { $agy = $onPath.Source }`,
    `if (-not (Test-Path $agy)) {`,
    `  Write-Host "Installing the Antigravity CLI with Google's official installer:" -ForegroundColor Cyan`,
    `  Write-Host '  irm https://antigravity.google/cli/install.ps1 | iex'`,
    `  irm https://antigravity.google/cli/install.ps1 | iex`,
    `}`,
    `if (Test-Path $agy) {`,
    `  Write-Host ''`,
    `  Write-Host 'Starting agy. Sign in with your Google account when asked, then type /exit.' -ForegroundColor Cyan`,
    `  & $agy`,
    `} else {`,
    `  Write-Host 'The install did not finish. Instructions: https://antigravity.google/docs/getting-started?tab=cli' -ForegroundColor Yellow`,
    `}`,
  ].join('\n'),
  // xAI's official Grok CLI installer, then the CLI's own browser sign-in with the person's Grok account.
  grok: [
    `$grok = Join-Path $env:USERPROFILE '.grok\\bin\\grok.exe'`,
    `$onPath = Get-Command grok -ErrorAction SilentlyContinue`,
    `if ($onPath) { $grok = $onPath.Source }`,
    `if (-not (Test-Path $grok)) {`,
    `  Write-Host "Installing the Grok CLI with xAI's official installer:" -ForegroundColor Cyan`,
    `  Write-Host '  irm https://x.ai/cli/install.ps1 | iex'`,
    `  irm https://x.ai/cli/install.ps1 | iex`,
    `}`,
    `if (Test-Path $grok) {`,
    `  Write-Host ''`,
    `  Write-Host 'Running: grok login (sign in with your Grok account, not an API key)' -ForegroundColor Cyan`,
    `  & $grok login`,
    `} else {`,
    `  Write-Host 'The install did not finish. Instructions: https://docs.x.ai/build/overview' -ForegroundColor Yellow`,
    `}`,
  ].join('\n'),
};

/** The whole script a provider's sign-in window runs. */
export function signInScript(flow: SignInFlow): string {
  return [
    `$Host.UI.RawUI.WindowTitle = 'AI Bucket Monitor - provider sign-in'`,
    SIGN_IN_SCRIPTS[flow],
    `Write-Host ''`,
    `Write-Host 'You can close this window and return to AI Bucket Monitor, then press Refresh.' -ForegroundColor Green`,
  ].join('\n');
}

/**
 * Opens a new, visible terminal window running a provider's official sign-in (or setup)
 * command so the user completes the provider's own flow. Only fixed scripts are run.
 */
export function openLoginTerminal(flow: SignInFlow): void {
  const script = signInScript(flow);
  if (isWindows) {
    // -EncodedCommand avoids any quoting issues between cmd.exe and PowerShell.
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn(sys('cmd.exe'), ['/d', '/c', 'start', '""', POWERSHELL, '-NoProfile', '-NoExit', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      detached: true,
      cwd: homedir(),
      env: windowsPowerShellEnv(),
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
  } else {
    const command = flow === 'claude' ? 'claude auth login' : flow === 'openai' ? 'codex login' : flow === 'grok' ? 'grok login' : 'agy';
    const child = spawn('x-terminal-emulator', ['-e', command], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  }
}

// Makes a folder readable only by the current Windows account (plus SYSTEM and Administrators,
// as for a user profile): inherited entries are removed, and children that carry their own
// entries for anyone else are reset to inherit. The folder path arrives through an environment
// variable, so nothing is interpolated into the script.
const RESTRICT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
$dir = $env:ABM_PRIVATE_DIR
$S = [System.Security.Principal.SecurityIdentifier]
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$allowed = @($me.Value, 'S-1-5-18', 'S-1-5-32-544')
function Test-Private($path) {
  $acl = Get-Acl -LiteralPath $path
  if (-not $acl.AreAccessRulesProtected) { return $false }
  foreach ($r in $acl.GetAccessRules($true, $true, $S)) {
    if ($allowed -notcontains $r.IdentityReference.Value) { return $false }
  }
  return $true
}
if (-not (Test-Private $dir)) {
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
  foreach ($sid in $allowed) {
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($sid)), 'FullControl', $inherit, 'None', 'Allow')
    $acl.AddAccessRule($rule)
  }
  (Get-Item -LiteralPath $dir).SetAccessControl($acl)
}
Get-ChildItem -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object {
  # A file can vanish while we look (atomic renames by the status line); the folder check below is the real gate.
  try {
    $item = $_
    $a = Get-Acl -LiteralPath $item.FullName
    $extra = $a.AreAccessRulesProtected -or @($a.GetAccessRules($true, $false, $S) | Where-Object { $allowed -notcontains $_.IdentityReference.Value }).Count -gt 0
    if ($extra) {
      $fresh = if ($item.PSIsContainer) { New-Object System.Security.AccessControl.DirectorySecurity } else { New-Object System.Security.AccessControl.FileSecurity }
      $fresh.SetAccessRuleProtection($false, $false)
      $item.SetAccessControl($fresh)
    }
  } catch { }
}
if (Test-Private $dir) { 'private' } else { 'not-private' }
} catch {
  'error: ' + $_.Exception.Message
}
`;

/** Restricts a folder to the current account. Returns null on success, or what went wrong. */
export function restrictToOwner(dir: string): string | null {
  if (!isWindows) {
    try {
      chmodSync(dir, 0o700);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  }
  const encoded = Buffer.from(RESTRICT_SCRIPT, 'utf16le').toString('base64');
  const r = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    cwd: homedir(),
    env: windowsPowerShellEnv({ ABM_PRIVATE_DIR: dir }),
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  if (r.error) return r.error.message;
  const last = (r.stdout ?? '').trim().split(/\r?\n/).pop()?.trim() ?? '';
  if (last === 'private') return null;
  if (last === 'not-private') return 'other accounts can still read the folder';
  if (last.startsWith('error: ')) return last.slice(7, 307);
  return `the folder permission check failed (exit ${r.status ?? 'unknown'})`;
}
