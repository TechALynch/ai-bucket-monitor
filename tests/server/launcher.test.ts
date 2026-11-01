import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { POWERSHELL, windowsPowerShellEnv } from '../../server/lib/exec.ts';
import { tempDir } from '../helpers.ts';

const SCRIPTS = path.resolve(import.meta.dirname, '..', '..', 'scripts');

describe.runIf(process.platform === 'win32')('the launcher', () => {
  // PowerShell won't exit before the watchdog thread ends: a way out that doesn't tell it the run has
  // finished keeps the launcher, and the tray that waits for it, there until the deadline.
  it('exits as soon as it is done, keeping its exit code, without waiting for its watchdog', () => {
    const app = tempDir('abm-app-');
    mkdirSync(path.join(app, 'scripts'));
    for (const file of ['Start-AIBucketMonitor.ps1', 'ServerProcess.ps1']) copyFileSync(path.join(SCRIPTS, file), path.join(app, 'scripts', file));
    const started = Date.now();
    const r = spawnSync(
      POWERSHELL,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(app, 'scripts', 'Start-AIBucketMonitor.ps1'), '-Port', '1', '-NoBrowser', '-NoPause', '-DataDir', tempDir('abm-data-')],
      { encoding: 'utf8', timeout: 90000, windowsHide: true, env: windowsPowerShellEnv() },
    );
    // Without the app's files it looks like a damaged install, which is the quickest way through.
    expect(r.stdout).toContain('program files are missing');
    expect(r.status).toBe(1);
    expect(Date.now() - started).toBeLessThan(60000);
  }, 100000);

  // The launcher and the stop script run from the home folder on an installed copy, but the tray and
  // the server read a relative ABM_DATA_DIR from the program folder. A mismatch makes the launcher
  // take the running server for a stranger and end it.
  it('reads a relative data folder from the program folder, as the tray and the server do', () => {
    const folder = (value: string) => {
      const r = spawnSync(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `. '${path.join(SCRIPTS, 'ServerProcess.ps1')}'; Get-DataFolder`], {
        cwd: tempDir('abm-cwd-'),
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
        env: windowsPowerShellEnv({ ABM_DATA_DIR: value }),
      });
      return r.stdout.trim();
    };
    const absolute = tempDir('abm-data-');
    expect(folder('mydata')).toBe(path.join(path.dirname(SCRIPTS), 'mydata'));
    // Real paths: Windows PowerShell gives the long form, and a temporary folder may be a short one (CI).
    expect(realpathSync.native(folder(absolute))).toBe(realpathSync.native(absolute));
  }, 40000);
});
