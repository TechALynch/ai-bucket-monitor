# Changelog

All notable changes to AI Bucket Monitor are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

**State of the history.** **1.0.0-beta.11** was the first published release, a pre-release for testing (1.0.0-beta.1 to beta.10 were prepared and drafted but never published, so their sections below are part of what beta.11 delivers), and **1.0.0-beta.13** is the current one; 1.0.0 follows once the betas have had real use. `package.json` said `1.0.0` from the first commit until the beta was prepared, so the `Baseline` section at the bottom records what those first three commits contained, reconstructed from the git history (2026-10-10 to 2026-10-15). The `[1.0.0-beta.1]` section is everything added on top of that baseline.

## [Unreleased]

## [1.0.0-beta.13] - 2026-12-18

### Fixed

- **"Phone access is down: Tailscale isn't running on this PC" no longer appears when Tailscale is running.** The app asks Tailscale for its status with `tailscale status`, and allows it 15 seconds. When no readable answer came back, the app treated that as "Tailscale isn't running". On 18 December 2026 the PC was very busy for hours, and it raised that alert twice although Tailscale ran throughout and the phone could reach it.
  - A check that gets no answer now counts as unknown. It neither starts nor ends a disconnection, and the dashboard keeps the last check that could tell.
  - If Tailscale gives no answer for 15 minutes in a row, one alert says so: "Tailscale on this PC isn't answering".
  - **Check again** on the PC says when Tailscale didn't answer. Settings → Access and `/aiusage phone` say the same, instead of "isn't running".
  - The server log notes once when the answers stop, with the reason, and once when they come back.

## [1.0.0-beta.12] - 2026-12-18

### Fixed

- **The phone link opens the dashboard again after something changed Tailscale's forward.** Tailscale keeps one forward per address, and any program on the PC can change it. Until now the app never looked at the forward again after turning phone access on. A forward left pointing at a program that had stopped showed "HTTP ERROR 502" on the phone, although the dashboard was running. Now, while phone access is on, the app checks the forward when it starts, every 2 minutes, and at Refresh all and Check again on the PC.
  - If the forward is gone, or points at a port on this PC where nothing answers, the app puts it back, at most 3 times an hour.
  - If a running program holds the phone link, or Funnel is on for it, or this PC's name in Tailscale changed, the app leaves the forward alone. It says so in a flag on this PC's dashboard and in one "Phone access" alert.
  - Turning phone access on and off and these checks take turns, so the app never puts a forward back after phone access was turned off.
  - Where the forward pointed is shown on this PC only.
- **The tests can no longer change the real Tailscale on the PC that runs them.** On a busy PC, a test that timed out kept running after its cleanup had removed the fake Tailscale's path. Its leftover requests then ran the PC's own `tailscale serve`, with the port of a test server that closed soon after. On 18 December 2026 this happened twice on the PC where the tests run, and it broke that PC's phone link. The tests now set `ABM_NO_REAL_TAILSCALE=1`; with it only the fake runs, and without a fake, Tailscale counts as not installed.

### Changed

- The clean-machine install test's "Uninstall, answer No" check compares only the tray program and the server before and after. It used to compare every process from the program folder, so a helper the launcher runs for a moment after a start could fail it, as happened once on Windows Server 2022.

### Security

- Two places where the server checked a file and then used it in a separate step now leave no gap between the two. GitHub's code scanning (CodeQL) flagged them after the repository went public.
  - The dashboard's own files are now opened once, and the "is this a regular file" check and the read both go through that open file.
  - The first-run setup code is now read directly, without first checking that the file exists, before a new one is written over a missing or invalid code.
  - Either gap could only have been used by someone who can already write to the app's own folders on the PC, that is, the Windows account the app is installed for or an administrator.

## [1.0.0-beta.11] - 2026-12-14

### Fixed

- **The Gemini card's "Claude and GPT" rows show their readings again.** Since about December 2026 the Antigravity CLI sends 1 January 1970 (the Unix epoch) as the reset time of a window that hasn't started yet. The app took that for a reset long past, so both rows said "usage unknown" with a reset on 31 December 1969 (in US time zones), although agy reported them 100% left. A time before 2001 now counts as not reported, and such a window is shown without a reset time. The Grok card reads times the same way, because xAI's replies can write an unset time like that too; an unset period end there falls back to the billing period's end.

### Changed

- New unit tests cover placeholder reset times in Antigravity and Grok replies.

## [1.0.0-beta.10] - drafted, never published (part of 1.0.0-beta.11)

### Security

- **Node.js 24.24.0 (from 24.22.3),** the Node.js security release of 9 December 2026, is the runtime the installer includes. It fixes 4 problems rated high and 11 rated medium, most of them in Node.js's TLS and HTTP/2 code, and the app runs a TLS server while home Wi-Fi access is on.
- **Dependencies:** `hono` 4.13.18 (from 4.13.16) and `@hono/node-server` 2.1.8 (from 2.1.6), which run in the app. One of the problems they fix is in the request size limit the app puts on every `/api` request: a device that can reach the dashboard could send a small request in very many tiny pieces and make the app hold far more memory than the limit allows for ([GHSA-39q9-qp46-w8xg](https://github.com/honojs/hono/security/advisories/GHSA-39q9-qp46-w8xg)). The others are in parts of hono the app doesn't use (its validator, `mount()` and `serveStatic()`).

### Fixed

- **Gemini checks start again on their own after the internet comes back.** When agy gave no answer three checks in a row, Gemini checks paused until you reconnected Gemini in Settings, and a PC that lost its internet connection for an hour hit that pause: the Gemini card then showed old readings, and Refresh showed only the pause message, for weeks. Failures where agy's own error says it never reached Google no longer count toward the pause, and neither do checks the PC's sleep cut short or replies that themselves show no model turn, since none of them can have used quota. A pause after no answers now runs one check 6 hours after it began and lifts if agy answers. A pause left by an earlier version lifts the same way after the update. A pause for a model turn or an unrecognized reply still waits for you to reconnect Gemini. The app still makes no network connection of its own to tell whether the PC is online: it reads agy's error.

### Changed

- **Build and test tools updated:** Vite 8.4.1, Vitest 5.1.2, Playwright 1.65.2, Tailwind CSS 4.3.5, `@vitejs/plugin-react` 6.3.1, lucide-react 1.88.0, radix-ui 1.8.3, simple-icons 16.40.0 and five smaller updates. Some of them are built into the dashboard. The workflows use `actions/setup-node` 7.2.0, CodeQL 4.39.5 and `actions/dependency-review-action` 5.0.1. New unit tests cover which Gemini failures count toward a pause, and the pause lifting itself; a status-line test that a slow PowerShell start on the CI runner could fail is retried.

## [1.0.0-beta.9] - drafted, never published (part of 1.0.0-beta.11)

### Security

- **Other devices can no longer read the path of Claude Code's settings file.** The unused address `/api/providers/claude/bridge` gave a signed-in phone that path, with the Windows account name in it, and is gone. Paths written with forward slashes, as `file:///` addresses or on a network share are now replaced for other devices too. Before, only paths like `C:\Users\...` were.
- **Switching monitoring off and on from another device keeps Refresh's limit.** A device that is allowed to make changes could start provider checks back to back that way. The switch now starts a provider's check at most once a minute from another device.
- **Node.js 24.22.3 (from 24.22.2),** the Node.js security release of 11 November 2026, is the runtime the installer includes. It fixes problems rated high in Node.js's HTTP, HTTP/2 and TLS code. Among them is a crash of TLS servers that another device can cause (CVE-2026-126051), and the app runs a TLS server while home Wi-Fi access is on.
- **Dependencies:** `hono` 4.13.16 (from 4.13.13) and `@hono/node-server` 2.1.6 (from 2.1.5), which run in the app. Both releases carry security fixes. None of the problems they fix was found to be reachable in this app.

### Fixed

- **Provider tools are found when their folder has letters outside ASCII.** With a Windows user folder such as `C:\Users\José Müller`, Claude Code, Codex, Antigravity and Grok found through PATH could not be started ("spawn ... ENOENT"), and Claude Code installed with npm showed as Not installed. PATH is now read from the app's own environment, absolute folders only, never the working folder.
- **Home Wi-Fi access works when Windows names the network adapter in a non-Latin script,** for example "Беспроводная сеть" or "イーサネット". The adapter list is now read as UTF-8. Before, such a name came back garbled and matched no adapter, so Wi-Fi access did not open on it.
- **Connect Claude Code adds its status line only where it can run.** The status line for terminal sessions runs `node`, and the installed app brings its own Node.js without putting it on PATH, so on a PC without Node.js the command failed and hid a status line you already had. It is now added only when another Node.js is on PATH and the folder paths can be written into its command safely; otherwise Connect adds the plugin alone, which reads usage in the desktop app and the terminal. A status line from an earlier Connect that can no longer run is removed, which restores the one you had before.
- **Connect writes nothing when the plugin can't be installed** (Claude Code missing or too old). The plugin is now installed first. Before, Connect left a status line in `~/.claude/settings.json` anyway.
- **A `settings.json` saved with a byte-order mark is read.** Windows PowerShell's `Set-Content -Encoding UTF8` writes one. Before, Connect and Disconnect refused such a file as "not valid JSON".
- **An update no longer turns "Start with Windows" back on** after you switched it off in the tray menu. On an update, Setup's Tasks page now starts from what the switch is at that moment, and a silent update leaves it as it is unless `/TASKS` or `/MERGETASKS` asks for it. Before, Setup reused the answer from the earlier install.
- **Setup and the uninstaller carry on when `AIBucketMonitor.exe` is there but Windows can't start it** (damaged, or blocked by security software), so the app can be repaired or removed. Before, both stopped with "still running and could not be stopped".
- **"Also delete your AI Bucket Monitor data?" removes the Grok CLI's working folder too** (`grok\cwd`). It used to leave the data folder behind for anyone who had turned Grok on.

### Changed

- **The installer is tested on clean Windows machines.** A new workflow, `.github/workflows/clean-install-test.yml`, installs, runs, updates and uninstalls it on GitHub-hosted Windows Server 2022 and 2025 machines that never had the app. It clicks through Setup's pages and the uninstaller's questions, does first-run setup in Edge, installs Claude Code while the app runs, and checks what each step leaves behind. Given an earlier release, it also installs that one, sets it up, updates it to the installer under test and checks that the password, the settings and the data are kept. It runs for pull requests that touch the installer, the tray program, the scripts or the Claude Code parts, and by hand for the installer a release run built. Before, nothing tested the installer on a machine that never had the app. 20 new unit tests cover the fixes above.

### Documentation

- README, SECURITY, PRIVACY, PROVIDERS and ARCHITECTURE: what Connect does now. README and PRIVACY: what a view-only device can read, and what the backups leave out. SECURITY and REMOTE-ACCESS: when the Wi-Fi listener opens on a new network, the limit on the monitoring switch, and how provider tools are found. TESTING and RELEASING: the clean-machine install test, and the test files missing from the table. Smaller corrections in PROVIDERS, PRIVACY, ARCHITECTURE and MAINTAINING. Three README screenshots were taken again: the first-run password page, Settings → Data and Settings → Help & feedback.

## [1.0.0-beta.8] - drafted, never published (part of 1.0.0-beta.11)

### Fixed

- **Claude Code is found when its folder isn't on PATH.** The app now also looks in `%USERPROFILE%\.local\bin`, where Claude Code's native installer puts `claude.exe`, for every check and for Connect and Disconnect. It never changes PATH, and `ABM_CLAUDE_PATH` still means that file or nothing.
- **Claude Code installed with npm is found.** npm puts only shims on PATH, so the card said Not installed.
- **Refresh looks for a newly installed tool straight away.** It could take up to 5 minutes to notice one.
- **The sign-in button runs the exact program it found,** so it no longer ends in a red PowerShell error when the folder isn't on PATH. If the tool isn't installed, the window says so plainly with the install link, for Claude Code and for Codex.
- **Codex is found in the folder OpenAI's Windows installer uses** (`%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`), which reaches PATH only for programs started afterwards.
- **Setup and the uninstaller refuse to run inside a packaged app,** such as a terminal in the Claude desktop app's Code tab, and say what to do instead. Windows keeps their registry changes in that app's private copy: an install never showed in Settings → Apps, and an uninstall deleted the files but left the Apps entry, pointing at an uninstaller that was gone.
- **Uninstalling no longer leaves an empty program folder.** One could stay when a running program had it as its working folder, or when Setup hadn't created it, for example after an earlier uninstall left it behind. In both cases the uninstaller still reported success. The launcher, and the browser it starts, no longer work from the program folder.
- **Answering No at the uninstaller's "Are you sure" leaves the app running.** It used to stop the app before asking.
- **The launcher can't hang.** The one thing it waits on forever is a message box in a hidden window, so it now gives up after 150 seconds whatever it is waiting on, says why in `tray.log`, and Exit and `--exit` end it at once, even one left by a tray that crashed. The tray ends one that runs over 3 minutes instead of leaving it.
- **Disconnect removes everything Connect added to Claude Code,** the `ai-bucket-monitor` marketplace and the keys it leaves in `settings.json` included, and it works when Claude Code's CLI is missing, failing or hung. Before, a Disconnect without a working CLI failed, and one with it left an entry pointing at the app's folder, which is gone after an uninstall.
- **The Claude card says Checking… until Claude Code answers,** for up to 5 minutes. After a reinstall it showed Needs setup and Connect Claude Code for a few minutes when nothing needed setting up. While monitoring is paused it doesn't say Checking, since nothing is running.
- **Settings → Data gives backup steps that work for an installed copy.** It told everyone to run `npm run backup`.

### Changed

- **The setup page no longer promises a checklist** that isn't shown when a provider is already connected.
- **The setup code stays out of `server.log`,** which now only says where to find it. A code stops working once the password exists.
- **`server.log` records failed sign-ins, setup codes and password confirmations, and lockouts,** with where they came from and never what was typed.
- **`server.log` says what stopped the server:** the tray's Exit, `--exit` (the Stop shortcut, the installer or the uninstaller) or the stop script.
- **The CSV export sends the session token in a header.** It is no longer in the address, where it ended up in the browser's history and download list.
- **The tray icon's name and tooltip.** Windows keeps the first tooltip it sees for a program as the icon's name, so the icon now starts with the plain product name, not a passing "starting...", and the tooltip gives only the state. A PC that ran an earlier build keeps the name Windows stored then.
- **The Not installed text for Codex** says the CLI is a separate install from the Codex app in the Microsoft Store.

### Documentation

- README: the "A card still says Not installed" entry, the folders the app looks in, and how long a normal sign-in lasts. SECURITY and PRIVACY: what Disconnect does now.

## [1.0.0-beta.7] - drafted, never published (part of 1.0.0-beta.11)

### Fixed

- **Sign-in and the other password forms use what is in the box.** A password filled in by browser autofill, a password manager or an assistive or test tool, without the typing events the page listened for, was sent as empty: the dashboard said "Incorrect username or password" and counted a failed attempt. Setup, sign-in, Change password and the password confirmations in Settings → Access now read the fields themselves when you submit.
- **A paused Gemini check says why it paused.** After the Antigravity CLI gave no answer three checks in a row, the card kept saying the CLI "started a model turn instead of answering locally", which wasn't what happened. It now says the CLI gave no answer (or gave a reply that wasn't recognized), and what to check before reconnecting. Pauses saved by an earlier version are described the same way.
- **The tray's About box names xAI** in its "not affiliated" line, like the dashboard.

### Changed

- **The server log says what turned things on, and how.** `server.log` now records each provider being turned on or off (by Connect / Turn on monitoring, Disconnect, or a switch in the dashboard), manual values being added, changed or deleted (the provider only, never the value or its name), and whether Wi-Fi access was turned on from the dashboard with the password or by `/aiusage wifi`.
- **Before Wi-Fi access turns on,** the password confirmation says that Windows will ask whether Node.js JavaScript Runtime may use networks, and to allow Private networks only.
- **The Claude card says what is missing** when Claude Code's command-line tool isn't installed, and that this app needs it even with the Claude desktop app.

### Documentation

- README: the Windows Firewall rules created for Wi-Fi access stay after uninstalling, and how to remove them.

## [1.0.0-beta.6] - drafted, never published (part of 1.0.0-beta.11)

### Changed

- **A shorter, calmer note on the Gemini card.** With monitoring off, the card now says "Gemini monitoring is off." and one sentence, "Automatic monitoring may conflict with Google’s terms; manual entry is also available.", with the **Provider terms** link beside it. Settings → Providers and the first-run checklist show the same note. **Turn on monitoring** and **Add a manual value** stay, and nothing is checked while Gemini is off.

### Documentation

- **Grok has been checked with a real subscription**, besides demo data and a simulated CLI. Whether every plan (X Premium in particular) reports its pool is still unconfirmed.
- The repository description now lists Gemini as optional, like Grok.

## [1.0.0-beta.5] - drafted, never published (part of 1.0.0-beta.11)

### Changed

- **Gemini is off until you turn it on.** Google's Antigravity terms (section 6) call using third-party software or tools with the service a breach that can lead to suspension, and Google hasn't said whether running its own `agy` CLI from this app counts. A new installation therefore runs no Google tool until you switch Gemini on, and the card, **Settings → Providers** and the first-run checklist show a note about those terms next to every control that does. The Gemini card offers **Add a manual value** while monitoring is off, since values typed in by hand start nothing. An installation set up by an earlier version keeps Gemini as it was (on, unless you had turned it off); demo mode still shows it on.
- **Dependencies:** `@hono/node-server` 2.1.5 (runs in the app), and newer development and build tools (React 19.3.1, Radix UI 1.8.1, Lucide 1.59.0, Playwright 1.64.1, Vitest 5.0.5, axe-core for Playwright 4.14.0) and CodeQL action 4.39.0.

### Documentation

- **A private e-mail for security reports:** SECURITY.md and the README now list admin@ajaceholdings.com next to GitHub's private "Report a vulnerability" button.

## [1.0.0-beta.4] - drafted, never published (part of 1.0.0-beta.11)

### Added

- **A flag and an alert when your phone drops off Tailscale.** While phone access is on, the PC checks every 2 minutes whether a phone is connected to your tailnet. The dashboard shows a flag under the top bar while none is (or Tailscale stopped on this PC), with **Check again** and a link to Access settings; **Refresh all** checks again at once. Once a phone has been connected, losing it for 5 minutes raises one **Phone access** alert under the bell, with a Windows notification if those are on.

### Changed

- **The phone's Tailscale status in Settings → Access is easier to see:** a warning with an icon when no phone is connected, a proper **Check again** button that asks Tailscale again at once (not its status from the last few seconds), and the time of the last check.
- **A phone counts as connected only when it answers.** Tailscale's device list keeps a phone "online" for a few minutes after its app is switched off, so **Check again**, **Refresh all** and opening Settings → Access now ask each phone to answer a `tailscale ping` and show a waiting bar (instead of the old result) until it has. The timed check pings too when it last found no phone.

## [1.0.0-beta.3] - drafted, never published (part of 1.0.0-beta.11)

### Added

- **Says when the phone isn't connected to Tailscale.** With phone access on, Settings → Access now tells a phone that has Tailscale switched off apart from one that is connected ("No phone is connected to Tailscale right now…", with **Check again**), lists switching Tailscale on as a setup step, and explains how to keep it connected (iPhone: VPN On Demand; Android: battery Unrestricted and Always-on VPN where offered). `/aiusage phone` says the same, and the README's troubleshooting covers it, including Tailscale DNS and Android's Private DNS.

### Security

- **Provider errors are scrubbed for every provider.** Error text from Claude Code, Codex, Antigravity and Grok has bearer tokens, key- or token-shaped strings and e-mail addresses removed before it is written to `server.log`, stored or shown on a card (before, only Grok's was).
- **Other devices see less of this PC.** A phone or Wi-Fi device sees provider account e-mail addresses only as first letter and domain, and no file paths on the PC (the dashboard and the data-source details); the laptop still sees them in full.
- **Other devices can't make the PC run provider tools often.** A Refresh from another device starts a provider's check at most once a minute (the laptop keeps its 10-second limit).
- **Release builds check the bundled Node.js runtime.** The release workflow records `node.exe`'s SHA-256 before any third-party code runs and refuses a staged runtime that differs; staging also stops when a listed package has no license text.
- **`/aiusage wifi` needs a private data folder.** When the server couldn't make its data folder private to your Windows account, the token-only `/aiusage wifi` request can no longer turn home Wi-Fi access on (turning it on in Settings with the password still works, and turning it off always works).

### Fixed

- **License notices.** `THIRD-PARTY-NOTICES.txt` now carries the MIT license text of `react-remove-scroll-bar`, which publishes no license file to npm (taken from its upstream repository). Installers built earlier list the package without its text.
- **Packaging never downloads a build tool.** `scripts/stage-release.ps1` runs the locked `vite` (`npx --no`).

### Documentation

- Codex's `app-server` source is now labelled Experimental (OpenAI calls the command experimental), the Claude `get_usage` request is described as not formally documented, Claude Team plans as untested, and a new "Provider terms" section in `docs/PROVIDERS.md` (linked from the README) points to the providers' terms on automated and third-party access.
- `.env.example` lists every optional setting (none is required; nothing loads it automatically), and two missing variables are documented.

## [1.0.0-beta.2] - drafted, never published (part of 1.0.0-beta.11)

### Added

- **Grok (xAI), optional and off by default.** Reads a Grok subscription's shared usage pool (percent used, weekly or monthly reset), the plan name, purchased Grok credits and on-demand spend through xAI's Grok CLI (`grok agent stdio`, the `x.ai/billing` request its own `/usage` screen makes), using the CLI's own grok.com sign-in. Experimental: the request is in xAI's open-source CLI but not in its user documentation. xAI API-key billing is never shown as subscription usage. The card's setup button runs xAI's official installer and `grok login` in a visible terminal. Rate-limited checks back off for 15 minutes to an hour, keeping the last reading marked stale.
- **Customize the dashboard.** A Customize button above the provider cards. Reorder the cards by dragging a handle (mouse, pen or touch), with move buttons, or with the arrow keys; collapse a card to a compact summary (name, connection or error, each limit's use and reset time, when it was checked); hide providers or single limits; show only one provider or one limit, undone with Show everything; restore the default layout, with Undo. The cards pack into the columns without gaps, and a single provider fills the width with its limits side by side. The layout is saved in this browser (`abm.dashboardLayout`, versioned), so each browser and device keeps its own, including view-only phones. A damaged saved layout falls back to the default, a layout saved by a newer version is left alone, and a limit or provider that appears later is shown. Hiding, collapsing and restoring change only what this browser shows: monitoring, alerts and connections stay as they are. The headline then sums up only what is shown, and says so, and "Where to spend next" compares only the providers shown (it steps aside when fewer than two are).

### Changed

- **The Grok card and the Credits tab link straight to xAI API usage** in the xAI console, labelled as API usage, separate from the Grok subscription.
- **Providers are shown with their own logos again** (Claude, OpenAI, Gemini and Grok), instead of neutral symbols. Settings → About still says the app is not affiliated with any of them.
- **Dollar balances read as dollars** on cards (for example "$12.50 left", where it said "12.5 usd left").

### Fixed

- **Fixed: console window briefly flashing on Windows while usage refreshes.** The Gemini check (`agy -p "/usage"`) let the Antigravity CLI start its background updater, at most every 15 minutes. The updater runs with no console, so the `agy --version` it starts got a new console window of its own, which Windows Terminal (the default terminal on Windows 11) showed for about half a second. The checks now run agy with `AGY_CLI_DISABLE_AUTO_UPDATE=true`; agy still updates itself when you run it. A test now fails if a process the server, the status line or the tray program starts could open a console window (the provider sign-in terminal is the one intended window).

## [1.0.0-beta.1] - drafted, never published (part of 1.0.0-beta.11)

The first pre-release. It is everything below plus the baseline. Release notes: [docs/releases/v1.0.0-beta.1.md](docs/releases/v1.0.0-beta.1.md).

### Added

- **Help & feedback in Settings.** Links to the bug report and feature request forms, the list of known issues, the documentation and the security policy. They open GitHub in the browser; the app sends nothing itself. GitHub issue forms for bug reports, feature requests and provider requests, and a security-policy link that keeps vulnerabilities out of public issues.
- **Phone access shows which Tailscale account the PC uses** (on the PC only), and the README has a step-by-step Tailscale guide, including how to spot and fix an account or tailnet mix-up.
- **Long-term history.** A daily roll-up (one row per day and limit, in the PC's own time zone) kept for 400 days, built from every recorded reading, with a one-time backfill of existing history. Raw readings are kept for 90 days.
- **Usage heat map.** An activity calendar built from the daily history. Days with no reading are marked "No readings that day" (or "Before recording started"), never shown as zero use.
- **Usage pace estimates.** For provider-reported windows with a known reset time, an estimate of when the window may fill at the recent rate, with a confidence level. It says nothing when there are too few readings.
- **Server-side alerts.** Alerts at levels you choose (default 80% and 95%), when a limit is used up, and when a high window resets. They run on the PC after every reading, so they work whether or not a browser is open. Each level fires once per window, and turning alerts on never produces a burst for windows that were already high. An alert log is kept in the dashboard.
- **Windows desktop notifications** for alerts, off by default, with a test button. The tray host shows them; without it, a PowerShell toast is the fallback.
- **Provider recommendation.** "Which provider has the most room right now", comparing the tightest provider-reported window of each provider. Stale, signed-out and manual values are never compared as if current, and the result lists its caveats.
- **Weekly summary.** The last seven days against the seven before: peaks, active days, resets and the busiest day per limit.
- **Credits overview.** The credit balances the providers report, in one place.
- **CSV export** of daily history or individual readings, with a date range and provider filter. Cells that a spreadsheet could read as a formula are defused. Only readings are exported: no credentials, tokens, account names or settings.
- **Device sessions.** A list of signed-in devices (laptop or remote, when each was last seen and when it expires), with revoke from the PC.
- **Windows installer and tray host.** A Windows installer built with Inno Setup, and a small tray program (`desktop/`, built with the C# compiler that ships with Windows). It keeps one notification-area icon, starts the server when it is not running, opens the dashboard, and has a menu to pause monitoring, start with Windows, open the data folder and exit. It talks only to the server on this PC and shows alerts as desktop notifications.
- **Update check button.** Compares this version with the latest GitHub release when you press it. Nothing is downloaded or run, and it contacts nothing otherwise.
- Manual values can say which kind of limit they are (5-hour, daily, weekly or monthly), so one with no reset time goes stale once that window has passed.
- **Redesigned dashboard.** Overview, Activity and Credits views, an alerts bell and panel, pace chips, a first-run checklist (with a setting that records whether it was completed), a view-only state for other devices, and Settings sections for General, Providers, Alerts, Access, Data and About.
- `ABM_DIST_DIR` serves a build from another folder (development and tests). `ABM_TIMEZONE` overrides the time zone used for calendar days.
- Demo mode can seed a believable, clearly labeled history (set `ABM_DEMO_HISTORY=1` with the `mixed` scenario; `npm run dev:fixtures` does this) so the calendar, summary and pace have something to show.
- Community and project documents: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, this changelog, and `docs/` (architecture, privacy, remote access, providers, development, testing).
- Continuous integration workflows in `.github/workflows/` and a dependency license report, `scripts/license-report.mjs`.
- Launcher `-DataDir`, and tray program `--port` and `--data-dir`: the same as `ABM_DATA_DIR` and `ABM_PORT`, on the command line.

### Changed

- **Other devices are view-only by default.** A phone through Tailscale or a device on the home Wi-Fi can view, refresh and dismiss alerts. Changing settings or manual values needs you to allow it on the PC, with your password. Changing the password, signing out other devices, clearing history and everything that runs a program stay PC-only. Before this, a signed-in phone could also change settings and manual values, the password, and clear history.
- Calendar days follow the monitoring PC's own time zone, and times on the dashboard follow the time zone of the device you are viewing it on. Both were fixed to `America/New_York`.
- The single browser-only alert threshold is replaced by the server-side alert settings. A saved threshold and the old notifications switch are carried over.
- The app version is read from `package.json` instead of being repeated in code.
- Raw usage readings are kept for 90 days, up from 35.
- The installer carries the official Node.js LICENSE for the bundled runtime (`desktop/node-LICENSE.txt`, Node.js 24.12.0); staging checks that it belongs to the runtime being bundled.
- `package-lock.json` now marks the dashboard's packages as development dependencies, as `package.json` does (no version changed).
- CodeQL and dependency review skip themselves while the repository is private (both need GitHub Code Security there) and run once it is public.
- Providers are shown with their names and neutral symbols instead of their logos. Settings → About says the app is not affiliated with Anthropic, OpenAI or Google.
- The draft release takes its text from `docs/releases/<tag>.md`, with the checksums added, and the release workflow stops if those notes don't say correctly whether the installer is code-signed.

### Fixed

- **Started from inside the Claude desktop app, AI Bucket Monitor no longer gets a separate data folder.** Windows gives an app installed as a package (MSIX, Microsoft Store) and everything it starts a private copy of `%LOCALAPPDATA%`; the terminals in the Claude desktop app's Code tab are inside one. The launcher, the tray program and `/aiusage` (`open`, `start`, and the other commands when they have to start the app) now notice this and ask the Windows desktop to start the app instead, so it runs outside the package and uses the real data folder. The port and the data folder go on the command line, since nothing set only in the terminal reaches a program the desktop starts; when other `ABM_` settings were set there (a scratch Claude Code folder or `ABM_NO_PROVIDER_PROCESSES` for a test, say), they refuse instead of starting a copy without them. If the desktop can't take over, they say so and start nothing, and a copy started this way that still finds itself inside refuses instead of trying again. The check looks at where Windows really puts a new folder, because programs inside the Claude desktop app report no package identity.
- **The server warns about private copies of its data folder.** At start it logs a warning when it was started inside a package, and when a packaged app has a private copy of its data folder, which programs inside that app (such as Claude Code's status line, with its Claude readings) use instead of the real one. `/aiusage` run inside the package shows the same note.
- **A database seen half from a private copy is never opened.** Inside a package that has a private copy of the data folder, a program sees the private `monitor.db` together with the running server's real journal files. That looked like a damaged database on 2026-10-17, and opening it could damage both copies. The server and the command-line tools now refuse before touching the database's files, and say why, where the private copy is, and how to fix it.
- **Two programs opening the database at the same moment** (the server and a command-line tool, say) no longer fail with "database is locked": each now waits briefly for the other.
- **Starting the tray program again with `--no-browser` makes sure the server runs.** While a tray was running, a second copy with `--no-browser` (Start with Windows, or a start handed over from the Claude desktop app) did nothing, so a server stopped by the stop script or `/aiusage stop` stayed stopped. Started with another port or data folder than the copy that is running, it now says so and exits instead of passing on a request that copy would carry out with its own settings. A copy run with a port or data folder other than the defaults ends only its own server on Exit, and its tooltip shows the port. `--exit` with a port or data folder of its own leaves a copy that runs with other ones alone (exit code 4); a plain `--exit`, as the installer runs it, still stops whatever runs from that program folder, whatever `ABM_PORT` or `ABM_DATA_DIR` say.
- **A source checkout's launcher no longer takes over the installed app's desktop icon.** It re-points the icon only when the icon belongs to a source checkout whose folder is gone, which is what that step was for.
- **Phone access records a forward approved during the wait.** If the owner approved Tailscale's one-time request while the app was still waiting, the forward Tailscale then made was not recorded; it is now. Plain HTTP is tried only when Tailscale reports a certificate problem (a link in its message no longer counts). The automatic retry re-arms only after Tailscale really reports "not ready", never runs while phone access is already on, and the typed password is forgotten as soon as the wait ends.
- **Gemini checks pause correctly after repeated failures.** A crash whose message merely contained words like "signal" or "OAuth" was taken as "signed out", which stopped the failure count; only a real sign-in message counts now, and never a run that timed out.
- **CSV export is fast with a long history.** Readings are paged through a new index instead of sorting the whole table for every page, and other requests get a turn between pages.
- **Update check on a beta.** GitHub's "latest release" leaves pre-releases out, so a beta now asks for the recent releases and offers the newest published one (never a draft). Pre-release numbers compare numerically, so beta.10 is newer than beta.2.
- **Phone access no longer leaves you stuck at Tailscale's one-time approval.** The dashboard now reads whether HTTPS certificates are on for the tailnet, explains where to turn them on, checks every few seconds while it waits, and turns phone access on by itself once Tailscale is ready (one automatic try per approval, never a loop). Each attempt and Tailscale's answer is logged.
- **Signing in no longer holds up the server.** Node.js before 24.16 runs part of every password hash on the calling thread, so each sign-in, password change or reset paused every other request for about a quarter of a second. Password hashing now runs on a thread of its own.

### Security

- **Sessions are bound to how they were made.** A session made on this PC never works through Tailscale or Wi-Fi, and a phone's session never works when its cookie is replayed straight to this PC.
- **The CSRF token is a second credential** on every API request, kept by the dashboard in its own per-port storage and never handed out by `/api/session`, so a session cookie that leaked to another local server is useless on its own.
- The home Wi-Fi listener binds each private network address instead of `0.0.0.0`, ends in-flight connections when turned off, and a start that races a stop no longer leaves it running.
- Separate lockouts and sign-in queue places for this PC, Tailscale and Wi-Fi; at most 20 sessions from other devices; at most 50 manual values; control characters removed from typed labels.
- Tailscale Funnel detection fails closed (foreground sessions, services, TCP forwards, the Wi-Fi port), and Tailscale's status is cached for 10 seconds.
- CSV exports are streamed a page at a time, at most two at once.
- Database migrations and the history backfill take the write lock first (two processes opening an upgraded database could double the daily totals).
- Backups carry no sessions; copies of Claude Code settings have credentials redacted; the Wi-Fi certificate's private key is removed from the Windows key store; `codex app-server` runs in the home folder.
- The uninstaller deletes only the files the app created in its data folder, and the app must be installed inside the user's profile folder.
- **Installer: only a folder of its own.** Setup refuses the user folder itself and any folder that already holds other things (it was possible to install into, and later have the uninstaller delete, folders such as `src` or `scripts` there). A data folder chosen with `ABM_DATA_DIR` is never deleted on uninstall, and "delete data" also removes leftover database check copies.
- **An installed copy never downloads or builds anything.** If its program files are missing, the launcher asks for the installer to be run again instead of fetching build tools from the npm registry. A source checkout uses only the build tools `npm ci` installed.
- **Home Wi-Fi listener:** each listener serves only requests addressed to its own address, so a device on the network can no longer pose as this PC or the phone (its wrong passwords counted against the phone's limit). It opens only on physical Wi-Fi and Ethernet adapters, as Windows lists them, not on VPN or other virtual adapters with plain names. Time limits and a 64-connection cap apply to it.
- **Tailscale Funnel is refused, not only reported:** requests Tailscale marks as Funnel (internet) traffic get 403, phone access won't turn on while Funnel points at the dashboard, and a Funnel check that can't be read is shown as such instead of as "not exposed".
- **Session cookie on its own:** it can no longer sign the owner out or keep its session alive, and a same-named cookie planted by another site on this host no longer hides the real one.
- CSV export: a HEAD request no longer holds one of the two export places, and a download nobody reads is ended (connection closed) after five minutes instead of only giving its place back.
- Backups: what is deleted from them (sessions) is overwritten in the file, and a restored copy starts with home Wi-Fi access, changes from other devices and no-password mode off.
- The `/aiusage` skill pre-approves only the modes that read, open or start the app; `stop` and the Wi-Fi switches go through Claude Code's permission prompt. Its output tells Claude that typed labels are data, never instructions, and typed labels lose invisible formatting characters (zero-width, bidi, Unicode tag characters).
- The background Claude usage check runs with hooks turned off (`disableAllHooks`), so the user's own hooks and plugins' hooks don't run every few minutes.
- Provider tools are found with `where.exe $PATH:<name>` (PATH only; a file in the home folder can't take their place), and the tray app starts Explorer by its full path.
- The dashboard's file server serves only the built dashboard's own kinds of file, never hidden files, and nothing a link or junction points to outside its folder.
- CSV cells are also defused after `;` and tab, for spreadsheets set to a `;` list separator.
- The server log names the Tailscale account in part only (first letter and domain), and not the approval link. Settings and `/aiusage wifi` show the Wi-Fi certificate's full SHA-256 fingerprint and say to stop if it differs.
- Release workflow: before signing, the signing job checks the staged app against the commit (source files, packages, node.exe's signature) and compiles the tray host again itself (`scripts/verify-stage.ps1`).
- The server detects when Tailscale Funnel (public internet exposure) is on for a handler that points at this dashboard and reports it. The app itself never turns Funnel on.
- Turning on changes from other devices, and revoking a device, can be done only from the PC itself.

## Baseline - never released

Reconstructed from the git history of commits `8a05219`, `5d1d4f5` and `84ca6d1`.

### Added (`8a05219`, 2026-10-10: "AI Bucket Monitor: local dashboard for AI subscription usage")

- A private Windows dashboard that runs on `127.0.0.1` and shows Claude and Claude Code, OpenAI Codex, and Gemini (Antigravity) usage limits from each provider's official tool.
- Honest labels: verified, stale, reset (usage unknown, never zero), manual, and demo data. Unknown values are `null`.
- Claude through a Claude Code plugin and a status-line bridge that chains any status line you already had. OpenAI through Codex's official `app-server` protocol. Gemini through the Antigravity CLI's print-mode `/usage` and `/credits`.
- Manual values, usage history, optional browser alerts, and settings for refresh interval, theme and per-provider monitoring.
- A single `admin` account with an Argon2id password hash, a first-run setup code, sessions with CSRF protection and sign-in throttling, and a strict Content-Security-Policy and Host allow-list.
- Optional phone access through Tailscale Serve, and an optional no-password mode for the PC that is never available while phone access is on.
- Launcher, stop and reset scripts for Windows, a desktop icon, and the `/aiusage` Claude Code skill.
- Local data in `%LOCALAPPDATA%\AIBucketMonitor`, with a demo mode in its own database, server tests and browser tests.
- Licensed under the MIT License.

### Added (`5d1d4f5`, 2026-10-10: "Add home Wi-Fi access and home-screen app install")

- Optional home Wi-Fi access: a separate HTTPS listener (port 4843) with a self-signed certificate made by Windows' own tools for the PC's private network addresses. It serves only requests addressed to those addresses. Off by default, turned on only from the PC, always password-protected, never together with no-password mode, and its sessions are revoked when it is turned off.
- The dashboard can be installed as a home-screen app on iPhone and Android: a web app manifest and icons, with no app store or APK.

### Added (`84ca6d1`, 2026-10-15: "Live Claude usage, crash-safe database, safer launcher; provider bucket fixes")

- **Live Claude usage any time**, through Claude Code's headless `get_usage` control request. It sends control requests only, never a prompt, and pauses itself if a check ever shows model use. It adds per-model weekly rows where Claude Code shows them, usage credits, and the Claude Code and Cowork credit. It falls back to the plugin readings, keeps the last live reading when a check fails, and marks an answer that looks like Claude Code's saved copy as stale and keeps it out of history.
- Claude Code commands run without a Claude desktop session's variables, so they report the CLI's own sign-in, and a card button offers the one-time sign-in.
- `/aiusage wifi` and `/aiusage wifi-off`.

### Changed (`84ca6d1`)

- **Crash-safe database.** A leftover journal is checked on a copy before the database opens and set aside if it would damage the database. The journal is emptied on close and hourly. Daily backups are written atomically, and the newest seven are kept.
- **Safer launcher.** `scripts/ServerProcess.ps1` is shared by the start and stop scripts: they only ever end this app's own server (`node` running this folder's `server\index.ts`, under your account, answering as the app, not a reused process id). The launcher replaces a half-started server of ours. The server exits with a recorded reason if it cannot write its runtime files.
- Codex model-specific buckets have readable names and current product labels. The Gemini model list comes from Antigravity's own group description, and the Gemini app limits (where Gemini 4 counts on Pro) are explained.
