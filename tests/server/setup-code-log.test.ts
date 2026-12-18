import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/** Starts the real server on `dataDir`, waits until it is listening, stops it, and returns what it printed. */
async function startAndStop(dataDir: string): Promise<string> {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server', 'index.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      ABM_DATA_DIR: dataDir,
      // A scratch Claude settings folder, so nothing here can touch the real ~/.claude.
      ABM_CLAUDE_CONFIG_DIR: tempDir('abm-claude-'),
      ABM_PORT: String(await freePort()),
      ABM_NO_PROVIDER_PROCESSES: '1',
      ABM_QUIET: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setInterval(() => {
        if (!/running at/.test(output)) return;
        clearInterval(timer);
        resolve();
      }, 100);
      child.once('exit', (code) => {
        clearInterval(timer);
        reject(new Error(`the server exited (${code}): ${output}`));
      });
    });
    return output;
  } finally {
    child.removeAllListeners('exit');
    child.kill();
  }
}

describe('the first-run setup code', () => {
  it('stays out of the server log, which only says where to find it', async () => {
    const dataDir = tempDir();
    const output = await startAndStop(dataDir);
    const code = readFileSync(path.join(dataDir, 'setup-code.txt'), 'utf8').trim();
    expect(code).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(output).toContain('setup-code.txt');
    expect(output).not.toContain(code);
  }, 30000);

  it('is kept when the server starts again before setup is finished', async () => {
    const dataDir = tempDir();
    const file = path.join(dataDir, 'setup-code.txt');
    writeFileSync(file, 'Saved-setup-code_1234\n');
    await startAndStop(dataDir);
    expect(readFileSync(file, 'utf8').trim()).toBe('Saved-setup-code_1234');
  }, 30000);

  it('is replaced when the saved one is not a valid code', async () => {
    const dataDir = tempDir();
    const file = path.join(dataDir, 'setup-code.txt');
    writeFileSync(file, 'too short\n');
    await startAndStop(dataDir);
    expect(readFileSync(file, 'utf8').trim()).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  }, 30000);
});
