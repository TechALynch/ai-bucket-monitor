import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { ROOT, SHOTS, login, setupViaLink, startServer, type RunningServer } from './harness.ts';
import { TEST_ADMIN_PASSWORD, TEST_NEW_PASSWORD } from './test-credentials.ts';

let s: RunningServer;
test.beforeAll(async () => {
  s = await startServer('mixed');
});
test.afterAll(async () => {
  await s.stop();
});

test.describe.configure({ mode: 'serial' });

test('first-time setup needs the setup code, then lands on the dashboard', async ({ page }) => {
  // Without the code from the launcher link, the form asks for it and rejects a wrong one.
  await page.goto(s.url);
  await expect(page.getByRole('heading', { name: 'Create your admin password' })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'setup.png') });
  await page.getByLabel('Setup code').fill('not-the-code-1234');
  await page.getByLabel('Password', { exact: true }).fill(TEST_ADMIN_PASSWORD);
  await page.getByLabel('Confirm password').fill(TEST_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Create password and continue' }).click();
  await expect(page.getByRole('alert')).toContainText('setup code is not correct');

  // The launcher opens the page with the code in the URL fragment; it is removed immediately.
  await setupViaLink(page, s);
  expect(new URL(page.url()).hash).toBe('');
  await expect(page.getByTestId('headline')).toBeVisible();
});

test('sign out, wrong password, sign in', async ({ page }) => {
  await login(page, s);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill('definitely wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('Incorrect username or password');
  await page.screenshot({ path: path.join(SHOTS, 'login-error.png') });
  await page.getByLabel('Password', { exact: true }).fill(TEST_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('card-claude')).toBeVisible();
});

test('signs in with a password filled the way autofill or an assistive tool does, without typing events', async ({ page }) => {
  await login(page, s);
  await page.getByRole('button', { name: 'Sign out' }).click();
  const field = page.getByLabel('Password', { exact: true });
  await expect(field).toBeVisible();
  // Set the value the way a password manager or a test tool can: no input or change event.
  await field.evaluate((el, pw) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, pw);
  }, TEST_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('card-claude')).toBeVisible();
});

test('change password in settings', async ({ page }) => {
  await login(page, s);
  await page.getByRole('button', { name: 'Settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await sheet.getByLabel('Current password').fill(TEST_ADMIN_PASSWORD);
  await sheet.getByLabel('New password', { exact: true }).fill(TEST_NEW_PASSWORD);
  await sheet.getByLabel('Confirm new password').fill(TEST_NEW_PASSWORD);
  await sheet.getByRole('button', { name: 'Change password' }).click();
  await expect(sheet.getByText('Password changed.')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByLabel('Password', { exact: true }).fill(TEST_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(TEST_NEW_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('card-claude')).toBeVisible();
});

test('local reset command sets a new password and signs out every browser', async ({ page }) => {
  await login(page, s, TEST_NEW_PASSWORD);
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/cli/reset-password.ts'], {
    cwd: ROOT,
    env: { ...process.env, ABM_DATA_DIR: s.dataDir },
    input: `${TEST_ADMIN_PASSWORD}\n${TEST_ADMIN_PASSWORD}\n`,
    encoding: 'utf8',
  });
  expect(r.status, r.stdout + r.stderr).toBe(0);
  expect(r.stdout).toContain('Password updated');
  // The open dashboard notices its session is gone on the next request.
  await page.getByRole('button', { name: 'Refresh all' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('Your session ended')).toBeVisible();
  await login(page, s, TEST_ADMIN_PASSWORD);
});
