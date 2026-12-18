import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { constants as osConstants, setPriority, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { Page } from '@playwright/test';
import type { AlertKind, ProviderId, SessionInfo } from '../shared/types.ts';
import { TEST_ADMIN_PASSWORD } from './test-credentials.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SHOTS = path.join(ROOT, 'test-results', 'screens');
mkdirSync(SHOTS, { recursive: true });
/** Each test server's own log (its data folder is deleted when it stops). CI keeps this folder. */
export const SERVER_LOGS = path.join(ROOT, 'test-results', 'servers');
mkdirSync(SERVER_LOGS, { recursive: true });
let serversStarted = 0;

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

export interface StartOptions {
  /**
   * Extra environment for the server, for example `{ ABM_DEMO_HISTORY: '1' }`. A value of
   * `undefined` removes a variable that would otherwise be inherited.
   */
  env?: Record<string, string | undefined>;
}

/**
 * Starts the real server (node server/index.ts) on a free port with a throwaway data folder.
 *
 * The server inherits this process's environment, so `ABM_DIST_DIR=dist-mybuild npx playwright
 * test ...` serves a build from another folder and `ABM_DEMO_HISTORY=1` seeds demo history in the
 * "mixed" scenario. With neither set, nothing changes.
 */
export async function startServer(scenario: string | null, opts: StartOptions = {}): Promise<RunningServer> {
  const port = await freePort();
  const baseDir = mkdtempSync(path.join(tmpdir(), 'abm-e2e-'));
  // Demo mode keeps its data in a "demo" subfolder of the configured folder.
  const dataDir = scenario ? path.join(baseDir, 'demo') : baseDir;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ABM_PORT: String(port),
    ABM_DATA_DIR: baseDir,
    // Slow database calls, a blocked event loop and slow requests are logged (server/lib/diagnostics.ts).
    ABM_DIAGNOSTICS: '1',
    ABM_NO_PROVIDER_PROCESSES: scenario ? '0' : '1',
    // Never this PC's own Tailscale, also in real mode (server/access.ts).
    ABM_NO_REAL_TAILSCALE: '1',
  };
  delete env.ABM_QUIET;
  if (scenario) env.ABM_FIXTURES = scenario;
  else delete env.ABM_FIXTURES;
  for (const [k, v] of Object.entries(opts.env ?? {})) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.ts'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  // The server needs little processor time, but needs it at once. On CI (two processors) the
  // browser keeps both busy, and a normal-priority server waited for a turn: its diagnostics
  // showed the event loop stalled for up to 18 s, and the server using no CPU at all during such
  // stalls. That is how requests took 16 s or never came back. Above normal it gets its turn
  // first; the browser and the app's code are unchanged. (The installed app keeps normal
  // priority, as a background app should.)
  try {
    setPriority(proc.pid!, osConstants.priority.PRIORITY_ABOVE_NORMAL);
  } catch {
    /* not allowed here: the server runs at normal priority */
  }
  // The whole output goes to the server's log file. Lines naming something slow are also shown with
  // the test output, so a CI log says when the server stalled without downloading anything.
  serversStarted += 1;
  const logFile = path.join(SERVER_LOGS, `${String(serversStarted).padStart(2, '0')}-${scenario ?? 'live'}-port${port}.log`);
  const logStream = createWriteStream(logFile);
  let output = '';
  let partial = '';
  const onOutput = (d: Buffer) => {
    const text = d.toString();
    if (output.length < 64 * 1024) output += text;
    logStream.write(text);
    const lines = (partial + text).split(/\r?\n/);
    partial = lines.pop() ?? '';
    for (const line of lines) if (line.includes(' DIAG ')) process.stdout.write(`[test server :${port}] ${line}\n`);
  };
  proc.stdout!.on('data', onOutput);
  proc.stderr!.on('data', onOutput);
  proc.once('exit', (code, signal) => logStream.end(`${new Date().toISOString()} (test harness) server exited: ${signal ?? `code ${code}`}\n`));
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
      new Promise<void>((resolve) => {
        // The throwaway data folder goes too, once the server has let go of it.
        const done = () => {
          try {
            rmSync(baseDir, { recursive: true, force: true });
          } catch {
            /* still in use */
          }
          resolve();
        };
        if (proc.exitCode !== null) return done();
        proc.once('exit', () => setTimeout(done, 200));
        proc.kill();
        setTimeout(done, 3000);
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

/**
 * The session token the dashboard keeps in this page's storage. The server wants it next to the
 * cookie on every API call, so requests made outside the page (page.request) send it too.
 */
export async function csrfOf(page: Page): Promise<string> {
  return (await page.evaluate(() => localStorage.getItem('abm.csrf'))) ?? '';
}

/** For a sign-in made through the API: gives its token to the page, as the sign-in screen would. */
export async function adoptToken(page: Page, token: string) {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('abm.csrf', t);
    } catch {
      /* storage unavailable */
    }
  }, token);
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

/**
 * For test.afterEach in specs that intercept requests: the dashboard keeps polling, so a request
 * can still be inside a route handler (waiting for route.fetch) when a test ends, and Playwright
 * would fail the test with "route.fetch: Test ended". The routes are dropped first, and whatever
 * they were still answering is ignored.
 */
export async function dropRoutes({ page }: { page: Page }) {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
}

/** Reads a field of the real /api/session response, with `canEdit` replaced, for view-only tests. */
export async function mockCanEdit(page: Page, canEdit: boolean) {
  await page.route('**/api/session', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as SessionInfo;
    await route.fulfill({ response: res, json: { ...body, canEdit } });
  });
}

/**
 * The test server's database, opened next to the running server. It may be writing at the same
 * moment (a refresh, a backup), so wait for it instead of failing with "database is locked".
 */
export function openTestDb(dataDir: string): DatabaseSync {
  const db = new DatabaseSync(path.join(dataDir, 'monitor.db'));
  db.exec('PRAGMA busy_timeout = 10000');
  return db;
}

/** Readings as the monitor would have recorded them, written straight into the test database. */
export interface SeedSample {
  provider: ProviderId;
  allowanceId: string;
  label: string;
  /** Minutes before now. */
  minutesAgo: number;
  used: number;
}

export function seedSamples(s: RunningServer, samples: SeedSample[]) {
  const db = openTestDb(s.dataDir);
  try {
    const insert = db.prepare(
      'INSERT INTO usage_samples (provider, allowance_id, label, used_percent, observed_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const now = Date.now();
    for (const r of samples) {
      const t = new Date(now - r.minutesAgo * 60_000).toISOString();
      insert.run(r.provider, r.allowanceId, r.label, r.used, t, t);
    }
  } finally {
    db.close();
  }
}

export interface SeedAlert {
  provider: ProviderId;
  allowanceId: string;
  label: string;
  kind: AlertKind;
  level: number | null;
  title: string;
  body: string;
  minutesAgo: number;
  acknowledged?: boolean;
}

export function seedAlerts(s: RunningServer, alerts: SeedAlert[]) {
  const db = openTestDb(s.dataDir);
  try {
    const insert = db.prepare(
      'INSERT INTO alert_events (at, provider, allowance_id, label, kind, level, title, body, acknowledged) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const now = Date.now();
    for (const a of alerts) {
      insert.run(new Date(now - a.minutesAgo * 60_000).toISOString(), a.provider, a.allowanceId, a.label, a.kind, a.level, a.title, a.body, a.acknowledged ? 1 : 0);
    }
  } finally {
    db.close();
  }
}
