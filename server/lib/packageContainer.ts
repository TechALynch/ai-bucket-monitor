// Windows gives an app installed as a package (MSIX, Microsoft Store), and every program it starts, a
// private copy of %LOCALAPPDATA%: a folder such a program creates there is really written to
// %LOCALAPPDATA%\Packages\<package family>\LocalCache\Local\..., and only programs inside that
// package see it. The Claude desktop app is one: everything its Code tab runs (terminals, Claude
// Code, /aiusage) is inside it. Started from there, AI Bucket Monitor would quietly get a second
// data folder. This module tells when that is happening, and starts programs through the Windows
// desktop (Explorer) instead, where they run outside the package and use the real folders.
//
// Package identity is no help here: those programs report none (GetCurrentPackageFullName says
// APPMODEL_ERROR_NO_PACKAGE) and are redirected all the same. So the probe looks at the redirect
// itself: it creates a new, uniquely named folder in %LOCALAPPDATA%, asks Windows where that folder
// really is (GetFinalPathNameByHandle, which fs.realpathSync.native uses), and removes it.
//
// What Windows does, as measured on Windows 11 from inside the Claude desktop app:
//   * a folder that exists only for real: changes and new files inside it go to the real folder;
//   * a folder that does not exist yet: it is created in the package's private copy;
//   * a folder that exists in both: programs in the package see the private file wherever both have
//     one, and their new files go to the private copy. %TEMP% is never redirected.
// So a private copy of the data folder, once made, keeps splitting what programs inside and
// outside the package see, until it is moved out of the way.
//
//   node --disable-warning=ExperimentalWarning server/lib/packageContainer.ts [dataDir]
// prints the probe as JSON (the PowerShell launcher uses this).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { windowsPowerShellEnv } from './exec.ts';

const win = path.win32;

export interface ContainerProbe {
  /** True when a folder this process creates in %LOCALAPPDATA% is really written somewhere else. */
  redirected: boolean;
  /** The package whose private copy receives it (e.g. "Claude_pzs8sxrjxfjjc"), when that is where it went. */
  packageFamily: string | null;
  /** Where the probe folder really was. Null when nothing could be probed. */
  target: string | null;
  /** Why nothing could be probed (not Windows, no %LOCALAPPDATA%, the folder could not be made). */
  skipped?: string;
}

/** What the probe needs from the system, so tests can stand in for it. */
export interface ProbeDeps {
  platform: NodeJS.Platform;
  localAppData: string | undefined;
  mkdir(dir: string): void;
  /** Where a path really is, following any redirection (GetFinalPathNameByHandle). */
  realpath(p: string): string;
  rmdir(dir: string): void;
  randomName(): string;
  /** Removes probe folders an earlier run left behind. */
  cleanup?(localAppData: string): void;
}

export const systemProbeDeps = (): ProbeDeps => ({
  platform: process.platform,
  localAppData: process.env.LOCALAPPDATA,
  mkdir: (dir) => mkdirSync(dir),
  realpath: (p) => realpathSync.native(p),
  rmdir: (dir) => rmdirSync(dir),
  randomName: () => `.abm-probe-${randomBytes(8).toString('hex')}`,
  cleanup: (dir) => removeStaleProbes(dir),
});

const PROBE_NAME = /^\.abm-probe-[0-9a-f]{16}$/;

/** What removeStaleProbes needs from the system. */
export interface StaleProbeDeps {
  list(dir: string): string[];
  /** How long ago the folder was made, in milliseconds. */
  ageMs(p: string): number;
  rmdir(p: string): void;
  /** True for a link or junction (never followed or removed). */
  isLink?(p: string): boolean;
}

/**
 * Empty probe folders that a run ended halfway left behind (older than ten minutes, so a probe that is
 * running right now is never touched). rmdir removes only empty folders.
 */
export function removeStaleProbes(dir: string, deps: StaleProbeDeps = systemStaleProbeDeps()): number {
  let removed = 0;
  let names: string[];
  try {
    names = deps.list(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!PROBE_NAME.test(name)) continue;
    const p = win.join(dir, name);
    try {
      if (deps.isLink?.(p)) continue; // never a link someone put there
      if (deps.ageMs(p) < 10 * 60 * 1000) continue;
      deps.rmdir(p);
      removed++;
    } catch {
      /* not empty, in use, or gone meanwhile: leave it */
    }
  }
  return removed;
}

const systemStaleProbeDeps = (): StaleProbeDeps => ({
  list: (dir) => readdirSync(dir).filter((n) => n.startsWith('.abm-probe-')),
  ageMs: (p) => Date.now() - statSync(p).birthtimeMs,
  rmdir: (p) => rmdirSync(p),
  isLink: (p) => lstatSync(p).isSymbolicLink(), // junctions too, on Windows
});

/** "\\?\C:\x\" and "C:\X" compare equal; nothing else is assumed about the two paths. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => win.resolve(p.replace(/^\\\\\?\\(UNC\\)?/i, (_m, unc: string | undefined) => (unc ? '\\\\' : ''))).replace(/\\+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** The package family named in a redirected path (…\Packages\<family>\LocalCache\…), if any. */
export function packageFamilyOf(p: string): string | null {
  return /\\Packages\\([^\\]+)\\(?:LocalCache|AC|SystemAppData)\\/i.exec(p)?.[1] ?? null;
}

/** Is this process's %LOCALAPPDATA% redirected into a package's private copy? */
export function probeContainer(deps: ProbeDeps = systemProbeDeps()): ContainerProbe {
  const none = (skipped: string): ContainerProbe => ({ redirected: false, packageFamily: null, target: null, skipped });
  if (deps.platform !== 'win32') return none('not Windows');
  if (!deps.localAppData) return none('LOCALAPPDATA is not set');
  // The parent is resolved too, so a %LOCALAPPDATA% written with a short (8.3) name, or moved to
  // another drive with a junction, is not mistaken for a redirect.
  let parent: string;
  try {
    parent = deps.realpath(deps.localAppData);
  } catch (err) {
    return none(`LOCALAPPDATA can't be read (${(err as Error).message})`);
  }
  const name = deps.randomName();
  const probe = win.join(deps.localAppData, name);
  try {
    deps.mkdir(probe);
  } catch (err) {
    return none(`no folder could be made in LOCALAPPDATA (${(err as Error).message})`);
  }
  let target: string;
  try {
    target = deps.realpath(probe);
  } catch (err) {
    return none(`the probe folder can't be resolved (${(err as Error).message})`);
  } finally {
    try {
      deps.rmdir(probe);
    } catch {
      /* best effort: an empty folder with a .abm-probe- name is all that can be left, and a later probe removes it */
    }
    deps.cleanup?.(deps.localAppData);
  }
  const redirected = !samePath(target, win.join(parent, name));
  return { redirected, packageFamily: redirected ? packageFamilyOf(target) : null, target };
}

let processProbe: ContainerProbe | undefined;

/** probeContainer() once per process: the answer does not change while a process runs. */
export function probeContainerOnce(): ContainerProbe {
  return (processProbe ??= probeContainer());
}

export interface PrivateCopy {
  packageFamily: string;
  path: string;
}

/** What privateCopies needs from the system. */
export interface CopyDeps {
  platform: NodeJS.Platform;
  localAppData: string | undefined;
  appData: string | undefined;
  listDirs(dir: string): string[];
  isDir(p: string): boolean;
}

export const systemCopyDeps = (): CopyDeps => ({
  platform: process.platform,
  localAppData: process.env.LOCALAPPDATA,
  appData: process.env.APPDATA,
  listDirs: (dir) => readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name),
  isDir: (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
});

/** `child` relative to `parent` when it is inside it ("" for the folder itself), else null. */
function inside(child: string, parent: string): string | null {
  const rel = win.relative(win.resolve(parent), win.resolve(child));
  if (rel === '') return '';
  if (rel.startsWith('..') || win.isAbsolute(rel)) return null;
  return rel;
}

/**
 * The private copies packaged apps have of `dir`: for a folder under %LOCALAPPDATA% (or %APPDATA%),
 * the same folder under each %LOCALAPPDATA%\Packages\<family>\LocalCache\Local (or \Roaming).
 * Programs inside such a package see that copy's files instead of the real ones. The Packages folder
 * is real for everyone, so this works from inside a package and from outside.
 */
export function privateCopies(dir: string, deps: CopyDeps = systemCopyDeps()): PrivateCopy[] {
  if (deps.platform !== 'win32' || !deps.localAppData) return [];
  const packages = win.join(deps.localAppData, 'Packages');
  if (inside(dir, packages) !== null) return []; // already a package's own folder
  let kind: 'Local' | 'Roaming';
  let rel = inside(dir, deps.localAppData);
  if (rel) kind = 'Local';
  else {
    rel = deps.appData ? inside(dir, deps.appData) : null;
    if (!rel) return []; // not under AppData (or AppData itself): never redirected
    kind = 'Roaming';
  }
  let families: string[];
  try {
    families = deps.listDirs(packages);
  } catch {
    return [];
  }
  const found: PrivateCopy[] = [];
  for (const family of families) {
    const copy = win.join(packages, family, 'LocalCache', kind, rel);
    if (deps.isDir(copy)) found.push({ packageFamily: family, path: copy });
  }
  return found.sort((a, b) => a.packageFamily.localeCompare(b.packageFamily));
}

// ---------- a database seen half from a private copy ----------

/** What databaseSplit needs from the system. */
export interface SplitDeps {
  exists(p: string): boolean;
  realpath(p: string): string;
  probe(): ContainerProbe;
  copies(dir: string): PrivateCopy[];
}

export const systemSplitDeps = (): SplitDeps => ({
  exists: existsSync,
  realpath: (p) => realpathSync.native(p),
  probe: () => probeContainerOnce(),
  copies: (dir) => privateCopies(dir),
});

/**
 * Why a SQLite database must not be opened by this process, or null when it may. Inside a package
 * whose private copy of the database's folder exists, this process sees the private copy's files where
 * both have one and the real files elsewhere: typically a stale private monitor.db with the running
 * server's real -wal and -shm. SQLite would read that mix as damage, and its checkpoint could fold the
 * real journal into the private copy and then remove it. Any journal file it created would land in
 * the private copy too.
 */
export function databaseSplit(file: string, deps: SplitDeps = systemSplitDeps()): string | null {
  const dir = win.dirname(file);
  // 1. The database's own files already resolve to different places.
  const where = new Map<string, string>();
  for (const p of [dir, file, `${file}-wal`, `${file}-shm`]) {
    if (!deps.exists(p)) continue;
    try {
      where.set(p, packageFamilyOf(deps.realpath(p)) ?? '');
    } catch {
      /* gone meanwhile */
    }
  }
  const families = new Set(where.values());
  const privateFamily = [...families].find((f) => f !== '') ?? null;
  // 2. This process runs inside a package that has a private copy of the folder, while the real
  //    folder exists too (a folder that exists only privately is consistent, just separate).
  let inside: string | null = null;
  let copies: PrivateCopy[] | null = null;
  if (families.size <= 1 && where.get(dir) === '') {
    copies = deps.copies(dir);
    if (copies.length > 0) {
      const probe = deps.probe();
      if (probe.redirected && copies.some((c) => c.packageFamily === probe.packageFamily)) inside = probe.packageFamily;
    }
  }
  if (families.size <= 1 && !inside) return null;
  const family = privateFamily ?? inside;
  const app = packageLabel(family);
  const copy = (copies ?? deps.copies(dir)).find((c) => c.packageFamily === family)?.path;
  return (
    `The database at ${file} can't be opened safely from here. This program runs inside ${app}, where Windows shows it a private copy of that folder${copy ? ` (${copy})` : ''} mixed with the real one, so opening it could damage both. ` +
    `Start AI Bucket Monitor from the Start menu, its desktop icon or the tray, and run its command-line tools from a terminal that isn't inside ${app}.` +
    (copy ? ` Moving ${copy} somewhere else fixes this for good.` : '')
  );
}

// ---------- starting a program through the Windows desktop ----------

/**
 * One argument as the Windows C runtime and CommandLineToArgvW read it back (PowerShell's -File and
 * .NET's Main(string[]) both do): quoted when needed, backslashes doubled only before a quote.
 */
export function quoteWindowsArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg;
  let out = '"';
  let slashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      slashes++;
      continue;
    }
    if (ch === '"') {
      out += '\\'.repeat(slashes * 2 + 1) + '"';
    } else {
      out += '\\'.repeat(slashes) + ch;
    }
    slashes = 0;
  }
  return out + '\\'.repeat(slashes * 2) + '"';
}

export const windowsCommandLine = (args: readonly string[]): string => args.map(quoteWindowsArg).join(' ');

/**
 * Asks the running desktop (explorer.exe) to start a program, the way Raymond Chen describes for
 * starting a program unelevated: the desktop window's shell folder view → Shell.Application →
 * ShellExecute. The program's parent is then Explorer, outside any package, with Explorer's own
 * environment (so nothing set only in this process carries over). The values come from environment
 * variables, never from the script text.
 */
export const DESKTOP_START_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'try {',
  '  $desktop = $null',
  '  # A few tries, in case Explorer is restarting. SWC_DESKTOP = 8, SWFO_NEEDDISPATCH = 1.',
  '  for ($i = 0; $i -lt 3 -and -not $desktop; $i++) {',
  '    if ($i) { Start-Sleep -Seconds $i }',
  '    $hwnd = 0',
  '    $desktop = (New-Object -ComObject Shell.Application).Windows().FindWindowSW(0, $null, 8, [ref]$hwnd, 1)',
  '  }',
  "  if (-not $desktop) { [Console]::Error.WriteLine('The Windows desktop (Explorer) is not running.'); exit 3 }",
  '  $file = $env:ABM_DESKTOP_FILE',
  "  # Windows PowerShell from the system folder, never a path taken from the environment.",
  "  if ($file -eq 'windows-powershell') { $file = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\\v1.0\\powershell.exe' }",
  '  $desktop.Document.Application.ShellExecute($file, $env:ABM_DESKTOP_ARGS, $env:ABM_DESKTOP_DIR, \'open\', [int]$env:ABM_DESKTOP_SHOW)',
  '} catch {',
  '  # One plain line: an uncaught error would reach stderr as CLIXML.',
  '  [Console]::Error.WriteLine($_.Exception.Message)',
  '  exit 1',
  '}',
].join('\n');

/** DesktopStart.file for Windows PowerShell, which the script above finds in the system folder. */
export const WINDOWS_POWERSHELL = 'windows-powershell';

export interface DesktopStart {
  /** The program, or WINDOWS_POWERSHELL. */
  file: string;
  args: string[];
  dir: string;
  /** 0 hidden, 1 normal (ShowWindow values). */
  show: 0 | 1;
}

export type SpawnSyncLike = (cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv; encoding: 'utf8'; timeout: number; windowsHide: boolean }) => {
  status: number | null;
  stdout?: string | null;
  stderr?: string | null;
  error?: Error;
};

/** Starts `start` through the desktop. Returns null when Explorer accepted it, otherwise why not. */
export function startViaDesktop(start: DesktopStart, powershell: string, run: SpawnSyncLike = spawnSync as unknown as SpawnSyncLike): string | null {
  const r = run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(DESKTOP_START_SCRIPT, 'utf16le').toString('base64')], {
    env: windowsPowerShellEnv({
      ABM_DESKTOP_FILE: start.file,
      ABM_DESKTOP_ARGS: windowsCommandLine(start.args),
      ABM_DESKTOP_DIR: start.dir,
      ABM_DESKTOP_SHOW: String(start.show),
    }),
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  if (r.error) return r.error.message;
  if (r.status !== 0) return (r.stderr || r.stdout || `PowerShell exited with ${r.status}`).trim().split(/\r?\n/).slice(-3).join(' ');
  return null;
}

/**
 * Settings a start handed to the desktop gets anyway: on its command line (port, data folder, no
 * browser), or not needed (log output, the ones the tray and the launcher never pass to the server,
 * and the build scripts' own settings, which the app never reads). The tray host and the launcher
 * have the same list.
 */
export const CARRIED_SETTINGS = [
  'ABM_PORT', 'ABM_DATA_DIR', 'ABM_NO_BROWSER', 'ABM_QUIET', 'ABM_FIXTURES', 'ABM_HOST', 'ABM_EXTRA_HOSTS',
  'ABM_RELEASE_DIR', 'ABM_ISCC', 'ABM_SIGN_PFX', 'ABM_SIGN_PFX_PASSWORD', 'ABM_SIGN_THUMBPRINT', 'ABM_SIGN_TIMESTAMP_URL',
  'ABM_NODE_LICENSE', 'ABM_STRICT_NODE_LICENSE',
];

/**
 * ABM_ settings of this process that a program started by the desktop would not get: Explorer passes
 * on what is stored for the account or the PC (`stored`), not what was set in a terminal. Without
 * them a test copy would quietly use the real Claude Code settings or run the real provider tools.
 */
export function settingsLostByHandOver(env: NodeJS.ProcessEnv, stored: (name: string) => string | undefined): string[] {
  return Object.keys(env)
    .filter((name) => /^ABM_/i.test(name) && !CARRIED_SETTINGS.includes(name.toUpperCase()) && env[name] !== undefined)
    .filter((name) => stored(name) !== env[name])
    .map((name) => name.toUpperCase())
    .sort();
}

/** The account's, else the PC's, stored value of each name (one PowerShell call, only when there is something to look up). */
export function storedSettings(names: string[], powershell: string, run: SpawnSyncLike = spawnSync as unknown as SpawnSyncLike): (name: string) => string | undefined {
  if (names.length === 0) return () => undefined;
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    '$out = @{}',
    "foreach ($n in ($env:ABM_LOOKUP -split ';')) { $v = [Environment]::GetEnvironmentVariable($n, 'User'); if ($null -eq $v) { $v = [Environment]::GetEnvironmentVariable($n, 'Machine') }; if ($null -ne $v) { $out[$n.ToUpperInvariant()] = $v } }",
    '[Console]::Out.Write((ConvertTo-Json -InputObject $out -Compress))',
  ].join('\n');
  const r = run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    env: windowsPowerShellEnv({ ABM_LOOKUP: names.join(';') }),
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  let values: Record<string, string> = {};
  try {
    values = r.status === 0 && r.stdout ? (JSON.parse(r.stdout) as Record<string, string>) : {};
  } catch {
    values = {};
  }
  return (name) => values[name.toUpperCase()];
}

/** "the Claude app" for Claude_pzs8sxrjxfjjc; otherwise the package's own name. */
export function packageLabel(family: string | null): string {
  if (!family) return 'a packaged app';
  const name = family.replace(/_[a-z0-9]{13}$/i, '');
  return /^claude$/i.test(name) ? 'the Claude app' : `the ${name} app`;
}

/**
 * What the server logs at start about packages: when it runs inside one itself, and for every private
 * copy of its data folder that programs inside a package see instead of the real one.
 */
export function dataFolderWarnings(dataDir: string, probe: ContainerProbe, copies: PrivateCopy[]): string[] {
  const warnings: string[] = [];
  const own = probe.redirected ? copies.find((c) => c.packageFamily === probe.packageFamily) : undefined;
  if (probe.redirected) {
    const app = packageLabel(probe.packageFamily);
    warnings.push(
      `This server was started from inside ${app}${probe.packageFamily ? ` (package ${probe.packageFamily})` : ''}. Windows gives everything started there a private copy of %LOCALAPPDATA%` +
        (own ? `, and this server's data folder is that private copy: ${own.path}.` : `, so new folders this server makes there are private to ${app}.`) +
        ` Its password, settings and history can differ from the ones the Start-menu copy uses. Exit it, then start AI Bucket Monitor from the Start menu, its desktop icon or the tray.`,
    );
  }
  for (const c of copies) {
    if (c === own) continue;
    const app = packageLabel(c.packageFamily);
    warnings.push(
      `${app[0].toUpperCase()}${app.slice(1)} has a private copy of this data folder: ${c.path}. Programs started inside it (such as Claude Code in the Claude desktop app, which sends its Claude readings here) use that copy's files instead of ${dataDir}. Move that folder somewhere else to fix it; keep it as a backup, since it may hold settings or history from a time AI Bucket Monitor was started inside ${app}.`,
    );
  }
  return warnings;
}

// import.meta.main, not a path comparison: the launcher may reach this file through a junction.
if (import.meta.main) {
  const probe = probeContainer();
  const dataDir = process.argv[2];
  const copies = dataDir ? privateCopies(dataDir) : [];
  process.stdout.write(JSON.stringify({ ...probe, label: packageLabel(probe.packageFamily), privateCopies: copies }) + '\n');
}
