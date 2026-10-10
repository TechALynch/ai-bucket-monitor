import { defineConfig } from '@playwright/test';

// Uses the Microsoft Edge that ships with Windows 11, so no browser download is needed.
// Set PW_CHANNEL=chromium to use Playwright's bundled Chromium instead.
export default defineConfig({
  testDir: 'e2e',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    channel: process.env.PW_CHANNEL ?? 'msedge',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'dark',
    timezoneId: 'America/New_York',
    trace: 'retain-on-failure',
  },
});
