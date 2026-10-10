import { readFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { SHOTS, login, setupViaLink, startServer, waitForCards, type RunningServer } from './harness.ts';
import { TEST_ADMIN_PASSWORD } from './test-credentials.ts';

// Demo mode simulates Tailscale (no real Tailscale is touched).
let s: RunningServer;
test.beforeAll(async () => {
  s = await startServer('mixed');
});
test.afterAll(async () => s.stop());
test.describe.configure({ mode: 'serial' });

test('keep me signed in is offered on the sign-in screen', async ({ page }) => {
  await setupViaLink(page, s);
  await page.getByRole('button', { name: 'Sign out' }).click();
  const keep = page.getByLabel('Keep me signed in for 30 days');
  await expect(keep).toBeVisible();
  await keep.check();
  await page.getByText('Forgot your password?').click();
  await expect(page.getByText('use no password on that laptop')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'login-keep-signed-in.png') });
  await page.getByLabel('Password', { exact: true }).fill(TEST_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await waitForCards(page);
  const cookie = (await page.context().cookies()).find((c) => c.name === 'abm_session');
  expect(cookie && cookie.expires - Date.now() / 1000).toBeGreaterThan(29 * 24 * 3600);
});

test('no password on this laptop: on, opens from the launcher link without signing in, then off again', async ({ page, browser }) => {
  await login(page, s);
  await page.getByRole('button', { name: 'Settings' }).click();
  const box = page.getByTestId('passwordless');
  await box.getByRole('button', { name: "Don't ask for a password on this laptop" }).click();
  await box.getByLabel('Confirm with your password').fill(TEST_ADMIN_PASSWORD);
  await box.getByRole('button', { name: 'Turn off the password here' }).click();
  await expect(page.getByText('opening the dashboard from the icon on this laptop skips the password')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'settings-access-passwordless.png') });

  // Without the launcher's token, a fresh browser still has to sign in.
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' });
  const p2 = await fresh.newPage();
  await p2.goto(s.url);
  await expect(p2.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(p2.getByText('No password is needed on this laptop')).toBeVisible();

  // Like the launcher: trade the token from the data folder for a single-use link, and open it.
  // The dashboard opens with no Sign out button, and the link leaves the address bar.
  // (The launcher always opens a new tab, so load it fresh rather than as a same-page hash change.)
  const token = readFileSync(path.join(s.dataDir, 'runtime', 'local.token'), 'utf8').trim();
  const linkRes = await fetch(`${s.url}/api/internal/launch-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-local-token': token },
    body: '{}',
  });
  expect(linkRes.status).toBe(200);
  const { nonce } = (await linkRes.json()) as { nonce: string };
  expect(nonce).not.toBe(token);
  await p2.goto('about:blank');
  await p2.goto(`${s.url}/#local=${nonce}`);
  await waitForCards(p2);
  await expect(p2.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  expect(p2.url()).not.toContain('local=');

  // The same link doesn't work twice.
  const reuse = await browser.newContext();
  const p4 = await reuse.newPage();
  await p4.goto(`${s.url}/#local=${nonce}`);
  await expect(p4.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await reuse.close();

  // A wrong token gets the sign-in screen.
  const wrong = await browser.newContext();
  const p3 = await wrong.newPage();
  await p3.goto(`${s.url}/#local=${'x'.repeat(token.length)}`);
  await expect(p3.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await wrong.close();

  // Turning it off from the no-password browser signs that browser out.
  await p2.getByRole('button', { name: 'Settings' }).click();
  await p2.getByTestId('passwordless').getByRole('button', { name: 'Require a password again' }).click();
  await expect(p2.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await p2.reload();
  await expect(p2.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await fresh.close();

  // The password session in the first browser keeps working and shows the setting as off.
  await page.reload();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByTestId('passwordless')).toContainText('Off');
  await expect(page.getByTestId('passwordless').getByRole('button', { name: "Don't ask for a password on this laptop" })).toBeVisible();
});

test('phone access shows the address and a QR code, and blocks no-password mode', async ({ page }) => {
  await login(page, s);
  await page.getByRole('button', { name: 'Settings' }).click();
  const phone = page.getByTestId('phone-access');
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  await phone.getByLabel('Confirm with your password').fill(TEST_ADMIN_PASSWORD);
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  await expect(phone.getByText('https://demo-laptop.example.ts.net/')).toBeVisible();
  await expect(phone.getByRole('img', { name: /QR code/ })).toBeVisible();
  await expect(page.getByTestId('passwordless')).toContainText('Not available while phone or Wi-Fi access is on');
  await phone.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, 'settings-access-phone.png') });
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  await phone.getByRole('button', { name: 'Turn off phone access' }).click();
  await expect(page.getByText('Phone access is off.')).toBeVisible();
  await expect(phone.getByRole('button', { name: 'Turn on phone access' })).toBeVisible();
});

test('home Wi-Fi access shows the address, QR code and certificate check, and blocks no-password mode', async ({ page }) => {
  await login(page, s);
  await page.getByRole('button', { name: 'Settings' }).click();
  const wifi = page.getByTestId('wifi-access');
  await wifi.getByRole('button', { name: 'Turn on Wi-Fi access' }).click();
  await wifi.getByLabel('Confirm with your password').fill(TEST_ADMIN_PASSWORD);
  await wifi.getByRole('button', { name: 'Turn on Wi-Fi access' }).click();
  await expect(wifi.getByText('https://192.168.1.20:4843/')).toBeVisible();
  await expect(wifi.getByRole('img', { name: /QR code/ })).toBeVisible();
  await expect(wifi.getByText('SHA-256 fingerprint')).toBeVisible();
  await expect(page.getByTestId('passwordless')).toContainText('Not available while phone or Wi-Fi access is on');
  await wifi.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, 'settings-access-wifi.png') });
  await wifi.getByRole('button', { name: 'Turn off Wi-Fi access' }).click();
  await expect(page.getByText('Home Wi-Fi access is off.')).toBeVisible();
});

test('the dashboard can be installed as a home-screen app', async ({ page }) => {
  await page.goto(s.url);
  const manifest = await page.evaluate(async () => (await fetch(document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href)).json());
  expect(manifest).toMatchObject({ name: 'AI Bucket Monitor', display: 'standalone', start_url: '/' });
  for (const icon of manifest.icons as { src: string }[]) expect((await page.request.get(`${s.url}${icon.src}`)).status()).toBe(200);
  expect((await page.request.get(`${s.url}/apple-touch-icon.png`)).status()).toBe(200);
});
