// Drives the dashboard of an installed AI Bucket Monitor in a real browser (Microsoft Edge), for
// tests/installer/clean-install.ps1.
// Copyright (c) 2026 AJACE Holdings LLC. MIT License (see LICENSE).
//
//   node dashboard-check.mjs <evidence folder> <command> <label> [argument]
//
// Commands:
//   setup <label> <setup code>     first-time setup through the launcher-style link
//   login <label>                  sign in with the password
//   state <label>                  open the dashboard and record what it shows
//   refresh <label> <provider>     press the provider card's Refresh button, then record
//   signin <label> <provider>      press the card's sign-in button, then record
//   post <label> <api path>        POST {} to an API path as the dashboard would, then record
//   seed <label>                   change what someone has changed by the time an update arrives
//                                  (the theme, the alert levels, one value typed in by hand), then record
//
// Every command writes browser-<label>.png and state-<label>.json to the evidence folder and
// prints one line of JSON. The password is the test-only one in e2e/test-credentials.ts.
import { chromium } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The installed app's own address. ABM_TEST_URL is for trying this script against a test server.
const BASE = process.env.ABM_TEST_URL ?? 'http://127.0.0.1:4829';
const [evidence, command, label = 'state', argument = ''] = process.argv.slice(2);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const password = /TEST_ADMIN_PASSWORD\s*=\s*'([^']+)'/.exec(readFileSync(path.join(root, 'e2e', 'test-credentials.ts'), 'utf8'))?.[1];
// The signed-in browser state (cookie and token) stays out of the evidence folder.
const storageFile = path.join(process.env.RUNNER_TEMP ?? tmpdir(), 'abm-clean-install-browser.json');
const PROVIDER_NAMES = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini', grok: 'Grok' };
// What "seed" saves, and what an update must keep. Neither is a default.
const SEED = { theme: 'light', alertLevels: [60, 90], manual: { provider: 'gemini', label: 'Typed in before the update', unit: 'percent', used: 42 } };

/** A request made the way the dashboard makes it: same origin, cookie, and the session's token. */
function api(page, method, apiPath, body) {
  return page.evaluate(
    async ({ method, apiPath, body }) => {
      const headers = { Accept: 'application/json', 'x-csrf-token': localStorage.getItem('abm.csrf') ?? '' };
      if (method !== 'GET') headers['Content-Type'] = 'application/json';
      const res = await fetch(apiPath, { method, headers, credentials: 'same-origin', body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      let json = null;
      try {
        json = await res.json();
      } catch {
        /* no JSON body */
      }
      return { status: res.status, json };
    },
    { method, apiPath, body },
  );
}

async function waitForDashboard(page) {
  await page.getByRole('heading', { name: 'AI Bucket Monitor' }).first().waitFor({ timeout: 60_000 });
  for (const id of ['claude', 'openai', 'gemini']) await page.getByTestId(`card-${id}`).waitFor({ timeout: 60_000 });
  // A first check of every provider can still be running.
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 90_000 }).catch(() => {});
  await page.waitForTimeout(800);
}

async function record(page, extra = {}) {
  await page.screenshot({ path: path.join(evidence, `browser-${label}.png`), fullPage: true });
  const cards = await page.evaluate(() =>
    Object.fromEntries([...document.querySelectorAll('[data-testid^="card-"]')].map((el) => [el.getAttribute('data-testid'), el.innerText])),
  );
  const state = {
    label,
    at: new Date().toISOString(),
    address: page.url(),
    session: await api(page, 'GET', '/api/session'),
    dashboard: await api(page, 'GET', '/api/dashboard'),
    sources: await api(page, 'GET', '/api/sources'),
    settings: await api(page, 'GET', '/api/settings'),
    manual: await api(page, 'GET', '/api/manual'),
    cards,
    ...extra,
  };
  writeFileSync(path.join(evidence, `state-${label}.json`), JSON.stringify(state, null, 2));
  const providers = state.dashboard.json?.providers ?? [];
  return {
    ok: true,
    label,
    authenticated: state.session.json?.authenticated ?? null,
    setupRequired: state.session.json?.setupRequired ?? null,
    connection: Object.fromEntries(providers.map((p) => [p.provider, p.connection])),
    monitoring: Object.fromEntries(providers.map((p) => [p.provider, p.monitoringEnabled])),
    // As plain text, so the PowerShell side compares strings.
    theme: state.settings.json?.theme ?? null,
    alertLevels: (state.settings.json?.alerts?.thresholds ?? []).join(','),
    manualValues: (state.manual.json?.entries ?? []).map((e) => `${e.provider}: ${e.label} = ${e.used}`).join('; '),
    ...extra,
  };
}

const browser = await chromium.launch({ channel: 'msedge', headless: true });
let page;
try {
  if (!password) throw new Error('No test password found in e2e/test-credentials.ts.');
  const keepsSession = command !== 'setup' && command !== 'login' && existsSync(storageFile);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'dark',
    storageState: keepsSession ? storageFile : undefined,
  });
  page = await context.newPage();
  let result;

  if (command === 'setup') {
    await page.goto(`${BASE}/#setup=${argument}`);
    await page.getByRole('heading', { name: 'Create your admin password' }).waitFor({ timeout: 60_000 });
    // With the code in the link, the form asks for nothing but the password, and the code leaves the address bar.
    const codeFieldShown = await page.getByLabel(/setup code/i).first().isVisible().catch(() => false);
    const codeLeftInAddress = page.url().includes('setup=');
    await page.screenshot({ path: path.join(evidence, `browser-${label}-form.png`), fullPage: true });
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Create password and continue' }).click();
    await waitForDashboard(page);
    await context.storageState({ path: storageFile });
    const update = await api(page, 'POST', '/api/update-check');
    result = await record(page, { codeFieldShown, codeLeftInAddress, updateCheck: update });
  } else if (command === 'login') {
    await page.goto(BASE);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await waitForDashboard(page);
    await context.storageState({ path: storageFile });
    result = await record(page);
  } else {
    await page.goto(BASE);
    await waitForDashboard(page);
    if (command === 'state') {
      result = await record(page);
    } else if (command === 'refresh') {
      const button = page.getByTestId(`card-${argument}`).getByRole('button', { name: `Refresh ${PROVIDER_NAMES[argument] ?? argument}` }).first();
      let pressed = 'button';
      if (await button.isVisible().catch(() => false)) {
        await button.click();
      } else {
        pressed = 'api';
        await api(page, 'POST', '/api/refresh', { provider: argument });
        await page.reload();
      }
      await page.waitForTimeout(1500);
      await waitForDashboard(page);
      result = await record(page, { pressed });
    } else if (command === 'signin') {
      const card = page.getByTestId(`card-${argument}`);
      const button = card.getByRole('button', { name: /^Sign in (with|to) / }).first();
      const buttonLabel = (await button.isVisible().catch(() => false)) ? (await button.innerText()).trim() : null;
      let response = null;
      if (buttonLabel) await button.click();
      else response = await api(page, 'POST', `/api/providers/${argument}/sign-in`);
      await page.waitForTimeout(4000);
      result = await record(page, { buttonLabel, response });
    } else if (command === 'seed') {
      const settings = await api(page, 'PUT', '/api/settings', { theme: SEED.theme, alerts: { thresholds: SEED.alertLevels } });
      const manual = await api(page, 'POST', '/api/manual', SEED.manual);
      await page.reload();
      await waitForDashboard(page);
      result = await record(page, { seeded: { settings: settings.status, manual: manual.status } });
    } else if (command === 'post') {
      const response = await api(page, 'POST', argument);
      await page.reload();
      await waitForDashboard(page);
      // The dashboard payload in the answer repeats what record() saves; keep the message only.
      result = await record(page, { response: { status: response.status, ok: response.json?.ok ?? null, message: response.json?.message ?? null, error: response.json?.error ?? null } });
    } else {
      throw new Error(`Unknown command: ${command}`);
    }
  }
  console.log(JSON.stringify(result));
} catch (err) {
  try {
    if (page) await page.screenshot({ path: path.join(evidence, `browser-${label}-error.png`), fullPage: true });
  } catch {
    /* the page is gone */
  }
  console.log(JSON.stringify({ ok: false, label, error: String(err?.message ?? err).split('\n')[0] }));
  process.exitCode = 1;
} finally {
  await browser.close();
}
