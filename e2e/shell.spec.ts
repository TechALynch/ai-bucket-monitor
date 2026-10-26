import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  SHOTS,
  dropRoutes,
  login,
  mockCanEdit,
  noHorizontalOverflow,
  seedAlerts,
  seedSamples,
  setupViaLink,
  startServer,
  waitForCards,
  type RunningServer,
} from './harness.ts';

async function axe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${label}: ${v.id} - ${v.nodes.length} node(s): ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

// A request still inside a route handler when a test ends must not fail it (see dropRoutes).
test.afterEach(dropRoutes);

// The first test on a server creates the admin password; the rest sign in. Each test therefore
// works alone or in any order.
const ready = new WeakSet<RunningServer>();
async function open(page: Page, s: RunningServer) {
  if (ready.has(s)) {
    await login(page, s);
  } else {
    await setupViaLink(page, s);
    ready.add(s);
  }
}

async function setTheme(page: Page, theme: 'dark' | 'light') {
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
  await page.waitForTimeout(150);
}

test.describe('navigation shell', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());

  test('three views by keyboard and by hash, with the active view in the title', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    const nav = page.getByRole('navigation', { name: 'Views' });
    const overview = nav.getByRole('link', { name: 'Overview' });
    const activity = nav.getByRole('link', { name: 'Activity' });
    const credits = nav.getByRole('link', { name: 'Credits' });

    await expect(overview).toHaveAttribute('aria-current', 'page');
    await expect(activity).not.toHaveAttribute('aria-current', 'page');
    await expect(page).toHaveTitle('Overview · AI Bucket Monitor');
    await expect(page.getByTestId('card-claude')).toBeVisible();

    // Keyboard: Tab to the next link, Enter to open it.
    await overview.focus();
    await page.keyboard.press('Tab');
    await expect(activity).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#\/activity$/);
    await expect(activity).toHaveAttribute('aria-current', 'page');
    await expect(overview).not.toHaveAttribute('aria-current', 'page');
    await expect(page).toHaveTitle('Activity · AI Bucket Monitor');
    await expect(page.locator('main')).toHaveAttribute('data-view', 'activity');
    await expect(page.getByTestId('card-claude')).toHaveCount(0);
    await expect(page.getByTestId('view-announcement')).toHaveText('Activity view');

    // Arrow keys move along the row too.
    await page.keyboard.press('ArrowRight');
    await expect(credits).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(credits).toHaveAttribute('aria-current', 'page');
    await expect(page).toHaveTitle('Credits · AI Bucket Monitor');
    await expect(page.locator('main')).toHaveAttribute('data-view', 'credits');

    // The back button returns to the previous view, and a bookmarked hash opens its view.
    await page.goBack();
    await expect(activity).toHaveAttribute('aria-current', 'page');
    await page.goto(`${s.url}/#/overview`);
    await expect(overview).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('card-openai')).toBeVisible();

    // A fragment that isn't a view (an old link, a typo) shows the overview and nothing breaks.
    await page.evaluate(() => {
      window.location.hash = '#/nonsense';
    });
    await expect(overview).toHaveAttribute('aria-current', 'page');

    // Focus is visible on the nav links.
    await activity.focus();
    const outline = await activity.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe('none');
  });

  test('an unauthenticated visit to a view hash still asks to sign in first', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${s.url}/#/credits`);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page).toHaveTitle('Sign in · AI Bucket Monitor');
    await ctx.close();
  });
});

test.describe('recommendation and pace', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());

  test('recommendation banner always carries the comparability caveat and explains itself', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    const rec = page.getByTestId('recommendation');
    await expect(rec).toBeVisible();
    await expect(page.getByTestId('recommendation-title')).toContainText('has the most room right now');
    // Visible without opening anything.
    await expect(page.getByTestId('recommendation-caveat')).toContainText("aren't interchangeable");
    await expect(page.getByTestId('recommendation-why')).toHaveCount(0);

    const why = rec.getByRole('button', { name: 'Why?' });
    await expect(why).toHaveAttribute('aria-expanded', 'false');
    await why.click();
    await expect(why).toHaveAttribute('aria-expanded', 'true');
    const panel = page.getByTestId('recommendation-why');
    await expect(panel.getByTestId('rank-claude')).toBeVisible();
    await expect(panel.getByTestId('rank-openai')).toContainText('left');
    await expect(panel.getByTestId('rank-gemini')).toContainText('Current reading');
    await expect(panel.getByTestId('rank-claude')).toHaveAttribute('data-reliable', 'true');
    await page.screenshot({ path: path.join(SHOTS, 'shell-recommendation-open.png'), fullPage: true });
    await axe(page, 'recommendation-open');
  });

  test('pace chips are labelled estimates, absent for idle windows, and explain themselves on tap', async ({ page }) => {
    await open(page, s);
    // Readings the monitor would have recorded: Claude's 5-hour window climbing steadily, its
    // weekly one fast, OpenAI's weekly one not moving at all.
    seedSamples(s, [
      ...[75, 60, 45, 30, 15].map((m, i) => ({ provider: 'claude' as const, allowanceId: 'claude.five_hour', label: '5-hour session', minutesAgo: m, used: 10 + i * 5 })),
      ...[360, 300, 240, 180, 120, 60].map((m, i) => ({ provider: 'claude' as const, allowanceId: 'claude.seven_day', label: 'Weekly', minutesAgo: m, used: 60 + i * 4 })),
      ...[360, 240, 120, 60].map((m) => ({ provider: 'openai' as const, allowanceId: 'openai.codex.10080', label: 'Weekly', minutesAgo: m, used: 58 })),
    ]);
    await page.reload();
    await waitForCards(page);

    const onTrack = page.getByTestId('pace-claude.five_hour');
    await expect(onTrack).toBeVisible();
    await expect(onTrack).toHaveAttribute('data-pace-state', 'on_track');
    await expect(onTrack).toContainText(/On pace to reach \d+% by reset/);
    await expect(onTrack).toContainText('estimate');
    await expect(onTrack).toContainText('confidence');

    const mayReach = page.getByTestId('pace-claude.seven_day');
    await expect(mayReach).toHaveAttribute('data-pace-state', 'may_reach');
    await expect(mayReach).toContainText(/May fill about/);
    await expect(mayReach).toContainText('estimate');
    // The dotted continuation on the bar is drawn only alongside an estimate.
    await expect(page.getByTestId('proj-claude.seven_day')).toBeAttached();

    // Idle and unmeasured windows say nothing at all.
    await expect(page.getByTestId('pace-openai.codex.10080')).toHaveCount(0);
    await expect(page.getByTestId('pace-gemini.weekly')).toHaveCount(0);
    await expect(page.getByTestId('proj-openai.codex.10080')).toHaveCount(0);

    // A tap opens the details, which say it is not a promise.
    await mayReach.click();
    const pop = page.getByRole('dialog', { name: 'Pace estimate for Weekly' });
    await expect(pop).toBeVisible();
    await expect(pop).toContainText('Readings used');
    await expect(pop).toContainText('Recent pace');
    await expect(pop).toContainText('not a promise');
    await page.screenshot({ path: path.join(SHOTS, 'shell-pace-popover.png') });
    await axe(page, 'pace-popover');
    await page.keyboard.press('Escape');
    await expect(pop).toHaveCount(0);
  });
});

test.describe('alerts', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());
  test.describe.configure({ mode: 'serial' });

  test('empty state explains what triggers an alert and leads to settings', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    await expect(page.getByTestId('alerts-badge')).toHaveCount(0);
    await page.getByRole('button', { name: 'Alerts' }).click();
    const panel = page.getByTestId('alerts-panel');
    await expect(panel.getByText('No alerts yet')).toBeVisible();
    await expect(panel).toContainText('80% and 95%');
    await expect(panel).toContainText('used up');
    await panel.getByRole('button', { name: 'Choose alert levels' }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('unread count, recent events with their kind and time, mark all read', async ({ page }) => {
    await open(page, s);
    seedAlerts(s, [
      { provider: 'openai', allowanceId: 'openai.codex.300', label: '5-hour window', kind: 'threshold', level: 95, title: 'OpenAI 5-hour window is at 96%', body: '4% left, resets 5:40 PM. (Alert level 95%.)', minutesAgo: 20 },
      { provider: 'claude', allowanceId: 'claude.five_hour', label: '5-hour session', kind: 'limit', level: null, title: 'Claude 5-hour session is used up', body: 'Available again around 3:10 PM.', minutesAgo: 190 },
      { provider: 'claude', allowanceId: 'claude.five_hour', label: '5-hour session', kind: 'reset', level: null, title: 'Claude 5-hour session has reset', body: 'Now at 2% used. A fresh window has started.', minutesAgo: 400, acknowledged: true },
    ]);
    await page.reload();
    await waitForCards(page);

    const bell = page.getByRole('button', { name: 'Alerts, 2 unread' });
    await expect(bell).toBeVisible();
    await expect(page.getByTestId('alerts-badge')).toHaveText('2');
    await bell.click();
    const panel = page.getByTestId('alerts-panel');
    const rows = panel.getByRole('listitem');
    await expect(rows).toHaveCount(3);
    // The kind is written out (not only an icon or a colour), and unread ones are marked "New".
    await expect(panel).toContainText('Getting close');
    await expect(panel).toContainText('Limit reached');
    await expect(panel).toContainText('Reset');
    await expect(panel.getByText('New', { exact: true })).toHaveCount(2);
    await expect(panel.getByText(/ago/).first()).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, 'shell-alerts-open-dark.png') });
    await axe(page, 'alerts-dark');
    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(SHOTS, 'shell-alerts-open-light.png') });
    await axe(page, 'alerts-light');
    await setTheme(page, 'dark');

    await panel.getByRole('button', { name: 'Mark all read' }).click();
    await expect(panel.getByText('New', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('alerts-badge')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Alerts', exact: true })).toBeVisible();
    // It stays read after a reload: the server remembers.
    await page.keyboard.press('Escape');
    await page.reload();
    await waitForCards(page);
    await expect(page.getByTestId('alerts-badge')).toHaveCount(0);
  });
});

test.describe('view-only devices', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());
  test.describe.configure({ mode: 'serial' });

  test('the laptop shows no "View only" label', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    await expect(page.getByTestId('view-only-pill')).toHaveCount(0);
    // Leave a manual value behind for the next test to look at.
    await page.getByRole('button', { name: 'Claude options' }).click();
    await page.getByRole('menuitem', { name: 'Add a manual value' }).click();
    const dlg = page.getByRole('dialog', { name: /Add a manual value for Claude/ });
    await dlg.getByLabel('Allowance name').fill('Weekly Opus');
    await dlg.getByLabel('Used (%)').fill('35');
    await dlg.getByRole('button', { name: 'Add value' }).click();
    await expect(page.getByTestId('card-claude').getByRole('button', { name: 'Edit manual value Weekly Opus' })).toBeVisible();
  });

  test('a view-only device says so and offers no way to change values', async ({ page }) => {
    await mockCanEdit(page, false);
    await open(page, s);
    await waitForCards(page);
    const pill = page.getByTestId('view-only-pill');
    await expect(pill).toBeVisible();
    await expect(pill).toContainText('View only');

    // The reason is one tap away, in plain words.
    await pill.click();
    const why = page.getByRole('dialog', { name: 'Why this device is view only' });
    await expect(why).toContainText("can look, not change");
    await expect(why).toContainText('laptop');
    await page.screenshot({ path: path.join(SHOTS, 'shell-view-only.png') });
    await axe(page, 'view-only');
    await page.keyboard.press('Escape');

    // The manual value is still shown, labelled, but cannot be edited from here.
    const card = page.getByTestId('card-claude');
    await expect(card.getByText('Weekly Opus')).toBeVisible();
    await expect(card.getByRole('button', { name: /Edit manual value/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Claude options' }).click();
    const add = page.getByRole('menuitem', { name: /Add a manual value/ });
    await expect(add).toHaveAttribute('aria-disabled', 'true');
    await expect(add).toContainText('View only here');
    await page.keyboard.press('Escape');

    // Refreshing is still allowed from any device.
    await expect(page.getByRole('button', { name: 'Refresh all' })).toBeEnabled();
  });
});

test.describe('first-run checklist', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('empty');
  });
  test.afterAll(async () => s.stop());
  test.describe.configure({ mode: 'serial' });

  test('shows when nothing is connected, and each step works', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    const panel = page.getByTestId('onboarding');
    await expect(panel.getByRole('heading', { name: 'Get started' })).toBeVisible();
    await expect(panel.getByTestId('onboarding-step-1')).toContainText('Choose what to monitor');
    await expect(panel.getByTestId('onboarding-step-2')).toContainText('Connect');
    await expect(panel.getByTestId('onboarding-step-3')).toContainText('Alerts');
    await expect(panel.getByTestId('onboarding-step-4')).toContainText('Phone access');

    // 1: turn Gemini off. The connect step then says so.
    const gemini = panel.getByTestId('onboarding-toggle-gemini');
    await expect(gemini).toHaveAttribute('data-state', 'checked');
    await expect(panel.getByTestId('gemini-terms-note')).toHaveCount(0);
    await gemini.click();
    await expect(gemini).toHaveAttribute('data-state', 'unchecked');
    await expect(panel.getByTestId('onboarding-connect-gemini')).toContainText('Switched off');
    // Off: the note about Google's terms sits under the switch that turns it back on.
    await expect(panel.getByTestId('gemini-terms-note')).toContainText('may conflict with Google’s terms');
    await gemini.click();
    await expect(gemini).toHaveAttribute('data-state', 'checked');
    await expect(panel.getByTestId('gemini-terms-note')).toHaveCount(0);

    // 2: the per-provider next step uses the card's own actions.
    await expect(panel.getByTestId('onboarding-connect-claude')).toContainText('Found on this PC');
    await panel.getByRole('button', { name: 'Sign in to ChatGPT' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Demo mode: would open a terminal' })).toBeVisible();

    // 3: desktop notifications and the test button.
    await panel.getByRole('button', { name: 'Send a test notification' }).click();
    await expect(panel.getByText('Demo mode: no desktop notification is shown.')).toBeVisible();
    const desktop = panel.getByTestId('onboarding-toggle-desktop');
    await desktop.click();
    await expect(desktop).toHaveAttribute('data-state', 'checked');

    await page.screenshot({ path: path.join(SHOTS, 'shell-onboarding-dark.png'), fullPage: true });
    await axe(page, 'onboarding-dark');
    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(SHOTS, 'shell-onboarding-light.png'), fullPage: true });
    await axe(page, 'onboarding-light');
    await setTheme(page, 'dark');

    // 4: phone access opens Settings.
    await panel.getByRole('button', { name: 'Set up phone access' }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
  });

  test('"Skip for now" dismisses it for good', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    await expect(page.getByTestId('onboarding')).toBeVisible();
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await expect(page.getByTestId('onboarding')).toHaveCount(0);
    await page.reload();
    await waitForCards(page);
    await expect(page.getByTestId('onboarding')).toHaveCount(0);
    // The rest of the page, with its plain next steps on the cards, is still there.
    await expect(page.getByRole('button', { name: 'Connect Claude Code' })).toBeVisible();
  });

  test('a view-only device is not shown the checklist', async ({ page }) => {
    // A second server: the checklist was finished on the first.
    const fresh = await startServer('empty');
    try {
      await mockCanEdit(page, false);
      await setupViaLink(page, fresh);
      await waitForCards(page);
      await expect(page.getByTestId('onboarding')).toHaveCount(0);
      await expect(page.getByTestId('card-gemini')).toContainText('typed in on the laptop');
      await expect(page.getByTestId('card-gemini').getByRole('button', { name: 'Add a manual value' })).toHaveCount(0);
    } finally {
      await fresh.stop();
    }
  });

  test('"Done" also finishes it', async ({ page }) => {
    const fresh = await startServer('empty');
    try {
      await setupViaLink(page, fresh);
      await waitForCards(page);
      await page.getByRole('button', { name: 'Done' }).click();
      await expect(page.getByTestId('onboarding')).toHaveCount(0);
    } finally {
      await fresh.stop();
    }
  });
});

test.describe('connected providers skip the checklist', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed');
  });
  test.afterAll(async () => s.stop());

  test('nothing to set up, nothing shown', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    await expect(page.getByTestId('onboarding')).toHaveCount(0);
  });
});

test.describe('time zones', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed', { env: { ABM_TIMEZONE: 'Europe/London' } });
  });
  test.afterAll(async () => s.stop());

  test('times follow the viewing device; the monitoring computer is mentioned once', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Tokyo', colorScheme: 'dark' });
    const page = await ctx.newPage();
    await open(page, s);
    await waitForCards(page);
    const footer = page.getByRole('contentinfo');
    await expect(footer).toContainText("Times are shown in your device's time zone (Asia/Tokyo)");
    await expect(footer).toContainText('The computer running the monitor is in Europe/London');
    await expect(page.getByText(/Updated .*(JST|GMT\+9)/)).toBeVisible();
    // No hard-coded Eastern Time anywhere on the page.
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/America\/New_York|Eastern/);
    expect(text).not.toMatch(/\bET\b/);
    await ctx.close();
  });

  test('same zone: the footer does not repeat itself', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Europe/London', colorScheme: 'dark' });
    const page = await ctx.newPage();
    await open(page, s);
    await waitForCards(page);
    const footer = page.getByRole('contentinfo');
    await expect(footer).toContainText("(Europe/London)");
    await expect(footer).not.toContainText('The computer running the monitor');
    await ctx.close();
  });
});

test.describe('layout and accessibility', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    s = await startServer('mixed', { env: { ABM_DEMO_HISTORY: '1' } });
  });
  test.afterAll(async () => s.stop());

  test('no horizontal overflow at 360px on any view, and tap targets are at least 40px', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    await page.setViewportSize({ width: 360, height: 800 });
    for (const view of ['overview', 'activity', 'credits'] as const) {
      await page.evaluate((v) => {
        window.location.hash = `#/${v}`;
      }, view);
      await expect(page.locator('main')).toHaveAttribute('data-view', view);
      await page.waitForTimeout(700);
      expect(await noHorizontalOverflow(page), `${view} at 360px`).toBe(true);
      await page.screenshot({ path: path.join(SHOTS, `shell-${view}-360.png`), fullPage: true });
    }
    // The header's own controls are comfortable to hit.
    await page.evaluate(() => {
      window.location.hash = '#/overview';
    });
    for (const name of [/^Refresh all$/, /^Alerts/, /^Settings$/, /^Sign out$/]) {
      const box = await page.getByRole('button', { name }).boundingBox();
      expect(box, String(name)).not.toBeNull();
      expect(box!.width, `${name} width`).toBeGreaterThanOrEqual(39.5);
      expect(box!.height, `${name} height`).toBeGreaterThanOrEqual(39.5);
    }
    for (const label of ['Overview', 'Activity', 'Credits']) {
      const box = await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: label }).boundingBox();
      expect(box!.height, `${label} tab height`).toBeGreaterThanOrEqual(39.5);
    }
  });

  test('other widths stay inside the page', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    for (const width of [390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(250);
      expect(await noHorizontalOverflow(page), `overview at ${width}px`).toBe(true);
    }
  });

  test('overview passes axe in both themes, with a keyboard focus ring', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    await axe(page, 'overview-dark');
    await page.screenshot({ path: path.join(SHOTS, 'shell-overview-dark.png'), fullPage: true });
    await setTheme(page, 'light');
    await axe(page, 'overview-light');
    await page.screenshot({ path: path.join(SHOTS, 'shell-overview-light.png'), fullPage: true });

    // Tab from the top reaches the skip link first, and focus is drawn on whatever is focused.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Tab');
    const skip = page.getByRole('button', { name: 'Skip to main content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('main')).toBeFocused();
    await setTheme(page, 'dark');
  });

  test('activity and credits views pass axe too', async ({ page }) => {
    await open(page, s);
    await waitForCards(page);
    for (const view of ['activity', 'credits'] as const) {
      await page.evaluate((v) => {
        window.location.hash = `#/${v}`;
      }, view);
      await expect(page.locator('main')).toHaveAttribute('data-view', view);
      await page.waitForTimeout(800);
      await axe(page, `${view}-dark`);
      await page.screenshot({ path: path.join(SHOTS, `shell-${view}-dark.png`), fullPage: true });
      await setTheme(page, 'light');
      await axe(page, `${view}-light`);
      await setTheme(page, 'dark');
    }
  });

  test('reduced motion removes the entrance animation', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', colorScheme: 'dark' });
    const page = await ctx.newPage();
    await open(page, s);
    await page.getByTestId('card-claude').waitFor();
    const ms = await page.getByTestId('card-claude').evaluate((el) => parseFloat(getComputedStyle(el).animationDuration) * 1000);
    expect(ms).toBeLessThan(5);
    await ctx.close();
  });
});
