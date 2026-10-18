import path from 'node:path';
import { expect, test } from '@playwright/test';
import { SHOTS, setupViaLink, startServer, waitForCards, type RunningServer } from './harness.ts';

// Real (non-demo) mode with provider processes disabled: proves the app never shows
// fixture data unless demo mode is on, and degrades cleanly when providers can't be checked.
let s: RunningServer;
test.beforeAll(async () => {
  s = await startServer(null);
});
test.afterAll(async () => s.stop());

test('real mode shows no demo banner and no invented numbers', async ({ page }) => {
  await setupViaLink(page, s);
  await waitForCards(page);
  await expect(page.getByText('Demo data.')).toHaveCount(0);
  await expect(page.locator('[data-testid^="meter-"]')).toHaveCount(0);
  await expect(page.getByTestId('headline')).toContainText('No usage readings yet');
  // Nothing is connected on a fresh install, so the first-run checklist is offered.
  await expect(page.getByTestId('onboarding')).toBeVisible();
  await expect(page.getByTestId('recommendation')).toHaveAttribute('data-provider', 'none');
  await page.screenshot({ path: path.join(SHOTS, 'live-disabled-providers.png'), fullPage: true });
});
