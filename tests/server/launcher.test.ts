import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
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
});
