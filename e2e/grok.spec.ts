import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SHOTS, noHorizontalOverflow, setupViaLink, startServer, waitForCards, type RunningServer } from './harness.ts';

// Grok is optional: off until the person turns it on, then read from xAI's Grok CLI (demo data here).

async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${label}: ${v.id} — ${v.nodes.length} node(s): ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

async function shoot(page: Page, name: string) {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

async function turnOnGrok(page: Page) {
  const card = page.getByTestId('card-grok');
  await expect(card).toHaveAttribute('data-connection', 'disabled');
  await card.getByRole('button', { name: 'Turn on monitoring' }).click();
  await expect(card).not.toHaveAttribute('data-connection', 'disabled');
  return card;
}

test.describe('Grok with usage', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());

  test('is off by default, then shows one shared pool, its reset, plan and credits', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setupViaLink(page, s);
    await waitForCards(page);
    const card = await turnOnGrok(page);
    await expect(card).toHaveAttribute('data-connection', 'connected');
    await expect(card).toContainText('SuperGrok');
    const pool = page.getByTestId('meter-grok.pool');
    await expect(pool).toContainText('47%');
    await expect(pool).toContainText('Resets in');
    await expect(pool).toHaveAttribute('data-status', 'ok');
    // One pool: no per-product meters are invented.
    await expect(card.locator('[data-testid^="meter-grok."]')).toHaveCount(2);
    await card.getByRole('button', { name: /Not tracked automatically/ }).click();
    await expect(card).toContainText('Usage per product');
    await shoot(page, 'grok-desktop-dark');
    await axe(page, 'grok-dashboard');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    expect(await noHorizontalOverflow(page)).toBe(true);
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(SHOTS, 'grok-card-mobile-dark.png') });
    await shoot(page, 'grok-mobile-dark');

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${s.url}/#/credits`);
    await expect(page.getByTestId('credit-grok.credits').getByTestId('credit-figure')).toContainText('12.50');
    // API usage is a link straight to the xAI console, listed apart from the subscription's credits.
    await expect(page.getByTestId('credits-grok-untracked').getByRole('link', { name: /xAI API usage/ })).toHaveAttribute('href', 'https://console.x.ai/team/default/usage');
    await shoot(page, 'grok-credits-desktop-dark');

    await page.goto(`${s.url}/#/`);
    await page.getByRole('button', { name: 'Settings' }).click();
    const sheet = page.getByRole('dialog', { name: 'Settings' });
    await sheet.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Providers' }).click();
    const section = sheet.locator('#settings-provider-grok');
    await expect(section).toContainText('Grok');
    await expect(section.getByRole('button', { name: 'Disconnect' })).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, 'grok-settings-dark.png') });
    await section.getByRole('button', { name: 'Disconnect' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('card-grok')).toHaveAttribute('data-connection', 'disabled');
  });
});

test.describe('Grok on a customized dashboard', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());

  const order = (page: Page) =>
    page.locator('[data-testid="provider-grid"] > [data-masonry]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id ?? ''));

  test('can be moved first, hidden without turning it off, and shown again', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setupViaLink(page, s);
    await waitForCards(page);
    await turnOnGrok(page);
    expect(await order(page)).toEqual(['claude', 'openai', 'gemini', 'grok']);

    // Move it to the front with the move buttons; the order is kept after a reload.
    await page.getByTestId('customize-button').click();
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Move Grok earlier' }).click();
    expect(await order(page)).toEqual(['grok', 'claude', 'openai', 'gemini']);
    await page.getByRole('button', { name: 'Done' }).click();
    await page.reload();
    await waitForCards(page);
    expect(await order(page)).toEqual(['grok', 'claude', 'openai', 'gemini']);
    await shoot(page, 'grok-first-desktop-dark');

    // Hide it: the card goes, a way back stays, and Grok is still monitored.
    await page.getByRole('button', { name: 'Grok options' }).click();
    await page.getByRole('menuitem', { name: /Hide Grok/ }).click();
    await expect(page.getByTestId('card-grok')).toHaveCount(0);
    await expect(page.getByTestId('hidden-providers')).toContainText('Grok');
    expect(await order(page)).toEqual(['claude', 'openai', 'gemini']);
    const settings = await page.request.get(`${s.url}/api/settings`, { headers: { 'X-CSRF-Token': await page.evaluate(() => localStorage.getItem('abm.csrf') ?? '') } });
    expect(((await settings.json()) as { providers: Record<string, { enabled: boolean }> }).providers.grok.enabled).toBe(true);
    // "Where to spend next" leaves the hidden provider out, and says why under "Why?".
    const rec = page.getByTestId('recommendation');
    await expect(page.getByTestId('recommendation-title')).toHaveText('Gemini (Antigravity) has the most room right now.');
    await expect(rec).not.toContainText('Grok');
    await rec.getByRole('button', { name: /Why/ }).click();
    await expect(page.getByTestId('recommendation-why')).toContainText('Compares only the providers shown on this dashboard');
    await expect(page.getByTestId('recommendation-caveat')).toContainText("aren't interchangeable");
    await shoot(page, 'grok-hidden-desktop-dark');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    expect(await noHorizontalOverflow(page)).toBe(true);
    await shoot(page, 'grok-hidden-mobile-dark');
    await page.setViewportSize({ width: 1440, height: 1000 });

    await page.getByRole('button', { name: 'Show Grok' }).click();
    await expect(page.getByTestId('card-grok')).toBeVisible();
    expect(await order(page)).toEqual(['grok', 'claude', 'openai', 'gemini']);
    // Everything shown again: the full comparison, with no "shown only" note.
    await expect(page.getByTestId('recommendation-title')).toHaveText('Grok has the most room right now.');
    await expect(page.getByTestId('recommendation')).not.toContainText('Compares only the providers shown');
    await axe(page, 'grok-customized');

    // One provider on its own can't be compared with anything, so the banner steps aside.
    await page.getByRole('button', { name: 'Grok options' }).click();
    await page.getByRole('menuitem', { name: 'Show only Grok' }).click();
    await expect(page.getByTestId('focus-banner')).toContainText('Showing only Grok');
    await expect(page.getByTestId('recommendation')).toHaveCount(0);
    await page.getByRole('button', { name: 'Show everything' }).click();
    await expect(page.getByTestId('recommendation-title')).toHaveText('Grok has the most room right now.');
  });
});

test.describe('Grok signed out', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('states');
  });
  test.afterAll(async () => s.stop());

  test('offers a sign-in, and shows no numbers', async ({ page }) => {
    await setupViaLink(page, s);
    await waitForCards(page);
    const card = await turnOnGrok(page);
    await expect(card).toHaveAttribute('data-connection', 'signed_out');
    await expect(card.locator('[data-testid^="meter-grok."]')).toHaveCount(0);
    await card.getByRole('button', { name: 'Sign in to Grok' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Demo mode: would open a terminal' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await noHorizontalOverflow(page)).toBe(true);
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(SHOTS, 'grok-signed-out-mobile-dark.png') });
  });
});

test.describe('Grok refresh failure', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('flaky');
  });
  test.afterAll(async () => s.stop());

  test('keeps the last reading, marked stale, with the reason', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await setupViaLink(page, s);
    await waitForCards(page);
    const card = await turnOnGrok(page);
    await expect(page.getByTestId('meter-grok.pool')).toHaveAttribute('data-status', 'ok');
    await page.waitForTimeout(10_500); // manual refresh cooldown after turning it on
    await card.getByRole('button', { name: 'Refresh Grok' }).click();
    await expect(card).toContainText('Latest refresh failed');
    await expect(page.getByTestId('meter-grok.pool')).toHaveAttribute('data-status', 'stale');
    await expect(page.getByTestId('meter-grok.pool')).toContainText('47%');
    await expect(page.getByTestId('status-grok')).toContainText('Refresh failed');
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: path.join(SHOTS, 'grok-stale-desktop-dark.png') });
  });
});
