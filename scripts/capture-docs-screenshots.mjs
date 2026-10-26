// Captures the README / documentation screenshots from the REAL running app in demo mode
// (labelled fixture data and a generated history; no account, no credentials, nothing personal).
//
//   npm run build            (or point ABM_DIST_DIR at a build)
//   node scripts/capture-docs-screenshots.mjs [outDir]
//
// Starts its own throwaway instance on a free port with a temporary data folder, signs in with the
// test-only password from e2e/test-credentials.ts, and writes PNGs to docs/images by default.
// Any text that looks like a Windows user path is masked before each capture.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(process.argv[2] ?? path.join(root, 'docs', 'images'));
mkdirSync(outDir, { recursive: true });

const PASSWORD = /TEST_ADMIN_PASSWORD = '([^']+)'/.exec(readFileSync(path.join(root, 'e2e', 'test-credentials.ts'), 'utf8'))[1];

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });

async function startDemo(scenario, withHistory) {
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), 'abm-docs-'));
  const env = {
    ...process.env,
    ABM_PORT: String(port),
    ABM_DATA_DIR: dataDir,
    ABM_FIXTURES: scenario,
    ABM_NO_PROVIDER_PROCESSES: '1',
    ABM_QUIET: '1',
    ABM_TIMEZONE: 'America/New_York',
  };
  if (withHistory) env.ABM_DEMO_HISTORY = '1';
  else delete env.ABM_DEMO_HISTORY;
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.ts'], { cwd: root, env, stdio: 'ignore', windowsHide: true });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const code = readFileSync(path.join(dataDir, 'demo', 'setup-code.txt'), 'utf8').trim();
  return {
    url,
    code,
    dataDir,
    stop: () => {
      proc.kill();
      setTimeout(() => rmSync(dataDir, { recursive: true, force: true }), 800);
    },
  };
}

/** Replaces anything that looks like a Windows user path with a neutral one, in visible text. */
const mask = (page) =>
  page.evaluate(() => {
    const re = /[A-Za-z]:\\Users\\[^\\\s"']+/g;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (re.test(n.nodeValue ?? '')) n.nodeValue = n.nodeValue.replace(re, 'C:\\Users\\you');
      re.lastIndex = 0;
    }
  });

const shots = [];
async function shot(page, name, opts = {}) {
  await page.waitForTimeout(opts.settle ?? 700);
  await mask(page);
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: opts.fullPage ?? false, clip: opts.clip });
  shots.push([name, statSync(file).size]);
}

/** Grok is off until someone turns it on; the screenshots show it on, as a Grok user would see it. */
async function turnOnGrok(page) {
  await page.evaluate(async () => {
    const token = localStorage.getItem('abm.csrf') ?? '';
    await fetch('/api/providers/grok/connect', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': token }, body: '{}' });
  });
}

/** Demo mode turns Gemini on; a new install starts with it off, next to the note about Google's terms. */
async function turnOffGemini(page) {
  await page.evaluate(async () => {
    const token = localStorage.getItem('abm.csrf') ?? '';
    await fetch('/api/providers/gemini/disconnect', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': token }, body: '{}' });
  });
  await page.reload();
  await page.getByTestId('card-claude').waitFor();
}

async function setTheme(page, theme) {
  await page.evaluate(async (t) => {
    // The dashboard keeps its session token in its own storage; the server wants it with the cookie.
    const token = localStorage.getItem('abm.csrf') ?? '';
    await fetch('/api/settings', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-csrf-token': token },
      body: JSON.stringify({ theme: t, onboardingCompleted: true }),
    });
  }, theme);
  await page.reload();
  try {
    await page.getByRole('button', { name: /refresh all/i }).waitFor({ timeout: 15000 });
  } catch (err) {
    // Kept out of the docs folder: it is not masked and only helps find what went wrong.
    mkdirSync(path.join(root, 'test-results'), { recursive: true });
    await page.screenshot({ path: path.join(root, 'test-results', 'docs-capture-failure.png') });
    console.error('Page text at failure:', (await page.locator('body').innerText()).slice(0, 600));
    throw err;
  }
  await page.waitForTimeout(900);
}

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge', headless: true });
const ctxOpts = { colorScheme: 'dark', timezoneId: 'America/New_York', locale: 'en-US' };
const demo = await startDemo('mixed', true);
const empty = await startDemo('empty', false);
try {
  // ---- first run: create the password (before submitting) ----
  {
    const ctx = await browser.newContext({ ...ctxOpts, viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${demo.url}/#setup=${demo.code}`);
    await page.getByLabel('Password', { exact: true }).waitFor();
    await shot(page, 'onboarding-create-password');
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create password and continue' }).click();
    await page.getByTestId('card-claude').waitFor();
    await page.waitForTimeout(900);
    await turnOnGrok(page);

    // ---- desktop dark ----
    await setTheme(page, 'dark');
    await shot(page, 'dashboard-dark', { settle: 1200 });

    // arranging the cards (Customize), then back to the default layout
    await page.getByTestId('customize-button').click();
    await page.getByTestId('customize-panel').waitFor();
    await shot(page, 'customize-dark', { settle: 900 });
    await page.getByRole('button', { name: 'Done' }).click();

    // alerts panel
    const bell = page.getByRole('button', { name: /alerts/i }).first();
    if (await bell.count()) {
      await bell.click();
      await shot(page, 'alerts-panel');
      await page.keyboard.press('Escape');
      // Closing the panel hands focus back to the bell; without this its focus ring shows in the next views.
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    }

    // other views
    await page.goto(`${demo.url}/#/activity`);
    await page.waitForTimeout(1500);
    await shot(page, 'activity-dark', { settle: 1200 });
    await page.goto(`${demo.url}/#/credits`);
    await page.waitForTimeout(1000);
    await shot(page, 'credits-dark');

    // settings sections
    await page.goto(`${demo.url}/#/overview`);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.waitForTimeout(800);
    for (const [id, name] of [['settings-providers', 'settings-providers'], ['settings-alerts', 'settings-alerts'], ['settings-access', 'settings-access'], ['settings-data', 'settings-data'], ['settings-help', 'settings-help']]) {
      await page.evaluate((i) => document.getElementById(i)?.scrollIntoView({ block: 'start' }), id);
      await shot(page, name);
    }
    await page.keyboard.press('Escape');

    // ---- desktop light ----
    await setTheme(page, 'light');
    await shot(page, 'dashboard-light', { settle: 1200 });

    // ---- mobile ----
    await setTheme(page, 'dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${demo.url}/#/overview`);
    await page.waitForTimeout(1200);
    await shot(page, 'mobile-dashboard', { settle: 1000 });
    await page.goto(`${demo.url}/#/activity`);
    await page.waitForTimeout(1500);
    await shot(page, 'mobile-activity', { settle: 1000 });
    await ctx.close();
  }

  // ---- first-run checklist (nothing connected yet) ----
  {
    const ctx = await browser.newContext({ ...ctxOpts, viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${empty.url}/#setup=${empty.code}`);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create password and continue' }).click();
    await page.getByTestId('card-claude').waitFor();
    await turnOffGemini(page);
    await page.getByTestId('gemini-terms-note').first().waitFor();
    await page.waitForTimeout(1200);
    await shot(page, 'onboarding-checklist', { settle: 1000 });
    await ctx.close();
  }
} finally {
  await browser.close();
  demo.stop();
  empty.stop();
}

for (const [name, size] of shots) console.log(`${name}.png  ${(size / 1024).toFixed(0)} KB`);
console.log(`\nWrote ${shots.length} screenshots to ${outDir}`);
