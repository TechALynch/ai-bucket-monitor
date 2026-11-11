# Privacy

AI Bucket Monitor is a program that runs on your own PC. This page lists every data flow it has, what it stores and where, and how to delete it.

Related pages: [ARCHITECTURE.md](ARCHITECTURE.md), [PROVIDERS.md](PROVIDERS.md), [REMOTE-ACCESS.md](REMOTE-ACCESS.md), [../SECURITY.md](../SECURITY.md).

## The short version

- **AJACE Holdings LLC operates no server that receives your data.** The app has no account system with us, no cloud sync, no telemetry, no analytics and no crash reporting. There is nothing to sign up for and nothing is uploaded to the publisher.
- The app itself makes **no outbound network requests**, with one optional exception: an update check that runs only when you press its button and contacts GitHub (see [the table](#what-leaves-your-pc)). Run from a source checkout, the launcher's first start also runs `npm ci`, which downloads the dependencies from the npm registry; the installed app already includes them.
- Your usage readings come from each provider's own official tool, which talks to that provider with its own sign-in. This app never reads, copies or sends your provider credentials.
- The dashboard loads nothing from the internet: no third-party scripts, fonts, images or trackers.
- Almost everything the app stores is in one folder on your PC, which you can delete. The exceptions are the changes it makes to Claude Code when you press Connect, and the "Start with Windows" entry (see [How to delete it](#how-to-delete-it)).

## What leaves your PC

| Flow | What is sent, and to whom | When | Initiated by | How to stop it |
|---|---|---|---|---|
| Claude usage check | Claude Code (`claude`), the official tool, fetches your plan usage from Anthropic using its own sign-in. This app sends it only the control requests `initialize` and `get_usage`, never a prompt, and receives the result. | About every 5 minutes while Claude monitoring is on and the `claude` command is signed in | The app's timer, or Refresh | Turn Claude monitoring off in Settings, or Disconnect Claude |
| Codex usage check | `codex app-server`, the official tool, reads your Codex limits from OpenAI with its own ChatGPT sign-in. Codex tells OpenAI that the client is AI Bucket Monitor (its name and version) | At your refresh interval (default 5 minutes, at least 2) | The app's timer, or Refresh | Turn OpenAI monitoring off in Settings |
| Antigravity usage check (optional, off by default) | `agy`, the official tool, reads quotas and credits from Google with its own sign-in | Only once you turn Gemini on: at your refresh interval, but never more often than every 10 minutes (Refresh can run it sooner) | The app's timer, or Refresh | Leave Gemini off (the default), or turn it off again in Settings |
| Grok usage check (optional, off by default) | `grok agent stdio`, xAI's official CLI, reads your subscription's usage pool from xAI (`cli-chat-proxy.grok.com`) with its own grok.com sign-in. This app sends it only `initialize` and the `x.ai/billing` request, never a prompt. The CLI tells xAI its own version; the app runs it with `GROK_TELEMETRY_ENABLED=0`, and what else the CLI contacts on start (such as its own update check) is the CLI's behaviour | At your refresh interval, but never more often than every 5 minutes, and only after you turn Grok on | The app's timer, or Refresh | Turn Grok monitoring off in Settings |
| Provider sign-in | A visible terminal runs the provider's own `claude auth login` or `codex login`. For Gemini, it runs Google's official installer script (`install.ps1` from `antigravity.google`, downloaded by your own PowerShell, in a terminal you can read) if `agy` is not found, and then `agy`. For Grok, it runs xAI's official installer script (`install.ps1` from `x.ai`) if `grok` is not found, and then `grok login`. | Only when you press the sign-in or setup button on the PC | You | Do not press it |
| Claude Code connection | The app runs Claude Code's own `claude plugin marketplace add` (with a folder on your PC) and `claude plugin install`. What Claude Code itself contacts while doing that is Claude Code's behaviour, not this app's. | When you press Connect or Disconnect on the PC, and at startup if the app folder has moved and the old one is gone (it then re-registers its own plugin folder) | You, or the startup repair | Do not press it |
| Phone access over Tailscale | Your browser traffic between your phone and PC travels over your Tailscale network, which Tailscale encrypts. Tailscale's own services take part in connecting your devices and in HTTPS certificates for your tailnet name, as with any Tailscale use; that is governed by Tailscale's terms and privacy policy, not this project's. Turning on HTTPS certificates makes Tailscale publish the PC's machine name and tailnet name in public certificate-transparency logs | Only after you turn phone access on | You | Turn phone access off (see [REMOTE-ACCESS.md](REMOTE-ACCESS.md)) |
| Home Wi-Fi access | Traffic between a device on your network and your PC, over HTTPS. Does not leave your local network. | Only after you turn Wi-Fi access on | You | Turn Wi-Fi access off |
| Update check | One HTTPS `GET` to `https://api.github.com/repos/<owner>/<repo>/releases/latest`, or, on a pre-release version such as a beta, to `.../releases?per_page=30` (GitHub's "latest" leaves pre-releases out), where owner and repo come from the `repository` field in `package.json`. GitHub sees your IP address and a `User-Agent` of `AIBucketMonitor/<version>`, as for any web request. Nothing from your data is sent, nothing is downloaded or run, and the answer is cached for an hour. | Only when you press the update-check button | You | Do not press it |
| Links you click | The dashboard shows links to provider pages (below). Your browser opens them only when you click. | When you click | You | Do not click |
| `/aiusage` in Claude Code (optional) | The skill's output (usage figures, the phone and Wi-Fi links, the certificate fingerprint) becomes part of your Claude Code conversation, which Claude Code sends to Anthropic | Only when you run `/aiusage` | You | Don't install or use the skill |

### Every host named in the source

A search of `server/`, `src/`, `bridge/`, `claude-plugin/`, `shared/`, `index.html` and `public/` finds these hosts and no others. (The tray host in `desktop/` contacts only `127.0.0.1`.)

| Host | Why it appears |
|---|---|
| `api.github.com` | The update check, only on button press. |
| `github.com` | Links only, opened in your browser when you click them: the release page from the update check, and **Settings → Help & feedback** (issue forms, known issues, documentation, security policy). The app sends nothing. |
| `claude.ai`, `support.claude.com`, `code.claude.com` | Links: your Claude usage page, a help article, Claude Code install instructions. |
| `chatgpt.com`, `developers.openai.com`, `platform.openai.com` | Links: Codex usage dashboard, Codex install and pricing pages, API usage. |
| `gemini.google.com`, `support.google.com`, `one.google.com`, `aistudio.google.com`, `antigravity.google` | Links: Gemini app, usage-limit help, Google One AI activity, AI Studio limits, Antigravity docs and plans. `antigravity.google/cli/install.ps1` is also the installer the Gemini setup button runs in your terminal. |
| `grok.com`, `docs.x.ai`, `console.x.ai`, `x.ai` | Links: Grok's usage settings, the Grok usage FAQ and plan pages, Grok CLI install instructions, xAI API usage in the console (`console.x.ai/team/default/usage`). `x.ai/cli/install.ps1` is also the installer the Grok setup button runs in your terminal. The Grok CLI itself contacts `cli-chat-proxy.grok.com`; that host is not in this app's source. |
| `tailscale.com`, `login.tailscale.com` | A download link, and a link to your Tailscale DNS settings (`login.tailscale.com/admin/dns`), shown next to Tailscale's own "enable Serve" link, only when Tailscale itself returns one. |
| `www.w3.org`, `schemas.microsoft.com` | XML namespace names inside `public/favicon.svg` and `desktop/AIBucketMonitor.manifest`. They identify file formats and are never requested. |

No host belongs to AJACE Holdings LLC. The server code contains no HTTP client other than the update check. The dashboard's only network calls are to the server it was loaded from (`connect-src 'self'`).

How to repeat the check:

```
git grep -nE "https?://" -- server src bridge claude-plugin shared index.html public desktop ":(exclude)desktop/node-LICENSE.txt"
git grep -nE "\bfetch\b|node:https?|XMLHttpRequest|WebSocket|sendBeacon|WebRequest|HttpClient" -- server src bridge claude-plugin shared desktop
```

The first command leaves out `desktop/node-LICENSE.txt`, the Node.js license text, which names dozens of unrelated addresses. The second command should find the dashboard's same-origin `fetch` calls in `src/lib/`, the loopback `http` calls in `server/cli/aiusage.ts`, the HTTPS listener in `server/wifi.ts`, the update check in `server/updates.ts`, the tray host's request to `127.0.0.1` in `desktop/AIBucketMonitor.cs`, and a few unrelated matches (`app.fetch` handler names and a `sec-fetch-site` header check).

## What is never sent to the publisher or anyone else

(Your readings, history, settings, account e-mail (in part) and plan reach your other devices only if you turn on phone or Wi-Fi access and sign in there, including a CSV export downloaded on that device.)

- Your usage readings, history, settings and manual values.
- Your dashboard password, its hash, session tokens, the setup code and the local tokens.
- Your provider credentials. The app does not read `~/.claude/.credentials.json`, `~/.codex/auth.json`, `~/.grok/auth.json`, or any other credential file, and does not read browser cookies. It asks each provider's tool, which handles its own credentials.
- The email address and plan the provider tools report. They are shown on your dashboard and cached locally.
- Logs and diagnostics.
- Desktop notifications, if you turn them on (off by default), stay on this PC: alert titles and text (provider, limit, percentage used, reset time) are handed to Windows notifications, by the tray app or, as a fallback, under Windows PowerShell's name. Windows may show them on the lock screen and keeps them in the notification center.

## What is stored locally, and where

| What | Where | Notes |
|---|---|---|
| Admin password hash (Argon2id), hashed session tokens, sign-in throttle counters | `monitor.db` in the data folder | The password itself is never stored. |
| Settings, access settings, safety latches | `monitor.db` | |
| Last reading per provider, including the account email and plan the tool reported | `monitor.db` | Marked stale when old. |
| Usage history samples | `monitor.db` | A reading is kept when the value moved by 0.5 points or more, or 15 minutes after the last one. Kept for 90 days. |
| Daily history, alert log | `monitor.db` | One row per day and limit, kept for 400 days. Alerts keep the most recent 200. |
| Manual values | `monitor.db` | Only what you typed. |
| Claude readings from the plugin and status line | `claude\rate-limits.json` | Usage percentages, reset times and the Claude Code version. Nothing else from Claude Code's payload. |
| Your previous Claude status line | `claude\previous-statusline.json` | Saved so it can be chained and restored. |
| Copies of your Claude `settings.json` | `backups\claude-settings-<timestamp>.json` (newest 10) | Made before each change. They can contain whatever else is in that file, with the values of `env` and the credential helpers replaced. |
| Database backups | `backups\monitor-auto-<date>.db` (newest 7), `monitor-<timestamp>.db` from `npm run backup` | Contain everything in `monitor.db` except sessions and sign-in lockouts, with home Wi-Fi access, changes from other devices and no-password mode set to off. |
| Wi-Fi certificate and its key | `wifi\` | Only if you turned Wi-Fi access on. |
| Last Antigravity CLI output | `gemini\last-agy-output.json` | Email addresses removed. |
| Runtime tokens and process id | `runtime\` | Removed when the server stops. |
| First-run setup code | `setup-code.txt` | Removed after the password is created. |
| Logs | `logs\server.log`, `server.err.log`, `startup-error.log`, `tray.log` (the tray app) | Provider errors and events, with token-shaped strings and e-mail addresses removed from provider errors. Failed sign-ins and lockouts, with where they came from and never what was typed. Never your password or the setup code. When phone access waits for Tailscale's approval, the Tailscale account in part (first letter and domain). |
| When the status line last ran | `claude\statusline-last-run.json` | Time of the last run, whether rate limits were present, and the Claude Code version. |
| Claude Code settings changes | `~/.claude/settings.json` (`enabledPlugins` and `extraKnownMarketplaces`, and a `statusLine` entry when Node.js is on PATH), the plugin registration under `~/.claude/plugins` | Only after you press Connect. Disconnect restores your status line, and removes the plugin, its `ai-bucket-monitor` marketplace and this app's entries in those files. |
| The `/aiusage` skill | `~/.claude/skills/aiusage/SKILL.md` | Only if you run `npm run install-skill`. |
| Preferences in your browser | Local storage: your theme, whether "keep me signed in" is ticked, the Overview layout you chose (`abm.dashboardLayout`: card order, hidden and collapsed cards, hidden limits and any "show only" choice, as provider names and limit ids, never readings), and `abm.csrf`, the session's second sign-in token (removed when you sign out). Session storage: a single-use sign-in link while a page loads. A session cookie, `abm_session`. | Never leaves your browser except the cookie and `abm.csrf`, which go back to this server with every request. |

The data folder is `%LOCALAPPDATA%\AIBucketMonitor` unless `ABM_DATA_DIR` says otherwise. It is deliberately outside the app folder, because sync tools (OneDrive, Google Drive) can corrupt a live database and would upload data that should stay on this PC. At every start the app makes the folder readable only by your Windows account, SYSTEM and Administrators.

## How to delete it

1. **Undo what the app set up.** In the dashboard on the PC: Disconnect each provider you connected (this removes the Claude Code plugin and status line and restores the status line you had), turn off phone access and Wi-Fi access, and delete recorded history in Settings (this also clears the daily history and alert log). The daily database backups in `backups\` still hold up to 7 days of copies (plus any copies made with `npm run backup`) until they age out or you delete the data folder.
2. **Remove the skill**, if you installed it: `npm run install-skill -- --remove`.
3. **Stop the app:** choose **Exit** in the tray menu, or **Stop AI Bucket Monitor** in the Start menu (from source: `Stop AI Bucket Monitor.cmd`).
4. **Delete the data folder:** `%LOCALAPPDATA%\AIBucketMonitor`. This removes everything the app stores in that folder, including backups and the Wi-Fi certificate files. One thing lives elsewhere: "Start with Windows" adds an `AIBucketMonitor` value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`; untick it in the tray menu first (the uninstaller removes it too). Versions built before the Wi-Fi certificate fix also left a copy of each Wi-Fi certificate's private key in your Windows user key store (under `%APPDATA%\Microsoft\Crypto`). If you used the installer, uninstalling keeps this folder unless you tell the uninstaller to delete it, so delete it yourself if you did not.
5. **Delete the desktop icon and the app folder.**
6. **Browser:** clear the site data for the dashboard address (`127.0.0.1:4829`, and the tailnet or Wi-Fi address on other devices).
7. **Tailscale:** if the dashboard warned that it could not remove its forward, run `tailscale serve status` and remove it in Tailscale.

The provider tools keep their own data under their own policies. This app does not change that, and deleting this app's folder does not sign you out of them.

## How this differs from a hosted service

| | A hosted usage tracker | AI Bucket Monitor |
|---|---|---|
| Where it runs | The vendor's servers | Your PC |
| Where your readings are stored | The vendor's database | A SQLite file in your folder |
| How it gets your usage | Often by holding your provider sign-in or API key | Asks each provider's own installed tool; never holds provider credentials |
| What the vendor learns | Who you are, what you use, when | Nothing. There is no vendor server in the loop. |
| If the vendor shuts down | The service and your data go with it | It keeps running, as long as the provider tools' interfaces still work |
| Telemetry | Usually | None |

The trade-offs are real: it works only while your PC is on and the app is running, there is no cloud copy, and you are responsible for your own backups (the app keeps daily ones in the data folder) and for keeping the PC secure.
