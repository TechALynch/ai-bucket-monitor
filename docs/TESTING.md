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
| Installer on a clean machine | GitHub Actions workflow | `.github/workflows/clean-install-test.yml`, `tests/installer/` | The installer on Windows Server 2022 and 2025 machines that never had the app: install, first run, update, repair and uninstall, and what each step leaves behind. See [Clean-machine install test](#clean-machine-install-test). |
| Real-account smoke | Manual script | `scripts/adapter-smoke.ts` | The real provider tools still answer in the shape the adapters expect. |
| Everything else | You | [Manual checklist](#manual-checklist) | Physical devices, tray menus, real tailnets, real accounts, the installer on Windows 11 itself with its SmartScreen and Smart App Control prompts. |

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

`vitest.config.ts` runs `tests/**/*.test.ts` in forked processes with a 30 second timeout, `ABM_QUIET=1` and `ABM_NO_REAL_TAILSCALE=1`. The last one means the tests never run this PC's own Tailscale: only the fake named in `ABM_TAILSCALE_PATH` runs, and without one, Tailscale counts as not installed. A test that times out keeps running after its cleanup, and before this setting such leftovers could change the real Serve settings on a busy PC (the browser tests set it too, in `e2e/harness.ts`).

**How they are built.** `tests/helpers.ts` has `startTestServer`, which creates an in-memory database and the real Hono app on an ephemeral loopback port with fixture adapters, plus helpers to send raw requests with exact `Host`, `Origin` and cookie headers. Adapter tests use temporary data folders and call the adapter's `refresh` directly.

**Fake provider tools.** `tests/fixtures/` holds small Node scripts that stand in for the real tools. A test points the app at one with an environment variable, and selects behaviour with a `FAKE_*` variable. Several write each invocation to a log file named by another variable, so a test can assert exactly what was run.

| Fake | Selected with | Modes |
|---|---|---|
| `fake-claude.mjs` (`ABM_CLAUDE_PATH`) | `FAKE_CLAUDE_MODE`, `FAKE_CLAUDE_USAGE`, `FAKE_CLAUDE_PLAN`, `FAKE_CLAUDE_LOG`, `FAKE_CLAUDE_DIR`, `FAKE_CLAUDE_PLUGIN` | Sign-in: `ok`, `signed_out`, `api_key`. Live check: `none`, `ok`, `saved`, `unavailable`, `spent`, `assistant`, `late-result`. Its `plugin` commands change the files in `FAKE_CLAUDE_DIR` the way Claude Code does, or fail with `FAKE_CLAUDE_PLUGIN=fail` |
| `fake-codex.mjs` (`ABM_CODEX_PATH`) | `FAKE_CODEX_MODE` | `ok`, `signed_out`, `api_key`, `limits_error`, `hang`, `crash` |
| `fake-agy.mjs` (`ABM_AGY_PATH`) | `FAKE_AGY_MODE`, `FAKE_AGY_LOG`, `FAKE_AGY_ENV_LOG` (records whether the updater was switched off) | `ok`, `turn`, `fail`, `abort-trace`, `signed-out`, `silent`, `json-error`, `credits-turn`, `offline` |
| `fake-grok.mjs` (`ABM_GROK_PATH`) | `FAKE_GROK_MODE`, `FAKE_GROK_LOG` | `ok`, `legacy`, `zero`, `missing-fields`, `no-config`, `unknown-shape`, `not-unified`, `signed-out`, `api-key`, `expired`, `rate-limited`, `network`, `old-version`, `plain-only`, `bad-reply`, `hang`, `crash` |
| `fake-tailscale.mjs` (`ABM_TAILSCALE_PATH`) | `FAKE_TS_MODE`, `FAKE_TS_LOG`, `FAKE_TS_PORT`, `FAKE_TS_SERVE_TARGET` (where Serve sends the phone link: a target, or `none` for no Serve settings), `FAKE_TS_NAME` (this PC's tailnet name) | `ok`, `serve-disabled`, `no-https`, `stopped`, `funnel`, `status-broken`, `approved-quickly`, `other-error`, `phone-offline`, `phone-stale` |

**What each file covers.**

| File | Covers |
|---|---|
| `access.test.ts` | Keep-me-signed-in cookies, no-password mode, sign-in throttling and parallel guesses, phone access through the fake Tailscale (host allow-list, relayed requests, off-switch, cleanup pending, the phone link's forward put back at Refresh all and shown in full on this PC only), home Wi-Fi (demo listener), launcher links and health proof, configuration guards |
| `app.test.ts` | First-time setup, sessions, lockouts, CSRF, Host and Origin rules, security headers, static path traversal, settings, manual entries |
| `claude.test.ts` | Status-line bridge install and removal, chained status lines, a `settings.json` saved with a byte-order mark, Connect (the plugin first, the status line only with Node.js on PATH, nothing written when the plugin can't be installed), the bridge script, plugin detection, the live `get_usage` check and its pauses, adapter states, finding Claude Code (on PATH, also in folders with letters outside ASCII and never in the working folder, in its installer's folder, behind npm's shims), what Disconnect removes |
| `providers.test.ts` | Codex mapping and adapter, Antigravity parsing (including placeholder reset times such as the Unix epoch, read as not reported) and adapter, safety latches (including which Gemini failures count toward a pause, and the pause that lifts itself after 6 hours), time-based status, manual entries, a partly failed check |
| `monitor-auth.test.ts` | Argon2id, session lifetimes, lockout escalation, one in-flight refresh, stale-not-zero on failure, history recording |
| `db.test.ts` | Journal checks on copies, setting a damaged journal aside, refusing a damaged database, refusing a mixed view before touching a file, checkpoint, daily backups |
| `packageContainer.test.ts` | Telling that `%LOCALAPPDATA%` is redirected into a packaged app (with stand-ins, and for real on this PC), private copies of the data folder, refusing a database seen half from a private copy, command-line quoting for starts handed to the desktop (including the launcher's PowerShell version), the `/aiusage` hand-over plan and note, the server's start-up warnings |
| `skill.test.ts` | The `/aiusage` skill file, never overwriting someone else's skill, following a moved app folder, the local summary and its honest text |
| `monitor-scrub.test.ts` | Provider error text (bearer tokens, API keys, e-mail addresses) is scrubbed before it is logged, stored or shown |
| `insights.test.ts` | Local days, daily history and backfill, pace, alerts, recommendation, weekly summary, CSV export |
| `remote-policy.test.ts` | View-only remote devices and the opt-in, what they see of accounts and paths (however a path is written, on every page they can read), their refresh limit and the same limit on the monitoring switch, device list and revoke, Funnel detection, tray endpoints, export and alert endpoints, the update check |
| `grok.test.ts` | Mapping Grok's billing reply (shared pool, reset, an unset period end falling back to the billing period's end, credits, on-demand spend, plan, the older shape, missing values left unknown), its error kinds, credentials and e-mail addresses removed from CLI text, API keys kept out of the CLI's environment, the adapter against the fake CLI (only `initialize` and the billing request, signed out, API-key sign-in, rate-limit back-off, not installed, stale after a failed refresh) |
| `gemini-opt-in.test.ts` | Gemini off on a new install, kept as it was in a database already in use, on in demo mode |
| `monitor-paused.test.ts` | While monitoring is paused, no card says a check is under way |
| `phone-watch.test.ts` | The phone access watch: one alert after the grace period, Tailscale stopped on this PC, quiet until a phone has been connected and while phone access is off, a phone counted only when it answers a ping, a desktop notification only when those are on, a check Tailscale gave no answer to taken as unknown (no alert, the last result kept, one log line until it answers) and an alert only after 15 minutes of that; at each check, a phone link left pointing at nothing put back quietly, one alert when a running program holds it, at most 3 repairs an hour |
| `phone-forward.test.ts` | Reading where Tailscale's Serve settings send the phone link (this dashboard, nothing, another program, a raw TCP forward, a `tailscale serve` still running in a terminal, Funnel), putting it back over HTTPS and plain HTTP only when nothing answers where it points, a renamed PC, a failed repair, and taking turns with turning phone access off |
| `activity-log.test.ts` | What `server.log` records: how a provider was turned on or off, how Wi-Fi access was turned on, manual values without the value or its name, failed sign-ins and lockouts without what was typed, what stopped the server |
| `setup-code-log.test.ts` | A real server start keeps the setup code out of its log, which only says where to find it |
| `sign-in-scripts.test.ts` | The sign-in window's scripts, run in Windows PowerShell: Claude Code and Codex started from their installers' folders when those are not on PATH, the copy on PATH preferred, a plain message with the install link when the tool is missing |
| `launcher.test.ts` | The launcher exits as soon as it is done, with its exit code, and reads a relative `ABM_DATA_DIR` from the program folder as the tray and the server do |
| `windows-hide.test.ts` | No console windows from background work, checked by reading the source: `windowsHide: true` on every process the server and the status-line script start except the sign-in terminal, no console for what the tray program starts except the password reset, the server started hidden by the launcher |
| `wifi-powershell.test.ts` | Text read back from Windows PowerShell keeps letters the console code page lacks, as in a network adapter named "Беспроводная сеть" or "イーサネット" |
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
- Specs: `auth.spec.ts` (setup with the setup code, sign-out, wrong password, password change, the reset command), `access.spec.ts` (keep-me-signed-in, no-password mode from the launcher link, phone and Wi-Fi panels, the phone flag for a phone off Tailscale and for a phone link another program took over, home-screen manifest), `dashboard.spec.ts` (desktop, phone and light layouts, honest labels, settings, manual values, history, stale and failed states, onboarding, limits reached), `customize.spec.ts` (Customize: reordering by keyboard, buttons and a pointer drag, Escape during a drag, a held drag that doesn't flip back and forth, auto-scroll that stops at the end of the page, collapsed summaries including stale and expired readings and 320 px phones, hiding providers and limits with focus kept in place, everything hidden, "show only" for a provider and a limit and for a limit that is no longer reported, restoring the default layout with Undo while settings and connections stay unchanged, damaged, unknown and newer-version saved layouts, a new limit, a view-only phone, with axe scans and screenshots), `live-mode.spec.ts` (real mode shows no demo banner and no invented numbers), `activity.spec.ts` (activity calendar, day table, export, with axe scans), `credits.spec.ts` (credits view, with axe scans), `grok.spec.ts` (Grok off by default, then one shared pool with its reset, plan and credits on desktop and phone widths, its Credits entry and Settings section, the card moved first, hidden without being turned off and shown again, signed out with a sign-in button and no numbers, a failed refresh that keeps the last reading as stale, with axe scans), `settings.spec.ts` (the settings sheet: alerts, signed-in devices, changes from other devices, Funnel warning, update check, export and history deletion, with axe scans) and `shell.spec.ts` (navigation, recommendation and pace, alerts, view-only devices, first-run checklist, time zones, layout, with axe scans).

## Plugin tests

`register.test.ts` is run by `claude plugin test`. It checks that 5-hour and weekly figures are written in the dashboard's file format with the source marked as the plugin, that a window missing from the latest reading keeps its previous value, that `ABM_DATA_DIR` is honoured, and that nothing is written when no data folder can be found.

## Clean-machine install test

`.github/workflows/clean-install-test.yml` installs, runs, updates and uninstalls the installer on clean GitHub-hosted Windows Server 2022 and 2025 machines, the way a user would. `tests/installer/clean-install.ps1` clicks through Setup's pages and the uninstaller's questions, and `tests/installer/dashboard-check.mjs` does the browser steps in Edge. It covers first-run setup, installing Claude Code while the app runs, a tool in a folder named `José Müller`, Connect and Disconnect as far as they go without an account, Start with Windows across updates, a program file that Windows can't start, and what is left after each uninstall. Given an earlier release, it also updates from that one (below).

- **Pull requests** that touch the installer, the tray program, the scripts or the Claude Code parts start it, with an installer built from the change.
- **A release run's installer**, which is the file the draft release carries, is tested by hand:

  ```
  gh workflow run clean-install-test.yml -f run_id=<release run> -f sha256=<installer hash>
  ```

  `run_id` is the number of the release workflow's run, and `sha256` is the installer's hash from `SHA256SUMS.txt`: the test stops if the file it downloads has another one. Without `run_id` it builds an installer from the branch or tag it is started on.
- **An update from an earlier release** is tested when you add `-f older_run_id=<that release's run>`. After everything else, the test installs that release's installer, sets it up in the browser, changes the theme and the alert levels, types in a value and presses Connect Claude Code as that release does it. Then it runs the installer under test through its pages over the running app, and checks that the new version runs, that the password, the settings, the typed-in value, Start with Windows and the shortcuts are kept in the database the earlier release made, and that Connect and Disconnect still leave Claude Code's settings right. A release run keeps its installer for 30 days. Without `older_run_id` an update is only tested from the installer over itself.

The results table is in the run's summary, and the screenshots, logs and the dashboard's answers are in its `clean-install-evidence-<os>` artifacts. It only runs on a GitHub-hosted runner: the script installs and removes the app and Claude Code for the current account and ends browser and terminal windows, so it refuses to start outside GitHub Actions. Don't run it on your own PC.

## What is not automated

| Not automated | Why | What the automated tests do instead |
|---|---|---|
| Physical phones (iPhone Safari, Android Chrome): certificate warning flow, Add to Home Screen, QR scanning | Needs real devices | The access panels and manifest are checked in a desktop browser. |
| Tailscale on a real tailnet: Serve not enabled, HTTPS certificates off, first-time approval, phone reaching the PC, forward removal | Needs a real account and devices | A fake `tailscale` reproduces its outputs and the app's handling. |
| Home Wi-Fi: real certificate creation with `New-SelfSignedCertificate`, Windows Firewall prompt, router isolation | Needs Windows policy and a real network | Demo mode simulates the listener. |
| Real provider tools and accounts | Needs your accounts and could change as providers update | Fakes replay shapes captured from real tools. `scripts/adapter-smoke.ts` is the manual check. The clean-machine install test installs the real Claude Code but signs in to no account. |
| Folder permissions against another Windows account | Needs a second account | The server's behaviour when the folder cannot be made private is tested with a flag. |
| Tray icon and menus | Native Windows UI | The server endpoints the tray uses are tested. The clean-machine install test starts and stops the tray program and checks that it restarts a server that was ended, but never opens its menu. |
| The installer on Windows 11 itself, and the SmartScreen and Smart App Control prompts | GitHub's hosted machines run Windows Server, and the installer there is not a copy downloaded in a browser | The [clean-machine install test](#clean-machine-install-test) installs, runs, updates and uninstalls the installer on Windows Server 2022 and 2025. |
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
- [ ] Reconnect the PC to a different network (or change its address), then turn Wi-Fi access off and on, or restart the app. Settings shows the new address and a new fingerprint, and the old address stops answering.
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
