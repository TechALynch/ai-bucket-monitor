import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { POWERSHELL, signInScript, windowsPowerShellEnv, type SignInFlow } from '../../server/lib/exec.ts';
import { tempDir } from '../helpers.ts';

const SYSTEM32 = path.dirname(path.dirname(path.dirname(POWERSHELL)));
// Any program that takes arguments and exits stands in for the provider's CLI.
const STAND_IN = path.join(SYSTEM32, 'where.exe');

/** Runs a sign-in script the way the window does, minus the window title (there is no window here). */
function run(flow: SignInFlow, home: string, local: string, pathFolder?: string) {
  const script = signInScript(flow).split('\n').slice(1).join('\n');
  return spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    cwd: home,
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
    env: windowsPowerShellEnv({ USERPROFILE: home, LOCALAPPDATA: local, PATH: [pathFolder, SYSTEM32].filter(Boolean).join(';') }),
  });
}

describe.runIf(process.platform === 'win32')('the sign-in window', () => {
  it("runs Claude Code from its installer's folder when that folder is not on PATH", () => {
    const home = tempDir('abm-home-');
    mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    copyFileSync(STAND_IN, path.join(home, '.local', 'bin', 'claude.exe'));
    const r = run('claude', home, tempDir('abm-local-'));
    expect(r.stdout).toContain('Running: claude auth login');
    expect(r.stderr).not.toMatch(/not recognized/);
    expect(r.stdout).not.toContain("isn't installed");
  });

  it('prefers the copy on PATH to the one in the installer folder', () => {
    const home = tempDir('abm-home-');
    // Not a program: Windows refuses to run it, so this fails if the script picks this copy.
    mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    writeFileSync(path.join(home, '.local', 'bin', 'claude.exe'), '');
    const folder = tempDir('abm-path-');
    copyFileSync(STAND_IN, path.join(folder, 'claude.exe'));
    const r = run('claude', home, tempDir('abm-local-'), folder);
    expect(r.stdout).toContain('Running: claude auth login');
    expect(r.stderr).not.toMatch(/failed to run|not a valid/i);
  });

  it("runs Codex from OpenAI's installer folder when that folder is not on PATH", () => {
    const local = tempDir('abm-local-');
    mkdirSync(path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'), { recursive: true });
    copyFileSync(STAND_IN, path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'));
    const r = run('openai', tempDir('abm-home-'), local);
    expect(r.stdout).toContain('Running: codex login');
    expect(r.stderr).not.toMatch(/not recognized/);
  });

  it('says plainly what to install when Claude Code is missing, with no PowerShell error', () => {
    const r = run('claude', tempDir('abm-home-'), tempDir('abm-local-'));
    expect(r.stdout).toContain("Claude Code's command-line tool (claude) isn't installed on this PC.");
    expect(r.stdout).toContain('https://code.claude.com/docs/en/setup');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it('says plainly what to install when Codex is missing, with no PowerShell error', () => {
    const r = run('openai', tempDir('abm-home-'), tempDir('abm-local-'));
    expect(r.stdout).toContain("The Codex CLI isn't installed on this PC.");
    expect(r.stdout).toContain('separate install from the Codex app in the Microsoft Store');
    expect(r.stdout).toContain('https://developers.openai.com/codex/cli');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });
});
