import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { TEST_ADMIN_PASSWORD } from './test-credentials.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SHOTS = path.join(ROOT, 'test-results', 'screens');
mkdirSync(SHOTS, { recursive: true });

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

export interface RunningServer {
  url: string;
  dataDir: string;
  setupCode: string;
  proc: ChildProcess;
  stop: () => Promise<void>;
}

/** Starts the real server (node server/index.ts) on a free port with a throwaway data folder. */
export async function startServer(scenario: string | null): Promise<RunningServer> {
  const port = await freePort();
  const baseDir = mkdtempSync(path.join(tmpdir(), 'abm-e2e-'));
  // Demo mode keeps its data in a "demo" subfolder of the configured folder.
  const dataDir = scenario ? path.join(baseDir, 'demo') : baseDir;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ABM_PORT: String(port),
    ABM_DATA_DIR: baseDir,
    ABM_QUIET: '1',
    ABM_NO_PROVIDER_PROCESSES: scenario ? '0' : '1',
  };
  if (scenario) env.ABM_FIXTURES = scenario;
  else delete env.ABM_FIXTURES;
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.ts'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  proc.stdout!.on('data', (d) => (output += d));
  proc.stderr!.on('data', (d) => (output += d));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      const r = await fetch(`${url}/api/health`);
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline || proc.exitCode !== null) throw new Error(`server did not start:\n${output}`);
    await new Promise((r) => setTimeout(r, 150));
  }
  const setupCode = readFileSync(path.join(dataDir, 'setup-code.txt'), 'utf8').trim();
  return {
    url,
    dataDir,
    setupCode,
    proc,
    stop: () =>
      new Promise((resolve) => {
        if (proc.exitCode !== null) return resolve();
        proc.once('exit', () => resolve());
        proc.kill();
        setTimeout(resolve, 3000);
      }),
  };
}

/** Completes first-time setup through the real UI using the launcher-style link. */
export async function setupViaLink(page: Page, s: RunningServer, password = TEST_ADMIN_PASSWORD) {
  await page.goto(`${s.url}/#setup=${s.setupCode}`);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Create password and continue' }).click();
  await page.getByRole('heading', { name: 'AI Bucket Monitor' }).waitFor();
}

export async function login(page: Page, s: RunningServer, password = TEST_ADMIN_PASSWORD) {
  await page.goto(s.url);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'AI Bucket Monitor' }).waitFor();
}

export async function waitForCards(page: Page) {
  await page.getByTestId('card-claude').waitFor();
  await page.getByTestId('card-openai').waitFor();
  await page.getByTestId('card-gemini').waitFor();
  // Let the entrance animation and any in-flight refresh settle.
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
  await page.waitForTimeout(700);
}

export async function noHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}
