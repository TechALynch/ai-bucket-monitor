import { readFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { AppSettings } from '../shared/types.ts';
import { ROOT, SHOTS, csrfOf, dropRoutes, login, noHorizontalOverflow, setupViaLink, startServer, waitForCards, type RunningServer } from './harness.ts';
import { TEST_ADMIN_PASSWORD } from './test-credentials.ts';

// The settings sheet: sections, alerts, devices, access policy, data and about. Runs against the
// real server in demo mode (which simulates Tailscale and never shows a desktop notification).

let s: RunningServer;
test.beforeAll(async () => {
  s = await startServer('mixed');
});
test.afterAll(async () => s.stop());
test.describe.configure({ mode: 'serial' });
// A request still inside a route handler when a test ends must not fail it (see dropRoutes).
test.afterEach(dropRoutes);

// Screenshots must not carry this machine's folder names: the data folder line is masked.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/sources', async (route) => {
    const r = await route.fetch();
    const raw = JSON.stringify(s.dataDir).slice(1, -1);
    const neutral = JSON.stringify('C:\\Users\\Example\\AppData\\Local\\AIBucketMonitor').slice(1, -1);
    await route.fulfill({ response: r, body: (await r.text()).split(raw).join(neutral) });
  });
});

async function openSettings(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Wide layouts list every section on one scrolling page, narrow ones fold them into disclosures. */
async function showSection(sheet: Locator, title: string) {
  const trigger = sheet.locator('h3 > button', { hasText: new RegExp(`^${title}$`) });
  if (await trigger.count()) {
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  } else {
    await sheet.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: title }).click();
  }
}

async function readSettings(page: Page): Promise<AppSettings> {
  const r = await page.request.get(`${s.url}/api/settings`, { headers: { 'X-CSRF-Token': await csrfOf(page) } });
  return (await r.json()) as AppSettings;
}

async function axeSheet(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).include('[data-testid="settings-sheet"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${label}: ${v.id}: ${v.nodes.length} node(s): ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

test('the sheet lists its sections and jumps between them', async ({ page }) => {
  await setupViaLink(page, s);
  await waitForCards(page);
  const sheet = await openSettings(page);
  const nav = sheet.getByRole('navigation', { name: 'Settings sections' });
  for (const name of ['General', 'Providers', 'Alerts', 'Access', 'Data', 'Help & feedback', 'About']) {
    await expect(nav.getByRole('button', { name })).toBeVisible();
  }
  await expect(nav.getByRole('button', { name: 'General' })).toHaveAttribute('aria-current', 'location');
  await nav.getByRole('button', { name: 'Alerts' }).click();
  await expect(sheet.getByRole('heading', { name: 'Alerts', level: 3 })).toBeFocused();
  await expect(nav.getByRole('button', { name: 'Alerts' })).toHaveAttribute('aria-current', 'location');
  await page.screenshot({ path: path.join(SHOTS, 'settings-sheet-wide.png') });
});

test('alerts: levels are validated, saved and can be removed; switches save at once', async ({ page }) => {
  await login(page, s);
  await waitForCards(page);
  const sheet = await openSettings(page);
  await showSection(sheet, 'Alerts');
  const levels = sheet.getByRole('list', { name: 'Alert levels' });
  await expect(levels).toContainText('80%');
  await expect(levels).toContainText('95%');

  const input = sheet.getByLabel('Add a level (%)');
  const add = sheet.getByRole('button', { name: 'Add level' });
  for (const [typed, message] of [
    ['120', 'Levels run from 50% to 99%.'],
    ['49', 'Levels run from 50% to 99%.'],
    ['80', '80% is already one of your levels.'],
    ['eighty', 'Use a whole number from 50 to 99'],
    ['', 'Type a whole number from 50 to 99.'],
  ] as const) {
    await input.fill(typed);
    await add.click();
    await expect(sheet.getByRole('alert').filter({ hasText: message })).toBeVisible();
  }
  expect((await readSettings(page)).alerts.thresholds).toEqual([80, 95]);

  await input.fill('85');
  await input.press('Enter');
  await expect(levels).toContainText('85%');
  await expect.poll(async () => (await readSettings(page)).alerts.thresholds).toEqual([80, 85, 95]);

  await input.fill('90');
  await add.click();
  await expect(levels.getByRole('listitem')).toHaveCount(4);
  await expect(sheet.getByText('the most allowed')).toBeVisible();
  await expect(input).toHaveCount(0);

  await sheet.getByRole('button', { name: 'Remove the 85% level' }).click();
  await expect(levels.getByRole('listitem')).toHaveCount(3);
  await expect.poll(async () => (await readSettings(page)).alerts.thresholds).toEqual([80, 90, 95]);

  await sheet.getByRole('button', { name: 'Use the usual levels (80% and 95%)' }).click();
  await expect(levels.getByRole('listitem')).toHaveCount(2);
  await expect.poll(async () => (await readSettings(page)).alerts.thresholds).toEqual([80, 95]);

  // The last level can't be removed.
  await sheet.getByRole('button', { name: 'Remove the 80% level' }).click();
  await expect(levels.getByRole('listitem')).toHaveCount(1);
  await expect(sheet.getByRole('button', { name: 'Remove the 95% level' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Use the usual levels (80% and 95%)' }).click();

  // Switches save without a button and survive a reload.
  const onReset = sheet.getByTestId('alerts-on-reset');
  await expect(onReset).toHaveAttribute('data-state', 'checked');
  await onReset.click();
  await expect(onReset).toHaveAttribute('data-state', 'unchecked');
  await expect.poll(async () => (await readSettings(page)).alerts.onReset).toBe(false);
  await page.reload();
  await waitForCards(page);
  const again = await openSettings(page);
  await showSection(again, 'Alerts');
  await expect(again.getByTestId('alerts-on-reset')).toHaveAttribute('data-state', 'unchecked');
  await again.getByTestId('alerts-on-reset').click();
  await expect.poll(async () => (await readSettings(page)).alerts.onReset).toBe(true);
});

test('alerts: the master switch dims the rest, and the desktop test explains itself in demo mode', async ({ page }) => {
  await login(page, s);
  await waitForCards(page);
  const sheet = await openSettings(page);
  await showSection(sheet, 'Alerts');
  const master = sheet.getByTestId('alerts-enabled');
  await master.click();
  await expect(master).toHaveAttribute('data-state', 'unchecked');
  await expect.poll(async () => (await readSettings(page)).alerts.enabled).toBe(false);
  await expect(sheet.getByTestId('alerts-on-limit')).toBeDisabled();
  await expect(sheet.getByTestId('alerts-desktop')).toBeDisabled();
  await expect(sheet.getByLabel('Add a level (%)')).toBeDisabled();
  await master.click();
  await expect(sheet.getByTestId('alerts-on-limit')).toBeEnabled();

  // The explanation of how alerts behave is on the page, in plain words.
  await expect(sheet.getByText('so they work with the dashboard closed')).toBeVisible();
  await expect(sheet.getByText('Each level fires once per window')).toBeVisible();
  await expect(sheet.getByText('recorded quietly')).toBeVisible();

  await sheet.getByRole('button', { name: 'Send a test notification' }).click();
  await expect(sheet.getByTestId('alerts-test-result')).toContainText('Demo mode: no desktop notification is shown.');
});

test('devices: this device is marked, others can be signed out one by one or all at once', async ({ page, browser }) => {
  await login(page, s);
  await waitForCards(page);

  // Earlier tests left their own sign-ins behind: start from this device alone.
  const first = await openSettings(page);
  await showSection(first, 'Access');
  const leftovers = first.getByTestId('devices').getByRole('button', { name: 'Sign out other devices' });
  if (await leftovers.count()) {
    await leftovers.click();
    await first.getByTestId('devices').getByRole('button', { name: 'Sign out other devices' }).last().click();
    await expect(first.getByTestId('devices').getByTestId('device')).toHaveCount(0);
  }
  await page.keyboard.press('Escape');

  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await login(otherPage, s);
  const third = await browser.newContext();
  const thirdPage = await third.newPage();
  await login(thirdPage, s);

  const sheet = await openSettings(page);
  await showSection(sheet, 'Access');
  const devices = sheet.getByTestId('devices');
  await expect(devices.getByTestId('device')).toHaveCount(2);
  await expect(devices.getByTestId('device-current')).toContainText('This device');
  await expect(devices.getByTestId('device-current')).toContainText('This PC');
  await expect(devices.getByTestId('device-current')).toContainText('Password');
  await expect(devices.getByTestId('device-current')).toContainText('Last active');
  await expect(devices.getByTestId('device-current')).toContainText('Expires');
  await expect(devices.getByTestId('device-current').getByRole('button', { name: /Sign out/ })).toHaveCount(0);

  // One device, with a confirmation first.
  await devices.getByTestId('device').first().getByRole('button', { name: /^Sign out/ }).click();
  await expect(devices.getByText('Sign out this device?')).toBeVisible();
  await devices.getByRole('button', { name: 'Cancel' }).click();
  await expect(devices.getByTestId('device')).toHaveCount(2);
  await devices.getByTestId('device').first().getByRole('button', { name: /^Sign out/ }).click();
  await devices.getByRole('button', { name: 'Sign out device' }).click();
  await expect(devices.getByTestId('device')).toHaveCount(1);
  await expect(sheet.getByText('That device is signed out.')).toBeVisible();

  // All the rest.
  await devices.getByRole('button', { name: 'Sign out other devices' }).click();
  await expect(devices.getByText('Sign out all 1 other device?')).toBeVisible();
  await devices.getByRole('button', { name: 'Sign out other devices' }).last().click();
  await expect(devices.getByTestId('device')).toHaveCount(0);
  await expect(devices.getByTestId('device-current')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'settings-devices.png') });

  // The signed-out browsers are sent back to sign in on their next request.
  await otherPage.getByRole('button', { name: 'Refresh all' }).click();
  await expect(otherPage.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await thirdPage.getByRole('button', { name: 'Refresh all' }).click();
  await expect(thirdPage.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await other.close();
  await third.close();
});

test('other devices can change things: off by default, on only with the password', async ({ page }) => {
  await login(page, s);
  await waitForCards(page);
  const sheet = await openSettings(page);
  await showSection(sheet, 'Access');
  const card = sheet.getByTestId('remote-edits');
  const toggle = sheet.getByTestId('toggle-remote-edits');
  await expect(toggle).toHaveAttribute('data-state', 'unchecked');
  await expect(card).toContainText('phones and other devices can look at the dashboard but not change anything');
  await expect(card).toContainText('Accounts, providers, access settings, signing devices out and deleting history always stay on this PC');

  await toggle.click();
  // Nothing changes until the password is confirmed.
  await expect(toggle).toHaveAttribute('data-state', 'unchecked');
  await card.getByLabel('Confirm with your password').fill('definitely not it');
  await card.getByRole('button', { name: 'Allow changes from other devices' }).click();
  await expect(sheet.getByRole('alert').filter({ hasText: 'Your password is not correct.' })).toBeVisible();
  await expect(toggle).toHaveAttribute('data-state', 'unchecked');

  await card.getByLabel('Confirm with your password').fill(TEST_ADMIN_PASSWORD);
  await card.getByRole('button', { name: 'Allow changes from other devices' }).click();
  await expect(toggle).toHaveAttribute('data-state', 'checked');
  await expect(sheet.getByText('Other devices can now change settings and manual values.')).toBeVisible();
  const on = await (await page.request.get(`${s.url}/api/access`, { headers: { 'X-CSRF-Token': await csrfOf(page) } })).json();
  expect(on.remoteEdits).toBe(true);
  await page.screenshot({ path: path.join(SHOTS, 'settings-remote-edits.png') });

  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'unchecked');
  await expect(sheet.getByText('Other devices are view-only again.')).toBeVisible();
  const off = await (await page.request.get(`${s.url}/api/access`, { headers: { 'X-CSRF-Token': await csrfOf(page) } })).json();
  expect(off.remoteEdits).toBe(false);
});

test('a Tailscale Funnel exposure is a loud, plain warning with the fix', async ({ page }) => {
  await login(page, s);
  await waitForCards(page);
  await page.route('**/api/access', async (route) => {
    const r = await route.fetch();
    const body = (await r.json()) as { tailscale: { funnel: boolean } };
    body.tailscale.funnel = true;
    await route.fulfill({ response: r, json: body });
  });
  const sheet = await openSettings(page);
  await showSection(sheet, 'Access');
  const warning = sheet.getByTestId('funnel-warning');
  await expect(warning).toBeVisible();
  await expect(warning).toHaveAttribute('role', 'alert');
  await expect(warning).toContainText('Tailscale Funnel is exposing this dashboard to the whole internet.');
  await expect(warning).toContainText('tailscale funnel reset');
  // It also shows at the top of the sheet, with a way to the details.
  await expect(sheet.getByText('Security warning: this dashboard is open to the internet through Tailscale Funnel.')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'settings-funnel-warning.png') });
  await axeSheet(page, 'funnel');
  await page.unroute('**/api/access');
});

test('a Funnel check that could not be made says so, instead of showing nothing', async ({ page }) => {
  await login(page, s);
  await waitForCards(page);
  await page.route('**/api/access', async (route) => {
    const r = await route.fetch();
    const body = (await r.json()) as { tailscale: { funnel: boolean; funnelUnknown: boolean } };
    body.tailscale.funnel = false;
    body.tailscale.funnelUnknown = true;
    await route.fulfill({ response: r, json: body });
  });
  const sheet = await openSettings(page);
  await showSection(sheet, 'Access');
  const notice = sheet.getByTestId('funnel-unknown');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Couldn't check whether Tailscale Funnel is on.");
  await expect(notice).toContainText('tailscale serve status');
  await expect(sheet.getByTestId('funnel-warning')).toHaveCount(0);
  await axeSheet(page, 'funnel-unknown');
  await page.unroute('**/api/access');
});

test('help & feedback: each link opens the right GitHub page in a new tab, and nothing is sent from the app', async ({ page }) => {
  await login(page, s);
  await waitForCards(page);
  const sheet = await openSettings(page);
  await showSection(sheet, 'Help & feedback');
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string; repository: { url: string } };
  const repo = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
  const expected: Record<string, string> = {
    'help-report-bug': `${repo}/issues/new?template=bug_report.yml`,
    'help-request-feature': `${repo}/issues/new?template=feature_request.yml`,
    'help-known-issues': `${repo}/issues?q=is%3Aissue%20is%3Aopen%20label%3Abug`,
    'help-documentation': `${repo}#readme`,
    'help-security': `${repo}/security/policy`,
  };
  for (const [id, href] of Object.entries(expected)) {
    const link = sheet.getByTestId(id);
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  expect(repo).toMatch(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
  await expect(sheet.getByTestId('help-report-bug')).toContainText(pkg.version);
  await expect(sheet.getByText('These links open GitHub in your browser; this app sends nothing.')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'settings-help.png') });
});

test('about: version, publisher, privacy and the update check in plain words', async ({ page }) => {
  await login(page, s);
  await waitForCards(page);
  const sheet = await openSettings(page);
  await showSection(sheet, 'About');
  await expect(sheet.getByTestId('app-version')).toHaveText(/^\d+\.\d+\.\d+/);
  await expect(sheet.getByText('AJACE Holdings LLC')).toBeVisible();
  await expect(sheet.getByText('Not affiliated with, endorsed by or sponsored by Anthropic, OpenAI, Google or xAI.')).toBeVisible();
  await expect(sheet.getByText('This contacts GitHub only when you press the button.')).toBeVisible();
  await expect(sheet.getByText("Nothing is sent anywhere except each provider's own tools")).toBeVisible();
  // No address has come back from GitHub yet, so no project links are shown.
  await expect(sheet.getByRole('list', { name: 'Project links' })).toHaveCount(0);

  const reply = (body: Record<string, unknown>) => async (route: import('@playwright/test').Route) => {
    await route.fulfill({ json: { currentVersion: '1.0.0', checkedAt: new Date().toISOString(), error: null, ...body } });
  };

  await page.route('**/api/update-check', reply({ latestVersion: '1.2.0', upToDate: false, url: 'https://github.com/example-owner/example-repo/releases/tag/v1.2.0' }));
  await sheet.getByRole('button', { name: 'Check for updates' }).click();
  const result = sheet.getByTestId('update-result');
  await expect(result).toContainText('A newer version is available: 1.2.0.');
  await expect(result).toContainText('You have 1.0.0.');
  await expect(result.getByRole('link', { name: /Open the release page/ })).toHaveAttribute(
    'href',
    'https://github.com/example-owner/example-repo/releases/tag/v1.2.0',
  );
  const links = sheet.getByRole('list', { name: 'Project links' });
  await expect(links.getByRole('link', { name: /Source code/ })).toHaveAttribute('href', 'https://github.com/example-owner/example-repo');
  await expect(links.getByRole('link', { name: /License \(MIT\)/ })).toHaveAttribute('href', /example-owner\/example-repo\/blob\/HEAD\/LICENSE$/);
  await expect(links.getByRole('link', { name: /Security policy/ })).toHaveAttribute('href', 'https://github.com/example-owner/example-repo/security/policy');
  await page.screenshot({ path: path.join(SHOTS, 'settings-about-update.png') });

  await page.unroute('**/api/update-check');
  await page.route('**/api/update-check', reply({ latestVersion: '1.0.0', upToDate: true, url: null }));
  await sheet.getByRole('button', { name: 'Check for updates' }).click();
  await expect(result).toContainText('You have the newest version (1.0.0).');
  // Without an address from GitHub there are no links.
  await expect(links).toHaveCount(0);

  await page.unroute('**/api/update-check');
  await page.route('**/api/update-check', reply({ latestVersion: null, upToDate: null, url: null, error: "Couldn't reach GitHub: offline" }));
  await sheet.getByRole('button', { name: 'Check for updates' }).click();
  await expect(result).toContainText("Could not check for updates: Couldn't reach GitHub: offline");
  await expect(links).toHaveCount(0);
  await page.unroute('**/api/update-check');
});

test('data: export asks for the choices and downloads; deleting history asks first', async ({ page }) => {
  await login(page, s);
  await waitForCards(page);
  const sheet = await openSettings(page);
  await showSection(sheet, 'Data');
  const link = sheet.getByTestId('export-link');
  await sheet.getByLabel('Provider', { exact: true }).selectOption('claude');
  await sheet.getByLabel('Detail', { exact: true }).selectOption('readings');
  await sheet.getByLabel('From (optional)').fill('2026-01-01');
  await sheet.getByLabel('To (optional)').fill('2026-12-31');
  const [request, download] = await Promise.all([page.waitForRequest(/\/api\/export\.csv/), page.waitForEvent('download'), link.click()]);
  // The session token travels in a header, never in the address.
  expect(new URL(request.url()).search).toBe('?from=2026-01-01&to=2026-12-31&provider=claude&granularity=readings');
  expect(await request.headerValue('x-csrf-token')).toBe(await csrfOf(page));
  expect(download.suggestedFilename()).toMatch(/^ai-bucket-monitor-readings-\d{4}-\d{2}-\d{2}\.csv$/);
  const file = readFileSync((await download.path())!, 'utf8');
  expect(file.split(/\r?\n/)[0]).toBe('observed_at,provider,allowance_id,label,percent_used');

  await sheet.getByLabel('From (optional)').fill('2026-12-31');
  await sheet.getByLabel('To (optional)').fill('2026-01-01');
  await expect(sheet.getByText('The start date is after the end date.')).toBeVisible();
  await expect(sheet.getByTestId('export-link')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Download CSV' })).toBeDisabled();

  await expect(sheet.getByText('kept in detail for 90 days, and as one summary per day for 400 days')).toBeVisible();
  await expect(sheet.getByTestId('data-storage')).toContainText('Data folder');

  const del = sheet.getByTestId('delete-history');
  await del.getByRole('button', { name: 'Delete recorded history' }).click();
  await expect(del.getByText('Delete the activity calendar, readings and alert log?')).toBeVisible();
  await del.getByRole('button', { name: 'Cancel' }).click();
  await expect(del.getByRole('button', { name: 'Delete recorded history' })).toBeVisible();
  await del.getByRole('button', { name: 'Delete recorded history' }).click();
  await del.getByRole('button', { name: 'Delete history' }).click();
  await expect(sheet.getByText(/Deleted \d+ recorded readings?, the activity calendar and the alert log\./)).toBeVisible();
});

test('a view-only device sees why nothing can be changed', async ({ page }) => {
  await login(page, s);
  await waitForCards(page);
  // Answer as a phone that has not been allowed to change things.
  await page.route('**/api/session', async (route) => {
    const r = await route.fetch();
    const body = (await r.json()) as Record<string, unknown>;
    await route.fulfill({ response: r, json: { ...body, onThisPc: false, canEdit: false } });
  });
  await page.reload();
  await waitForCards(page);
  const sheet = await openSettings(page);
  await expect(
    sheet.getByText('This device can look but not change things. Change settings on the laptop, or allow changes from other devices under Access.'),
  ).toBeVisible();
  await expect(sheet.getByTestId('toggle-monitoring')).toBeDisabled();
  await expect(sheet.getByRole('combobox', { name: 'Refresh interval' })).toBeDisabled();
  await expect(sheet.getByRole('radio', { name: 'Light' })).toBeDisabled();
  await showSection(sheet, 'Alerts');
  await expect(sheet.getByTestId('alerts-enabled')).toBeDisabled();
  await expect(sheet.getByRole('button', { name: 'Remove the 80% level' })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: 'Send a test notification' })).toBeDisabled();
  await expect(sheet.getByText('Test notifications can be sent only from the laptop itself.')).toBeVisible();
  await showSection(sheet, 'Access');
  await expect(sheet.getByTestId('toggle-remote-edits')).toBeDisabled();
  await expect(sheet.getByText('Only the laptop itself can change this.')).toBeVisible();
  await expect(sheet.getByTestId('devices')).toContainText('Signing a device out can be done only on the laptop itself.');
  await expect(sheet.getByRole('button', { name: 'Turn on phone access' })).toHaveCount(0);
  await showSection(sheet, 'Data');
  await expect(sheet.getByText('History can be deleted only on the laptop itself.')).toBeVisible();
  // Looking is still allowed: the export works.
  await expect(sheet.getByTestId('export-link')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'settings-read-only.png') });
  await axeSheet(page, 'read-only');
  await page.unroute('**/api/session');
});

test('accessibility: no serious problems in the dark or light theme, and the sheet works from the keyboard', async ({ page }) => {
  // Fourteen scans and a walk through the sheet: about 30 s on CI's two processors, over a minute when they are busy.
  test.slow();
  await login(page, s);
  await waitForCards(page);
  const sheet = await openSettings(page);
  for (const title of ['General', 'Providers', 'Alerts', 'Access', 'Data', 'Help & feedback', 'About']) {
    await showSection(sheet, title);
    await axeSheet(page, `sheet-dark-${title}`);
  }

  await sheet.getByRole('radio', { name: 'Light' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  for (const title of ['General', 'Providers', 'Alerts', 'Access', 'Data', 'Help & feedback', 'About']) {
    await showSection(sheet, title);
    await axeSheet(page, `sheet-light-${title}`);
  }
  await page.screenshot({ path: path.join(SHOTS, 'settings-sheet-light.png') });
  await sheet.getByRole('radio', { name: 'Dark' }).click();

  // Keyboard: Tab stays inside the sheet, the section list is operable, Escape closes and returns focus.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeFocused();
  const again = await openSettings(page);
  const nav = again.getByRole('navigation', { name: 'Settings sections' });
  await nav.getByRole('button', { name: 'General' }).focus();
  await page.keyboard.press('Tab');
  await expect(nav.getByRole('button', { name: 'Providers' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(again.getByRole('heading', { name: 'Alerts', level: 3 })).toBeFocused();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
    expect(inside).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(again).toHaveCount(0);
});

test('phone width: sections fold into disclosures and nothing overflows at 360px', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await login(page, s);
  await waitForCards(page);
  const sheet = await openSettings(page);
  await expect(sheet.getByRole('navigation', { name: 'Settings sections' })).toHaveCount(0);
  const general = sheet.locator('h3 > button', { hasText: /^General$/ });
  await expect(general).toHaveAttribute('aria-expanded', 'true');
  const overflowing = () =>
    page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="settings-scroll"]')!;
      return { page: document.documentElement.scrollWidth > window.innerWidth + 1, sheet: el.scrollWidth > el.clientWidth + 1 };
    });
  expect(await overflowing()).toEqual({ page: false, sheet: false });
  await page.screenshot({ path: path.join(SHOTS, 'settings-sheet-360-general.png') });

  for (const title of ['Providers', 'Alerts', 'Access', 'Data', 'Help & feedback', 'About']) {
    const trigger = sheet.locator('h3 > button', { hasText: new RegExp(`^${title}$`) });
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // One section is open at a time.
    await expect(sheet.locator('h3 > button[aria-expanded="true"]')).toHaveCount(1);
    expect(await overflowing()).toEqual({ page: false, sheet: false });
    await page.screenshot({ path: path.join(SHOTS, `settings-sheet-360-${title.toLowerCase()}.png`) });
    await axeSheet(page, `sheet-360-${title}`);
  }
  expect(await noHorizontalOverflow(page)).toBe(true);

  // Touch layouts: buttons are at least 40px tall.
  await sheet.locator('h3 > button', { hasText: /^Alerts$/ }).click();
  for (const name of ['Add level', 'Send a test notification']) {
    const box = (await sheet.getByRole('button', { name }).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(39.5);
  }
});
