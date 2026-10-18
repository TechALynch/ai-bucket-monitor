import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SHOTS, csrfOf, login, noHorizontalOverflow, setupViaLink, startServer, waitForCards, type RunningServer } from './harness.ts';

async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${label}: ${v.id} — ${v.nodes.length} node(s): ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

async function shoot(page: Page, name: string) {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

test.describe('mixed demo data', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());

  test('desktop, mobile and light layouts with honest labels', async ({ page }) => {
    await setupViaLink(page, s);
    await waitForCards(page);
    await expect(page.getByText('Demo data. These numbers are test fixtures')).toBeVisible();
    await expect(page.getByTestId('headline')).toContainText("OpenAI's 5-hour window is almost out");
    await expect(page.getByTestId('meter-openai.codex.300')).toHaveAttribute('data-tone', 'crit');
    await expect(page.getByTestId('meter-claude.seven_day')).toHaveAttribute('data-tone', 'warn');
    await expect(page.getByTestId('meter-claude.five_hour')).toHaveAttribute('data-tone', 'ok');
    // Countdown and reset time are shown for timed windows.
    await expect(page.getByTestId('meter-openai.codex.300')).toContainText('Resets in');
    // Times follow the viewing device's own zone (the test browser is set to New York), and say so.
    await expect(page.getByRole('contentinfo')).toContainText("Times are shown in your device's time zone (America/New_York)");
    await expect(page.getByText(/Updated .*E[SD]T/)).toBeVisible();
    await shoot(page, 'mixed-desktop-dark');
    await axe(page, 'dashboard');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    expect(await noHorizontalOverflow(page)).toBe(true);
    await shoot(page, 'mixed-mobile-dark');

    await page.setViewportSize({ width: 820, height: 1100 });
    expect(await noHorizontalOverflow(page)).toBe(true);
    await shoot(page, 'mixed-tablet-dark');

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('radio', { name: 'Light' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.screenshot({ path: path.join(SHOTS, 'settings-light.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await shoot(page, 'mixed-desktop-light');
    await axe(page, 'dashboard-light');
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('radio', { name: 'Dark' }).click();
    await page.keyboard.press('Escape');
  });

  test('settings: pause monitoring, data source details', async ({ page }) => {
    await login(page, s);
    await waitForCards(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    const sheet = page.getByRole('dialog', { name: 'Settings' });
    await sheet.getByTestId('toggle-monitoring').click();
    await expect(sheet.getByTestId('toggle-monitoring')).toHaveAttribute('data-state', 'unchecked');
    await sheet.getByRole('button', { name: 'Data source details' }).first().click();
    await expect(sheet.getByText('Fixture (demo data)').first()).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, 'settings-dark.png') });
    await axe(page, 'settings');
    await page.keyboard.press('Escape');
    await expect(page.getByText('Monitoring paused')).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).click();
    await sheet.getByTestId('toggle-monitoring').click();
    await page.keyboard.press('Escape');
    await expect(page.getByText(/Auto-refresh every 5 min/)).toBeVisible();
  });

  test('manual values: add, edit, delete', async ({ page }) => {
    await login(page, s);
    await waitForCards(page);
    await page.getByRole('button', { name: 'Claude options' }).click();
    await page.getByRole('menuitem', { name: 'Add a manual value' }).click();
    const dlg = page.getByRole('dialog', { name: /Add a manual value for Claude/ });
    await dlg.getByLabel('Allowance name').fill('Weekly Opus');
    await dlg.getByLabel('Used (%)').fill('35');
    await page.screenshot({ path: path.join(SHOTS, 'manual-dialog.png') });
    await dlg.getByRole('button', { name: 'Add value' }).click();
    const card = page.getByTestId('card-claude');
    await expect(card.getByText('Weekly Opus')).toBeVisible();
    await expect(card.getByText('Manual', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Edit manual value Weekly Opus' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit manual value' });
    await edit.getByLabel('Used (%)').fill('60');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByTestId(/meter-manual\./)).toContainText('60%');
    await card.getByRole('button', { name: 'Edit manual value Weekly Opus' }).click();
    await page.getByRole('button', { name: 'Delete value' }).click();
    await expect(card.getByText('Weekly Opus')).toHaveCount(0);
  });

  test('Gemini app limits: presets, and a plain explanation of where the number comes from', async ({ page }) => {
    await login(page, s);
    await waitForCards(page);
    await page.getByRole('button', { name: 'Gemini options' }).click();
    await page.getByRole('menuitem', { name: 'Add a manual value' }).click();
    const dlg = page.getByRole('dialog', { name: /Add a manual value for Gemini/ });
    await expect(dlg.getByRole('button', { name: 'Gemini app: 5-hour limit' })).toBeVisible();
    await expect(dlg.getByRole('button', { name: 'Gemini app: weekly limit' })).toBeVisible();
    await expect(dlg.getByTestId('gemini-app-help')).toHaveCount(0);

    await dlg.getByRole('button', { name: 'Gemini app: weekly limit' }).click();
    await expect(dlg.getByLabel('Allowance name')).toHaveValue('Gemini app: weekly limit');
    await expect(dlg.getByLabel('Unit')).toHaveValue('percent');
    const help = dlg.getByTestId('gemini-app-help');
    await expect(help).toContainText('Settings > Usage limits');
    await expect(help).toContainText('marks itself out of date');
    await expect(help.getByRole('link')).toHaveAttribute('href', 'https://support.google.com/gemini/answer/16275805');
    await expect(help.getByRole('link')).toHaveAttribute('rel', /noopener/);
    await page.screenshot({ path: path.join(SHOTS, 'manual-dialog-gemini.png') });
    await axe(page, 'manual-dialog-gemini');

    await dlg.getByLabel('Used (%)').fill('44');
    await dlg.getByRole('button', { name: 'Add value' }).click();
    const card = page.getByTestId('card-gemini');
    const meter = card.getByTestId(/meter-manual\./);
    await expect(meter).toContainText('Gemini app: weekly limit');
    await expect(meter).toContainText('44%');
    await expect(meter).toContainText('Manual');
    // The kind of limit was saved, so the server can age the value out by itself.
    const saved = (await (await page.request.get(`${s.url}/api/manual`, { headers: { 'X-CSRF-Token': await csrfOf(page) } })).json()) as { entries: { label: string; windowType: string | null }[] };
    expect(saved.entries.find((e) => e.label === 'Gemini app: weekly limit')?.windowType).toBe('weekly');

    await card.getByRole('button', { name: 'Edit manual value Gemini app: weekly limit' }).click();
    await page.getByRole('button', { name: 'Delete value' }).click();
    await expect(card.getByText('Gemini app: weekly limit')).toHaveCount(0);
  });
});

test.describe('usage history', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());

  test('renders small multiples with hover detail and a table view', async ({ page }) => {
    await setupViaLink(page, s);
    // Seed recorded readings (as the monitor would store them) directly into the test database.
    const db = new DatabaseSync(path.join(s.dataDir, 'monitor.db'));
    const insert = db.prepare(
      'INSERT INTO usage_samples (provider, allowance_id, label, used_percent, observed_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const now = Date.now();
    for (let h = 7 * 24; h >= 0; h -= 2) {
      const t = new Date(now - h * 3600_000).toISOString();
      insert.run('openai', 'openai.codex.300', '5-hour window', ((7 * 24 - h) % 5) * 20 + 4, t, t);
      insert.run('claude', 'claude.seven_day', 'Weekly', Math.min(100, (7 * 24 - h) * 0.5), t, t);
      insert.run('gemini', 'gemini.weekly', 'Weekly', 20 + ((7 * 24 - h) % 24) * 1.5, t, t);
    }
    db.close();
    await page.reload();
    await waitForCards(page);
    const section = page.getByRole('region', { name: 'Usage history' });
    await expect(section).toBeVisible();
    await expect(section.getByTestId('history-openai.codex.300')).toBeVisible();
    const chart = section.getByTestId('history-claude.seven_day').getByRole('img');
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
    await expect(section.getByTestId('history-claude.seven_day')).toContainText('%');
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'history-dark.png'), fullPage: true });

    // Raw readings are kept for 90 days, so the ranges go up to that.
    for (const label of ['24 hours', '7 days', '14 days', '30 days', '90 days']) {
      await expect(section.getByRole('radio', { name: label })).toBeVisible();
    }
    const asked = page.waitForRequest((r) => r.url().includes('/api/history?days=90'));
    await section.getByRole('radio', { name: '90 days' }).click();
    await asked;
    await expect(section).toContainText('the last 90 days');
    await expect(section.getByTestId('history-claude.seven_day')).toBeVisible();
    await section.getByRole('radio', { name: '14 days' }).click();
    await expect(section).toContainText('the last 14 days');

    await section.getByRole('button', { name: 'Show table' }).click();
    await expect(section.getByRole('table')).toBeVisible();
    await expect(section.getByRole('row')).not.toHaveCount(0);
    await expect(section.getByRole('columnheader', { name: /Time \(America\/New_York\)/ })).toBeVisible();
    await axe(page, 'history');
  });
});

test.describe('stale, expired, failed and links-only states', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('states');
  });
  test.afterAll(async () => s.stop());

  test('never shows unknown usage as zero', async ({ page }) => {
    await setupViaLink(page, s);
    await waitForCards(page);
    const expired = page.getByTestId('meter-claude.five_hour');
    await expect(expired).toHaveAttribute('data-status', 'expired');
    await expect(expired).toContainText('—');
    await expect(expired).toContainText('Waiting for a fresh reading');
    await expect(expired).not.toContainText('0%');
    await expect(page.getByTestId('meter-claude.seven_day')).toHaveAttribute('data-status', 'stale');
    await expect(page.getByTestId('status-claude')).toContainText('Stale');
    await expect(page.getByTestId('card-openai')).toHaveAttribute('data-connection', 'error');
    await expect(page.getByTestId('card-openai')).toContainText('No readings yet because the last refresh failed');
    await expect(page.getByTestId('card-openai').getByRole('link', { name: /Codex usage dashboard/ })).toBeVisible();
    await expect(page.getByTestId('card-gemini')).toHaveAttribute('data-connection', 'manual_only');
    await page.getByTestId('card-gemini').getByRole('button', { name: /Not tracked automatically/ }).click();
    await expect(page.getByTestId('card-gemini').getByRole('link', { name: /AI credit activity/ })).toBeVisible();
    await shoot(page, 'states-desktop-dark');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await noHorizontalOverflow(page)).toBe(true);
    await shoot(page, 'states-mobile-dark');
  });
});

test.describe('onboarding (nothing connected)', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('empty');
  });
  test.afterAll(async () => s.stop());

  test('offers the right next step per provider', async ({ page }) => {
    await setupViaLink(page, s);
    await waitForCards(page);
    await expect(page.getByTestId('headline')).toContainText('No usage readings yet');
    await expect(page.getByRole('button', { name: 'Connect Claude Code' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign in with ChatGPT' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Demo mode: would open a terminal' })).toBeVisible();
    await shoot(page, 'empty-desktop-dark');
    await axe(page, 'onboarding');
  });
});

test.describe('limits reached', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('exhausted');
  });
  test.afterAll(async () => s.stop());

  test('shows exhausted allowances with when they come back', async ({ page }) => {
    await setupViaLink(page, s);
    await waitForCards(page);
    await expect(page.getByTestId('headline')).toContainText('is used up');
    await expect(page.getByTestId('meter-openai.codex.300')).toHaveAttribute('data-tone', 'exhausted');
    await expect(page.getByTestId('meter-openai.codex.300')).toContainText('Available again in');
    await expect(page.getByText('Limit reached').first()).toBeVisible();
    await shoot(page, 'exhausted-desktop-dark');
    await page.setViewportSize({ width: 375, height: 812 });
    expect(await noHorizontalOverflow(page)).toBe(true);
    await shoot(page, 'exhausted-mobile-dark');
  });
});

test.describe('refresh failures', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('flaky');
  });
  test.afterAll(async () => s.stop());

  test('keeps last known readings, marks them stale and explains', async ({ page }) => {
    await setupViaLink(page, s);
    await waitForCards(page);
    await expect(page.getByTestId('meter-openai.codex.300')).toHaveAttribute('data-status', 'ok');
    await page.waitForTimeout(10_500); // manual refresh cooldown after the startup refresh
    await page.getByRole('button', { name: 'Refresh all' }).click();
    await expect(page.getByTestId('card-openai')).toContainText('Latest refresh failed');
    await expect(page.getByTestId('meter-openai.codex.300')).toHaveAttribute('data-status', 'stale');
    await expect(page.getByTestId('meter-openai.codex.300')).toContainText('96%');
    await expect(page.getByTestId('status-openai')).toContainText('Refresh failed');
    await expect(page.getByTestId('meter-gemini.five_hour')).toHaveAttribute('data-status', 'ok');
    await shoot(page, 'flaky-desktop-dark');
  });
});
