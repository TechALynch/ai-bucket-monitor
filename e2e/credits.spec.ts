import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import type { Allowance, DashboardPayload } from '../shared/types.ts';
import { SHOTS, adoptToken, dropRoutes, noHorizontalOverflow, startServer, type RunningServer } from './harness.ts';
import { TEST_ADMIN_PASSWORD } from './test-credentials.ts';

// Credits view: balances and spend per provider, each in its own unit, with where the number came
// from and how old it is. Nothing is ever added across units or providers.

// A request still inside a route handler when a test ends must not fail it (see dropRoutes).
test.afterEach(dropRoutes);

/** The token of the latest API sign-in; the server wants it with the cookie on every call. */
let token = '';

async function signIn(page: Page, s: RunningServer) {
  let res = await page.request.post(`${s.url}/api/setup`, { data: { setupCode: s.setupCode, password: TEST_ADMIN_PASSWORD } });
  if (!res.ok()) {
    res = await page.request.post(`${s.url}/api/login`, { data: { username: 'admin', password: TEST_ADMIN_PASSWORD } });
    expect(res.ok()).toBeTruthy();
  }
  token = ((await res.json()) as { csrfToken: string }).csrfToken;
  await adoptToken(page, token);
}

async function csrf(_page: Page, _s: RunningServer): Promise<string> {
  return token;
}

async function setTheme(page: Page, s: RunningServer, theme: 'dark' | 'light') {
  const res = await page.request.put(`${s.url}/api/settings`, { data: { theme }, headers: { 'X-CSRF-Token': await csrf(page, s) } });
  expect(res.ok()).toBeTruthy();
}

async function openCredits(page: Page, s: RunningServer) {
  await signIn(page, s);
  await page.goto(`${s.url}/#/credits`);
  await expect(page.getByRole('heading', { level: 2, name: 'Credits and spend' })).toBeVisible();
  await expect(page.getByTestId('credits-claude')).toBeVisible();
}

async function axe(page: Page, label: string) {
  // Entrance animations blend colours while they run, which would read as false contrast failures.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))));
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).include('[data-testid="credits-view"]').analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${label}: ${v.id} — ${v.nodes.length} node(s): ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

/** An allowance as a provider adapter would report it, for the cases the demo fixtures do not cover. */
function allowance(over: Partial<Allowance> & Pick<Allowance, 'id' | 'provider' | 'label'>): Allowance {
  return {
    product: 'Paid usage beyond plan limits',
    model: null,
    unit: 'usd',
    usedPercent: null,
    remainingPercent: null,
    used: null,
    remaining: null,
    total: null,
    windowType: 'monthly',
    windowMinutes: null,
    resetsAt: null,
    observedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
    source: { name: 'Claude Code usage', kind: 'official-cli-protocol', detail: "Read from Claude Code's own usage call." },
    verification: 'verified',
    status: 'ok',
    reason: null,
    note: null,
    ...over,
  };
}

test.use({ locale: 'en-US', timezoneId: 'America/New_York' });

test.describe('credits with the demo fixtures', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());

  test('shows each balance in its own unit, with its source and age', async ({ page }) => {
    await openCredits(page, s);
    await expect(page.getByTestId('credits-units-note')).toContainText('never added together');
    await expect(page.getByRole('status').filter({ hasText: 'Demo data' }).first()).toBeVisible();

    // OpenAI: a credit balance of exactly zero, with no total, so no bar.
    const codex = page.getByTestId('credit-openai.credits');
    await expect(codex).toHaveAttribute('data-unit', 'credits');
    await expect(codex.getByTestId('credit-figure')).toHaveText('0');
    await expect(codex).toContainText('credits left');
    await expect(codex.getByTestId('credit-bar')).toHaveCount(0);
    await expect(codex.getByTestId('credit-note')).toContainText('No purchased credits');
    await expect(codex.getByTestId('credit-source')).toContainText('Source:');
    await expect(codex.getByTestId('tag-demo')).toBeVisible();

    // Gemini: credits with a known total, so a bar and the amounts in words.
    const gemini = page.getByTestId('credit-gemini.ai_credits');
    await expect(gemini.getByTestId('credit-figure')).toHaveText('820');
    await expect(gemini.getByTestId('credit-summary')).toHaveText('820 of 1,000 credits left this month');
    await expect(gemini.getByTestId('credit-bar')).toHaveAttribute('aria-valuenow', '18');
    await expect(gemini.getByTestId('credit-source')).toContainText('Resets');
    await expect(gemini.getByTestId('credit-source')).toContainText('ago');

    // Claude reports nothing of this kind in the demo: said plainly, not shown as zero.
    const claude = page.getByTestId('credits-claude');
    await expect(claude.getByTestId('credits-claude-empty')).toContainText("Not reported by this provider's tools");
    await expect(claude.getByTestId('credit-figure')).toHaveCount(0);

    // What cannot be read automatically is listed with where to look.
    const missing = page.getByTestId('credits-gemini-untracked');
    await expect(missing).toContainText('Google AI credits (Flow, Whisk)');
    const link = missing.getByRole('link', { name: /AI credit activity/ });
    await expect(link).toHaveAttribute('href', 'https://one.google.com/ai/activity');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
    // A provider with no such entry still points to its own pages.
    await expect(page.getByTestId('credits-claude-untracked').getByRole('link').first()).toHaveAttribute('href', /^https:\/\//);
    await page.screenshot({ path: path.join(SHOTS, 'credits-desktop-dark.png'), fullPage: true });
  });

  test('a manual amount is labelled manual and keeps its own unit', async ({ page }) => {
    await openCredits(page, s);
    const res = await page.request.post(`${s.url}/api/manual`, {
      data: { provider: 'openai', label: 'Team budget', unit: 'usd', used: 12.5, total: 50, windowType: 'monthly' },
      headers: { 'X-CSRF-Token': await csrf(page, s) },
    });
    expect(res.ok()).toBeTruthy();
    await page.reload();
    const item = page.getByTestId('credits-openai').locator('[data-testid^="credit-manual."]');
    await expect(item).toHaveCount(1);
    await expect(item).toHaveAttribute('data-manual', 'true');
    await expect(item.getByTestId('tag-manual')).toHaveText('Manual');
    await expect(item.getByTestId('credit-figure')).toHaveText('$12.50');
    await expect(item.getByTestId('credit-summary')).toHaveText('$12.50 of $50.00 used this month');
    await expect(item.getByTestId('credit-bar')).toHaveAttribute('aria-valuenow', '25');
    await expect(item.getByTestId('credit-source')).toContainText('Manual entry');
    // The credits balance next to it is untouched: units are not merged.
    await expect(page.getByTestId('credit-openai.credits').getByTestId('credit-figure')).toHaveText('0');
  });

  test('desktop and phone widths, dark and light', async ({ page }) => {
    await openCredits(page, s);
    await axe(page, 'credits-dark');
    for (const width of [1024, 768, 390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(250);
      expect(await noHorizontalOverflow(page), `no page overflow at ${width}px`).toBe(true);
    }
    await page.screenshot({ path: path.join(SHOTS, 'credits-mobile-dark.png'), fullPage: true });

    await page.setViewportSize({ width: 1440, height: 1000 });
    await setTheme(page, s, 'light');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByTestId('credits-claude')).toBeVisible();
    await axe(page, 'credits-light');
    await page.screenshot({ path: path.join(SHOTS, 'credits-desktop-light.png'), fullPage: true });
    await setTheme(page, s, 'dark');
  });
});

test.describe('credits in other states', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());

  test('spend with a total, a one-time credit, a stale reading and an unavailable one', async ({ page }) => {
    await page.route('**/api/dashboard', async (route) => {
      const res = await route.fetch();
      const json = (await res.json()) as DashboardPayload;
      const claude = json.providers.find((p) => p.provider === 'claude')!;
      claude.allowances.push(
        allowance({
          id: 'claude.extra_usage',
          provider: 'claude',
          label: 'Usage credits this month',
          unit: 'usd',
          used: 12.5,
          total: 50,
          remaining: 37.5,
          usedPercent: 25,
          remainingPercent: 75,
          status: 'stale',
          reason: 'The last refresh failed, so this is the last reading received.',
        }),
        allowance({
          id: 'claude.cinder_cove',
          provider: 'claude',
          label: 'Claude Code and Cowork credit',
          unit: 'percent',
          usedPercent: 34,
          remainingPercent: 66,
          windowType: 'none',
          product: 'One-time credit',
          resetsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
          note: 'A one-time credit; it expires at the time shown.',
        }),
      );
      // The balance could not be read right now: unknown, never zero.
      const openai = json.providers.find((p) => p.provider === 'openai')!;
      const credits = openai.allowances.find((a) => a.id === 'openai.credits')!;
      Object.assign(credits, { status: 'unavailable', remaining: null, reason: 'Codex did not answer, so the balance is unknown.', note: null });
      await route.fulfill({ response: res, json });
    });
    await openCredits(page, s);

    const spend = page.getByTestId('credit-claude.extra_usage');
    await expect(spend).toHaveAttribute('data-unit', 'usd');
    await expect(spend.getByTestId('credit-figure')).toHaveText('$12.50');
    await expect(spend.getByTestId('credit-summary')).toHaveText('$12.50 of $50.00 used this month');
    await expect(spend.getByTestId('credit-bar')).toHaveAttribute('aria-valuenow', '25');
    await expect(spend.getByTestId('tag-stale')).toBeVisible();
    await expect(spend.getByTestId('credit-source')).toContainText('Last reading');
    await expect(spend.getByTestId('credit-note')).toContainText('last refresh failed');

    const oneTime = page.getByTestId('credit-claude.cinder_cove');
    await expect(oneTime.getByTestId('credit-figure')).toHaveText('34%');
    await expect(oneTime.getByTestId('credit-bar')).toHaveAttribute('aria-valuenow', '34');
    await expect(oneTime.getByTestId('credit-source')).toContainText('Expires');
    await expect(oneTime.getByTestId('credit-note')).toContainText('one-time credit');

    const unknown = page.getByTestId('credit-openai.credits');
    await expect(unknown).toHaveAttribute('data-kind', 'unknown');
    await expect(unknown.getByTestId('credit-figure')).toHaveText('—');
    await expect(unknown).toContainText('not reported');
    await expect(unknown).not.toContainText('0 credits');
    await expect(unknown.getByTestId('credit-bar')).toHaveCount(0);
    await expect(unknown.getByTestId('credit-note')).toContainText('balance is unknown');

    // Dollars, a percentage and credits sit side by side but are never combined.
    await expect(page.getByTestId('credits-view').getByText(/total|combined|overall/i)).toHaveCount(0);
    await axe(page, 'credits-states');
    await page.screenshot({ path: path.join(SHOTS, 'credits-states-dark.png'), fullPage: true });
  });
});

test.describe('credits with nothing connected', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('empty');
  });
  test.afterAll(async () => s.stop());

  test('says plainly that nothing is reported and where to look', async ({ page }) => {
    await signIn(page, s);
    await page.goto(`${s.url}/#/credits`);
    await expect(page.getByTestId('credits-none')).toContainText('No provider is reporting a credit or spend amount');
    for (const p of ['claude', 'openai', 'gemini']) {
      await expect(page.getByTestId(`credits-${p}-empty`)).toContainText("Not reported by this provider's tools");
      await expect(page.getByTestId(`credits-${p}-untracked`)).toBeVisible();
    }
    await expect(page.getByTestId('credits-view').getByTestId('credit-figure')).toHaveCount(0);
    // Google's credit page is offered even though nothing can be read from it.
    await expect(page.getByTestId('credits-gemini-untracked').getByRole('link', { name: /AI credit activity/ })).toBeVisible();
    await axe(page, 'credits-empty');
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalOverflow(page)).toBe(true);
  });
});
