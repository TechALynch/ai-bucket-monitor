import path from 'node:path';
import { expect, test } from '@playwright/test';
import { SHOTS, noHorizontalOverflow, setupViaLink, startServer, waitForCards, type RunningServer } from './harness.ts';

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

  // Gemini stays off on a new install, with the note about Google's terms next to each way to turn it on.
  const gemini = page.getByTestId('card-gemini');
  await expect(gemini).toHaveAttribute('data-connection', 'disabled');
  await expect(gemini.getByTestId('gemini-terms-note')).toContainText('may conflict with Google’s terms');
  await expect(gemini).toContainText('Gemini monitoring is off.');
  await expect(gemini.getByTestId('gemini-terms-note').getByRole('link', { name: 'Provider terms' })).toBeVisible();
  await expect(gemini.getByRole('button', { name: 'Turn on monitoring' })).toBeVisible();
  await expect(gemini.getByRole('button', { name: 'Add a manual value' })).toBeVisible();
  await expect(gemini).not.toContainText(/suspen|terminat|\bban/i);
  await gemini.screenshot({ path: path.join(SHOTS, 'live-gemini-off-desktop.png') });
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await noHorizontalOverflow(page)).toBe(true);
  await gemini.scrollIntoViewIfNeeded();
  await gemini.screenshot({ path: path.join(SHOTS, 'live-gemini-off-narrow.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByTestId('onboarding-toggle-gemini')).toHaveAttribute('data-state', 'unchecked');
  await expect(page.getByTestId('onboarding').getByTestId('gemini-terms-note')).toBeVisible();
  await page.getByRole('button', { name: 'Settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await sheet.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Providers' }).click();
  await expect(sheet.locator('#settings-provider-gemini').getByTestId('gemini-terms-note')).toBeVisible();
  await expect(sheet.locator('#settings-provider-openai').getByTestId('gemini-terms-note')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Values typed in by hand need no Google tool, so they work while Gemini stays off.
  await gemini.getByRole('button', { name: 'Add a manual value' }).click();
  const dlg = page.getByRole('dialog', { name: /Add a manual value for Gemini/ });
  await dlg.getByRole('button', { name: 'Gemini app: weekly limit' }).click();
  await dlg.getByLabel('Used (%)').fill('44');
  await dlg.getByRole('button', { name: 'Add value' }).click();
  await expect(gemini.getByText('Manual', { exact: true })).toBeVisible();
  await expect(gemini).toHaveAttribute('data-connection', 'disabled');
  await gemini.screenshot({ path: path.join(SHOTS, 'live-gemini-off-manual.png') });
});
