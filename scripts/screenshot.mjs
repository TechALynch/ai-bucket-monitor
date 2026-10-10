// Dev helper: captures desktop + mobile screenshots of a running instance.
//   node scripts/screenshot.mjs <baseUrl> <name> [--login]
// --login signs in with the test-only password (for throwaway test instances only).
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const [base, name = 'shot'] = process.argv.slice(2);
const doLogin = process.argv.includes('--login');
const out = path.resolve('test-results', 'screens');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark', timezoneId: 'America/New_York' });
const page = await ctx.newPage();
await page.goto(base);
if (doLogin) {
  const pw = /TEST_ADMIN_PASSWORD = '([^']+)'/.exec(readFileSync('e2e/test-credentials.ts', 'utf8'))[1];
  await page.getByLabel('Password', { exact: true }).fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByTestId('card-claude').waitFor();
  await page.waitForTimeout(1500);
} else {
  await page.waitForTimeout(800);
}
await page.screenshot({ path: path.join(out, `${name}-desktop.png`), fullPage: true });
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(out, `${name}-mobile.png`), fullPage: true });
await browser.close();
console.log(`saved ${name}-desktop.png and ${name}-mobile.png in ${out}`);
