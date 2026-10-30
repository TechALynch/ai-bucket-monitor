# Testing

What is tested automatically, how to run it, and what is not automated (with a manual checklist for those parts). For setup see [DEVELOPMENT.md](DEVELOPMENT.md).

## Layers

| Layer | Tool | Where | What it proves |
|---|---|---|---|
| Types | `tsc` | `tsconfig.app.json`, `tsconfig.server.json`, `tsconfig.e2e.json` | The dashboard, server, shared types and test code agree. |
| Server unit and integration | Vitest | `tests/server/*.test.ts` | Authentication, request rules, access modes, adapters against fake provider tools, the monitor, the database, the skill and bridge. |
| Dashboard logic | Vitest | `tests/ui/*.test.ts` | The parts of the dashboard that need no browser: reading and repairing a saved layout, card order, hiding and "show only", packing the cards into columns. |
| Claude Code plugin | `claude plugin test` | `claude-plugin/ai-bucket-monitor-usage/hooks/register.test.ts` | The plugin records exactly the documented figures in the dashboard's file format. |
| Browser | Playwright (Edge) with axe-core | `e2e/*.spec.ts` | The real server and the real dashboard together: setup, sign-in, layouts, honest labels, access panels, accessibility scans. |
| Real-account smoke | Manual script | `scripts/adapter-smoke.ts` | The real provider tools still answer in the shape the adapters expect. |
| Everything else | You | [Manual checklist](#manual-checklist) | Physical devices, tray menus, real tailnets, installer on a clean PC. |

## Running

```
npm run typecheck
npm test
npm run build          # the browser tests serve dist/
npm run test:e2e
```

Plugin tests need Claude Code's early-access hook modules turned on:

```
set CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1
claude plugin test claude-plugin/ai-bucket-monitor-usage
```

(PowerShell: `$env:CLAUDE_CODE_ENABLE_FUNCTION_HOOKS = '1'`.) Without the variable, `claude plugin test` prints that hooks modules are not turned on in this build yet, and does not run the tests. The test file uses a mocked filesystem, clock and environment from `claude-code/testing`, so it never touches your real data folder.

### Running next to a real install

The automated tests use throwaway folders and ports. If you also have the real app installed, make that explicit anyway:

```
set ABM_DATA_DIR=%TEMP%\abm-test-data
set ABM_CLAUDE_CONFIG_DIR=%TEMP%\abm-test-claude
npm test
```

Never run the tests against the folder of a running real app, and never point them at your real Claude Code configuration folder.

## Server tests (Vitest)

`vitest.config.ts` runs `tests/**/*.test.ts` in forked processes with a 30 second timeout and `ABM_QUIET=1`.

**How they are built.** `tests/helpers.ts` has `startTestServer`, which creates an in-memory database and the real Hono app on an ephemeral loopback port with fixture adapters, plus helpers to send raw requests with exact `Host`, `Origin` and cookie headers. Adapter tests use temporary data folders and call the adapter's `refresh` directly.

**Fake provider tools.** `tests/fixtures/` holds small Node scripts that stand in for the real tools. A test points the app at one with an environment variable, and selects behaviour with a `FAKE_*` variable. Several write each invocation to a log file named by another variable, so a test can assert exactly what was run.

| Fake | Selected with | Modes |
|---|---|---|
| `fake-claude.mjs` (`ABM_CLAUDE_PATH`) | `FAKE_CLAUDE_MODE`, `FAKE_CLAUDE_USAGE`, `FAKE_CLAUDE_PLAN`, `FAKE_CLAUDE_LOG` | Sign-in: `ok`, `signed_out`, `api_key`. Live check: `none`, `ok`, `saved`, `unavailable`, `spent`, `assistant`, `late-result` |
| `fake-codex.mjs` (`ABM_CODEX_PATH`) | `FAKE_CODEX_MODE` | `ok`, `signed_out`, `api_key`, `limits_error`, `hang`, `crash` |
| `fake-agy.mjs` (`ABM_AGY_PATH`) | `FAKE_AGY_MODE`, `FAKE_AGY_LOG` | `ok`, `turn`, `fail`, `silent`, `json-error`, `credits-turn` |
| `fake-grok.mjs` (`ABM_GROK_PATH`) | `FAKE_GROK_MODE`, `FAKE_GROK_LOG` | `ok`, `legacy`, `zero`, `missing-fields`, `no-config`, `unknown-shape`, `not-unified`, `signed-out`, `api-key`, `expired`, `rate-limited`, `network`, `old-version`, `plain-only`, `bad-reply`, `hang`, `crash` |
| `fake-tailscale.mjs` (`ABM_TAILSCALE_PATH`) | `FAKE_TS_MODE`, `FAKE_TS_LOG`, `FAKE_TS_PORT` | `ok`, `serve-disabled`, `no-https`, `stopped`, `funnel` |

**What each file covers.**

| File | Covers |
|---|---|
| `access.test.ts` | Keep-me-signed-in cookies, no-password mode, sign-in throttling and parallel guesses, phone access through the fake Tailscale (host allow-list, relayed requests, off-switch, cleanup pending), home Wi-Fi (demo listener), launcher links and health proof, configuration guards |
| `app.test.ts` | First-time setup, sessions, lockouts, CSRF, Host and Origin rules, security headers, static path traversal, settings, manual entries |
| `claude.test.ts` | Status-line bridge install and removal, chained status lines, the bridge script, plugin detection, the live `get_usage` check and its pauses, adapter states |
| `providers.test.ts` | Codex mapping and adapter, Antigravity parsing and adapter, safety latches, time-based status, manual entries, a partly failed check |
| `monitor-auth.test.ts` | Argon2id, session lifetimes, lockout escalation, one in-flight refresh, stale-not-zero on failure, history recording |
| `db.test.ts` | Journal checks on copies, setting a damaged journal aside, refusing a damaged database, refusing a mixed view before touching a file, checkpoint, daily backups |
| `packageContainer.test.ts` | Telling that `%LOCALAPPDATA%` is redirected into a packaged app (with stand-ins, and for real on this PC), private copies of the data folder, refusing a database seen half from a private copy, command-line quoting for starts handed to the desktop (including the launcher's PowerShell version), the `/aiusage` hand-over plan and note, the server's start-up warnings |
| `skill.test.ts` | The `/aiusage` skill file, never overwriting someone else's skill, following a moved app folder, the local summary and its honest text |
| `monitor-scrub.test.ts` | Provider error text (bearer tokens, API keys, e-mail addresses) is scrubbed before it is logged, stored or shown |
| `insights.test.ts` | Local days, daily history and backfill, pace, alerts, recommendation, weekly summary, CSV export |
| `remote-policy.test.ts` | View-only remote devices and the opt-in, what they see of accounts and paths, their refresh limit, device list and revoke, Funnel detection, tray endpoints, export and alert endpoints, the update check |
| `../ui/layout.test.ts` | The saved Overview layout: damaged, old and newer versions, capped lists, ids from provider tools, order with new and missing providers, hidden providers and limits, a limit seen for the first time, "show only" and undoing it, everything hidden |
| `../ui/pack.test.ts` | Packing the cards: equal heights on a line, no hole beside a collapsed card, a lone last card widening, no overlaps for random heights |

### Fixture (demo) scenarios

`server/providers/fixtures.ts` produces deterministic data in five scenarios, used by development, the browser tests and screenshots. Every value is marked `fixture`.

| Scenario | What it shows |
|---|---|
| `mixed` | Normal use: Claude 34% and 81%, OpenAI 96% and 58% with credits and banked resets, Gemini 22% and 61% with AI credits, Grok 47% weekly with $12.50 credits |
| `states` | Claude readings that are stale or past their reset, OpenAI refresh failing, Gemini manual-only, Grok signed out |
| `empty` | Nothing connected: Claude needs setup, OpenAI signed out, Gemini manual-only, Grok not installed |
| `exhausted` | Every limit at 100% |
| `flaky` | Claude, OpenAI and Grok answer the first refresh, then fail on every later one |

Grok is off by default in every scenario, as in a real installation: turn it on from its card to see it (`e2e/grok.spec.ts` does).

## Browser tests (Playwright)

- `playwright.config.ts` uses the Microsoft Edge that ships with Windows 11 (`PW_CHANNEL=chromium` for Playwright's Chromium, after `npx playwright install chromium`), one worker, 1440 by 1000 viewport, dark colour scheme, time zone `America/New_York`, and keeps a trace on failure.
- `e2e/harness.ts` starts the real server (`node server/index.ts`) on a free port, with a throwaway data folder under the OS temp folder and `ABM_QUIET=1`, and stops it afterwards. It serves `dist/`, so build first.
- Tests sign in with the test-only passwords in `e2e/test-credentials.ts`. They exist only for these throwaway instances.
- `axe-core` scans check the WCAG 2.0 A and AA rules and the WCAG 2.1 AA rules (tags `wcag2a`, `wcag2aa`, `wcag21aa`) on key screens; add `wcag21a` to the tag lists to cover the WCAG 2.1 A rules too. Screenshots go to `test-results/screens/` (ignored by git).
- Specs: `auth.spec.ts` (setup with the setup code, sign-out, wrong password, password change, the reset command), `access.spec.ts` (keep-me-signed-in, no-password mode from the launcher link, phone and Wi-Fi panels, home-screen manifest), `dashboard.spec.ts` (desktop, phone and light layouts, honest labels, settings, manual values, history, stale and failed states, onboarding, limits reached), `customize.spec.ts` (Customize: reordering by keyboard, buttons and a pointer drag, Escape during a drag, a held drag that doesn't flip back and forth, auto-scroll that stops at the end of the page, collapsed summaries including stale and expired readings and 320 px phones, hiding providers and limits with focus kept in place, everything hidden, "show only" for a provider and a limit and for a limit that is no longer reported, restoring the default layout with Undo while settings and connections stay unchanged, damaged, unknown and newer-version saved layouts, a new limit, a view-only phone, with axe scans and screenshots), `live-mode.spec.ts` (real mode shows no demo banner and no invented numbers), `activity.spec.ts` (activity calendar, day table, export, with axe scans), `credits.spec.ts` (credits view, with axe scans), `settings.spec.ts` (the settings sheet: alerts, signed-in devices, changes from other devices, Funnel warning, update check, export and history deletion, with axe scans) and `shell.spec.ts` (navigation, recommendation and pace, alerts, view-only devices, first-run checklist, time zones, layout, with axe scans).

## Plugin tests

`register.test.ts` is run by `claude plugin test`. It checks that 5-hour and weekly figures are written in the dashboard's file format with the source marked as the plugin, that a window missing from the latest reading keeps its previous value, that `ABM_DATA_DIR` is honoured, and that nothing is written when no data folder can be found.

## What is not automated

| Not automated | Why | What the automated tests do instead |
|---|---|---|
| Physical phones (iPhone Safari, Android Chrome): certificate warning flow, Add to Home Screen, QR scanning | Needs real devices | The access panels and manifest are checked in a desktop browser. |
| Tailscale on a real tailnet: Serve not enabled, HTTPS certificates off, first-time approval, phone reaching the PC, forward removal | Needs a real account and devices | A fake `tailscale` reproduces its outputs and the app's handling. |
| Home Wi-Fi: real certificate creation with `New-SelfSignedCertificate`, Windows Firewall prompt, router isolation | Needs Windows policy and a real network | Demo mode simulates the listener. |
| Real provider tools and accounts | Needs your accounts and could change as providers update | Fakes replay shapes captured from real tools. `scripts/adapter-smoke.ts` is the manual check. |
| Folder permissions against another Windows account | Needs a second account | The server's behaviour when the folder cannot be made private is tested with a flag. |
| Tray icon and menus | Native Windows UI | The server endpoints the tray uses are tested. |
| The installer on a clean machine | Needs a clean machine | Nothing. |
| Desktop notifications appearing on screen | Windows decides (Focus assist and per-app settings) | The server's queue and fallback are tested; display is not. |
| Visual design and screen readers | Human judgement | axe scans catch rule violations only. |

## Manual checklist

Run this before publishing a build, on a Windows 11 PC. Use a throwaway data folder (`ABM_DATA_DIR`) unless a step says otherwise. Tick what you did and write down what you saw.

### Clean start

- [ ] On a PC or account with no previous data folder, start the app. The first-time setup screen asks for the setup code, and the code is also in `setup-code.txt`.
- [ ] Create a password. `setup-code.txt` is removed. Sign out and in again. Five wrong passwords lock sign-in for a minute.
- [ ] `Reset Admin Password.cmd` sets a new password and signs out the open browser.
- [ ] `Stop AI Bucket Monitor.cmd` stops the server and the `runtime` files disappear. Start again; the dashboard returns with its data.
- [ ] Kill the server abruptly (Task Manager, End task), then start it. It opens, and `logs\server.log` explains anything it set aside.

### Providers (real accounts)

- [ ] Claude: press Connect. After a reply in a new Claude Code session (desktop app and terminal) numbers appear. Sign in to Claude Code from the card; per-model rows and extra usage appear within about 5 minutes. Disconnect restores your previous status line and removes the plugin.
- [ ] Claude: sign the `claude` command out. The card falls back to plugin readings and says so; nothing turns into 0%.
- [ ] OpenAI: signed in with ChatGPT shows windows, credits and banked resets. Signed out and API-key sign-in show the right message.
- [ ] Gemini: without `agy`, the card is manual-only with the setup button. After setup, quotas and credits appear. The numbers match `/usage` in `agy`.
- [ ] Grok: off by default. Turn it on: without `grok`, the card says Not installed with **Set up the Grok CLI**. After `grok login` with a Grok account, the weekly pool, its reset, the plan and any credits appear, and match grok.com Settings → Usage and `/usage` in `grok`. Signed in with an xAI API key, the card explains that subscription usage needs `grok login` and shows no numbers.
- [ ] Manual value: add, edit, delete. It is striped and labeled, and never mixed with verified values.
- [ ] Unplug the network, press Refresh on each card. Last readings stay, labeled stale, with the reason.
- [ ] Run `node --disable-warning=ExperimentalWarning scripts/adapter-smoke.ts` and compare with each provider's own page.

### Phone through Tailscale (real tailnet)

- [ ] Tailscale on the PC and the phone. Turn on phone access with the password. Open the address on the phone and sign in.
- [ ] With Serve disabled for the tailnet, the dashboard shows Tailscale's own link. After approving, the next try works.
- [ ] With HTTPS certificates off for the tailnet, the `http://...:4829` fallback works.
- [ ] The phone is view-only: it cannot change settings or manual values, and cannot connect providers or turn access on or off. Allowing changes on the PC makes settings and manual values editable, and only those.
- [ ] Turn phone access off. The phone is signed out at once, `tailscale serve status` shows no forward for the dashboard, and the address no longer loads.
- [ ] Sleep the PC. The phone cannot reach it. Wake it. The address works again.
- [ ] `tailscale serve status` and the dashboard Access panel show no Funnel. Turn Funnel on yourself for the dashboard's port and confirm the panel warns; turn it off again.
- [ ] Stop the app with phone access on, start it, and confirm the phone works again without turning it on again.

### Home Wi-Fi

- [ ] Turn on Wi-Fi access with the password. Accept the Windows Firewall prompt for Private networks.
- [ ] On an iPhone and an Android phone, open the address, compare the fingerprint, continue, sign in.
- [ ] Add to Home Screen on both. It opens full screen and signs in.
- [ ] Reconnect the PC to a different network (or change its address). The address and fingerprint change, and the page says so.
- [ ] Turn it off. Phones are signed out, and the port stops answering.
- [ ] A guest network with client isolation: confirm the failure is understandable.

### Installer and tray

- [ ] On a clean Windows 11 install or account, run the installer. The app starts without Node.js installed separately (the tray host prefers a bundled `node\node.exe` next to it).
- [ ] Every tray menu entry does what it says: Open dashboard, Pause monitoring, Start with Windows, Open data folder, About, Exit.
- [ ] Start with Windows: restart and confirm the app starts quietly; turn it off and confirm it does not.
- [ ] Exit stops the server. Running the tray program again starts it.
- [ ] From a terminal in the Claude desktop app's Code tab, with a throwaway `ABM_DATA_DIR` under `%TEMP%` and a spare port, start the app three ways: `/aiusage start` (it reports the server running), the launcher (it prints "Handing the start to the Windows desktop"), and the tray program with `--port` and `--data-dir` while no other copy of that program file runs (it exits at once with code 0, and a new `AIBucketMonitor.exe` appears whose parent is `explorer.exe`; with a copy already running on other settings, that new copy shows the "already running … with a different port or data folder" message instead). `AIBucketMonitor.exe` is a windowed program, so PowerShell does not wait for it: read its exit codes with `& <program folder>\AIBucketMonitor.exe <switches> | Out-Null; $LASTEXITCODE`. Each time, the server's process tree starts under `explorer.exe` and its `logs\server.err.log` has no "started from inside" warning. `AIBucketMonitor.exe --exit` with another `--port`, from that terminal, exits with code 4 and leaves it running; with the same `--port` and `--data-dir` it stops it with exit code 10. With the tray running, `/aiusage stop` then `/aiusage start` from the Code tab starts the server again. With `ABM_NO_PROVIDER_PROCESSES=1` set in that terminal, each of the three refuses to hand over and names the setting.
- [ ] A copy that changed only the port leaves the default server alone. Outside the Claude desktop app, with no tray running (run `AIBucketMonitor.exe --exit` first), open PowerShell in the program folder. Start `.\AIBucketMonitor.exe --port 4990` (default data folder), then the default server with the bundled Node.js: `$env:PATH = "$PWD\node;$env:PATH"; powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Start-AIBucketMonitor.ps1 -NoBrowser`. Exit the 4990 tray: port 4829 still answers, and `logs\tray.log` says the server on 4990 was left running. `.\AIBucketMonitor.exe --exit --port 4990 | Out-Null; $LASTEXITCODE` gives 2 for that server. A plain `--exit` then ends both servers.
- [ ] From a terminal in the Claude desktop app's Code tab, run the installer and `unins000.exe`. Both refuse and change nothing.
- [ ] Install over an existing install. Data and settings are kept.
- [ ] With the app running, uninstall from Settings → Apps and answer **No** at "Are you sure". The app keeps running. Uninstall again and answer **Yes**: no entry in Settings → Apps, no program folder, no `AIBucketMonitor.exe`, `node.exe` or launcher left running.
- [ ] Disconnect Claude, then look in `~/.claude/settings.json` and `~/.claude/plugins/known_marketplaces.json`: nothing of `ai-bucket-monitor` is left, and neither are empty keys it added.
- [ ] Uninstall. Confirm the data folder is kept unless you choose to delete it (as `installer/what-this-app-does.txt` says), that what is removed matches what the uninstaller says, and that nothing (plugin, status line, Tailscale forward) is left behind unannounced.

### Alerts and updates

- [ ] Turn on desktop notifications and press the test button. A notification appears (check Focus assist).
- [ ] Use fixture data to cross a threshold, hit 100%, and reset. Each fires once.
- [ ] Update check: offline gives a clear error; online with no published release says so; with a newer release it links to the release page. Confirm nothing is downloaded.

### Data and privacy

- [ ] Follow "How to delete it" in [PRIVACY.md](PRIVACY.md) on a test machine and confirm nothing is left in the data folder, Claude Code settings or Tailscale.
- [ ] With a network monitor, run the app for a few minutes with only a local browser: the app's own process makes no outbound connections. (Provider tools will, to their own providers.)
- [ ] CSV export opens in a spreadsheet, and a label that starts with `=` shows as text.

### Time and accessibility

- [ ] Change the Windows time zone and restart. Calendar days follow it.
- [ ] Keyboard only: every control is reachable and visible. With a screen reader, meters and statuses have text equivalents.
- [ ] 200% zoom and a 360 px wide window: no horizontal scrolling, nothing clipped.
- [ ] On a real phone (touch): in Customize, drag a card by its handle with a finger. The page scrolls near the top and bottom edges, the card lands where it was let go, and the bar with Done stays at the top. The browser tests drag with a mouse only.
- [ ] With a screen reader: Customize, then move a card with the arrow keys on its handle. Its new position is read out, and focus stays on the handle.
