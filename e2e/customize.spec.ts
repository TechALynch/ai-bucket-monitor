import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import type { DashboardPayload } from '../shared/types.ts';
import { SHOTS, csrfOf, dropRoutes, login, mockCanEdit, noHorizontalOverflow, startServer, waitForCards, type RunningServer } from './harness.ts';
import { TEST_ADMIN_PASSWORD } from './test-credentials.ts';

// Arranging the Overview: order, collapse, hide and show, "show only this", restoring the default
// layout, and keeping it in this browser. None of it may change monitoring, alerts or connections.

const KEY = 'abm.dashboardLayout';

async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${label}: ${v.id} — ${v.nodes.length} node(s): ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

async function shoot(page: Page, name: string, fullPage = true) {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage });
}

/** The provider cards in document order (which is also the order they are read and tabbed in). */
async function cardOrder(page: Page): Promise<string[]> {
  return page.locator('[data-testid="provider-grid"] > [data-masonry]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id ?? ''));
}

/** The cards in the order they appear on screen: top to bottom, then left to right. */
async function visualOrder(page: Page): Promise<string[]> {
  return page.locator('[data-testid="provider-grid"] > [data-masonry]').evaluateAll((els) =>
    els
      .map((e) => ({ id: (e as HTMLElement).dataset.id ?? '', r: e.getBoundingClientRect() }))
      .sort((a, b) => Math.round(a.r.top) - Math.round(b.r.top) || a.r.left - b.r.left)
      .map((x) => x.id),
  );
}

async function stored(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), KEY);
}

/** No two cards overlap, and none sticks out of the grid. */
async function cardsDoNotOverlap(page: Page) {
  const boxes = await page.locator('[data-testid="provider-grid"] > [data-masonry]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlap = a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      expect(overlap, `cards ${i} and ${j} overlap`).toBe(false);
    }
  }
}

/**
 * First-time setup through the API, so every test can simply sign in (and still can when Playwright
 * starts a fresh server after a failed test).
 */
async function startReadyServer(scenario: string): Promise<RunningServer> {
  const s = await startServer(scenario);
  const r = await fetch(`${s.url}/api/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: s.url },
    body: JSON.stringify({ setupCode: s.setupCode, password: TEST_ADMIN_PASSWORD }),
  });
  if (!r.ok) throw new Error(`setup failed: ${r.status}`);
  return s;
}

/** Every card is tall enough for what it holds (a card clips anything that doesn't fit). */
async function cardsNotClipped(page: Page) {
  const short = await page.locator('[data-testid="provider-grid"] > [data-masonry]').evaluateAll((els) =>
    els
      .filter((e) => {
        const parts = [...e.children].filter((c) => c.hasAttribute('data-part'));
        return parts.reduce((sum, p) => sum + p.getBoundingClientRect().height, 0) > e.getBoundingClientRect().height + 1;
      })
      .map((e) => (e as HTMLElement).dataset.id),
  );
  expect(short).toEqual([]);
}

/**
 * Waits until the browser has drawn twice: after the window changes size, the cards are packed
 * into the new columns before the next frame, not at once.
 */
async function settled(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  // ...and no card is still sliding to a new place.
  await page.waitForFunction(() => !document.getAnimations().some((a) => (a.id === 'masonry-flip' || a.id === 'drag-settle') && a.playState === 'running'));
}

async function apiJson<T>(page: Page, s: RunningServer, url: string): Promise<T> {
  return (await (await page.request.get(`${s.url}${url}`, { headers: { 'X-CSRF-Token': await csrfOf(page) } })).json()) as T;
}

test.describe('customizing the Overview (mixed demo data)', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startReadyServer('mixed');
  });
  test.afterAll(async () => s.stop());
  test.afterEach(dropRoutes);

  test('reorder with the keyboard, the move buttons and a drag, and keep it after a reload', async ({ page }) => {
    await login(page, s);
    await waitForCards(page);
    expect(await cardOrder(page)).toEqual(['claude', 'openai', 'gemini', 'grok']);
    // Editing controls stay out of the way until asked for.
    await expect(page.locator('[data-drag-handle]')).toHaveCount(0);

    await page.getByTestId('customize-button').click();
    const panel = page.getByTestId('customize-panel');
    await expect(panel).toBeFocused();
    await expect(page.getByTestId('layout-scope')).toContainText('Saved in this browser on this device');
    await expect(page.locator('[data-drag-handle]')).toHaveCount(4);
    await axe(page, 'customize');
    await shoot(page, 'customize-desktop-dark');

    // Keyboard: the handle moves its card and keeps focus.
    const claudeHandle = page.getByRole('button', { name: /^Move Claude, position 1 of 4/ });
    await claudeHandle.focus();
    await page.keyboard.press('ArrowRight');
    expect(await cardOrder(page)).toEqual(['openai', 'claude', 'gemini', 'grok']);
    await expect(page.getByRole('button', { name: /^Move Claude, position 2 of 4/ })).toBeFocused();
    await expect(page.getByTestId('layout-announcement')).toContainText('Claude moved to position 2 of 4');
    await page.keyboard.press('End');
    expect(await cardOrder(page)).toEqual(['openai', 'gemini', 'grok', 'claude']);
    await page.keyboard.press('Home');
    expect(await cardOrder(page)).toEqual(['claude', 'openai', 'gemini', 'grok']);

    // Buttons: they work by tap or click; at an end the button is off and focus goes to the handle.
    await page.getByRole('button', { name: 'Move Gemini earlier' }).click();
    expect(await cardOrder(page)).toEqual(['claude', 'gemini', 'openai', 'grok']);
    await page.getByRole('button', { name: 'Move Gemini earlier' }).click();
    expect(await cardOrder(page)).toEqual(['gemini', 'claude', 'openai', 'grok']);
    await expect(page.getByRole('button', { name: 'Move Gemini earlier' })).toBeDisabled();
    await expect(page.getByRole('button', { name: /^Move Gemini, position 1 of 4/ })).toBeFocused();

    // A drag with the pointer: OpenAI's handle onto Gemini's card.
    await settled(page);
    const handle = (await page.locator('[data-drag-handle="openai"]').boundingBox())!;
    const target = (await page.getByTestId('card-gemini').boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + 10, handle.y + handle.height / 2 + 10, { steps: 3 });
    await expect(page.getByTestId('card-openai')).toHaveAttribute('data-lifted', '');
    await page.mouse.move(target.x + target.width / 2, target.y + 120, { steps: 12 });
    await page.mouse.up();
    await expect.poll(() => cardOrder(page)).toEqual(['openai', 'gemini', 'claude', 'grok']);
    await expect(page.getByTestId('card-openai')).not.toHaveAttribute('data-dragging');
    await expect(page.getByTestId('layout-announcement')).toContainText('OpenAI moved to position 1 of 4');

    // Escape in the middle of a drag puts everything back.
    await settled(page);
    const h2 = (await page.locator('[data-drag-handle="claude"]').boundingBox())!;
    const t2 = (await page.getByTestId('card-openai').boundingBox())!;
    await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2);
    await page.mouse.down();
    await page.mouse.move(t2.x + t2.width / 2, t2.y + 120, { steps: 12 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect.poll(() => cardOrder(page)).toEqual(['openai', 'gemini', 'claude', 'grok']);
    await expect.poll(() => visualOrder(page)).toEqual(['openai', 'gemini', 'claude', 'grok']);

    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByTestId('customize-button')).toBeFocused();
    await expect(page.locator('[data-drag-handle]')).toHaveCount(0);
    expect((await stored(page)).order).toEqual(['openai', 'gemini', 'claude', 'grok']);

    await page.reload();
    await waitForCards(page);
    expect(await cardOrder(page)).toEqual(['openai', 'gemini', 'claude', 'grok']);
    expect(await visualOrder(page)).toEqual(['openai', 'gemini', 'claude', 'grok']);
  });

  test('a held drag settles on one order, and auto-scroll stops at the end of the page', async ({ page }) => {
    // Two columns with a short card first: after a swap the pointer can end up over another card.
    await page.setViewportSize({ width: 1024, height: 900 });
    await login(page, s);
    await waitForCards(page);
    await page.getByTestId('card-claude').getByRole('button', { name: 'Collapse Claude' }).click();
    await page.getByTestId('customize-button').click();
    await settled(page);
    const handle = (await page.locator('[data-drag-handle="claude"]').boundingBox())!;
    const gemini = (await page.getByTestId('card-gemini').boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(gemini.x + 60, gemini.y + 80, { steps: 10 });
    // Hold still: the order must not keep changing.
    const samples: string[] = [];
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(60);
      samples.push(
        (await page.locator('[data-testid="provider-grid"] > [data-masonry]').evaluateAll((els) => els.map((e) => `${(e as HTMLElement).dataset.id}=${(e as HTMLElement).dataset.order}`))).join(','),
      );
    }
    expect(new Set(samples.slice(2)).size).toBe(1);
    await page.mouse.up();
    await expect(page.getByTestId('card-claude')).not.toHaveAttribute('data-dragging');
    const order = await cardOrder(page);
    expect(order).not.toEqual(['claude', 'openai', 'gemini', 'grok']);
    // Saved at once: a reload straight away keeps it.
    expect((await stored(page)).order).toEqual(order);

    // A phone: carry a card to the bottom edge and hold it there.
    await page.setViewportSize({ width: 390, height: 700 });
    await settled(page);
    await page.getByTestId('customize-panel').scrollIntoViewIfNeeded();
    await settled(page);
    const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    const h = (await page.locator(`[data-drag-handle="${order[0]}"]`).boundingBox())!;
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2, 690, { steps: 8 });
    await page.mouse.move(h.x + h.width / 2, 1400, { steps: 4 });
    await page.waitForTimeout(2500);
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled).toBeLessThanOrEqual(maxScroll + 2);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await cardOrder(page)).toEqual(order);
  });

  test('a collapsed card keeps its name, use, reset time and status, and stays collapsed', async ({ page }) => {
    await login(page, s);
    await waitForCards(page);
    const card = page.getByTestId('card-openai');
    await card.getByRole('button', { name: 'Collapse OpenAI' }).click();
    await expect(card).toHaveAttribute('data-collapsed', 'true');
    await expect(card.getByRole('heading', { name: 'OpenAI' })).toBeVisible();
    await expect(page.getByTestId('status-openai')).toContainText('Live');
    const fiveHour = page.getByTestId('compact-openai.codex.300');
    await expect(fiveHour).toContainText('5-hour window');
    await expect(fiveHour).toContainText('96%');
    await expect(fiveHour).toContainText('Almost out');
    await expect(fiveHour).toContainText(/Resets in 3\dm/);
    await expect(page.getByTestId('compact-openai.codex.10080')).toContainText('58%');
    // A balance says what is left, in its own unit.
    await expect(page.getByTestId('compact-openai.credits')).toContainText('credits left');
    // The full meters are gone; the card is much shorter than its neighbours.
    await expect(page.getByTestId('meter-openai.codex.300')).toHaveCount(0);
    await settled(page);
    const [collapsedBox, claudeBox] = [await card.boundingBox(), await page.getByTestId('card-claude').boundingBox()];
    expect(collapsedBox!.height).toBeLessThan(claudeBox!.height * 0.6);
    await cardsDoNotOverlap(page);
    await expect(card.getByRole('button', { name: 'Expand OpenAI' })).toBeFocused();
    await axe(page, 'collapsed');
    await shoot(page, 'collapsed-desktop-dark');

    // On two columns the cards pack: nothing is left beside a short card.
    await page.setViewportSize({ width: 1024, height: 900 });
    await settled(page);
    await card.getByRole('button', { name: 'Expand OpenAI' }).click();
    await page.getByTestId('card-claude').getByRole('button', { name: 'Collapse Claude' }).click();
    await expect.poll(async () => (await page.getByTestId('card-gemini').boundingBox())!.x).toBeLessThan(100);
    await settled(page);
    const claude = (await page.getByTestId('card-claude').boundingBox())!;
    const gemini = (await page.getByTestId('card-gemini').boundingBox())!;
    // Gemini goes straight under the collapsed Claude card, not under the tall OpenAI one.
    expect(gemini.y).toBeLessThan(claude.y + claude.height + 40);
    await cardsDoNotOverlap(page);
    await cardsNotClipped(page);
    await shoot(page, 'collapsed-tablet-dark');
    // Something opening inside a card makes room for itself at once.
    const openaiHeight = (await page.getByTestId('card-openai').boundingBox())!.height;
    await page.getByTestId('card-openai').getByRole('button', { name: /Not tracked automatically/ }).click();
    await expect(page.getByTestId('card-openai').getByText('ChatGPT chat limits')).toBeVisible();
    await expect.poll(async () => (await page.getByTestId('card-openai').boundingBox())!.height).toBeGreaterThan(openaiHeight);
    await settled(page);
    await cardsNotClipped(page);
    await cardsDoNotOverlap(page);

    await page.reload();
    await waitForCards(page);
    await expect(page.getByTestId('card-claude')).toHaveAttribute('data-collapsed', 'true');
    await expect(page.getByTestId('card-openai')).not.toHaveAttribute('data-collapsed');
    expect((await stored(page)).collapsed).toEqual(['claude']);
    await page.getByRole('button', { name: 'Expand Claude' }).click();
    await expect(page.getByTestId('meter-claude.five_hour')).toBeVisible();
  });

  test('hide and show providers and rows; everything hidden has a way back', async ({ page }) => {
    await login(page, s);
    await waitForCards(page);
    const settingsBefore = await apiJson<{ providers: Record<string, { enabled: boolean }>; alerts: unknown; monitoringEnabled: boolean }>(page, s, '/api/settings');

    // From the card's menu, with an Undo.
    await page.getByRole('button', { name: 'Gemini options' }).click();
    await page.getByRole('menuitem', { name: /Hide Gemini/ }).click();
    await expect(page.getByTestId('card-gemini')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'Gemini is hidden on this dashboard' })).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByTestId('card-gemini')).toBeVisible();

    await page.getByRole('button', { name: 'Gemini options' }).click();
    await page.getByRole('menuitem', { name: /Hide Gemini/ }).click();
    await expect(page.getByTestId('hidden-providers')).toContainText('Gemini');
    // Its card is gone, so focus goes to the button that shows it again.
    await expect(page.getByRole('button', { name: 'Show Gemini' })).toBeFocused();
    await expect(page.getByTestId('headline-scope')).toBeVisible();
    await expect(page.getByRole('navigation', { name: /Providers:/ }).getByText('Gemini')).toHaveCount(0);
    // Hiding is only about this dashboard: the server still monitors Gemini, and nothing in its settings changed.
    const dash = await apiJson<DashboardPayload>(page, s, '/api/dashboard');
    expect(dash.providers.find((p) => p.provider === 'gemini')?.monitoringEnabled).toBe(true);
    expect(await apiJson(page, s, '/api/settings')).toEqual(settingsBefore);

    // A row, while customizing.
    await page.getByTestId('customize-button').click();
    await expect(page.getByTestId('ghost-gemini')).toBeVisible();
    await page.getByRole('button', { name: 'Hide OpenAI Codex credits' }).click();
    await expect(page.getByTestId('hidden-bucket-openai.credits')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show OpenAI Codex credits' })).toBeFocused();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByTestId('meter-openai.credits')).toHaveCount(0);
    await expect(page.getByTestId('hidden-note-openai')).toContainText('Hidden here: Codex credits');
    await shoot(page, 'hidden-desktop-dark');
    await page.getByRole('button', { name: 'Show the hidden rows of OpenAI' }).click();
    await expect(page.getByTestId('meter-openai.credits')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collapse OpenAI' })).toBeFocused();

    // Everything hidden: a clear empty state, and the controls are still there.
    await page.getByTestId('customize-button').click();
    await page.getByRole('button', { name: 'Hide Claude', exact: true }).click();
    await page.getByRole('button', { name: 'Hide OpenAI', exact: true }).click();
    await page.getByRole('button', { name: 'Hide Grok', exact: true }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    const empty = page.getByTestId('layout-empty');
    await expect(empty).toContainText('Every provider is hidden');
    await expect(empty).toContainText('monitoring and alerts stay as they are');
    await expect(page.getByTestId('headline')).toContainText('Nothing is shown on this dashboard');
    await expect(page.getByTestId('customize-button')).toBeVisible();
    await axe(page, 'all-hidden');
    await shoot(page, 'all-hidden-desktop-dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await settled(page);
    expect(await noHorizontalOverflow(page)).toBe(true);
    await shoot(page, 'all-hidden-mobile-dark');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await settled(page);

    await page.reload();
    await expect(page.getByTestId('layout-empty')).toBeVisible();
    await page.getByRole('button', { name: 'Show all providers' }).click();
    await expect(page.getByTestId('card-claude')).toBeVisible();
    await expect(page.getByTestId('card-openai')).toBeVisible();
    await expect(page.getByTestId('card-gemini')).toBeVisible();
    await expect(page.getByTestId('card-grok')).toBeVisible();
    expect(await apiJson(page, s, '/api/settings')).toEqual(settingsBefore);
  });

  test('"Show only this", for a provider or one bucket, and Show everything puts the rest back', async ({ page }) => {
    await login(page, s);
    await waitForCards(page);
    await page.getByTestId('card-gemini').getByRole('button', { name: 'Collapse Gemini' }).click();

    await page.getByRole('button', { name: 'Claude options' }).click();
    await page.getByRole('menuitem', { name: 'Show only Claude' }).click();
    await expect(page.getByTestId('focus-banner')).toContainText('Showing only Claude');
    expect(await cardOrder(page)).toEqual(['claude']);
    await expect(page.getByRole('button', { name: 'Show everything' })).toBeFocused();
    await settled(page);
    // One provider fills the width, and its buckets sit side by side.
    const grid = (await page.getByTestId('provider-grid').boundingBox())!;
    const card = (await page.getByTestId('card-claude').boundingBox())!;
    expect(card.width).toBeGreaterThan(grid.width - 2);
    const five = (await page.getByTestId('meter-claude.five_hour').boundingBox())!;
    const week = (await page.getByTestId('meter-claude.seven_day').boundingBox())!;
    expect(Math.abs(five.y - week.y)).toBeLessThan(2);
    await shoot(page, 'single-provider-desktop-dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await settled(page);
    expect(await noHorizontalOverflow(page)).toBe(true);
    await shoot(page, 'single-provider-mobile-dark');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await settled(page);

    await page.getByRole('button', { name: 'Show everything' }).click();
    expect(await cardOrder(page)).toEqual(['claude', 'openai', 'gemini', 'grok']);
    await expect(page.getByTestId('card-gemini')).toHaveAttribute('data-collapsed', 'true');

    // One bucket, from Customize. It survives a reload until undone.
    await page.getByTestId('customize-button').click();
    await page.getByRole('button', { name: 'Show only OpenAI 5-hour window' }).click();
    await expect(page.getByTestId('customize-panel')).toHaveCount(0);
    await expect(page.getByTestId('focus-banner')).toContainText('Showing only OpenAI · 5-hour window');
    await expect(page.locator('[data-testid^="meter-"]')).toHaveCount(1);
    await expect(page.getByTestId('meter-openai.codex.300')).toBeVisible();
    await expect(page.getByTestId('headline')).toContainText("OpenAI's 5-hour window");
    await page.reload();
    await expect(page.getByTestId('focus-banner')).toBeVisible();
    await expect(page.locator('[data-testid^="meter-"]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Show everything' }).click();
    await expect(page.getByTestId('meter-openai.credits')).toBeVisible();
    expect(await cardOrder(page)).toEqual(['claude', 'openai', 'gemini', 'grok']);
    expect((await stored(page)).focus).toBeNull();
  });

  test('restoring the default layout, with an undo, leaves monitoring and connections alone', async ({ page }) => {
    await login(page, s);
    await waitForCards(page);
    const settingsBefore = await apiJson(page, s, '/api/settings');
    const connectionsBefore = (await apiJson<DashboardPayload>(page, s, '/api/dashboard')).providers.map((p) => [p.provider, p.connection, p.monitoringEnabled]);

    await page.getByTestId('customize-button').click();
    await expect(page.getByRole('button', { name: 'Restore default layout' })).toBeDisabled();
    await page.getByRole('button', { name: 'Move Gemini earlier' }).click();
    await page.getByRole('button', { name: 'Hide OpenAI', exact: true }).click();
    await page.getByRole('button', { name: 'Hide Claude Weekly' }).click();
    await page.getByTestId('card-claude').getByRole('button', { name: 'Collapse Claude' }).click();
    const customized = await stored(page);

    await page.getByRole('button', { name: 'Restore default layout' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'The default layout is back' })).toBeVisible();
    expect(await cardOrder(page)).toEqual(['claude', 'openai', 'gemini', 'grok']);
    await expect(page.getByTestId('ghost-openai')).toHaveCount(0);
    await expect(page.getByTestId('meter-claude.seven_day')).toBeVisible();
    // The button becomes Undo, right where focus is.
    await expect(page.getByRole('button', { name: 'Undo restore' })).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await stored(page)).toEqual(customized);
    await expect(page.getByTestId('ghost-openai')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Restore default layout' })).toBeFocused();

    // The message's Undo works too, and stays while the pointer is on it.
    await page.getByRole('button', { name: 'Restore default layout' }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).hover();
    await page.waitForTimeout(13_000);
    const scrollBefore = await page.evaluate(() => window.scrollY);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await stored(page)).toEqual(customized);
    // A click doesn't move focus or scroll the page (only closing it from the keyboard moves focus back to the cards).
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    // Once the layout has changed again, the message about the restore is gone, with its Undo.
    await page.getByRole('button', { name: 'Restore default layout' }).click();
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    // (Right after restoring, Claude is first: move it.)
    await page.getByRole('button', { name: 'Move Claude later' }).click();
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Undo restore' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Restore default layout' }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    expect(await stored(page)).toEqual({ v: 1, order: [], hiddenProviders: [], hiddenBuckets: [], collapsed: [], focus: null });
    expect(await apiJson(page, s, '/api/settings')).toEqual(settingsBefore);
    const connectionsAfter = (await apiJson<DashboardPayload>(page, s, '/api/dashboard')).providers.map((p) => [p.provider, p.connection, p.monitoringEnabled]);
    expect(connectionsAfter).toEqual(connectionsBefore);
  });

  test('a damaged saved layout falls back to the default and says so', async ({ page }) => {
    await page.addInitScript((k) => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem(k, '{"v":1,"order":["gemini",');
        sessionStorage.setItem('seeded', '1');
      }
    }, KEY);
    await login(page, s);
    await waitForCards(page);
    expect(await cardOrder(page)).toEqual(['claude', 'openai', 'gemini', 'grok']);
    await expect(page.getByRole('status').filter({ hasText: "couldn't be read, so the default layout is shown" })).toBeVisible();
    // It is left as it was until the person changes something.
    expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe('{"v":1,"order":["gemini",');
    await page.getByTestId('card-claude').getByRole('button', { name: 'Collapse Claude' }).click();
    expect((await stored(page)).collapsed).toEqual(['claude']);
  });

  test('saved ids that are not reported are ignored, and a new bucket shows up', async ({ page }) => {
    await page.addInitScript((k) => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem(
          k,
          JSON.stringify({
            v: 1,
            order: ['mistral', 'gemini', 'claude'],
            hiddenProviders: ['mistral', 42],
            hiddenBuckets: ['openai.codex.300', 'manual.gone'],
            collapsed: ['nobody'],
            focus: null,
          }),
        );
        sessionStorage.setItem('seeded', '1');
      }
    }, KEY);
    // A new per-model bucket appears in the reading (Codex reports these when a plan has them).
    await page.route('**/api/dashboard', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as DashboardPayload;
      const openai = body.providers.find((p) => p.provider === 'openai')!;
      const base = openai.allowances.find((a) => a.id === 'openai.codex.300')!;
      openai.allowances.push({ ...base, id: 'openai.gpt-6-astra.300', label: 'GPT-6 Astra · 5-hour window', model: 'GPT-6 Astra', usedPercent: 12, remainingPercent: 88 });
      await route.fulfill({ response: res, json: body });
    });
    await login(page, s);
    await page.getByTestId('card-openai').waitFor();
    expect(await cardOrder(page)).toEqual(['gemini', 'claude', 'openai', 'grok']);
    await expect(page.getByTestId('meter-openai.gpt-6-astra.300')).toBeVisible();
    await expect(page.getByTestId('meter-openai.codex.300')).toHaveCount(0);
    await expect(page.getByTestId('hidden-note-openai')).toContainText('5-hour window');
    await expect(page.getByRole('status').filter({ hasText: "couldn't be read" })).toHaveCount(0);
  });

  test('"Show only" a row that is not reported says exactly what is missing', async ({ page }) => {
    await page.addInitScript((k) => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem(k, JSON.stringify({ v: 1, order: [], hiddenProviders: [], hiddenBuckets: [], collapsed: [], focus: { provider: 'openai', bucket: 'openai.gone.300' } }));
        sessionStorage.setItem('seeded', '1');
      }
    }, KEY);
    await login(page, s);
    const empty = page.getByTestId('layout-empty');
    await expect(empty).toContainText("The OpenAI row you chose isn't reported right now");
    await expect(empty).toContainText('OpenAI: Live.');
    await expect(page.getByTestId('focus-banner')).toHaveCount(0);
    await page.getByRole('button', { name: 'Show everything' }).click();
    await expect(page.getByTestId('card-openai')).toBeVisible();
  });

  test('a layout saved by a newer version of the app is kept as it is', async ({ page }) => {
    const newer = JSON.stringify({ v: 2, cards: [{ id: 'gemini', size: 'wide' }] });
    await page.addInitScript(
      ([k, v]) => {
        if (!sessionStorage.getItem('seeded')) {
          localStorage.setItem(k!, v!);
          sessionStorage.setItem('seeded', '1');
        }
      },
      [KEY, newer],
    );
    await login(page, s);
    await waitForCards(page);
    await expect(page.getByRole('status').filter({ hasText: 'saved by a newer version of the app' })).toBeVisible();
    expect(await cardOrder(page)).toEqual(['claude', 'openai', 'gemini', 'grok']);
    await page.getByTestId('customize-button').click();
    await expect(page.getByTestId('customize-panel').locator('xpath=following-sibling::div[1]')).toContainText('A newer version of the app saved a layout');
    await page.getByRole('button', { name: 'Move Claude later' }).click();
    expect(await cardOrder(page)).toEqual(['openai', 'claude', 'gemini', 'grok']);
    // It works on this page, but the newer layout is not overwritten.
    expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe(newer);
  });

  test('a view-only phone can arrange its own dashboard', async ({ page }) => {
    await mockCanEdit(page, false);
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, s);
    await waitForCards(page);
    await expect(page.getByTestId('view-only-pill')).toBeVisible();
    await page.getByTestId('customize-button').click();
    await expect(page.getByTestId('customize-panel')).toBeVisible();
    // On a phone each card's strip stays on one line, and nothing is wider than the screen.
    const strip = (await page.getByTestId('edit-claude').boundingBox())!;
    expect(strip.height).toBeLessThan(60);
    expect(await noHorizontalOverflow(page)).toBe(true);
    await page.getByRole('button', { name: 'Move Claude later' }).click();
    expect(await cardOrder(page)).toEqual(['openai', 'claude', 'gemini', 'grok']);
    await shoot(page, 'customize-mobile-dark', false);
    // The bar with Done stays at the top while the cards scroll.
    await page.getByTestId('card-gemini').scrollIntoViewIfNeeded();
    const bar = (await page.getByTestId('customize-panel').boundingBox())!;
    expect(bar.y).toBeGreaterThanOrEqual(0);
    expect(bar.y).toBeLessThan(40);
    await shoot(page, 'customize-mobile-scrolled-dark', false);
    await axe(page, 'customize-mobile');
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByTestId('card-gemini').getByRole('button', { name: 'Collapse Gemini' }).click();
    expect(await noHorizontalOverflow(page)).toBe(true);
    await shoot(page, 'collapsed-mobile-dark');
    expect((await stored(page)).order).toEqual(['openai', 'claude', 'gemini', 'grok']);
  });
});

test.describe('customizing with stale, expired and failed readings', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startReadyServer('states');
  });
  test.afterAll(async () => s.stop());

  test('a collapsed card never shows unknown use as zero, and keeps the failure visible', async ({ page }) => {
    await login(page, s);
    await waitForCards(page);
    await page.getByTestId('card-claude').getByRole('button', { name: 'Collapse Claude' }).click();
    const expired = page.getByTestId('compact-claude.five_hour');
    await expect(expired).toHaveAttribute('data-status', 'expired');
    await expect(expired).toContainText('—');
    await expect(expired).toContainText('unknown');
    await expect(expired).toContainText('Waiting for a fresh reading');
    await expect(expired).not.toContainText('0%');
    await expect(page.getByTestId('compact-claude.seven_day')).toContainText('Stale');
    await expect(page.getByTestId('status-claude')).toContainText('Stale');

    await page.getByTestId('card-openai').getByRole('button', { name: 'Collapse OpenAI' }).click();
    await expect(page.getByTestId('status-openai')).toContainText('Refresh failed');
    await expect(page.getByTestId('card-openai')).toContainText('Codex did not answer');
    await shoot(page, 'collapsed-states-desktop-dark');

    // The narrowest phones: three buttons in each card's header, and a long status beside them.
    await page.setViewportSize({ width: 320, height: 700 });
    await settled(page);
    expect(await noHorizontalOverflow(page)).toBe(true);
    for (const id of ['claude', 'openai', 'gemini']) {
      // The label itself (the row's own box always fits; text that can't wrap would stick out of it).
      const status = (await page.getByTestId(`status-${id}`).locator('span').nth(1).boundingBox())!;
      const refresh = (await page.getByTestId(`card-${id}`).getByRole('button', { name: `Refresh ${id === 'openai' ? 'OpenAI' : id === 'claude' ? 'Claude' : 'Gemini'}` }).boundingBox())!;
      // The status line ends before the header's buttons start.
      expect(status.x + status.width, `${id} status runs under its buttons`).toBeLessThanOrEqual(refresh.x + 1);
    }
    await cardsNotClipped(page);
    await shoot(page, 'collapsed-states-320-dark');
  });
});
