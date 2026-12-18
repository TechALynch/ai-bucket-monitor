# AI Bucket Monitor

**Your AI subscriptions. One place.**

Developed by **AJACE Holdings LLC**. Not affiliated with, endorsed by or sponsored by Anthropic, OpenAI, Google or xAI.

![The AI Bucket Monitor dashboard in dark mode: a headline about the tightest limit, a provider strip and a recommendation, and cards for Claude, OpenAI and Gemini with usage bars, reset countdowns and pace estimates (Grok's card is further down).](docs/images/dashboard-dark.png)

*Every screenshot in this file is a real capture of the running app in demo mode, which shows labeled test data instead of anyone's account. See [Dashboard screenshots](#dashboard-screenshots).*

> **Status: beta.** 1.0.0-beta.13 is the current release, a pre-release for testing (1.0.0-beta.11 was the first public one): expect rough edges, and please report them. The installer is not code-signed, so Windows SmartScreen or Smart App Control may warn about it or block it, especially after it has been downloaded. See [Releases](#releases).

**Contents:** [Overview](#overview) · [Features](#features) · [Providers](#supported-ai-providers) · [Automatic vs manual](#automatic-versus-manual-tracking) · [Screenshots](#dashboard-screenshots) · [Install](#installation) · [Setup](#initial-setup) · [Connect providers](#provider-authentication) · [Monitoring](#usage-monitoring) · [History](#historical-activity) · [Credits](#credits-tracking) · [Notifications](#notifications) · [Phone](#mobile-access) · [Tailscale](#tailscale-remote-access) · [Security](#security-and-privacy) · [Troubleshooting](#troubleshooting) · [FAQ](#frequently-asked-questions) · [Build](#build-from-source) · [Help and feedback](#help-bug-reports-and-feature-requests) · [Contributing](#contributing) · [License](#licensing) · [Releases](#releases) · [Report a vulnerability](#security-reporting)

## Overview

AI Bucket Monitor is a private dashboard that runs on your own Windows PC. It shows how much of your **Claude**, **OpenAI Codex (the limits on your ChatGPT plan)** and, optionally, **Google Gemini (Antigravity)** and **xAI Grok** allowances you have used, what is left, and when each limit resets. Over time it also shows a calendar of when you used them, how fast you are using the current window, and where it is best to spend next.

Three rules shape everything it does:

1. **It only asks each provider's own official tool.** It never calls a provider's private web endpoints, never reads credential files or browser cookies, and never signs in for you.
2. **It never guesses.** A value it cannot read is shown as unknown, never as zero. Anything you type in yourself is labeled as yours. Stale readings are faded and say how old they are.
3. **It stays on your PC.** There is no cloud service, no account with us, no analytics and no telemetry. Each installation is fully independent.

## Features

- **Live usage cards** for each provider: percent used, time to reset, per-model limits where the provider reports them, and a clear label for how fresh each number is.
- **Your own layout.** Reorder the cards, collapse one to a short summary, hide providers or single limits, or show only one of them. Saved in your browser; monitoring and alerts stay exactly as they are.
- **Pace estimate.** "On pace to reach 73% by reset", or "may fill about 5:01 AM", with a confidence level. It says nothing when there are too few readings.
- **Where to spend next.** Compares the tightest limit of each provider and says which has the most room, with the caveat that providers measure differently.
- **Usage calendar.** A 12-month activity heat map per provider, with a table view, day detail, a weekly summary and CSV export. A day with no reading is marked "No readings that day", never shown as zero.
- **Credits and spend** the providers report, each in its own unit and never added together.
- **Alerts** at levels you choose (default 80% and 95%), when a limit is used up, and when a high window resets. Checked on the PC, so they work with the dashboard closed. Optional Windows desktop notifications.
- **Tray icon** (installer build): keeps monitoring in the background, optional start with Windows, pause and resume, and shows alerts.
- **Phone and tablet access**, off until you turn it on: through your own Tailscale network, or on your home Wi-Fi. A phone is **view-only by default**.
- **Install as a home-screen app** on iPhone and Android. No app store, no APK.
- **Dark and light themes**, keyboard-friendly, reduced-motion aware, and checked with automated accessibility scans.
- **Manual values** for limits no program can read, such as the Gemini app's 5-hour and weekly limits.
- **Help & feedback in the app:** Settings links straight to the bug report and feature request forms, known issues, these docs and the security policy. Nothing is sent from the app.
- **Safe by design.** Loopback only unless you turn on phone or Wi-Fi access, Argon2id password, CSRF and Origin checks, a strict Content-Security-Policy, and no-secrets exports. See [Security and privacy](#security-and-privacy).

## Supported AI providers

Status labels mean exactly this:

| Label | Meaning |
|---|---|
| **Supported** | Read from an interface the provider documents or ships as its official machine-readable interface, using only its read-only parts. |
| **Experimental** | Works today, but the provider labels the interface experimental or does not document its output. It is parsed strictly, shows nothing rather than guess, and may stop working after a provider update. |
| **Manual** | A value you type in. Labeled as yours and never mixed with provider-reported values. |
| **Planned** | Ideas that were evaluated, with nothing promised. |
| **Not available** | Nothing in this app supports it. |

| Provider | Official tool it uses | What you see | Status |
|---|---|---|---|
| **Claude** (Pro and Max; Team untested) | Claude Code: headless `get_usage` check | 5-hour and weekly limits, per-model weekly limits, usage credits, any time | Experimental |
| | Claude Code plugin | 5-hour and weekly limits after each Claude Code reply | Experimental |
| | Claude Code status line | 5-hour and weekly limits after each reply, terminal sessions | Supported |
| **OpenAI** (ChatGPT plans) | Codex CLI `app-server` | Codex 5-hour and weekly windows, model-specific buckets, credits, plan | Experimental |
| **Gemini** (Google AI Pro and Ultra), optional | Antigravity CLI (`agy`) `/usage` and `/credits` | Antigravity quota groups with their 5-hour and weekly windows (including a separate Gemini 4 Argon quota when your plan has one), AI credits | Experimental |
| **Gemini app** | None exists | 5-hour and weekly app limits (where Gemini 4 counts on Pro) | Manual |
| **Grok** (SuperGrok, SuperGrok Heavy, X Premium), optional | Grok CLI (`grok agent stdio`): the `x.ai/billing` request its own `/usage` screen makes | One shared usage pool (percent used, weekly or monthly reset), plan name, purchased Grok credits, on-demand spend against your cap | Experimental |
| **Grok** per product (chat, Imagine, Voice, Build) | None exists | xAI reports only the shared pool total | Not available |
| Any provider | You | Any limit you type in | Manual |
| Phone push notifications | Web Push | Evaluated; nothing is sent to phones today | Planned |
| macOS and Linux | | The app is Windows-only today | Not available |

Exactly what is read, which limits that covers, how often, why it costs no quota, and what cannot be tracked is in [docs/PROVIDERS.md](docs/PROVIDERS.md).

## Automatic versus manual tracking

| | Automatic | Manual |
|---|---|---|
| Where it comes from | The provider's own tool, on a timer or when you press Refresh | A value you typed |
| Label | A green dot and "Updated 3m ago"; click it for the source | A "Manual" tag, "Entered by hand" with its age, and a striped bar |
| Goes stale | When older than expected or the last refresh failed | Once the reset time you typed has passed, or, if you gave no reset time but said which kind of limit it is, once that much time has passed since you entered it |
| In history, pace, alerts and recommendation | Yes | No. Manual values never feed those |

How a reading is labeled on a card:

- **Updated 3m ago** (green dot): read from the provider's official tool. Click or tap it for the exact source and reading time.
- **Last reading 2h ago** (grey dot): stale. The last known reading is kept, faded and labeled, because it is older than expected or the latest refresh failed.
- **Reset** tag: the window has reset since the last reading. Usage shows as "—", never as 0, until a new reading arrives.
- **Manual** tag, "Entered by hand": a value you entered. Use a card's **⋯** menu, then **Add a manual value**. Choose the kind of limit (5-hour, daily, weekly or monthly). The Gemini card has quick starts for the Gemini app's two limits.
- **Demo data**: labeled fixtures in demo mode, with a banner across the top.

## Dashboard screenshots

All captured from the running app in demo mode. To regenerate them, run `npm run build`, then `node scripts/capture-docs-screenshots.mjs` (it needs Microsoft Edge; set `PW_CHANNEL=chromium` to use Playwright's Chromium instead).

**Main dashboard and provider cards**

![Dashboard overview in dark mode with the headline, the provider strip (Claude, OpenAI, Gemini and Grok), the recommendation and the first usage cards.](docs/images/dashboard-dark.png)

![Customize mode: each card has a handle, move buttons, Show only and Hide, above a note that the layout is saved in this browser and that hiding changes nothing about monitoring or alerts.](docs/images/customize-dark.png)

![The same dashboard in light mode.](docs/images/dashboard-light.png)

**Activity heat map** (12 months, hatched squares mean no reading was recorded that day)

![The Activity view in dark mode: a calendar heat map of the highest reading each day for each provider, with provider and measure filters.](docs/images/activity-dark.png)

**Credits summary**

![The Credits view: balances and spend per provider (Codex credits, Google AI credits, Grok credits in dollars), each in its own unit, with where each number came from and a note that amounts are never added together.](docs/images/credits-dark.png)

**Alerts**

![The alerts panel open over the dashboard, listing a "getting close" alert, a limit-reached alert and a reset alert with times.](docs/images/alerts-panel.png)

**Settings**

![Settings, Providers section: Claude, OpenAI, Gemini and Grok each with Reconnect and Disconnect buttons (Claude, OpenAI and Grok also have Sign in again) and a Data source details section.](docs/images/settings-providers.png)

![Settings, Alerts section: usage alert levels, used-up and reset alerts, and the Windows desktop notification switch with a test button.](docs/images/settings-alerts.png)

![Settings, Access section: phone access through Tailscale, home Wi-Fi access and the no-password option for this laptop, all off.](docs/images/settings-access.png)

![Settings, Data section: CSV export controls and where the data is stored.](docs/images/settings-data.png)

![Settings, Help and feedback section: links to report a bug, request a feature, see known issues, read the documentation and report a security vulnerability, with a note that nothing is sent from the app.](docs/images/settings-help.png)

**Mobile**

<p>
  <img src="docs/images/mobile-dashboard.png" width="300" alt="The dashboard on a 390 pixel wide phone screen: navigation tabs, the headline and the recommendation stacked in one column.">
  &nbsp;&nbsp;
  <img src="docs/images/mobile-activity.png" width="300" alt="The Activity view on a phone screen, with provider and measure filters above the calendar.">
</p>

**First run**

![First-run screen where the admin password is created, with three short notes about what the app does.](docs/images/onboarding-create-password.png)

![The first-run checklist: choose what to monitor (Claude and OpenAI on; Gemini and Grok off, with a one-line note about Google's terms under Gemini), connect each provider, alerts, and optional phone access.](docs/images/onboarding-checklist.png)

## Installation

Windows 11 (64-bit) is the supported and tested platform. The installer also accepts 64-bit Windows 10 version 1809 or later, but that is untested. It reads usage from each provider's own command-line tool, so install the tools for the providers you use (see [Provider authentication](#provider-authentication)). None of them is required to open the app.

### Windows installer

The installer is built by the repository's release pipeline and published on the [Releases page](https://github.com/TechALynch/ai-bucket-monitor/releases) (see [Releases](#releases)). It is not code-signed unless a publisher certificate was configured for that release, and its release notes say which, so **Windows SmartScreen will show an "unrecognized app" warning for a downloaded copy** (and Smart App Control, if it is on, may block it). [Troubleshooting](#troubleshooting) explains how to check the download and get past the SmartScreen warning. You can also [build the installer yourself](#build-the-installer) or [run from source](#run-from-source).

The installer:

- installs for your account only, with no administrator rights, into `%LOCALAPPDATA%\Programs\AI Bucket Monitor`;
- includes its own Node.js runtime, so you install nothing else;
- offers a desktop shortcut and, off by default, **Start with Windows** (starts the app when you sign in to Windows; an update keeps it as you last set it, in Setup or in the tray menu);
- keeps your settings and history when you update (they live in `%LOCALAPPDATA%\AIBucketMonitor`, outside the program folder);
- stops a running copy before an update or uninstall, and restarts it after a silent update;
- on uninstall, **keeps your data by default**. It asks before deleting it, and a silent uninstall deletes it only with `/DELETEDATA=1`. A data folder you chose yourself with `ABM_DATA_DIR` is always kept;
- installs only into a folder of its own: the usual `%LOCALAPPDATA%\Programs\AI Bucket Monitor`, a new or empty folder, or an earlier install. It refuses your user folder itself, or a folder that already holds other things, because updates and uninstall replace whole folders inside it.

To update: press **Settings → About → Check for updates**. It contacts GitHub only when you press it, and only to compare version numbers. Then run the newer installer over the old one.

To remove the app, use Windows **Settings → Apps**. The uninstaller does not undo changes made outside its own folders, so first open the dashboard on the PC, turn off **phone access** (otherwise Tailscale keeps forwarding to the dashboard's port) and press **Disconnect** on the Claude card (otherwise the plugin and any status line added to Claude Code stay behind and point at the removed folder). If you turned on Wi-Fi access and allowed Node.js through Windows Firewall, Windows keeps those rules (named **Node.js JavaScript Runtime**, for the app's `node\node.exe`); removing them needs administrator rights: **Windows Security → Firewall & network protection → Advanced settings → Inbound Rules**.

Silent install for scripts: `AIBucketMonitor-Setup-<version>.exe /CURRENTUSER /VERYSILENT /SUPPRESSMSGBOXES /TASKS=""`

### Run from source

You need Node.js 24.7 or newer (`node --version` to check) and Git.

```bash
git clone https://github.com/TechALynch/ai-bucket-monitor.git
cd ai-bucket-monitor
```

Then double-click **`AI Bucket Monitor.cmd`**. On first launch it installs dependencies and builds the dashboard (about a minute), starts the server in the background and opens **http://127.0.0.1:4829**. Later launches take seconds. If the server is already running, the launcher just opens the page.

- **Desktop icon:** double-click **`Create Desktop Icon.cmd`**. The icon starts the app without a console window and opens it in Google Chrome (profile "Default"; add `-ChromeProfile "Profile 1"` for another profile, or `-Browser default` for your default browser).
- **Stop:** double-click **`Stop AI Bucket Monitor.cmd`**.
- **Another port:** `"AI Bucket Monitor.cmd" -Port 4900`.
- **In a terminal:** `npm ci`, then `npm run build`, then `npm start`. Press Ctrl+C to stop.
- **Settings:** none is needed. The optional environment variables (port, data folder, demo mode, ...) are listed in [`.env.example`](.env.example) and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#environment-variables).
- **Moved the folder?** Start once with `AI Bucket Monitor.cmd` from the new place. It re-points the desktop icon, plugin and skill.

The server listens on `127.0.0.1` only. Other devices cannot reach it unless you turn on [phone or Wi-Fi access](#mobile-access).

## Initial setup

1. **Open the app.** From the installer: the desktop shortcut or tray icon. From source: `AI Bucket Monitor.cmd`. The launcher opens the browser with a one-time **setup code** already filled in. The code is also saved as `setup-code.txt` in `%LOCALAPPDATA%\AIBucketMonitor`, so only someone who can see your screen or files can finish setup.
2. **Create your password.** The username is always `admin`. The password needs at least 10 characters; a short phrase works well. It is stored only on this PC, as an Argon2id hash.
3. **Follow the first-run checklist.** It has four short steps, and every one can be skipped and changed later in Settings: choose what to monitor, connect each provider, decide on alerts, and optionally set up phone access.
4. **Check the numbers.** Each card says what it still needs. Press **Refresh all** once the providers are connected.

**Sign-in options**

- **Keep me signed in for 30 days** on the sign-in screen. A normal sign-in lasts until the browser closes, 24 hours idle or 7 days at most, whichever comes first. Restarting or reinstalling the app ends neither kind.
- **No password on this laptop** (**Settings → Access**). Opening the dashboard from the app icon then signs you in without a password. Other browsers, phones, other devices and other Windows accounts still need it. It cannot be on while phone or Wi-Fi access is on. Only use it if you are the only person who uses your Windows account.
- **Change your password:** **Settings → Access → Account**. Other browsers are signed out.
- **Forgot it?** In the installed app, choose **Reset admin password** in the Start menu. From a source checkout, double-click `Reset Admin Password.cmd` in the repository folder. You can set a new password, use no password on this laptop, or clear a sign-in lockout. Five failed sign-ins in 15 minutes lock sign-in for a minute, doubling up to 15 minutes.

## Provider authentication

This app never asks for your provider passwords. Each provider card shows the next step, and **Settings → Providers** lets you connect, reconnect, sign in again or disconnect at any time. Turning a provider off never signs you out of it.

No provider has reviewed or approved this app, and some providers' terms restrict automated or third-party access to their services. Read [Provider terms](docs/PROVIDERS.md#provider-terms) before you turn a provider on; every provider can stay off.

### Claude

1. Install [Claude Code](https://claude.com/claude-code) and sign in with your Claude plan.
2. Press **Connect Claude Code** on the Claude card. It installs a small Claude Code plugin and, when Node.js is on your PATH, a status-line command for terminal sessions (the copy bundled with this app doesn't count: it is never on PATH). They record only your usage percentages, their reset times and the Claude Code version number. The plugin works in the desktop app and the terminal either way.
3. For live numbers at any time, and per-model weekly limits and usage credits, make sure the `claude` command itself is signed in. The card offers **Sign in to Claude Code**, which runs `claude auth login`.

The Claude desktop app keeps its own sign-in, so the `claude` command can be signed out while the app works. That is what the sign-in button fixes. The live check sends only control requests and never a prompt, so it uses none of your limits. It pauses itself if a check ever shows model use.

### OpenAI (Codex)

1. Install the Codex CLI ([OpenAI's instructions](https://developers.openai.com/codex/cli)). The npm way, `npm install -g @openai/codex`, needs Node.js installed: the copy bundled with this app is only for the app itself.
2. Sign in with ChatGPT. If you are signed out, the card's **Sign in with ChatGPT** runs `codex login` and sends you to OpenAI's own page.

The app talks to Codex's official `app-server` protocol using Codex's own sign-in (OpenAI documents the methods used but calls the `app-server` command experimental, hence the Experimental label). It never reads your tokens. Codex CLI, IDE, desktop app, cloud tasks and ChatGPT Work share these limits.

### Gemini

Gemini monitoring is **off until you turn it on**, because of Google's terms:

**Google's terms.** The Antigravity terms (section 6) call using third-party software or tools to access the service a breach that can lead to suspension. This app runs Google's unmodified `agy` CLI with your own sign-in, but Google has not said whether that is allowed. Next to every switch that turns Gemini on, the app shows a one-line note about this with a link to the [provider terms](docs/PROVIDERS.md#provider-terms). If that concerns you, leave Gemini off and type the values in by hand instead: **Add a manual value** works while monitoring is off and starts no Google tool.

To read Gemini automatically:

1. Press **Turn on monitoring** on the Gemini card (or in **Settings → Providers**, or switch Gemini on in the first-run checklist).
2. Press **Set up live Gemini quotas** on the Gemini card (the first-run checklist calls it **Set up Gemini**; if the Antigravity CLI is installed but signed out, the button reads **Sign in to Antigravity CLI**). It opens a visible terminal that runs Google's official Antigravity installer (`irm https://antigravity.google/cli/install.ps1 | iex`) if `agy` is not found, and then starts `agy` so you can sign in with your Google account. You can read that script first, or install the Antigravity CLI yourself.
3. Type `/exit` when done, then press Refresh.

Print-mode `/usage` and `/credits` are answered locally without starting a model turn, so checking uses no quota. The **Gemini app's** own 5-hour and weekly limits (where Gemini 4 counts on Google AI Pro) have no interface any program can read, so type them in from the app: **Add a manual value** on the card (or its **⋯** menu) → **Gemini app: 5-hour limit** or **weekly limit**.

An installation set up by an earlier build keeps Gemini as it was: on, unless you had turned it off.

### Grok (xAI)

Grok is optional and **off until you turn it on**. Nothing about the other providers changes when it is off.

1. On the Grok card (or in **Settings → Providers**), press **Turn on monitoring**.
2. If the card says **Not installed**, press **Set up the Grok CLI**. A visible terminal runs xAI's official installer (`irm https://x.ai/cli/install.ps1 | iex`; it puts `grok.exe` in `%USERPROFILE%\.grok\bin` and adds that folder to your PATH), then `grok login`. You can read that script first, or [install the Grok CLI yourself](https://docs.x.ai/build/overview).
3. Sign in **with your Grok account** (SuperGrok or X Premium) in the browser window `grok login` opens. Do not use an xAI API key: API billing is separate from your subscription and is never shown as subscription usage.
4. Press **Refresh** on the Grok card. **Sign in to Grok** (on the card when signed out, and **Sign in again** in its **⋯** menu and in Settings) runs `grok login` again. **Disconnect** (Settings) or **Turn off monitoring** (card menu) stops the checks and clears the saved readings; it does not sign the Grok CLI out. Run `grok logout` for that.

**How it is read.** xAI publishes no API for subscription usage (the [xAI Management API](https://docs.x.ai/developers/rest-api-reference/management) covers API teams only). The Grok CLI's own `/usage` screen gets your usage through a request in its agent mode, `x.ai/billing`. The app starts `grok agent stdio`, sends the protocol's `initialize` and then that one request, and closes it. It never creates a session or sends a prompt, so checking uses none of your allowance. The CLI uses its own saved sign-in. This app never reads `~/.grok/auth.json` or any token, and it leaves any `XAI_API_KEY` out of the CLI's environment so that only your Grok account sign-in is used. `x.ai/billing` is in xAI's open-source CLI ([xai-org/grok-build](https://github.com/xai-org/grok-build), `extensions/billing.rs`) but not in xAI's user documentation, which is why Grok is labelled **Experimental**: a CLI update could change it, and the card then says the reply changed format instead of showing numbers. Checks run at most every 5 minutes.

**What you see.**

- **Weekly usage** (or **Monthly**, if that is what your account reports): the shared pool's percent used and left, its reset time and a countdown. xAI says chat, Imagine, Voice, Build and API use through your subscription all draw from [one shared pool](https://docs.x.ai/grok/faq), so it is shown as one meter. On accounts where xAI reports the pool as Grok Build credits only, the meter is labelled that way.
- **Plan** (for example SuperGrok Heavy), as the CLI reports it.
- **Grok credits**: the purchased credit balance, when xAI reports one. It also appears on the **Credits** tab.
- **On-demand spend** against the cap you set, when on-demand billing is turned on for your account.
- Freshness, the last successful check and the connection status, as on every card. If a check fails, the last reading stays, faded and labelled **Stale**, with the reason.

**Limitations.**

- No per-product split (chat, Imagine, Voice, Build): the CLI reports only the pool total, and nothing is estimated.
- No message or token counts: xAI publishes allowances only as percentages of each plan.
- xAI API keys (console.x.ai) are not supported. Their billing is separate. The card's **xAI API usage** link (also on the **Credits** tab) opens your API usage in the xAI console (`console.x.ai/team/default/usage`, which opens the team you are signed in to); it is never counted as subscription usage.
- Checked with one real Grok subscription, besides demo data and a simulated CLI. Whether every plan (in particular X Premium bought through x.com) reports its pool to the Grok CLI is not yet confirmed.

## Usage monitoring

- **Cards.** One per provider: each limit with percent used, a bar, time to reset (both "in 2h 13m" and the clock time), and its label for freshness. A tick on the bar marks how much of the window's time has already passed, so you can see whether you are ahead of or behind an even pace.
- **Customize the dashboard.** Press **Customize** above the cards. Each card gets a drag handle (drag with a mouse or a finger, or focus it and use the arrow keys, Home and End), buttons to move it earlier or later, **Show only** and **Hide**; each limit on an expanded card gets **Show only** and **Hide** too. A hidden provider stays in Customize as a placeholder with a **Show** button, and outside Customize it is listed next to the heading. **Show only** shows one provider or one limit, with a banner and a **Show everything** button that brings back the layout you had. The button next to each card's refresh button collapses it to a summary: its name and connection, each limit's use and reset time, a failed refresh, and when it was last checked. **Restore default layout** puts everything back and changes nothing else; until you change something again, the same button offers **Undo restore**. Hiding, collapsing and restoring never disconnect an account or change what is checked, how often, or which alerts you get. The headline then sums up only what is shown, and says so. Usage history, Activity, Credits and "Where to spend next" still cover every provider.
- **Where the layout is saved.** In this browser on this device (its local storage, as `abm.dashboardLayout`), so it survives refreshes and restarts of the app. Another browser or device, including your phone, keeps its own layout, and clearing the browser's site data resets it. A view-only phone can arrange its own. A saved layout the app can't read is replaced by the default one, with a note. One saved by a newer version of the app is left as it is: this version shows the default layout and doesn't save changes over it.
- **Headline.** The most pressing limit, in plain words.
- **Pace.** For provider-reported windows with a known reset, an estimate of where the window ends or when it may fill, based on the recent rate, with a confidence level. It stays silent with too few readings, for stale readings and for manual values.
- **Where to spend next.** The provider with the most room in its tightest reliable window. It never compares manual or stale values as if current, and it states that providers' limits are different sizes.
- **Refresh.** Automatic by default. **Settings → General** sets the interval (2 to 60 minutes) or turns checking off. Claude has its own pace: its plugin and status-line readings are picked up every minute, and its live check (Claude Code's own `/usage` data) runs about every 5 minutes. Codex follows your interval. Antigravity is checked at most every 10 minutes, and Grok at most every 5. None of these checks uses your limits. A provider with no live source (for example Gemini before the Antigravity CLI is installed) is only re-checked once an hour, to notice when one appears.
- **Background monitoring.** With the installer, the tray icon keeps the server running when the browser is closed. Its menu has Open dashboard, Pause or Resume monitoring, Start with Windows, Open data folder, About AI Bucket Monitor and Exit. Its tooltip says how many providers are live. Closing the browser never stops monitoring; only Exit does.
- **From Claude Code (optional).** The `/aiusage` skill opens the dashboard, shows the phone link, prints your usage in the chat, and can start or stop the app (`/aiusage start`, `/aiusage stop`). `/aiusage status` shows usage only. `/aiusage wifi` and `/aiusage wifi-off` turn home Wi-Fi access on or off without asking for your password: they run as your Windows account, and phones still need the password to sign in. The skill needs Node.js 24.7 or newer on your PATH, because it runs the app's command-line tool. Install it with `npm run install-skill` from a source checkout; `npm run install-skill -- --remove` removes it.

## Historical activity

The **Activity** tab shows when you used each limit over the last twelve months, built only from readings this PC recorded.

- **Heat map.** One square per day for each provider, in the PC's own time zone. Filter by provider, by measure and, once you pick one provider, by bucket (each of its limits). With **All providers**, each provider's row shows its busiest bucket for the day. Measures: **Highest reading** (the peak percentage that day, exactly as read) or **Observed increase** (a lower bound, because the app only sees the moments it was running).
- **No reading is not zero.** A day with no reading is hatched and labeled "No readings that day"; days before your first recorded reading are left plain and say recording had not started. A gap means nothing was recorded: the PC or the app was off, monitoring was paused, or the provider could not be read.
- **Details.** Choose a day for its numbers, or **Show as table** for a text version of the same days.
- **Weekly summary.** The last seven days against the seven before: peaks, active days, resets and the busiest day per limit.
- **Export.** The **Export** section at the bottom of the **Activity** tab (pre-filled with the last 90 days) and **Settings → Data** both download a CSV of daily summaries or individual readings, with a provider filter and date range. It holds only readings: no passwords, tokens, account names or settings. Cells a spreadsheet could read as a formula are defused.
- **Retention.** Individual readings are kept for 90 days, and one summary per day and limit for 400 days. History is built from now on. It cannot show days before you installed the app. **Settings → Data → Delete recorded history** (on the PC only) removes the activity calendar, every recorded reading and the alert log; your current readings and manual values are kept. It cannot be undone.

## Credits tracking

The **Credits** tab collects the balances and spend your providers' tools report: Codex credits, Google AI credits, Claude usage credits and spend limits, and similar.

- Each amount is shown in the unit its provider uses (dollars, credits or percent). **Different units are never added together.**
- Each shows its source and how recent it is.
- Where a provider's tools report nothing, the tab says "Not reported by this provider's tools" and links to that provider's own usage or credit pages. It does not invent a number.

## Notifications

| Where | Status |
|---|---|
| In the dashboard: the bell icon and the alert log | Supported |
| Windows desktop notifications on the PC that runs the monitor | Supported, off by default |
| Phone push notifications | Planned. Not implemented; see [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md) |

Under **Settings → Alerts** you choose 1 to 4 levels between 50% and 99%, and whether to alert when a limit is used up and when a high window resets. Each level fires **once per window**, and again only after the window resets. A window that is already high when first seen is recorded quietly, so turning alerts on never produces a burst. Only provider-reported current readings raise alerts; stale readings, manual values and balances never do. A burst of more than two alerts from one refresh is combined into a single desktop notification.

Turn on **Show desktop notifications on this computer** and press **Send a test notification** to check. While the tray app is running, the test goes the same way real alerts do: the tray app shows it as an AI Bucket Monitor notification. When the tray app is not running (for example in a copy run from source), Windows PowerShell shows notifications instead. The alert log under the bell keeps the newest 200 alerts while **Usage alerts** is on. Windows decides whether to display them, so Focus assist and per-app notification settings apply. Alerts are produced on the PC, so they work while the dashboard is closed, but not while the PC is off.

## Mobile access

There are two ways to open the dashboard on a phone or tablet. Both are **off until you turn them on** in **Settings → Access**, both always ask for your password, and neither lets a phone start programs of its own choosing on the PC or change providers. (Pressing Refresh on a phone only makes the PC run the same read-only usage checks it runs on a timer.)

| | Tailscale (recommended) | Home Wi-Fi |
|---|---|---|
| Works | Anywhere your phone has internet | Only on the same network as the PC |
| Setup | Tailscale on the PC and the phone | None; compare the certificate fingerprint once, then accept the warning |
| Encryption | Tailscale WireGuard, plus HTTPS when your tailnet has HTTPS certificates turned on (otherwise plain HTTP inside the WireGuard tunnel) | HTTPS with a certificate the PC makes itself |

**The PC has to stay on.** The dashboard, phone access, alerts and history all run on your PC; nothing is kept online, and there is no central service. A phone can reach the dashboard, and readings are recorded, only while the PC is on, awake, online and signed in to Windows, with AI Bucket Monitor running (and, for phone access, Tailscale connected). The app does not keep the PC awake. To check from your phone while you're out, set **Settings → System → Power** (**Power & battery** on a laptop) so the PC doesn't sleep while plugged in, and tick **Start with Windows** in the tray menu so the app comes back after a restart. It starts when you sign in to Windows, not before.

**Add it to your home screen:** on the phone, choose **Add to Home Screen** (Safari's Share menu on iPhone, Chrome's menu on Android). It opens full screen with its own icon. It still needs the PC to be reachable, and it does not cache your usage offline.

**Other devices are view-only by default.** A phone can view usage, refresh and dismiss alerts. View-only is not "no information": a signed-in phone can still read all your usage data and plan names, the provider account e-mail in part (first letter and domain), the data-source details (file paths on the PC are replaced), and download the CSV export. It cannot change settings or manual values, unless you turn on **Other devices can change things** on the PC, with your password. Changing the password, signing out devices, deleting history, connecting providers and everything that runs a program stay PC-only whatever you choose. The list of signed-in devices, with a **Sign out** button for each, is under **Settings → Access → Devices**.

**Home Wi-Fi setup:** **Settings → Access → Turn on Wi-Fi access**, confirm with your password, and scan the QR code on a phone on the same Wi-Fi. If Windows asks, allow Node.js on **Private networks**. The phone warns that the certificate is not trusted, because the PC made it itself instead of getting it from a certificate authority. That warning is expected here, but don't just click through it: continue only if the certificate's SHA-256 fingerprint matches the one shown in Settings on the PC, and stop if it doesn't. The browser keeps marking the address as not fully trusted; for a normal padlock, use Tailscale. It uses HTTPS port 4843. **Wi-Fi access stays on, and starts again whenever the app starts, until you turn it off**, on whatever private network the PC is connected to at the time (Wi-Fi or Ethernet). Turning it off closes the port and signs out the devices. Turn it off before you take the PC onto public or shared Wi-Fi; some shared networks also isolate devices from each other. Details: [docs/REMOTE-ACCESS.md](docs/REMOTE-ACCESS.md).

## Tailscale remote access

This is the **recommended** way to open the dashboard on your phone when you're away from home. It's private: the dashboard is shared only with devices on your own Tailscale network, over HTTPS, and every device still needs your dashboard password. It is **not** the same as putting the dashboard on the public internet.

### Two words to know first

- **Tailscale account**: what you sign in with (for example a Google, Microsoft or GitHub login, or an email address).
- **Tailnet**: the private network that belongs to that account. Devices signed in to the same tailnet can reach each other; devices on a different tailnet cannot. Each tailnet has its own name, like `example-tailnet.ts.net`, and its own settings, including HTTPS.

**The PC and the phone must be signed in to the same Tailscale account, so they're on the same tailnet.** If you have several Tailscale accounts (for example one through Google and one through GitHub), they are separate tailnets with separate settings.

### Set it up (once)

1. **Install Tailscale on the PC** from [tailscale.com/download](https://tailscale.com/download), open it, and sign in. Pick one account and use it everywhere below.
2. **Install the Tailscale app on your phone** (App Store or Google Play) and sign in with **the same account**. In the app, check that it says it's connected and that your PC appears in its list of devices.
3. **Turn on phone access in the dashboard.** On the PC: **Settings → Access → Phone access → Turn on phone access**, and confirm with your dashboard password. The card shows **Tailscale account on this PC**: make sure it's the account your phone uses.
4. **Approve HTTPS, the first time only.** A new tailnet doesn't allow HTTPS until its owner approves it once, so the dashboard shows a message with Tailscale's own link. Open it, sign in to **the same account as the PC**, and approve. Or open your tailnet's **DNS** page in the Tailscale admin console and select **Enable HTTPS** under **HTTPS Certificates** (MagicDNS must be on, which it is by default). Only the tailnet's owner or an admin can do this. Leave the dashboard open: it checks every few seconds and **turns phone access on by itself** as soon as Tailscale is ready.
5. **Open it on the phone.** When phone access is on, Settings shows the address (like `https://my-pc.example-tailnet.ts.net/`) and a QR code. Scan the code with the phone's camera, or type the address. The page loads with a normal padlock: no certificate warning.
6. **Sign in** with your dashboard username (`admin`) and password. Phones are view-only by default (see [Mobile access](#mobile-access)).
7. **Optional:** choose **Add to Home Screen** in the phone's browser for an app-like icon.
8. **Test it away from home:** on the phone, turn Wi-Fi off so it uses mobile data, keep the Tailscale app connected, and open the address again. It should load the same way. (The PC has to be on, awake and running AI Bucket Monitor: see [The PC has to stay on](#mobile-access).)
9. **Keep Tailscale on, on the phone.** The address opens only while the phone's Tailscale app is switched on (it says **Connected**). Phones turn VPNs off to save battery, and only one VPN app can be on at a time, so another VPN switches Tailscale off. To have it reconnect by itself:
   - **iPhone:** in the Tailscale app, tap your profile picture and turn on **VPN On Demand**.
   - **Android:** set **Settings → Apps → Tailscale → Battery** to **Unrestricted** (on Samsung, also keep it off the "sleeping apps" list), and if your phone offers it, turn on **Always-on VPN** for Tailscale under **Settings → Network & internet → VPN** (tap the gear next to Tailscale).

   If your phone drops off Tailscale after it has been connected, the PC tells you: a flag on the dashboard (**Refresh all** and its **Check again** button check again at once), and, after 5 minutes, a **Phone access** alert under the bell, with a Windows notification if you turned those on. A check that Tailscale gives no answer to (on a very busy PC it can run out of time) doesn't count as your phone or Tailscale being off; only 15 minutes without an answer raise an alert, which says just that. Settings → Access shows the same status with **Check again**. Opening Settings → Access, **Check again** and **Refresh all** ask the phone itself to answer over Tailscale (a few seconds, with a waiting bar) and count it as connected only if it does, because Tailscale's own device list keeps a phone "online" for a few minutes after it is switched off.

To stop sharing, press **Turn off phone access** on the PC. That removes the forward this app added, signs the phones out, and leaves your other Tailscale settings alone. Stopping the app does not turn phone access off, so turn it off explicitly if you want the forward removed.

### If it keeps saying "Tailscale Serve is turned off for your tailnet"

The most common cause is an **account mix-up**: the PC is signed in to one Tailscale account, but the browser you used to approve HTTPS is signed in to a different one. The approval then goes to the other tailnet, and nothing changes for the PC.

For example: the PC uses `you@example.com` (tailnet `example-tailnet.ts.net`), but the browser is signed in to the admin console through a GitHub login, which is a different tailnet, `other-tailnet.ts.net`. HTTPS gets turned on there, and the PC keeps asking.

How to check, and fix it:

1. **On the PC:** the dashboard's phone access card shows **Tailscale account on this PC**. The Tailscale icon near the Windows clock shows it too, at the top of its menu. In a terminal, `tailscale status` lists the devices on the PC's tailnet, and `tailscale switch --list` shows the account and tailnet the PC uses.
2. **In the browser:** the admin console shows the tailnet's name at the top left. Its **Machines** page lists every device on that tailnet. **Your PC must be in that list.** If it isn't, you're looking at a different tailnet.
3. **On the phone:** the Tailscale app shows the account it uses, and the devices it can see. Your PC must be among them.
4. **Fix the mismatch,** either way:
   - sign the browser out of the admin console and back in with the PC's account, then approve HTTPS there; **or**
   - move the PC to the account you want. Open the Tailscale menu near the clock, use the account section (for example **Add another account…**), sign in, and switch to it. Then sign the phone in to the same account. The other account stays saved, and you can switch back from the same menu.
5. Press **Turn on phone access** again, or just wait: the dashboard notices the change within a few seconds.

Other things to check: the PC is awake, Tailscale on the PC says it's connected, and the phone's Tailscale app is connected (it has an on/off switch). The app also writes each attempt to `logs\server.log`, and what Tailscale answered when it failed or asked for approval to `logs\server.err.log`, in the data folder.

If the phone stops reaching the PC after months of working, Tailscale on the PC may need you to sign in again: its device keys expire. To avoid that, turn off **key expiry** for the PC on the admin console's **Machines** page.

Turning on HTTPS certificates makes Tailscale publish the PC's machine name and your tailnet name (like `my-pc.example-tailnet.ts.net`) in public certificate-transparency logs. If you mind, choose a neutral machine name in Tailscale before turning phone access on.

*The Tailscale menu names above match the Windows and phone apps at the time of writing, and may differ slightly between Tailscale versions. They aren't covered by this project's automated tests.*

### Security notes

- **Why Tailscale:** it gives your devices a private, encrypted network without opening any port on your router, so the dashboard never has to face the internet. AI Bucket Monitor's own server keeps listening on `127.0.0.1` only; Tailscale forwards your devices' requests to it.
- **HTTPS:** with HTTPS approved, Tailscale gives the address a real certificate, so the phone shows a normal padlock. (If HTTPS stays off, the dashboard can fall back to plain HTTP inside Tailscale's encrypted tunnel, at `http://my-pc.example-tailnet.ts.net:4829/`. HTTPS is recommended.)
- **Who can reach it:** any device on your tailnet that Tailscale's access policy allows. Every one of them still needs the dashboard password. If other people's devices are on your tailnet, use Tailscale's access policy to limit which ones can reach this PC.
- **What the app never does:** it never uses **Tailscale Funnel** (which would publish the dashboard on the public internet), it shows a red warning if it finds a Funnel pointing at the dashboard (or a notice if it couldn't check), it refuses any request Tailscale marks as coming through Funnel, and it won't turn phone access on while a Funnel points at the dashboard. It never uses Tailscale identity headers to sign anyone in. A request coming through Tailscale is never treated as "this PC". It never changes your Tailscale account or tailnet settings.
- **Remote devices are view-only by default**, and anything that runs a program or changes access, the password or history works only on the PC itself.

Cloudflare Tunnel was evaluated and is not offered ([docs/REMOTE-ACCESS.md](docs/REMOTE-ACCESS.md#cloudflare-tunnel-with-cloudflare-access-evaluation)).

## Security and privacy

**Privacy**

- No telemetry and no analytics. The dashboard loads nothing from other sites; fonts are bundled.
- Nothing is uploaded. Your usage history, settings and password hash live in one folder on your PC.
- The app makes no outbound network requests of its own except the update check. It reads your usage by running each provider's own tool on your PC, and that tool contacts its provider with your own sign-in. The update check runs only when you press the button on the PC: one HTTPS request to `api.github.com`. Nothing from your data is sent, but GitHub sees your IP address and a User-Agent of `AIBucketMonitor/<version>`, as for any web request.
- **Each installation is independent.** There is no shared secret, no central service and no account with AJACE Holdings LLC. Anyone who installs it gets their own password and their own data.

**Security**

- The main server binds to `127.0.0.1` only, with a Host allow-list that blocks DNS-rebinding. If you turn on home Wi-Fi access, a second HTTPS listener opens on port 4843 only on the private addresses of the PC's physical Wi-Fi and Ethernet adapters (not on Tailscale, VPN or other virtual adapters); it always needs your password, and it closes when you turn Wi-Fi access off.
- A single `admin` account with an Argon2id password hash, and a one-time setup code on first run. Sign-in throttling, with escalating lockouts counted separately for the PC and for other devices.
- Sessions use `HttpOnly`, `SameSite=Strict` cookies (and `Secure` over HTTPS), plus a CSRF token and Origin checks on every change. They are stored hashed and end when the password changes.
- A strict Content-Security-Policy, no framing, no referrer.
- A session works only on the kind of connection it was made on, and the browser must show a second token, kept per site, with every request. A session cookie that leaks to another program on your PC is useless on its own.
- Other devices are view-only by default. Connecting providers, signing in, turning access on or off and every other action that starts a program are refused from them, apart from the read-only checks that Refresh and Settings already trigger.
- The launcher and tray check that the server on the port really is the one your account started, with a challenge only that server can answer, before they send it a token or open a setup link.
- Read-only provider checks run without a shell, with fixed arguments. Actions that change something run only when you press the button on the PC itself. [SECURITY.md](SECURITY.md) lists the programs the server and the tray app run.

**Honest limits.** This project has **not had an independent security review**. It is a personal-scale tool that trusts the Windows account it runs under: anyone who can read your user profile can read the data. The Claude Code plugin and status-line script run from the app folder inside your Claude Code sessions, so keep that folder where only you can write. The installer is unsigned. Read the threat model in [SECURITY.md](SECURITY.md) and the data-handling details in [docs/PRIVACY.md](docs/PRIVACY.md).

**Your data** is in `%LOCALAPPDATA%\AIBucketMonitor` (paste it into File Explorer's address bar). It is deliberately outside the app folder, because cloud-synced folders can corrupt a live database. Set `ABM_DATA_DIR` for another location. At every start the folder is made readable only by your account (plus SYSTEM and Administrators).

| Path | Contents |
|---|---|
| `monitor.db` | Password hash, sessions, settings, last readings, 90 days of readings, 400 days of daily summaries, alerts, manual values |
| `claude\` | Readings recorded by the Claude Code plugin and status line, and your previous status-line command so it can be restored |
| `gemini\` | The last Antigravity CLI output (email addresses removed), and an empty working folder for its checks |
| `grok\` | An empty working folder for Grok CLI checks (nothing from the CLI is saved there) |
| `wifi\` | The home Wi-Fi certificate, its private key and that key's passphrase; created the first time you turn Wi-Fi access on and kept until you delete the folder |
| `backups\` | Copies of your Claude Code `settings.json` made before each change (these hold whatever else is in that file, with the values of `env` and the credential helpers replaced), and database backups |
| `logs\` | Server and tray logs |
| `runtime\` | Per-start tokens: they prove the server's identity to the launcher, let the tray and scripts stop it, and let the launcher sign you in without a password when that mode is on |
| `setup-code.txt` | The first-run setup code, until you create your password |

A consistent database backup is saved once a day in `backups\` (the newest seven are kept). In a source checkout, `npm run backup` makes one now; for an installed copy, stop the app and copy `monitor.db` (with any `monitor.db-wal` and `monitor.db-shm`). To restore, stop the app, replace `monitor.db` with a backup, and delete `monitor.db-wal` and `monitor.db-shm` if they exist.

## Troubleshooting

- **Windows SmartScreen or Smart App Control warns about the installer.** It is not code-signed. From the [Releases page](https://github.com/TechALynch/ai-bucket-monitor/releases), download `AIBucketMonitor-Setup-<version>.exe` and `SHA256SUMS.txt`. In PowerShell, in that folder, run `(Get-FileHash .\AIBucketMonitor-Setup-<version>.exe -Algorithm SHA256).Hash.ToLower()` and check that it matches the installer's line in `SHA256SUMS.txt`. If it doesn't, delete the file and don't run it. If it matches and Windows shows **Windows protected your PC**, choose **More info**, check the file name, then **Run anyway**. Where Smart App Control is on, Windows may block the installer with no **Run anyway** option.
- **Forgot the password, or sign-in says "Too many attempts".** On the PC, choose **Reset admin password** in the Start menu (from source: `Reset Admin Password.cmd`). You can set a new password (every device is signed out) or only clear the lockout. It works whether the app is running or not. The username is always `admin`.
- **The tray icon is missing.** Windows may have tucked it under the **^** arrow near the clock. Start the app again; only one copy runs at a time.
- **Your password, settings or history seem to be different from yesterday, or Claude readings stop arriving.** Apps installed as packages (from the Microsoft Store, or as MSIX, such as the Claude desktop app) get a private copy of `%LOCALAPPDATA%` from Windows, and so does everything they start, including the terminals, Claude Code and `/aiusage` in the Claude desktop app's Code tab. A folder such a program creates there really goes to `%LOCALAPPDATA%\Packages\<package name>\LocalCache\Local\...`, and once a private copy of AI Bucket Monitor's data folder exists, programs inside that app use its files instead of the real ones (Claude Code's status line there sends its Claude readings to it, for example). The launcher, the tray program and `/aiusage` notice when they run inside such an app and ask the Windows desktop to start AI Bucket Monitor instead, so it runs outside it; if the desktop can't, they say so and start nothing. The server writes a warning to `logs\server.err.log` when it was started inside one or when a private copy of its data folder exists, `/aiusage` shows the same note, and the server refuses to open a database it sees half from a private copy. To clear up an old private copy: exit any AI Bucket Monitor that was started from inside such an app, move `%LOCALAPPDATA%\Packages\<package name>\LocalCache\Local\AIBucketMonitor` somewhere else (keep it: its `backups` folder can be restored like any backup), and start AI Bucket Monitor from the Start menu or the desktop icon. The installer and the uninstaller refuse to run inside such an app, where Windows would keep their registry changes in the private copy: an install would never show in Settings → Apps, and an uninstall would leave the entry there after the files are gone. Run the installer from File Explorer, and uninstall from Settings → Apps or the Start menu.
- **The launcher or tray says port 4829 is in use, or that something else is answering on it.** Another program, or AI Bucket Monitor started by another Windows account, is using the port. (A copy you started yourself just opens.) Close that program or restart the PC. Or use another port: from a source checkout run `"AI Bucket Monitor.cmd" -Port 4900`; for the installed app add a user environment variable `ABM_PORT` with a free port, such as `4900`, choose **Exit** in the tray menu and start the app again. If phone access was on, Tailscale still forwards your phone to the old port, so the phone would reach the other program: once the app runs on the new port, open it on this PC and turn phone access off and on again. Do the same if you later go back to port 4829.
- **The page says the server isn't responding.** Start the app again. Check `logs\server.log` and `logs\server.err.log` in the data folder.
- **Claude says "Waiting for data".** Start a new Claude Code chat and send a message; the reading appears after its reply. For readings at any time, sign in to Claude Code from the Claude card.
- **OpenAI says "Refresh failed".** Run `codex login status`. Codex may need an update (`npm install -g @openai/codex`) or a new sign-in.
- **Gemini shows "Links only".** Install the Antigravity CLI so `agy` is on your PATH, then press Refresh.
- **A card says Signed out.** On the PC, press the card's sign-in button (**Sign in with Claude**, **Sign in with ChatGPT**, **Sign in to Antigravity CLI** or **Sign in to Grok**). A terminal runs the provider's own sign-in; finish it there, then press **Refresh**. A phone can't start it.
- **A card still says Not installed after you installed Claude Code or Codex.** The app looks on the PATH it had when it started, and also where each tool's own installer puts it: `%USERPROFILE%\.local\bin\claude.exe` for Claude Code and `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` for Codex, so press **Refresh** first. If it was installed somewhere else, choose **Exit** in the tray menu (or **Stop AI Bucket Monitor** in the Start menu), then start the app again, or set the user environment variable `ABM_CLAUDE_PATH` or `ABM_CODEX_PATH` to the program's full path. The Codex app from the Microsoft Store does not include the Codex CLI: it is a separate install. The app needs the CLI and never runs the Store app's own programs.
- **Grok says Not installed after you installed the Grok CLI.** xAI's installer adds `%USERPROFILE%\.grok\bin` to your PATH for new programs only. The app also looks in that folder, so press **Refresh**. If it still says Not installed, run `grok --version` in a new terminal, then restart the app (tray **Exit**, then start it again). To use a copy somewhere else, set the user environment variable `ABM_GROK_PATH` to the full path of `grok.exe`.
- **Grok says Signed out, or that the sign-in has expired.** Press **Sign in to Grok** on the card (it runs `grok login`), finish in the browser, then press **Refresh**.
- **Grok says it is signed in with an xAI API key.** Subscription usage needs a grok.com sign-in. Press **Sign in again** in the card's **⋯** menu (or run `grok login`) and sign in with your Grok account.
- **Grok says "xAI is rate-limiting usage checks".** The app backs off on its own (15 minutes, doubling up to an hour) and keeps your last reading, marked stale. Nothing to do.
- **Grok says "This Grok CLI version does not report usage" or "Grok's usage reply changed format".** Run `grok update`. If it persists, xAI changed the CLI: [report it](https://github.com/TechALynch/ai-bucket-monitor/issues/new/choose) so the app can be updated.
- **Grok says it did not report a usage allowance.** The signed-in account has no Grok plan with usage limits (a free account, for example). Check **Settings → Usage** on grok.com.
- **The activity calendar is mostly empty.** History is built from the readings recorded on this PC from the day you started it. Hatched squares are days with no reading.
- **No desktop notification appeared.** Turn on **Show desktop notifications**, press **Send a test notification**, and check Windows notification settings (for AI Bucket Monitor, or for Windows PowerShell when the tray app is not running) and Focus assist. Alerts need the app running.
- **Phone access keeps saying Tailscale Serve is turned off.** Usually the PC and the browser you approved HTTPS in are signed in to different Tailscale accounts. See [If it keeps saying "Tailscale Serve is turned off for your tailnet"](#if-it-keeps-saying-tailscale-serve-is-turned-off-for-your-tailnet) for how to check and fix it.
- **The phone can't open the address.** Most often Tailscale is switched off on the phone: open the Tailscale app and switch it on until it says **Connected** (Settings → Access on the PC then says a phone is connected; press **Check again**). Also check that **phone access** shows On, that the phone's Tailscale app uses the same account as the PC, that no other VPN app is on, and that the PC is awake with the app running. If the phone is connected but the address still doesn't open, turn on **Use Tailscale DNS** in the Tailscale app, and on Android set **Settings → Network & internet → Private DNS** to **Automatic** or **Off** (a fixed Private DNS provider can't look up tailnet names). To keep it connected, see step 9 of [Set it up](#set-it-up-once). For Wi-Fi access, check that the phone is on the same network and that it does not isolate devices.
- **A phone on the same Wi-Fi can't connect (Wi-Fi access).** Windows Firewall is probably blocking it. Make the Wi-Fi a private network (**Settings → Network & internet → Wi-Fi →** your network **→ Network profile type → Private network**). If you dismissed Windows' question about Node.js, open **Windows Security → Firewall & network protection → Allow an app through firewall → Change settings** and tick **Private** (not Public) for **Node.js JavaScript Runtime**. That needs administrator rights. Phone access through Tailscale needs no firewall change.
- **Fonts or layout look broken after an update (source checkouts).** Run `"AI Bucket Monitor.cmd" -Rebuild`.

## Frequently asked questions

**Does checking my usage use my limits?** No. Claude: only control requests, never a prompt, and it pauses if a check ever shows model use. Codex: only account and rate-limit reads. Gemini: print-mode `/usage` and `/credits` are answered locally without a model turn, and checking pauses if that ever changes. Grok: only the agent protocol's `initialize` and the CLI's billing read; no session is created and no prompt is sent.

**Is any of my data sent anywhere?** Not to AJACE Holdings LLC or to any service the project runs: there is no telemetry and no cloud service. Your usage comes from each provider's own tool, which contacts its provider with your own sign-in. The app asks those tools for your usage every few minutes, which is traffic they would not otherwise make. The only other request is the update check, and only if you press the button. If you turn on phone access, your phone reaches the dashboard over your own Tailscale network.

**Why is the Gemini app not automatic?** Google shows the app's limits only inside the app, with no API or command-line interface. The app does not scrape pages or use private endpoints, so you type them in, and they go stale on their own once the window has passed.

**Can I use it on macOS or Linux?** Not today. The tray host, installer, launcher scripts and the data-folder permission lock are Windows-specific.

**Does it track the API or pay-as-you-go usage?** No. It reads plan limits. If Claude Code, Codex or the Grok CLI is signed in with an API key, plan limits do not apply and the card is manual-only. The separately billed OpenAI, Gemini and xAI APIs are not included.

**Can I see my usage when the PC is off?** No. The dashboard lives on your PC and readings are collected only while it is on and the app is running. A gap in history means nothing was recorded, never zero.

**Can someone else on my network see my usage?** Only if you turn on Wi-Fi access, and they would still need your password. Phone access reaches only devices on your own tailnet, and they also need the password.

**Is it safe to turn on "No password on this laptop"?** Only if you are the only person using your Windows account. It signs in a browser opened from the app icon with a single-use link. Other devices and other Windows accounts still need the password, and the option is unavailable while phone or Wi-Fi access is on.

**How do I update or uninstall?** Update: **Settings → About → Check for updates**, then run the newer installer over the old one. From source: `git pull`, `npm ci`, then start again (the launcher rebuilds the dashboard when its sources change, but installs dependencies only when `node_modules` is missing). Uninstall: Windows **Settings → Apps**, after turning off phone access and disconnecting Claude (see [Installation](#windows-installer)). Your data is kept unless you choose to delete it.

**Why not make this a hosted service?** Because that would mean holding everyone's usage data and credentials in one place. The point is that nothing leaves your PC.

## Build from source

```bash
npm install
npm run dev              # API and Vite with hot reload at http://127.0.0.1:5173 (separate dev data folder)
npm run dev:fixtures     # same, with labeled demo data
npm run typecheck
npm test                 # server unit and integration tests (Vitest)
npm run test:e2e         # browser tests and accessibility scans (Playwright, uses Microsoft Edge)
npm run build
```

### Build the installer

```bash
npm run package:stage    # the clean program folder, release\stage\
npm run package          # stage, then the installer in release\
```

You need Node.js 24.7+ on the PATH (its `node.exe` is bundled), the .NET Framework C# compiler that ships with Windows, and [Inno Setup 6](https://jrsoftware.org/isinfo.php). The output is unsigned unless you set `ABM_SIGN_PFX` and `ABM_SIGN_PFX_PASSWORD` (or `ABM_SIGN_THUMBPRINT`) in the environment and `signtool.exe` (Windows SDK) is available; without signtool the build continues unsigned with only a warning. The certificate must chain to a publicly trusted authority, or the signature check fails. Set `ABM_RELEASE_DIR` to build outside a cloud-synced folder. Credentials are never written to the repository. See [desktop/README.md](desktop/README.md).

### Architecture

- `server/` is a [Hono](https://hono.dev) server on Node's built-in `node:sqlite` and `crypto.argon2`. It has no native modules and runs TypeScript directly through Node's type stripping.
- `server/providers/` has one adapter per provider, each mapping into the shared `Allowance` model in `shared/types.ts`, where unknown values stay `null`.
- `src/` is the React 19 dashboard, built with Vite, Tailwind CSS 4 and Radix primitives.
- `desktop/` is the Windows tray host, `installer/` the Inno Setup script, `bridge/` the Claude Code status-line bridge, `claude-plugin/` the Claude Code plugin.

More: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), [docs/TESTING.md](docs/TESTING.md).

## Help, bug reports and feature requests

- **In the app:** **Settings → Help & feedback** has links to everything below. They open GitHub in your browser; the app sends nothing.
- **Something isn't working:** check [Troubleshooting](#troubleshooting) and the [known issues](https://github.com/TechALynch/ai-bucket-monitor/issues?q=is%3Aissue%20is%3Aopen%20label%3Abug), then open a [bug report](https://github.com/TechALynch/ai-bucket-monitor/issues/new?template=bug_report.yml). The form asks for your app version (Settings → About), Windows version, the provider involved and how you were using the dashboard.
- **An idea:** open a [feature request](https://github.com/TechALynch/ai-bucket-monitor/issues/new?template=feature_request.yml). Ideas for another AI service use the provider request form.
- **A security problem:** never in a public issue. Follow the [security policy](SECURITY.md) to report it privately.

Issues are public. Before you post, remove passwords, setup codes, tokens, cookies, your Tailscale account or tailnet name, addresses and e-mail addresses from what you paste, and check screenshots for them too.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it covers setup, the test commands, how to add a provider, and the ground rules (never read credential files, never show an unknown value as zero, label manual values). Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Use the issue and pull request templates, and keep personal details, tokens and real usage data out of issues and screenshots.

## Licensing

The project is released under the [MIT License](LICENSE). Copyright © 2026 AJACE Holdings LLC.

Third-party packages keep their own licenses. `THIRD-PARTY-NOTICES.txt` in the installer reproduces the licenses of the packages bundled into the dashboard; the server's packages keep their license files inside `node_modules\`, and the license of the bundled Node.js runtime is in `node-LICENSE.txt`. The full dependency license inventory, and what ships with the installer, is in [docs/LICENSING.md](docs/LICENSING.md).

Claude, ChatGPT, Codex, Gemini, Antigravity, Grok, xAI and Tailscale are trademarks of their respective owners. This project uses only their official command-line tools. Some of the interfaces it reads from them are labeled experimental or are not formally documented by the provider (see [docs/PROVIDERS.md](docs/PROVIDERS.md)), so the app parses them strictly and shows nothing rather than guess.

## Releases

**1.0.0-beta.13 is the current release**, a pre-release: expect rough edges, and please report them (see [Help, bug reports and feature requests](#help-bug-reports-and-feature-requests)). Download it from the [Releases page](https://github.com/TechALynch/ai-bucket-monitor/releases). 1.0.0-beta.11 was the first public release (1.0.0-beta.1 to beta.10 were prepared but never published). The changes are recorded in [CHANGELOG.md](CHANGELOG.md), and the release notes are in [docs/releases/v1.0.0-beta.13.md](docs/releases/v1.0.0-beta.13.md).

Releases are built by a GitHub Actions workflow from a version tag, and only ever as a **draft** that a person reads and publishes by hand. Each release contains:

- `AIBucketMonitor-Setup-<version>.exe`, the Windows installer;
- `SHA256SUMS.txt`, to check the download;
- an SPDX software bill of materials for the dependency tree;
- build-provenance attestations. Verify them with `gh attestation verify <file> --repo TechALynch/ai-bucket-monitor`.

The installer is **unsigned** unless a code-signing certificate is configured for the release. The maintainer states in the release notes which it is ([docs/RELEASING.md](docs/RELEASING.md)), and the build run's summary records it. Do not treat an unsigned installer as verified: compare its SHA-256 with `SHA256SUMS.txt`. The full procedure is in [docs/RELEASING.md](docs/RELEASING.md).

## Security reporting

Report a vulnerability privately with GitHub's **Report a vulnerability** button (**Security → Advisories**) on this repository, or by e-mail to **admin@ajaceholdings.com** (subject "Security report: AI Bucket Monitor"). If neither works for you, open an issue with the **Security question or hardening idea** form that asks for a private contact, and leave out the details. Include the steps to reproduce and the version or commit you tested. Please do not post exploit details publicly before there is a fix. The threat model and a list of everything the app runs are in [SECURITY.md](SECURITY.md).
