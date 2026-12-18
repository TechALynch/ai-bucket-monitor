import { readFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { PhoneConnection } from '../shared/types.ts';
import { SHOTS, dropRoutes, login, setupViaLink, startServer, waitForCards, type RunningServer } from './harness.ts';
import { TEST_ADMIN_PASSWORD } from './test-credentials.ts';

// Demo mode simulates Tailscale (no real Tailscale is touched).
let s: RunningServer;
test.beforeAll(async () => {
  s = await startServer('mixed');
});
test.afterAll(async () => s.stop());
test.describe.configure({ mode: 'serial' });
// A request still inside a route handler when a test ends must not fail it (see dropRoutes).
test.afterEach(dropRoutes);

/** Holds a request until the test lets it go: the phone answering a ping takes a moment. */
function gate() {
  let open: (() => void) | null = null;
  return {
    wait: () => new Promise<void>((resolve) => (open = resolve)),
    release: async () => {
      await expect.poll(() => open !== null).toBe(true);
      const go = open;
      open = null;
      go?.();
    },
  };
}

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
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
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
  await p2.getByRole('button', { name: 'Settings', exact: true }).click();
  await p2.getByTestId('passwordless').getByRole('button', { name: 'Require a password again' }).click();
  await expect(p2.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await p2.reload();
  await expect(p2.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await fresh.close();

  // The password session in the first browser keeps working and shows the setting as off.
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByTestId('passwordless')).toContainText('Off');
  await expect(page.getByTestId('passwordless').getByRole('button', { name: "Don't ask for a password on this laptop" })).toBeVisible();
});

test('phone access shows the address and a QR code, and blocks no-password mode', async ({ page }) => {
  await login(page, s);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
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

test('phone access says when the phone has Tailscale switched off, and how to keep it on', async ({ page }) => {
  await login(page, s);
  // The phone joined the tailnet, but its Tailscale app is off until the owner switches it on.
  let phoneConnected = false;
  const freshChecks: string[] = [];
  // A check waits for the phone to answer a ping, which takes a moment; until then nothing is claimed.
  const answer = gate();
  await page.route(
    (url) => url.pathname === '/api/access',
    async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const fresh = new URL(route.request().url()).searchParams.get('fresh') === '1';
      if (fresh) {
        freshChecks.push(route.request().url());
        await answer.wait();
      }
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, tailscale: { ...body.tailscale, phonesOnline: phoneConnected ? 1 : 0, phonesVerified: fresh || undefined } } });
    },
  );
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const phone = page.getByTestId('phone-access');
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  await phone.getByLabel('Confirm with your password').fill(TEST_ADMIN_PASSWORD);
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  // Phone access on: the Access screen asks the phone at once, with a waiting bar and no result yet.
  const checking = phone.getByTestId('phone-checking');
  await expect(checking).toContainText("Checking your phone's connection");
  await expect(checking.getByRole('progressbar')).toBeVisible();
  await expect(phone.getByTestId('phone-offline')).toHaveCount(0);
  await expect(phone.getByTestId('phone-online')).toHaveCount(0);
  await checking.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, 'settings-access-phone-checking.png') });
  await answer.release();
  const offline = phone.getByTestId('phone-offline');
  await expect(offline).toContainText("Your phone isn't connected to Tailscale");
  await expect(offline).toContainText('No phone is connected to Tailscale right now');
  await expect(phone.getByText(/Switch Tailscale on in that app/)).toBeVisible();
  await expect(phone.getByTestId('phone-keep-connected')).toContainText('VPN On Demand');
  await expect(phone.getByTestId('phone-keep-connected')).toContainText('Unrestricted');
  await offline.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, 'settings-access-phone-offline.png') });

  // "Check again" asks the phone again; the old "not connected" goes away while it waits.
  phoneConnected = true;
  await offline.getByRole('button', { name: 'Check again' }).click();
  await expect(checking).toBeVisible();
  await expect(offline).toHaveCount(0);
  await expect(phone.getByTestId('phone-online')).toHaveCount(0);
  await answer.release();
  await expect(phone.getByTestId('phone-online')).toContainText('A phone is connected to Tailscale right now.');
  await expect(phone.getByTestId('phone-check')).toContainText('Checked at');
  await expect(offline).toHaveCount(0);
  expect(freshChecks.length).toBe(2);

  await phone.getByRole('button', { name: 'Turn off phone access' }).click();
  await expect(page.getByText('Phone access is off.')).toBeVisible();
});

test('the dashboard flags a phone that is off Tailscale, and Check again re-checks it', async ({ page }) => {
  await login(page, s);
  // What the server's last check found while phone access is on.
  let phone: PhoneConnection = { checkedAt: new Date().toISOString(), tailscaleRunning: true, phoneJoined: true, phonesOnline: 0, verified: false, offlineSince: new Date(Date.now() - 12 * 60_000).toISOString() };
  let freshChecks = 0;
  const answer = gate();
  await page.route(
    (url) => url.pathname === '/api/dashboard' || url.pathname === '/api/refresh',
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, phone } });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/access',
    async (route) => {
      if (new URL(route.request().url()).searchParams.get('fresh') === '1') {
        freshChecks += 1;
        await answer.wait();
      }
      await route.continue();
    },
  );
  await page.reload();
  await waitForCards(page);
  const flag = page.getByTestId('phone-flag');
  await expect(flag).toContainText("Your phone isn't connected to Tailscale");
  await expect(flag).toContainText('switch Tailscale on in its app');
  await expect(flag).toContainText('Since');
  await page.screenshot({ path: path.join(SHOTS, 'dashboard-phone-flag.png') });
  const results = await new AxeBuilder({ page }).include('[data-testid="phone-flag"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);

  // The owner switches Tailscale on on the phone and presses Check again: the flag goes away.
  phone = { ...phone, phonesOnline: 1, verified: true, offlineSince: null, checkedAt: new Date().toISOString() };
  await flag.getByRole('button', { name: 'Check again' }).click();
  // While the phone is asked to answer, the flag shows a waiting bar instead of the old result.
  await expect(flag.getByTestId('phone-flag-checking').getByRole('progressbar')).toBeVisible();
  await expect(flag).not.toContainText('switch Tailscale on in its app');
  await page.screenshot({ path: path.join(SHOTS, 'dashboard-phone-flag-checking.png') });
  await answer.release();
  await expect(flag).toHaveCount(0);
  expect(freshChecks).toBe(1);

  // Tailscale stops on this PC: the flag says so, and Access settings opens the Access section.
  phone = { ...phone, tailscaleRunning: false, phonesOnline: 0, offlineSince: new Date().toISOString() };
  await page.getByRole('button', { name: 'Refresh all' }).click();
  await expect(flag).toContainText("Tailscale isn't running on this PC");
  await flag.getByRole('button', { name: 'Access settings' }).click();
  await expect(page.getByTestId('phone-access')).toBeVisible();
});

test("Check again says when Tailscale gave no answer, and keeps the last result instead of calling Tailscale stopped", async ({ page }) => {
  await login(page, s);
  const phone: PhoneConnection = { checkedAt: new Date(Date.now() - 3 * 60_000).toISOString(), tailscaleRunning: true, phoneJoined: true, phonesOnline: 0, verified: true, offlineSince: new Date(Date.now() - 9 * 60_000).toISOString() };
  const detail = "Tailscale didn't answer within 15 seconds. This PC may be very busy: check again in a minute.";
  await page.route(
    (url) => url.pathname === '/api/dashboard' || url.pathname === '/api/refresh',
    async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), phone } });
    },
  );
  // The PC is so busy that `tailscale status` runs out of time.
  await page.route(
    (url) => url.pathname === '/api/access' && url.searchParams.get('fresh') === '1',
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, tailscale: { ...body.tailscale, running: false, unknown: true, phonesOnline: 0, detail } } });
    },
  );
  await page.reload();
  await waitForCards(page);
  const flag = page.getByTestId('phone-flag');
  await expect(flag).toContainText("Your phone isn't connected to Tailscale");
  await flag.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText(detail)).toBeVisible();
  await expect(flag).toContainText("Your phone isn't connected to Tailscale");
  await expect(flag).not.toContainText("isn't running");
  await page.screenshot({ path: path.join(SHOTS, 'dashboard-phone-flag-no-answer.png') });
});

test("the dashboard flags a phone link that another program took over, and not one the app put back", async ({ page }) => {
  await login(page, s);
  const checkedAt = new Date().toISOString();
  // The phone is connected, but Tailscale sends the phone link to another program on this PC.
  let phone: PhoneConnection = {
    checkedAt,
    tailscaleRunning: true,
    phoneJoined: true,
    phonesOnline: 1,
    verified: true,
    offlineSince: null,
    forward: { state: 'other', checkedAt, target: 'http://127.0.0.1:3000' },
  };
  await page.route(
    (url) => url.pathname === '/api/dashboard' || url.pathname === '/api/refresh',
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, phone } });
    },
  );
  await page.reload();
  await waitForCards(page);
  const flag = page.getByTestId('phone-flag');
  await expect(flag).toContainText('Your phone link opens another program');
  await expect(flag).toContainText('http://127.0.0.1:3000');
  await expect(flag).toContainText('turn phone access off and on in Settings → Access');
  await page.screenshot({ path: path.join(SHOTS, 'dashboard-phone-flag-forward.png') });
  const results = await new AxeBuilder({ page }).include('[data-testid="phone-flag"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);

  // This PC's name in Tailscale changed: the phone link itself is new.
  phone = { ...phone, forward: { state: 'renamed', checkedAt, target: 'newname.tail1234.ts.net' } };
  await page.getByRole('button', { name: 'Refresh all' }).click();
  await expect(flag).toContainText("This PC's name in Tailscale changed");
  await expect(flag).toContainText('newname.tail1234.ts.net');

  // The forward pointed at a program that had stopped, and the app put it back: nothing to do.
  phone = { ...phone, forward: { state: 'repaired', checkedAt, target: 'http://127.0.0.1:56886' } };
  await page.getByRole('button', { name: 'Refresh all' }).click();
  await expect(flag).toHaveCount(0);
});

test('phone access waits for Tailscale\'s one-time approval and carries on by itself, once', async ({ page }) => {
  await login(page, s);
  const phone = page.getByTestId('phone-access');
  const link = 'https://login.tailscale.com/f/serve?node=TESTNODE';
  let approved = false;
  let attempts = 0;
  // Tailscale is asking for the approval until the owner gives it; then its status says HTTPS is on.
  await page.route('**/api/access', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, tailscale: { ...body.tailscale, httpsEnabled: approved } } });
  });
  await page.route('**/api/access/phone', async (route) => {
    if (route.request().postDataJSON()?.enabled !== true) return route.continue();
    attempts += 1;
    if (!approved) {
      return route.fulfill({
        status: 400,
        json: { error: 'Tailscale Serve is turned off for your tailnet. Turn it on once with the link below (signed in to Tailscale), then try again.', enableUrl: link },
      });
    }
    return route.continue();
  });

  // Settings is opened only now, so its first look at Tailscale is the not-ready one.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  await phone.getByLabel('Confirm with your password').fill(TEST_ADMIN_PASSWORD);
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  await expect(phone.getByRole('link', { name: /Turn on Tailscale Serve for your tailnet/ })).toHaveAttribute('href', link);
  await expect(phone.getByRole('link', { name: /your Tailscale DNS settings/ })).toHaveAttribute('href', 'https://login.tailscale.com/admin/dns');
  await expect(phone.getByTestId('tailscale-waiting')).toContainText('turns on phone access by itself');
  // It says which Tailscale account to approve with, so a browser signed in to another one is noticed.
  await expect(phone.getByTestId('tailscale-approval')).toContainText('This PC uses the Tailscale account demo@example.com');
  await expect(phone.getByTestId('tailscale-account')).toContainText('demo@example.com');
  await page.screenshot({ path: path.join(SHOTS, 'settings-access-tailscale-waiting.png') });
  expect(attempts).toBe(1);

  // The owner approves it in Tailscale. Nobody presses anything here.
  approved = true;
  await expect(phone.getByText('https://demo-laptop.example.ts.net/')).toBeVisible({ timeout: 20000 });
  await expect(phone.getByRole('img', { name: /QR code/ })).toBeVisible();
  expect(attempts).toBe(2); // the first press, and one automatic try
  await expect(phone.getByTestId('tailscale-waiting')).toHaveCount(0);

  await phone.getByRole('button', { name: 'Turn off phone access' }).click();
  await expect(page.getByText('Phone access is off.')).toBeVisible();
});

test('a Tailscale that is still not ready is asked once per approval, not over and over', async ({ page }) => {
  await login(page, s);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const phone = page.getByTestId('phone-access');
  let attempts = 0;
  // HTTPS looks on, but Serve still wants its approval: the answer stays the same.
  await page.route('**/api/access', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, tailscale: { ...body.tailscale, httpsEnabled: true } } });
  });
  await page.route('**/api/access/phone', async (route) => {
    if (route.request().postDataJSON()?.enabled !== true) return route.continue();
    attempts += 1;
    return route.fulfill({ status: 400, json: { error: 'Tailscale Serve is turned off for your tailnet.', enableUrl: 'https://login.tailscale.com/f/serve?node=TESTNODE' } });
  });
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  await phone.getByLabel('Confirm with your password').fill(TEST_ADMIN_PASSWORD);
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  await expect(phone.getByTestId('tailscale-approval')).toBeVisible();
  await page.waitForTimeout(10000); // more than two checking intervals
  expect(attempts).toBe(1);
});

test('home Wi-Fi access shows the address, QR code and certificate check, and blocks no-password mode', async ({ page }) => {
  await login(page, s);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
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

test('phone-width layout: the access cards open from a disclosure and their addresses fit the screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await login(page, s);
  await waitForCards(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  const access = sheet.locator('h3 > button', { hasText: /^Access$/ });
  await expect(access).toHaveAttribute('aria-expanded', 'false');
  await access.click();
  await expect(access).toHaveAttribute('aria-expanded', 'true');

  const phone = sheet.getByTestId('phone-access');
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  await phone.getByLabel('Confirm with your password').fill(TEST_ADMIN_PASSWORD);
  await phone.getByRole('button', { name: 'Turn on phone access' }).click();
  await expect(phone.getByText('https://demo-laptop.example.ts.net/')).toBeVisible();
  const wifi = sheet.getByTestId('wifi-access');
  await wifi.getByRole('button', { name: 'Turn on Wi-Fi access' }).click();
  await wifi.getByLabel('Confirm with your password').fill(TEST_ADMIN_PASSWORD);
  await wifi.getByRole('button', { name: 'Turn on Wi-Fi access' }).click();
  await expect(wifi.getByText('https://192.168.1.20:4843/')).toBeVisible();

  const overflowing = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="settings-scroll"]')!;
    return { page: document.documentElement.scrollWidth > window.innerWidth + 1, sheet: el.scrollWidth > el.clientWidth + 1 };
  });
  expect(overflowing).toEqual({ page: false, sheet: false });
  await wifi.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, 'settings-access-360.png') });

  // Leave things as the other tests expect them.
  await phone.getByRole('button', { name: 'Turn off phone access' }).click();
  await expect(sheet.getByText('Phone access is off.')).toBeVisible();
  await wifi.getByRole('button', { name: 'Turn off Wi-Fi access' }).click();
  await expect(sheet.getByText('Home Wi-Fi access is off.')).toBeVisible();
});

test('the dashboard can be installed as a home-screen app', async ({ page }) => {
  await page.goto(s.url);
  const manifest = await page.evaluate(async () => (await fetch(document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href)).json());
  expect(manifest).toMatchObject({ name: 'AI Bucket Monitor', display: 'standalone', start_url: '/' });
  for (const icon of manifest.icons as { src: string }[]) expect((await page.request.get(`${s.url}${icon.src}`)).status()).toBe(200);
  expect((await page.request.get(`${s.url}/apple-touch-icon.png`)).status()).toBe(200);
});
