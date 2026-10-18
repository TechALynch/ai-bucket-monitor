import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { desktopStartPlan, privateCopyNote } from '../../server/cli/aiusage.ts';
import { APP_ROOT } from '../../server/config.ts';
import { POWERSHELL, windowsPowerShellEnv } from '../../server/lib/exec.ts';
import { tempDir } from '../helpers.ts';
import {
  DESKTOP_START_SCRIPT,
  dataFolderWarnings,
  databaseSplit,
  packageFamilyOf,
  packageLabel,
  privateCopies,
  probeContainer,
  quoteWindowsArg,
  samePath,
  startViaDesktop,
  systemProbeDeps,
  systemSplitDeps,
  windowsCommandLine,
  removeStaleProbes,
  settingsLostByHandOver,
  storedSettings,
  WINDOWS_POWERSHELL,
  type ContainerProbe,
  type CopyDeps,
  type ProbeDeps,
  type SplitDeps,
  type SpawnSyncLike,
} from '../../server/lib/packageContainer.ts';

const LOCAL = 'C:\\Users\\Me\\AppData\\Local';
const ROAMING = 'C:\\Users\\Me\\AppData\\Roaming';
const CLAUDE = 'Claude_pzs8sxrjxfjjc';
const PRIVATE_LOCAL = `${LOCAL}\\Packages\\${CLAUDE}\\LocalCache\\Local`;

/** A stand-in file system: `redirect` maps a requested path to where it "really" is. */
function fakeProbe(opts: { redirect?: (p: string) => string; platform?: NodeJS.Platform; local?: string | undefined; mkdirFails?: boolean; realpathFails?: boolean; rmdirFails?: boolean } = {}) {
  const calls = { mkdir: [] as string[], rmdir: [] as string[] };
  const deps: ProbeDeps = {
    platform: opts.platform ?? 'win32',
    localAppData: 'local' in opts ? opts.local : LOCAL,
    mkdir: (d) => {
      if (opts.mkdirFails) throw new Error('EACCES');
      calls.mkdir.push(d);
    },
    realpath: (p) => {
      if (opts.realpathFails && p !== (opts.local ?? LOCAL)) throw new Error('ENOENT');
      return opts.redirect ? opts.redirect(p) : p;
    },
    rmdir: (d) => {
      calls.rmdir.push(d);
      if (opts.rmdirFails) throw new Error('EBUSY');
    },
    randomName: () => '.abm-probe-0123456789abcdef',
  };
  return { deps, calls };
}

describe('probeContainer (is %LOCALAPPDATA% redirected into a package?)', () => {
  it('sees an ordinary process as not redirected, and removes its probe folder', () => {
    const { deps, calls } = fakeProbe();
    const r = probeContainer(deps);
    expect(r).toEqual({ redirected: false, packageFamily: null, target: `${LOCAL}\\.abm-probe-0123456789abcdef` });
    expect(calls.mkdir).toEqual([`${LOCAL}\\.abm-probe-0123456789abcdef`]);
    expect(calls.rmdir).toEqual(calls.mkdir);
  });

  it("sees a process inside the Claude app (no package identity, but redirected) and names the package", () => {
    const { deps } = fakeProbe({ redirect: (p) => (p.includes('.abm-probe-') ? p.replace(LOCAL, PRIVATE_LOCAL) : p) });
    const r = probeContainer(deps);
    expect(r.redirected).toBe(true);
    expect(r.packageFamily).toBe(CLAUDE);
    expect(r.target).toBe(`${PRIVATE_LOCAL}\\.abm-probe-0123456789abcdef`);
  });

  it('counts a redirect to somewhere that is not a package folder, without inventing a package name', () => {
    const { deps } = fakeProbe({ redirect: (p) => (p.includes('.abm-probe-') ? `D:\\Silo\\${path.win32.basename(p)}` : p) });
    expect(probeContainer(deps)).toMatchObject({ redirected: true, packageFamily: null });
  });

  it('is not fooled by a short (8.3) %LOCALAPPDATA% name or a junction to another drive', () => {
    const short = 'C:\\Users\\MYNAME~1\\AppData\\Local';
    const long = 'E:\\Profiles\\My Name\\AppData\\Local';
    const { deps } = fakeProbe({ local: short, redirect: (p) => p.replace(short, long) });
    expect(probeContainer(deps).redirected).toBe(false);
  });

  it('ignores the \\\\?\\ prefix and letter case of the final path', () => {
    const { deps } = fakeProbe({ redirect: (p) => `\\\\?\\${p.toUpperCase()}` });
    expect(probeContainer(deps).redirected).toBe(false);
  });

  it('gives up quietly (not redirected) when it cannot probe, and says why', () => {
    expect(probeContainer(fakeProbe({ platform: 'linux' }).deps)).toMatchObject({ redirected: false, skipped: 'not Windows' });
    expect(probeContainer(fakeProbe({ local: undefined }).deps)).toMatchObject({ redirected: false, skipped: 'LOCALAPPDATA is not set' });
    const noMkdir = fakeProbe({ mkdirFails: true });
    expect(probeContainer(noMkdir.deps)).toMatchObject({ redirected: false, target: null });
    expect(noMkdir.calls.rmdir).toEqual([]);
  });

  it('removes probe folders an earlier run left behind, but only old empty ones with the exact name', () => {
    const removed: string[] = [];
    const ages: Record<string, number> = {
      '.abm-probe-0123456789abcdef': 60 * 60 * 1000,
      '.abm-probe-fedcba9876543210': 60 * 1000, // a probe running right now
      '.abm-probe-notours': 60 * 60 * 1000,
      '.abm-probe-aaaaaaaaaaaaaaaa': 60 * 60 * 1000, // not empty
      '.abm-probe-bbbbbbbbbbbbbbbb': 60 * 60 * 1000, // a link
    };
    const n = removeStaleProbes(LOCAL, {
      list: () => Object.keys(ages),
      ageMs: (p) => ages[path.win32.basename(p)],
      rmdir: (p) => {
        if (p.endsWith('aaaaaaaaaaaaaaaa')) throw new Error('ENOTEMPTY');
        removed.push(p);
      },
      isLink: (p) => p.endsWith('bbbbbbbbbbbbbbbb'),
    });
    expect(removed).toEqual([`${LOCAL}\\.abm-probe-0123456789abcdef`]);
    expect(n).toBe(1);
    expect(removeStaleProbes(LOCAL, { list: () => { throw new Error('EACCES'); }, ageMs: () => 0, rmdir: () => {} })).toBe(0);
  });

  it('tidies up after itself on every probe', () => {
    const { deps } = fakeProbe();
    let cleaned = '';
    expect(probeContainer({ ...deps, cleanup: (d) => (cleaned = d) }).redirected).toBe(false);
    expect(cleaned).toBe(LOCAL);
  });

  it('still removes the probe folder when it cannot be resolved, and survives a failed removal', () => {
    const broken = fakeProbe({ realpathFails: true });
    expect(probeContainer(broken.deps)).toMatchObject({ redirected: false, target: null });
    expect(broken.calls.rmdir).toHaveLength(1);
    const stuck = fakeProbe({ rmdirFails: true });
    expect(probeContainer(stuck.deps).redirected).toBe(false);
  });

  it.skipIf(process.platform !== 'win32')('runs on this PC and leaves nothing behind', () => {
    const r = probeContainer();
    expect(typeof r.redirected).toBe('boolean');
    expect(r.target).toMatch(/\.abm-probe-[0-9a-f]{16}$/);
    // Wherever it went, the probe folder is gone (checked at the path this process sees).
    expect(existsSync(path.join(process.env.LOCALAPPDATA!, path.basename(r.target!)))).toBe(false);
  });

  it.skipIf(process.platform !== 'win32')('resolves paths the way Windows does (an 8.3 name to the long one), on any PC', () => {
    // Plain realpathSync keeps the short name; only realpathSync.native (GetFinalPathNameByHandle)
    // returns the long one. This pins .native where the package checks below can't (CI runs outside).
    const long = path.join(tempDir('abm-native-'), 'a folder with a long name');
    mkdirSync(long);
    const script = '[Console]::Out.Write((New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:ABM_TEST_LONG).ShortPath)';
    const r = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env: windowsPowerShellEnv({ ABM_TEST_LONG: long }),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
    });
    expect(r.error ?? null, 'the PowerShell helper did not run').toBeNull();
    expect(r.status, r.stderr).toBe(0);
    const short = (r.stdout ?? '').trim();
    if (!short || short.toLowerCase() === long.toLowerCase()) return; // 8.3 names are turned off on this drive
    // The temporary folder itself may be given in its short form (CI: C:\Users\RUNNER~1\...), and the
    // real path expands that too: expect the fully resolved parent plus the long folder name.
    const expected = path.join(realpathSync.native(path.dirname(long)), path.basename(long)).toLowerCase();
    expect(systemProbeDeps().realpath(short).toLowerCase()).toBe(expected);
    expect(systemSplitDeps().realpath(short).toLowerCase()).toBe(expected);
  });

  it.skipIf(process.platform !== 'win32')('agrees with where Windows really put the probe folder (as seen in the Packages folder)', () => {
    // Inside a package (this suite may run in the Claude desktop app) the folder also shows up in that
    // package's private copy; outside, nowhere. A realpath that stopped following the redirect (plain
    // realpathSync instead of .native) would fail this inside a package.
    const sys = systemProbeDeps();
    let landedInPackage: boolean | null = null;
    const r = probeContainer({
      ...sys,
      rmdir: (d) => {
        landedInPackage = privateCopies(d).length > 0;
        sys.rmdir(d);
      },
    });
    expect(landedInPackage).not.toBeNull();
    expect(r.redirected).toBe(landedInPackage);
    // The database check resolves paths the same way.
    const dir = path.join(process.env.LOCALAPPDATA!, `.abm-test-${process.pid}-${Date.now()}`);
    mkdirSync(dir);
    try {
      expect(packageFamilyOf(systemSplitDeps().realpath(dir)) !== null).toBe(privateCopies(dir).length > 0);
    } finally {
      rmdirSync(dir);
    }
  });
});

describe('path helpers', () => {
  it('compares Windows paths the way Windows does', () => {
    expect(samePath('C:\\X\\y\\', 'c:\\x\\Y')).toBe(true);
    expect(samePath('\\\\?\\C:\\X', 'C:\\x')).toBe(true);
    expect(samePath('\\\\?\\UNC\\server\\share\\a', '\\\\server\\share\\a')).toBe(true);
    expect(samePath('C:\\X\\y', 'C:\\X\\y2')).toBe(false);
  });

  it('reads the package family out of a redirected path', () => {
    expect(packageFamilyOf(`${PRIVATE_LOCAL}\\AIBucketMonitor`)).toBe(CLAUDE);
    expect(packageFamilyOf(`${LOCAL}\\Packages\\${CLAUDE}\\LocalCache\\Roaming\\x`)).toBe(CLAUDE);
    expect(packageFamilyOf(`${LOCAL}\\AIBucketMonitor`)).toBeNull();
    expect(packageFamilyOf(`${LOCAL}\\Packages\\${CLAUDE}`)).toBeNull();
  });

  it('names the package the way people know it', () => {
    expect(packageLabel(CLAUDE)).toBe('the Claude app');
    expect(packageLabel('Microsoft.WindowsTerminal_8wekyb3d8bbwe')).toBe('the Microsoft.WindowsTerminal app');
    expect(packageLabel(null)).toBe('a packaged app');
  });
});

describe('privateCopies (packaged apps that see their own copy of a folder)', () => {
  const families = [CLAUDE, 'Microsoft.WindowsTerminal_8wekyb3d8bbwe', 'Zeta.App_0123456789abc'];
  const deps = (existing: string[], over: Partial<CopyDeps> = {}): CopyDeps => ({
    platform: 'win32',
    localAppData: LOCAL,
    appData: ROAMING,
    listDirs: () => families,
    isDir: (p) => existing.some((e) => e.toLowerCase() === p.toLowerCase()),
    ...over,
  });

  it('finds the copy in each package that has one, under LocalCache\\Local', () => {
    const dir = `${LOCAL}\\AIBucketMonitor`;
    const copies = privateCopies(dir, deps([`${PRIVATE_LOCAL}\\AIBucketMonitor`, `${LOCAL}\\Packages\\Zeta.App_0123456789abc\\LocalCache\\Local\\AIBucketMonitor`]));
    expect(copies).toEqual([
      { packageFamily: CLAUDE, path: `${PRIVATE_LOCAL}\\AIBucketMonitor` },
      { packageFamily: 'Zeta.App_0123456789abc', path: `${LOCAL}\\Packages\\Zeta.App_0123456789abc\\LocalCache\\Local\\AIBucketMonitor` },
    ]);
  });

  it('maps a folder under %APPDATA% to LocalCache\\Roaming, nested folders included', () => {
    const copy = `${LOCAL}\\Packages\\${CLAUDE}\\LocalCache\\Roaming\\Abm\\data`;
    expect(privateCopies(`${ROAMING}\\Abm\\data`, deps([copy]))).toEqual([{ packageFamily: CLAUDE, path: copy }]);
  });

  it('matches %LOCALAPPDATA% without regard to letter case', () => {
    expect(privateCopies('c:\\users\\me\\appdata\\local\\AIBucketMonitor', deps([`${PRIVATE_LOCAL}\\AIBucketMonitor`]))).toHaveLength(1);
  });

  it('never looks for copies of folders Windows does not redirect', () => {
    const all = deps([`${PRIVATE_LOCAL}\\x`]);
    expect(privateCopies('D:\\Data\\AIBucketMonitor', all)).toEqual([]);
    expect(privateCopies(LOCAL, all)).toEqual([]);
    expect(privateCopies('C:\\Users\\Me\\AppData\\LocalLow\\x', all)).toEqual([]);
    expect(privateCopies('C:\\Users\\Me\\AppData\\Local2\\x', all)).toEqual([]);
    expect(privateCopies(`${PRIVATE_LOCAL}\\AIBucketMonitor`, all)).toEqual([]);
    expect(privateCopies(`${LOCAL}\\x`, deps([`${PRIVATE_LOCAL}\\x`], { platform: 'linux' }))).toEqual([]);
  });

  it('gives up quietly when the Packages folder cannot be listed', () => {
    expect(privateCopies(`${LOCAL}\\x`, deps([], { listDirs: () => { throw new Error('EACCES'); } }))).toEqual([]);
  });
});

describe('quoting for a command line handed to the desktop', () => {
  /** CommandLineToArgvW / MSVC runtime rules, as PowerShell's -File and .NET's Main read them. */
  function parseArgv(line: string): string[] {
    const args: string[] = [];
    let i = 0;
    while (i < line.length) {
      while (line[i] === ' ' || line[i] === '\t') i++;
      if (i >= line.length) break;
      let arg = '';
      let quoted = false;
      for (; i < line.length; i++) {
        const ch = line[i];
        if (!quoted && (ch === ' ' || ch === '\t')) break;
        if (ch === '\\') {
          let n = 0;
          while (line[i] === '\\') {
            n++;
            i++;
          }
          if (line[i] === '"') {
            arg += '\\'.repeat(Math.floor(n / 2));
            if (n % 2) arg += '"';
            else quoted = !quoted;
          } else {
            arg += '\\'.repeat(n);
            i--;
          }
          continue;
        }
        if (ch === '"') {
          if (quoted && line[i + 1] === '"') {
            arg += '"';
            i++;
          } else quoted = !quoted;
          continue;
        }
        arg += ch;
      }
      args.push(arg);
    }
    return args;
  }

  it('leaves plain words alone and quotes the rest', () => {
    expect(quoteWindowsArg('--port')).toBe('--port');
    expect(quoteWindowsArg('C:\\data\\')).toBe('C:\\data\\');
    expect(quoteWindowsArg('')).toBe('""');
    expect(quoteWindowsArg('Profile 1')).toBe('"Profile 1"');
    // A trailing backslash inside quotes is doubled, or it would escape the closing quote.
    expect(quoteWindowsArg('C:\\Program Files\\AI Bucket Monitor\\')).toBe('"C:\\Program Files\\AI Bucket Monitor\\\\"');
  });

  const awkward = ['--data-dir', 'C:\\Users\\Me\\AppData\\Local\\Temp\\abm test\\', 'a"b', 'a\\"b', 'x\\\\', '', ' ', 'tab\there', 'end\\', '"quoted"', 'C:\\a b\\c\\\\'];

  it('round-trips awkward values exactly', () => {
    expect(parseArgv(windowsCommandLine(awkward))).toEqual(awkward);
  });

  it.skipIf(process.platform !== 'win32')("quotes exactly like the launcher's own PowerShell version", () => {
    // Loads ConvertTo-WindowsArg from the launcher itself (through the PowerShell parser, nothing else
    // in the script runs) and quotes the same values.
    const script = [
      "$ProgressPreference = 'SilentlyContinue'",
      "$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:ABM_TEST_LAUNCHER, [ref]$null, [ref]$null)",
      "$fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'ConvertTo-WindowsArg' }, $true)",
      '. ([scriptblock]::Create($fn.Extent.Text))',
      '$values = ConvertFrom-Json $env:ABM_TEST_VALUES',
      '$out = @(foreach ($v in $values) { ConvertTo-WindowsArg ([string]$v) })',
      '[Console]::Out.Write((ConvertTo-Json -InputObject $out -Compress))',
    ].join('\n');
    const r = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env: windowsPowerShellEnv({ ABM_TEST_LAUNCHER: path.join(APP_ROOT, 'scripts', 'Start-AIBucketMonitor.ps1'), ABM_TEST_VALUES: JSON.stringify(awkward) }),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
    });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(awkward.map(quoteWindowsArg));
  });
});

describe('startViaDesktop', () => {
  const plan = { file: 'C:\\Program Files\\AI Bucket Monitor\\AIBucketMonitor.exe', args: ['--port', '4990', '--data-dir', 'C:\\T\\a b\\'], dir: 'C:\\Program Files\\AI Bucket Monitor', show: 1 as const };

  it('passes every value through the environment, never through the script text', () => {
    let seen: { cmd: string; args: string[]; env: NodeJS.ProcessEnv } | null = null;
    const run: SpawnSyncLike = (cmd, args, opts) => {
      seen = { cmd, args, env: opts.env };
      return { status: 0, stdout: '', stderr: '' };
    };
    expect(startViaDesktop(plan, 'powershell.exe', run)).toBeNull();
    const s = seen!;
    expect(s.cmd).toBe('powershell.exe');
    const script = Buffer.from(s.args[s.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
    expect(script).toBe(DESKTOP_START_SCRIPT);
    expect(script).not.toContain('4990');
    expect(s.env.ABM_DESKTOP_FILE).toBe(plan.file);
    expect(s.env.ABM_DESKTOP_ARGS).toBe('--port 4990 --data-dir "C:\\T\\a b\\\\"');
    expect(s.env.ABM_DESKTOP_DIR).toBe(plan.dir);
    expect(s.env.ABM_DESKTOP_SHOW).toBe('1');
    // Started without PowerShell 7's module path (see windowsPowerShellEnv).
    expect(Object.keys(s.env).some((k) => k.toLowerCase() === 'psmodulepath')).toBe(false);
  });

  it('finds Windows PowerShell in the system folder rather than taking its path from the environment', () => {
    expect(DESKTOP_START_SCRIPT).toContain(`if ($file -eq '${WINDOWS_POWERSHELL}') { $file = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\\v1.0\\powershell.exe' }`);
  });

  it('reports why the desktop did not take over', () => {
    expect(startViaDesktop(plan, 'ps', () => ({ status: 3, stdout: '', stderr: 'The Windows desktop (Explorer) is not running.\r\n' }))).toBe('The Windows desktop (Explorer) is not running.');
    expect(startViaDesktop(plan, 'ps', () => ({ status: null, error: new Error('spawn ENOENT') }))).toBe('spawn ENOENT');
  });
});

describe('/aiusage inside a packaged app', () => {
  const base = { appRoot: 'C:\\Apps\\ABM', port: 4829, dataDir: null, browser: 'chrome' as const, profile: 'Profile 1' };

  it("hands an installed copy's start to its tray program, with the port and data folder on the command line", () => {
    expect(desktopStartPlan({ ...base, trayExists: true, open: false, port: 4990, dataDir: 'C:\\T\\data' })).toEqual({
      file: 'C:\\Apps\\ABM\\AIBucketMonitor.exe',
      args: ['--no-browser', '--port', '4990', '--data-dir', 'C:\\T\\data', '--via-desktop'],
      dir: 'C:\\Apps\\ABM',
      show: 1,
    });
    expect(desktopStartPlan({ ...base, trayExists: true, open: true }).args).toEqual(['--port', '4829', '--via-desktop']);
  });

  it('runs a source checkout\'s launcher hidden, with the browser the desktop icon uses', () => {
    const p = desktopStartPlan({ ...base, trayExists: false, open: true, dataDir: 'C:\\T\\data' });
    expect(p.file).toBe(WINDOWS_POWERSHELL);
    expect(p.show).toBe(0);
    expect(p.args).toEqual([
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', 'C:\\Apps\\ABM\\scripts\\Start-AIBucketMonitor.ps1',
      '-Port', '4829', '-DataDir', 'C:\\T\\data',
      '-Browser', 'chrome', '-ChromeProfile', 'Profile 1',
      '-Quiet', '-NoPause', '-ViaDesktop',
    ]);
    expect(desktopStartPlan({ ...base, trayExists: false, open: false }).args).toContain('-NoBrowser');
  });

  it('refuses to hand over settings set only in this terminal, and lets through the ones that are carried or stored', () => {
    const env: NodeJS.ProcessEnv = {
      ABM_PORT: '4990', ABM_DATA_DIR: 'C:\\T', abm_quiet: '1', ABM_FIXTURES: 'mixed',
      ABM_NO_PROVIDER_PROCESSES: '1', ABM_DIST_DIR: 'C:\\T\\dist', ABM_TIMEZONE: 'UTC', ABM_CLAUDE_CONFIG_DIR: 'C:\\T\\claude',
      ABM_RELEASE_DIR: 'C:\\T\\release', ABM_STRICT_NODE_LICENSE: '1', // the build scripts' own: the app never reads them
      PATH: 'C:\\Windows',
    };
    const stored = (n: string) => ({ ABM_TIMEZONE: 'UTC', ABM_DIST_DIR: 'C:\\other' } as Record<string, string>)[n.toUpperCase()];
    // ABM_TIMEZONE is stored for the account with the same value, so Explorer has it too.
    expect(settingsLostByHandOver(env, stored)).toEqual(['ABM_CLAUDE_CONFIG_DIR', 'ABM_DIST_DIR', 'ABM_NO_PROVIDER_PROCESSES']);
    expect(settingsLostByHandOver({ ABM_PORT: '1', PATH: 'x' }, () => undefined)).toEqual([]);
  });

  it('looks stored settings up in one PowerShell call, and only when there is something to look up', () => {
    let calls = 0;
    let lookup = '';
    const run: SpawnSyncLike = (_cmd, _args, opts) => {
      calls++;
      lookup = opts.env.ABM_LOOKUP ?? '';
      expect(Object.keys(opts.env).some((k) => k.toLowerCase() === 'psmodulepath')).toBe(false);
      return { status: 0, stdout: '{"ABM_TIMEZONE":"UTC"}', stderr: '' };
    };
    const get = storedSettings(['ABM_TIMEZONE', 'ABM_DIST_DIR'], 'ps', run);
    expect(lookup).toBe('ABM_TIMEZONE;ABM_DIST_DIR');
    expect(get('abm_timezone')).toBe('UTC');
    expect(get('ABM_DIST_DIR')).toBeUndefined();
    expect(storedSettings([], 'ps', run)('ABM_X')).toBeUndefined();
    expect(calls).toBe(1);
    expect(storedSettings(['ABM_X'], 'ps', () => ({ status: 1, stdout: '', stderr: 'boom' }))('ABM_X')).toBeUndefined();
  });

  it('explains a private copy of the data folder only when there is one', () => {
    const inside: ContainerProbe = { redirected: true, packageFamily: CLAUDE, target: `${PRIVATE_LOCAL}\\.abm-probe-x` };
    const note = privateCopyNote(inside, [{ path: `${PRIVATE_LOCAL}\\AIBucketMonitor` }], `${LOCAL}\\AIBucketMonitor`).join('\n');
    expect(note).toContain(`for the Claude app: ${PRIVATE_LOCAL}\\AIBucketMonitor`);
    expect(note).toContain("Claude Code's status line");
    expect(privateCopyNote(inside, [], `${LOCAL}\\AIBucketMonitor`)).toEqual([]);
    expect(privateCopyNote({ ...inside, redirected: false }, [{ path: 'x' }], 'y')).toEqual([]);
  });
});

describe('databaseSplit (never open a database seen half from a private copy)', () => {
  const dir = `${LOCAL}\\AIBucketMonitor`;
  const db = `${dir}\\monitor.db`;
  const twin = (p: string) => p.replace(LOCAL, PRIVATE_LOCAL);
  const inside: ContainerProbe = { redirected: true, packageFamily: CLAUDE, target: `${PRIVATE_LOCAL}\\.abm-probe-x` };
  const outside: ContainerProbe = { redirected: false, packageFamily: null, target: `${LOCAL}\\.abm-probe-x` };
  const deps = (o: { files: string[]; privateFiles?: string[]; copies?: boolean; probe?: ContainerProbe }) => {
    let probed = 0;
    const d: SplitDeps & { probed: () => number } = {
      exists: (p) => o.files.includes(p) || (o.privateFiles ?? []).includes(p),
      realpath: (p) => ((o.privateFiles ?? []).includes(p) ? twin(p) : p),
      probe: () => {
        probed++;
        return o.probe ?? outside;
      },
      copies: () => (o.copies ? [{ packageFamily: CLAUDE, path: twin(dir) }] : []),
      probed: () => probed,
    };
    return d;
  };

  it('allows a normal database without probing anything', () => {
    const d = deps({ files: [dir, db, `${db}-wal`, `${db}-shm`] });
    expect(databaseSplit(db, d)).toBeNull();
    expect(d.probed()).toBe(0);
  });

  it('refuses a stale private monitor.db mixed with the running server\'s real journal (the 2026-10-17 "malformed" case)', () => {
    const r = databaseSplit(db, deps({ files: [dir, `${db}-wal`, `${db}-shm`], privateFiles: [db], copies: true, probe: inside }));
    expect(r).toContain(`The database at ${db} can't be opened safely from here`);
    expect(r).toContain('inside the Claude app');
    expect(r).toContain('Start menu');
    // It names the private copy, gives advice for the command-line tools, and the lasting fix.
    expect(r).toContain(`a private copy of that folder (${twin(dir)})`);
    expect(r).toContain("run its command-line tools from a terminal that isn't inside the Claude app");
    expect(r).toContain(`Moving ${twin(dir)} somewhere else fixes this for good.`);
  });

  it("allows a private copy that belongs to another package than the one this process runs in", () => {
    const d = deps({ files: [dir, db], probe: inside });
    d.copies = () => [{ packageFamily: 'Zeta.App_0123456789abc', path: `${LOCAL}\\Packages\\Zeta.App_0123456789abc\\LocalCache\\Local\\AIBucketMonitor` }];
    expect(databaseSplit(db, d)).toBeNull();
  });

  it('still refuses when one file vanishes while it is being checked', () => {
    const d = deps({ files: [dir, `${db}-shm`], privateFiles: [db, `${db}-wal`] });
    const realpath = d.realpath;
    d.realpath = (p) => {
      if (p.endsWith('-wal')) throw new Error('ENOENT');
      return realpath(p);
    };
    expect(databaseSplit(db, d)).toContain('inside the Claude app');
  });

  it('refuses on the files alone, without needing the probe or the list of private copies', () => {
    const mixed = { files: [dir, `${db}-wal`, `${db}-shm`], privateFiles: [db] };
    const noCopies = deps({ ...mixed, copies: false });
    expect(databaseSplit(db, noCopies)).toContain('inside the Claude app');
    expect(noCopies.probed()).toBe(0);
    const skipped: ContainerProbe = { redirected: false, packageFamily: null, target: null, skipped: 'no folder could be made in LOCALAPPDATA' };
    expect(databaseSplit(db, deps({ ...mixed, copies: true, probe: skipped }))).toContain('inside the Claude app');
    // The folder itself seen as the private copy, with the real journal showing through.
    expect(databaseSplit(db, deps({ files: [`${db}-wal`, `${db}-shm`], privateFiles: [dir, db], copies: true, probe: inside }))).toContain('inside the Claude app');
  });

  it('refuses inside the package while a private copy of the folder exists, even before any file is mixed', () => {
    // A journal SQLite created now would land in the private copy.
    expect(databaseSplit(db, deps({ files: [dir, db], copies: true, probe: inside }))).toContain('inside the Claude app');
  });

  it('allows a folder that exists only as a private copy (consistent, just separate), and private copies seen from outside', () => {
    expect(databaseSplit(db, deps({ files: [], privateFiles: [dir, db, `${db}-wal`], copies: true, probe: inside }))).toBeNull();
    expect(databaseSplit(db, deps({ files: [dir, db, `${db}-wal`], copies: true, probe: outside }))).toBeNull();
  });

  it.skipIf(process.platform !== 'win32')('passes a real database and its journal files in a throwaway folder on this PC', () => {
    const folder = tempDir('abm-split-');
    const file = path.join(folder, 'monitor.db');
    for (const f of [file, `${file}-wal`, `${file}-shm`]) writeFileSync(f, '');
    expect(databaseSplit(file)).toBeNull();
  });
});

describe('dataFolderWarnings (logged by the server at start)', () => {
  const dataDir = `${LOCAL}\\AIBucketMonitor`;
  const outside: ContainerProbe = { redirected: false, packageFamily: null, target: `${LOCAL}\\.abm-probe-x` };
  const inside: ContainerProbe = { redirected: true, packageFamily: CLAUDE, target: `${PRIVATE_LOCAL}\\.abm-probe-x` };
  const claudeCopy = { packageFamily: CLAUDE, path: `${PRIVATE_LOCAL}\\AIBucketMonitor` };

  it('says nothing for a normal start', () => {
    expect(dataFolderWarnings(dataDir, outside, [])).toEqual([]);
  });

  it('warns a server running outside about private copies programs in a package see', () => {
    const w = dataFolderWarnings(dataDir, outside, [claudeCopy]);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/^The Claude app has a private copy of this data folder: .*AIBucketMonitor\./);
    expect(w[0]).toContain(`instead of ${dataDir}`);
  });

  it('warns a server started inside a package, naming the private copy it really uses', () => {
    const w = dataFolderWarnings(dataDir, inside, [claudeCopy]);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('started from inside the Claude app (package Claude_pzs8sxrjxfjjc)');
    expect(w[0]).toContain(`this server's data folder is that private copy: ${claudeCopy.path}`);
    expect(w[0]).toContain('Start menu');
  });

  it('warns inside a package even when the data folder has no private copy yet, and lists other packages separately', () => {
    const other = { packageFamily: 'Zeta.App_0123456789abc', path: `${LOCAL}\\Packages\\Zeta.App_0123456789abc\\LocalCache\\Local\\AIBucketMonitor` };
    const w = dataFolderWarnings(dataDir, inside, [other]);
    expect(w).toHaveLength(2);
    expect(w[0]).toContain('new folders this server makes there are private to the Claude app');
    expect(w[1]).toMatch(/^The Zeta\.App app has a private copy/);
  });
});
