import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { SHOTS, adoptToken, noHorizontalOverflow, startServer, type RunningServer } from './harness.ts';
import { TEST_ADMIN_PASSWORD } from './test-credentials.ts';

// Activity view: the usage calendar (heat map), the weekly summary and the CSV export.
//
// The history is seeded straight into the test database (usage_daily, as the monitor's own
// roll-up would write it). Days are counted back from "today" in New York time, which is also the
// time zone the server is told to use, so the expectations do not depend on the machine's zone.

const ZONE = 'America/New_York';
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const today = () => dayFmt.format(new Date());
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + n * 86_400_000).toISOString().slice(0, 10);
}
/** The day `k` days before today. */
const back = (k: number) => addDays(today(), -k);
const shortDay = (day: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${day}T12:00:00Z`));
const dayOfWeek = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

type Seed = [k: number, id: string, provider: string, label: string, window: string, peak: number, gain: number, samples: number, resets: number];

const FIVE = ['claude.five_hour', 'claude', '5-hour session', 'five_hour'] as const;
const WEEK = ['claude.seven_day', 'claude', 'Weekly', 'weekly'] as const;
const CODEX = ['openai.codex.300', 'openai', '5-hour window', 'five_hour'] as const;

const SEEDS: Seed[] = [
  // The first day recorded, far back, so the middle of the calendar is a real stretch of history.
  [60, ...FIVE, 15, 5, 12, 0],
  [40, ...CODEX, 70, 30, 20, 1],
  // Previous week (7 to 13 days back).
  [9, ...FIVE, 60, 20, 15, 1],
  [10, ...FIVE, 30, 10, 12, 0],
  // Last 7 days. Day 3 is deliberately absent: no readings at all.
  [2, ...FIVE, 0, 0, 10, 0], // observed, and zero use
  [2, ...CODEX, 25, 10, 9, 0],
  [4, ...FIVE, 42, 55, 20, 2],
  [4, ...WEEK, 20, 4, 20, 0],
  [5, ...FIVE, 80, 12, 3, 0], // only 3 readings: sparse
  [6, ...FIVE, 10, 3, 8, 0],
  [6, ...WEEK, 90, 2, 8, 0], // the weekly bucket is the busiest one this day
];

function seedHistory(dataDir: string, seeds: Seed[] = SEEDS) {
  const db = new DatabaseSync(path.join(dataDir, 'monitor.db'));
  // The server may be writing its first readings at the same moment.
  db.exec('PRAGMA busy_timeout = 10000');
  const insert = db.prepare(
    `INSERT OR REPLACE INTO usage_daily (day, allowance_id, provider, label, window_type, peak, low, gain, samples, resets, first_at, last_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [k, id, provider, label, win, peak, gain, samples, resets] of seeds) {
    const day = back(k);
    insert.run(day, id, provider, label, win, peak, peak, gain, samples, resets, `${day}T15:00:00.000Z`, `${day}T20:00:00.000Z`);
  }
  db.close();
}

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

async function setTheme(page: Page, s: RunningServer, theme: 'dark' | 'light') {
  const res = await page.request.put(`${s.url}/api/settings`, { data: { theme }, headers: { 'X-CSRF-Token': token } });
  expect(res.ok()).toBeTruthy();
}

async function openActivity(page: Page, s: RunningServer) {
  await signIn(page, s);
  await page.goto(`${s.url}/#/activity`);
  await expect(page.getByRole('heading', { level: 2, name: 'Activity' })).toBeVisible();
  await expect(page.getByTestId('heatmap')).toBeVisible();
}

const cell = (page: Page, provider: string, k: number): Locator => page.getByTestId(`cell-${provider}-${back(k)}`);
const activeDay = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.day ?? null);

async function axe(page: Page, label: string) {
  // Entrance animations blend colours while they run, which would read as false contrast failures.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))));
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).include('[data-testid="activity-view"]').analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${label}: ${v.id} — ${v.nodes.length} node(s): ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

test.use({ locale: 'en-US', timezoneId: ZONE });

test.describe('activity calendar, weekly summary and export', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    process.env.ABM_TIMEZONE = ZONE;
    s = await startServer('mixed');
    delete process.env.ABM_TIMEZONE;
    seedHistory(s.dataDir);
  });
  test.afterAll(async () => s.stop());

  test('a day without readings is not drawn as zero use', async ({ page }) => {
    await openActivity(page, s);
    const firstDay = back(60);

    // Observed, with no use: the lowest FILLED shade, with its value on the element.
    await expect(cell(page, 'claude', 2)).toHaveAttribute('data-state', 'observed');
    await expect(cell(page, 'claude', 2)).toHaveAttribute('data-level', '0');
    await expect(cell(page, 'claude', 2)).toHaveAttribute('data-value', '0');
    // Not observed: no level and no value at all.
    await expect(cell(page, 'claude', 3)).toHaveAttribute('data-state', 'unobserved');
    await expect(cell(page, 'claude', 3)).not.toHaveAttribute('data-level', /.*/);
    await expect(cell(page, 'claude', 3)).not.toHaveAttribute('data-value', /.*/);
    // A day a provider was simply not reporting is also "no readings", never a zero.
    await expect(cell(page, 'gemini', 4)).toHaveAttribute('data-state', 'unobserved');
    // The first recorded day, and the day before it (before recording started).
    await expect(page.getByTestId(`cell-claude-${firstDay}`)).toHaveAttribute('data-state', 'observed');
    await expect(page.getByTestId(`cell-claude-${addDays(firstDay, -1)}`)).toHaveAttribute('data-state', 'before');
    await expect(page.getByTestId('history-starts-marker')).toContainText('History starts here');

    // The legend names both, in words.
    const legend = page.getByTestId('heatmap-legend');
    await expect(legend.getByTestId('legend-level-0')).toContainText('0% used');
    await expect(legend.getByTestId('legend-unobserved')).toContainText('No readings that day');
    await expect(legend.getByTestId('legend-before')).toContainText('Before recording started');

    // Their cell names say the same, for screen readers.
    await expect(cell(page, 'claude', 3)).toHaveAttribute('aria-label', /No readings that day/);
    await expect(cell(page, 'claude', 2)).toHaveAttribute('aria-label', /highest reading 0%/);

    // Selecting each shows a different explanation.
    await cell(page, 'claude', 3).click();
    const detail = page.getByTestId('day-detail');
    await expect(detail).toHaveAttribute('data-state', 'unobserved');
    await expect(detail.getByTestId('day-detail-missing')).toContainText('No readings that day');
    await expect(detail.getByTestId('day-detail-missing')).toContainText('not zero use');
    await expect(detail.getByTestId('detail-peak')).toHaveCount(0);
    await cell(page, 'claude', 2).click();
    await expect(detail).toHaveAttribute('data-state', 'observed');
    await expect(detail.getByTestId('detail-peak')).toContainText('0%');
    await expect(detail.getByTestId('detail-gain')).toContainText('None seen');
    await expect(detail.getByTestId('detail-samples')).toContainText('10');
    await page.getByTestId(`cell-claude-${addDays(firstDay, -1)}`).click();
    await expect(detail.getByTestId('day-detail-missing')).toContainText('before the first day this PC recorded');

    await page.getByTestId('calendar-card').screenshot({ path: path.join(SHOTS, 'activity-calendar-dark.png') });
  });

  test('provider and bucket filters', async ({ page }) => {
    await openActivity(page, s);
    // All providers: one map per provider, each showing its busiest bucket.
    await expect(page.getByTestId('heatmap-claude')).toBeVisible();
    await expect(page.getByTestId('heatmap-openai')).toBeVisible();
    await expect(page.getByTestId('heatmap-gemini')).toBeVisible();
    await expect(page.getByTestId('bucket-note')).toBeVisible();
    await expect(cell(page, 'claude', 6)).toHaveAttribute('data-value', '90'); // weekly was the busiest that day
    await expect(cell(page, 'openai', 2)).toHaveAttribute('data-value', '25');

    // One provider: its own map and a bucket selector.
    await page.getByRole('radio', { name: 'OpenAI' }).click();
    await expect(page.getByTestId('heatmap-claude')).toHaveCount(0);
    await expect(page.getByTestId('heatmap-openai')).toBeVisible();
    await expect(cell(page, 'openai', 40)).toHaveAttribute('data-value', '70');

    await page.getByRole('radio', { name: 'Claude' }).click();
    const buckets = page.getByTestId('filter-bucket');
    await expect(buckets.getByRole('radio')).toHaveText(['Busiest bucket', '5-hour session', 'Weekly']);
    await expect(buckets.getByRole('radio', { name: 'Busiest bucket' })).toBeChecked();
    await expect(cell(page, 'claude', 6)).toHaveAttribute('data-value', '90');
    await expect(cell(page, 'claude', 4)).toHaveAttribute('data-value', '42');

    await buckets.getByRole('radio', { name: '5-hour session' }).click();
    await expect(cell(page, 'claude', 6)).toHaveAttribute('data-value', '10');
    await expect(cell(page, 'claude', 6)).toHaveAttribute('data-level', '1');
    // The weekly bucket has no reading on day 5: unobserved for this bucket, not zero.
    await buckets.getByRole('radio', { name: 'Weekly' }).click();
    await expect(cell(page, 'claude', 5)).toHaveAttribute('data-state', 'unobserved');
    await expect(cell(page, 'claude', 6)).toHaveAttribute('data-level', '4');
    await expect(page.getByTestId('activity-stats')).toContainText('Claude, Weekly');

    // Back to all providers keeps working.
    await page.getByRole('radio', { name: 'All providers' }).click();
    await expect(page.getByTestId('heatmap-gemini')).toBeVisible();
  });

  test('metric toggle: highest reading or observed increase', async ({ page }) => {
    await openActivity(page, s);
    await expect(page.getByTestId('metric-help')).toContainText('exactly what was read');
    await expect(cell(page, 'claude', 4)).toHaveAttribute('data-value', '42');
    await expect(cell(page, 'claude', 4)).toHaveAttribute('data-level', '2');

    await page.getByRole('radio', { name: 'Observed increase' }).click();
    // A lower bound, and it says so.
    await expect(page.getByTestId('metric-help')).toContainText('at least this much');
    await expect(page.getByTestId('heatmap-legend')).toContainText('Observed increase that day (at least)');
    await expect(cell(page, 'claude', 4)).toHaveAttribute('data-value', '55');
    await expect(cell(page, 'claude', 4)).toHaveAttribute('data-level', '4');
    await expect(cell(page, 'claude', 5)).toHaveAttribute('data-value', '12');
    await expect(cell(page, 'claude', 5)).toHaveAttribute('data-level', '2');
    await expect(cell(page, 'claude', 2)).toHaveAttribute('data-level', '0');
    await expect(cell(page, 'claude', 4)).toHaveAttribute('aria-label', /observed increase at least 55 points/);
    // Unobserved stays unobserved in either view.
    await expect(cell(page, 'claude', 3)).toHaveAttribute('data-state', 'unobserved');

    await cell(page, 'claude', 4).click();
    await expect(page.getByTestId('detail-gain')).toContainText('at least');
    await expect(page.getByTestId('detail-gain')).toContainText('55 points');
  });

  test('keyboard: arrow keys move between days, Enter selects', async ({ page }) => {
    await openActivity(page, s);
    const grid = page.getByRole('grid', { name: /Claude/ });
    // Roving tabindex: exactly one square in each map is in the tab order.
    await expect(grid.locator('[role="gridcell"][tabindex="0"]')).toHaveCount(1);

    await cell(page, 'claude', 4).focus();
    expect(await activeDay(page)).toBe(back(4));
    await page.keyboard.press('ArrowLeft'); // a week earlier
    expect(await activeDay(page)).toBe(back(11));
    await page.keyboard.press('ArrowRight');
    expect(await activeDay(page)).toBe(back(4));
    await page.keyboard.press('ArrowDown'); // the next day
    expect(await activeDay(page)).toBe(back(3));
    await page.keyboard.press('ArrowUp');
    expect(await activeDay(page)).toBe(back(4));
    // Home and End go to the first and last day of that week's column (weeks start on Sunday here).
    await page.keyboard.press('Home');
    expect(await activeDay(page)).toBe(addDays(back(4), -dayOfWeek(back(4))));
    await page.keyboard.press('End');
    const weekEnd = addDays(back(4), 6 - dayOfWeek(back(4)));
    expect(await activeDay(page)).toBe(weekEnd > today() ? today() : weekEnd); // never past today
    await expect(grid.locator('[role="gridcell"][tabindex="0"]')).toHaveCount(1);

    // Focus alone does not select; Enter and Space do.
    await cell(page, 'claude', 4).focus();
    await expect(page.getByTestId('day-detail')).toHaveAttribute('data-empty', 'true');
    await expect(page.getByTestId('heatmap-tooltip')).toContainText('Highest reading');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('day-detail')).toHaveAttribute('data-day', back(4));
    await expect(cell(page, 'claude', 4)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    await expect(page.getByTestId('day-detail')).toHaveAttribute('data-day', back(3));
    await expect(page.getByTestId('day-detail')).toHaveAttribute('data-state', 'unobserved');
    // The buttons in the detail move one day at a time for touch and screen-reader users.
    await page.getByTestId('day-prev').click();
    await expect(page.getByTestId('day-detail')).toHaveAttribute('data-day', back(4));
    await page.getByTestId('day-next').click();
    await expect(page.getByTestId('day-detail')).toHaveAttribute('data-day', back(3));
  });

  test('hover shows a tooltip and does not select', async ({ page }) => {
    await openActivity(page, s);
    await cell(page, 'claude', 4).hover();
    const tip = page.getByTestId('heatmap-tooltip');
    await expect(tip).toContainText('Highest reading');
    await expect(tip).toContainText('42%');
    await expect(tip).toContainText('20 readings');
    await cell(page, 'claude', 3).hover();
    await expect(tip).toContainText('No readings that day');
    await expect(page.getByTestId('day-detail')).toHaveAttribute('data-empty', 'true');
  });

  test('weekly summary compares the last 7 days with the 7 before', async ({ page }) => {
    await openActivity(page, s);
    const week = page.getByTestId('weekly-summary');
    await expect(week).toContainText('Last 7 days');
    const five = week.getByTestId('weekly-claude.five_hour');
    await expect(five.getByTestId('weekly-peak')).toContainText('80%');
    await expect(five.getByTestId('weekly-peak-change')).toContainText('Up 20 points from 60%');
    await expect(five.getByTestId('weekly-peak-change')).toHaveAttribute('data-dir', 'up');
    await expect(five.getByTestId('weekly-days')).toContainText('of 7');
    await expect(five.getByTestId('weekly-days-change')).toContainText('from 2 of 7');
    await expect(five.getByTestId('weekly-active')).toContainText('3');
    await expect(five.getByTestId('weekly-active-change')).toContainText('Up 1 day from 2');
    await expect(five.getByTestId('weekly-resets')).toContainText('2');
    await expect(five.getByTestId('weekly-resets-change')).toContainText('Up 1 reset from 1');
    await expect(five).toContainText(`Busiest day: ${shortDay(back(4))}`);
    // Weekly bucket: nothing the week before, so no comparison is invented.
    const weekly = week.getByTestId('weekly-claude.seven_day');
    await expect(weekly.getByTestId('weekly-peak')).toContainText('90%');
    await expect(weekly.getByTestId('weekly-peak-change')).toContainText('so no comparison');
    await expect(weekly.getByTestId('weekly-peak-change')).toHaveAttribute('data-dir', 'none');

    // The server's own notes are shown word for word.
    const summary = (await (await page.request.get(`${s.url}/api/summary/weekly`, { headers: { 'X-CSRF-Token': token } })).json()) as { notes: string[] };
    expect(summary.notes.length).toBeGreaterThan(0);
    const shown = await week.getByTestId('weekly-notes').locator('li').allTextContents();
    expect(shown).toEqual(summary.notes);
    await expect(week).not.toContainText(/tokens used|\$\d/);
  });

  test('export link carries the chosen filters', async ({ page }) => {
    await openActivity(page, s);
    const link = page.getByTestId('export-link');
    await expect(link).toHaveAttribute('download', '');
    // Defaults: the last 90 days of daily history, all providers.
    let url = new URL((await link.getAttribute('href'))!, s.url);
    expect(url.pathname).toBe('/api/export.csv');
    expect(url.searchParams.get('from')).toBe(back(89));
    expect(url.searchParams.get('to')).toBe(back(0));
    expect(url.searchParams.get('granularity')).toBe('daily');
    expect(url.searchParams.has('provider')).toBe(false);

    await page.getByTestId('export-provider').selectOption('claude');
    await page.getByTestId('export-readings').check();
    await page.getByTestId('export-from').fill(back(30));
    url = new URL((await link.getAttribute('href'))!, s.url);
    expect(url.searchParams.get('provider')).toBe('claude');
    expect(url.searchParams.get('granularity')).toBe('readings');
    expect(url.searchParams.get('from')).toBe(back(30));
    await expect(page.getByTestId('export-summary')).toContainText('individual readings for Claude');

    // The file itself: daily history for Claude includes a seeded day and no other provider.
    await page.getByTestId('export-daily').check();
    await page.getByTestId('export-from').fill(back(61));
    const href = (await link.getAttribute('href'))!;
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toMatch(/^ai-bucket-monitor-daily-\d{4}-\d{2}-\d{2}\.csv$/);
    const res = await page.request.get(`${s.url}${href}`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('text/csv');
    const body = await res.text();
    expect(body.split('\r\n')[0]).toBe('day,provider,allowance_id,label,window,highest_percent_used,lowest_percent_used,observed_increase_percent,readings,resets');
    expect(body).toContain(`${back(4)},claude,claude.five_hour,5-hour session,five_hour,42,42,55,20,2`);
    expect(body).not.toContain(',openai,');

    // What is and is not in the file is spelled out.
    await expect(page.getByTestId('export-controls')).toContainText('What is never in it');
    await expect(page.getByTestId('export-controls')).toContainText('No sign-in details');

    // An impossible range disables the download instead of failing later.
    await page.getByTestId('export-from').fill(back(0));
    await page.getByTestId('export-to').fill(back(10));
    await expect(page.getByTestId('export-link')).toHaveCount(0);
    await expect(page.getByTestId('export-summary')).toContainText('start date is after the end date');
  });

  test('table view lists only days with readings', async ({ page }) => {
    await openActivity(page, s);
    await page.getByTestId('toggle-table').click();
    const table = page.getByTestId('day-table').getByRole('table').first();
    await expect(table).toBeVisible();
    await expect(table.getByRole('row', { name: new RegExp(shortDay(back(4))) })).toBeVisible();
    await expect(table.getByRole('row', { name: new RegExp(`${shortDay(back(3))},`) })).toHaveCount(0);
    await expect(page.getByTestId('heatmap')).toHaveCount(0);
    await axe(page, 'activity-table');
    await page.getByTestId('toggle-table').click();
    await expect(page.getByTestId('heatmap')).toBeVisible();
  });

  test.describe('in a locale whose week starts on Monday', () => {
    test.use({ locale: 'en-GB' });
    test('rows start on Monday, with Mon, Wed and Fri labelled', async ({ page }) => {
      await openActivity(page, s);
      const rows = page.getByRole('grid', { name: /Claude/ }).getByRole('row');
      await expect(rows.first().getByRole('rowheader')).toContainText('Monday');
      await expect(rows.last().getByRole('rowheader')).toContainText('Sunday');
      await expect(rows.nth(2).getByRole('rowheader')).toContainText('Wed');
      // A Monday-first week puts a Sunday in the last row.
      expect(dayOfWeek(await rows.last().getByRole('gridcell').first().getAttribute('data-day') as string)).toBe(0);
    });
  });

  test('desktop: dark and light have no serious accessibility problems', async ({ page }) => {
    await openActivity(page, s);
    await cell(page, 'claude', 5).click();
    await expect(page.getByTestId('sparse-note')).toContainText('Only 3 readings');
    await axe(page, 'activity-dark');
    await page.screenshot({ path: path.join(SHOTS, 'activity-desktop-dark.png'), fullPage: true });

    await setTheme(page, s, 'light');
    await page.reload();
    await expect(page.getByTestId('heatmap')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await cell(page, 'claude', 5).click();
    await axe(page, 'activity-light');
    await page.screenshot({ path: path.join(SHOTS, 'activity-desktop-light.png'), fullPage: true });
    await setTheme(page, s, 'dark');
  });

  test('narrow screens: the map scrolls inside its own box', async ({ page }) => {
    await openActivity(page, s);
    for (const width of [768, 390, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(250);
      expect(await noHorizontalOverflow(page), `no page overflow at ${width}px`).toBe(true);
    }
    const scroller = page.getByTestId('heatmap-scroller');
    const box = await scroller.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, left: el.scrollLeft }));
    expect(box.sw).toBeGreaterThan(box.cw); // scrolls inside its own container
    expect(box.left + box.cw).toBeGreaterThanOrEqual(box.sw - 2); // starts at the most recent weeks
    // The most recent day is on screen, and squares are big enough to tap.
    const latest = page.getByTestId(`cell-claude-${back(0)}`);
    const size = (await latest.boundingBox())!;
    const frame = (await scroller.boundingBox())!;
    expect(size.x + size.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
    expect(size.x).toBeGreaterThanOrEqual(frame.x);
    expect(size.width).toBeGreaterThanOrEqual(24);
    expect(size.height).toBeGreaterThanOrEqual(24);
    await page.getByTestId('calendar-card').screenshot({ path: path.join(SHOTS, 'activity-calendar-360.png') });
    await axe(page, 'activity-360');
  });
});

test.describe('activity on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  let s: RunningServer;
  test.beforeAll(async () => {
    process.env.ABM_TIMEZONE = ZONE;
    s = await startServer('mixed');
    delete process.env.ABM_TIMEZONE;
    seedHistory(s.dataDir);
  });
  test.afterAll(async () => s.stop());

  test('tapping a square opens its details, including a note when readings were sparse', async ({ page }) => {
    await openActivity(page, s);
    expect(await noHorizontalOverflow(page)).toBe(true);
    await page.getByRole('radio', { name: 'Claude' }).tap();
    await cell(page, 'claude', 5).tap();
    const detail = page.getByTestId('day-detail');
    await expect(detail).toHaveAttribute('data-day', back(5));
    await expect(detail.getByTestId('detail-peak')).toContainText('80%');
    await expect(detail.getByTestId('detail-samples')).toContainText('3');
    await expect(detail.getByTestId('sparse-note')).toContainText('Only 3 readings were recorded');
    // A tap does not leave a hover tooltip behind.
    await expect(page.getByTestId('heatmap-tooltip')).toHaveCount(0);

    // A day with plenty of readings has no such note and shows its resets.
    await cell(page, 'claude', 4).tap();
    await expect(detail.getByTestId('sparse-note')).toHaveCount(0);
    await expect(detail.getByTestId('detail-resets')).toContainText('2');
    // A day with no readings says so.
    await cell(page, 'claude', 3).tap();
    await expect(detail.getByTestId('day-detail-missing')).toContainText('No readings that day');
    // Controls are big enough to hit.
    for (const name of ['All providers', 'Claude', 'Highest reading']) {
      const b = (await page.getByRole('radio', { name }).first().boundingBox())!;
      expect(b.height, `${name} tap height`).toBeGreaterThanOrEqual(40);
    }
    const prev = (await page.getByTestId('day-prev').boundingBox())!;
    expect(prev.height).toBeGreaterThanOrEqual(40);
    await page.screenshot({ path: path.join(SHOTS, 'activity-mobile-dark.png'), fullPage: true });
  });
});

test.describe('activity for a young install', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    process.env.ABM_TIMEZONE = ZONE;
    s = await startServer('mixed');
    delete process.env.ABM_TIMEZONE;
    seedHistory(s.dataDir, [
      [4, ...FIVE, 30, 10, 14, 0],
      [3, ...FIVE, 35, 5, 14, 0],
    ]);
  });
  test.afterAll(async () => s.stop());

  test('says where history starts instead of looking empty by mistake', async ({ page }) => {
    await openActivity(page, s);
    await expect(page.getByTestId('young-install-note')).toContainText('History starts here');
    await expect(page.getByTestId('history-starts-marker')).toBeVisible();
    await expect(page.getByTestId('stat-first-day')).toContainText('History starts here');
    await expect(page.getByTestId(`cell-claude-${back(5)}`)).toHaveAttribute('data-state', 'before');
    await expect(page.getByTestId(`cell-claude-${back(4)}`)).toHaveAttribute('data-state', 'observed');
    await page.getByTestId('calendar-card').screenshot({ path: path.join(SHOTS, 'activity-young-install.png') });
  });
});

test.describe('activity with no history', () => {
  let s: RunningServer;
  test.beforeAll(async () => {
    process.env.ABM_TIMEZONE = ZONE;
    s = await startServer('empty');
    delete process.env.ABM_TIMEZONE;
  });
  test.afterAll(async () => s.stop());

  test('explains that readings are recorded while the app runs', async ({ page }) => {
    await signIn(page, s);
    await page.goto(`${s.url}/#/activity`);
    await expect(page.getByTestId('activity-empty')).toBeVisible();
    await expect(page.getByTestId('activity-empty')).toContainText('No history has been recorded yet');
    await expect(page.getByTestId('activity-empty')).toContainText('while AI Bucket Monitor is running');
    await expect(page.getByTestId('heatmap')).toHaveCount(0);
    await expect(page.getByTestId('weekly-empty')).toContainText('nothing to compare yet');
    // Export still works and is honest about what it holds.
    await expect(page.getByTestId('export-link')).toBeVisible();
    await axe(page, 'activity-empty');
    expect(await noHorizontalOverflow(page)).toBe(true);
  });
});
