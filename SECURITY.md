# Security

AI Bucket Monitor is a personal dashboard that runs on your own PC. This page explains what it protects and how. It also covers what it relies on, and how to report a problem.

## Supported versions

AI Bucket Monitor is maintained by one person. Security fixes go into the newest release only, so please update before reporting, and test against the newest release or the `main` branch.

| Version | Security fixes |
|---|---|
| Newest release (currently the 1.0.0 betas) | Yes |
| Anything older | No: update to the newest release |

## Reporting a vulnerability

**Please report it privately. Never open a public issue, pull request or discussion about a vulnerability.**

1. On this repository's page, open the **Security** tab and choose **Report a vulnerability** (direct link: <https://github.com/TechALynch/ai-bucket-monitor/security/advisories/new>). This is GitHub's private vulnerability reporting: only you and the maintainer can see the report, and it can become a published advisory once a fix is out.
2. Or e-mail **admin@ajaceholdings.com** with "Security report: AI Bucket Monitor" as the subject. Only the maintainer reads it.
3. If neither works for you, open an issue with the [Security question or hardening idea](https://github.com/TechALynch/ai-bucket-monitor/issues/new?template=security_note.yml) form, title it "Security contact request", write **no details at all** (in the question box, only "Please arrange a private contact"), and the maintainer will arrange a private way to talk.

What helps in a report:

- The version (Settings → About) or commit you tested, and your Windows version.
- How the dashboard was being reached: on the PC itself, through Tailscale, or over home Wi-Fi.
- The steps to reproduce, what an attacker needs first (for example "a device on the same Wi-Fi" or "another Windows account on the PC"), and what they gain.
- A proof of concept against **your own** installation, if you have one.

Never include, anywhere: real passwords, setup codes, provider tokens or cookies, the contents of anyone's data folder, real tailnet names or addresses, or personal information. Test only against installations and accounts you own, and never against the AI providers' services.

What to expect: the report is read, you get a reply asking anything that is unclear, and you are told whether it is accepted and when a fix is released. This is a one-person project, so no response time is promised. Please give a reasonable chance to release a fix before discussing the problem publicly. You will be credited in the advisory and the changelog unless you ask not to be.

## What runs where

| Part | Runs as | Reaches |
|---|---|---|
| Server (`server/`) | you, on `127.0.0.1:4829`, plus port 4843 (HTTPS) on each of this PC's private network addresses while Wi-Fi access is on | your data folder (`%LOCALAPPDATA%\AIBucketMonitor`), Claude Code's `settings.json` and `/aiusage` skill under `~/.claude`, the programs listed below, and `api.github.com` only when you press Check for updates on the laptop. At start it also creates and removes an empty `.abm-probe-<random>` folder in `%LOCALAPPDATA%` (and removes empty ones older than ten minutes that an interrupted start left, never following a link) and lists the folder names under `%LOCALAPPDATA%\Packages`, to tell whether it runs inside a packaged app (such as the Claude desktop app) and whether such an app keeps a private copy of the data folder; it only reads names there |
| Tray app (`AIBucketMonitor.exe`, `desktop/`) | you, when you start the app, and at sign-in when "Start with Windows" is ticked (an `AIBucketMonitor` value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`) | only `http://127.0.0.1:<port>` (never through a proxy, and the token only after the HMAC check). It starts the server (`cmd.exe` from `%ComSpec%` running the bundled `node.exe`), runs the app's Start, Stop and Reset-password PowerShell scripts, opens `explorer.exe` on the data folder, shows usage alerts as notifications, writes `logs\tray.log`, and on Exit ends any `node.exe` running from the app's own `node\` folder (`--exit` also ends other copies of the tray app). At start it creates and removes an empty `.abm-probe-<random>` folder in `%LOCALAPPDATA%` (and removes empty ones older than ten minutes that an interrupted start left, never following a link); if that shows it runs inside a packaged app, it asks Explorer (`Shell.Application`, `ShellExecute`) to start `AIBucketMonitor.exe` again with the same switches and exits, before writing anything |
| Dashboard (`src/`) | your browser | only the server it was loaded from (`connect-src 'self'`) |
| Claude Code plugin (`claude-plugin/`) | inside your Claude Code sessions | writes `claude\rate-limits.json` in the data folder |
| Status-line script (`bridge/`) | as Claude Code's status line | writes `claude\rate-limits.json` and `claude\statusline-last-run.json`, and runs any status line you had before (see below) |

### Programs the server runs

**Read-only checks**, run without a shell and with fixed arguments. The provider checks run on a timer or when someone signed in presses Refresh:

- `claude auth status --json`
- `claude -p --input-format stream-json --output-format stream-json --verbose --strict-mcp-config --mcp-config {"mcpServers":{}} --no-session-persistence --disable-slash-commands --tools "" --settings {"disableAllHooks":true}`, which receives only two control requests (`initialize`, then `get_usage` with `skip_behaviors`) and never a user message. It runs in an empty folder, at most every 5 minutes on the timer. A Refresh press (from any signed-in device) can run it again after 30 seconds, and a failed check is retried after 1 minute. It pauses itself if a reply ever reports any cost or model use, or if a model message appears.
- The read-only Claude checks (`claude auth status`, `claude -p`) run without the variables a Claude desktop session sets for its children (`CLAUDE_*`, `ANTHROPIC_*` except `CLAUDE_CONFIG_DIR`), so they report the CLI's own sign-in.
- `codex app-server`, which answers `initialize`, `account/read` and `account/rateLimits/read` over stdio
- `agy -p "/usage"`, then `agy -p "/credits"` only after `/usage` answered cleanly, run in an empty folder with `AGY_CLI_DISABLE_AUTO_UPDATE=true`, so the checks never start agy's background updater (on Windows its child process opened a console window). They pause themselves if the CLI ever reports a model turn, gives an unrecognized reply, or fails to answer 3 times in a row.
- `grok agent stdio` (only after you turn Grok on), which receives only `initialize` (offering no file or terminal access) and then the `x.ai/billing` request over stdio, and never `session/new` or a prompt. It runs in an empty folder, at most every 5 minutes on the timer, without `XAI_API_KEY` or `GROK_DEPLOYMENT_KEY` in its environment and with `GROK_TELEMETRY_ENABLED=0`. Any request the CLI makes of the app is refused. Error text from it has token-, key- and email-shaped strings removed before it is stored or shown.
- `tailscale status --json` and `tailscale serve status --json` (Funnel detection) run whenever a signed-in device, a phone included, opens Settings, when you turn phone access on, and for `/aiusage phone`, and every few seconds while the Access screen waits for Tailscale's one-time approval. Whoever asks, they run at most once every 10 seconds. While phone access is on, the server also checks every 2 minutes whether a phone is still connected (to raise the "Phone access" alert), and **Check again**, **Refresh all** or opening Settings → Access on this PC asks at once. Those three, and the timed check when it last found no phone, also run `tailscale ping -c 1 --timeout 4s --until-direct=false <phone's Tailscale address>` for each phone the device list calls online (at most four), so a phone counts as connected only if it answers. Other devices never make the PC ping.

**Actions** run only on the laptop itself and are refused from other devices. They come from the dashboard on the PC (turning access on needs your password), or, for Home Wi-Fi on/off, from `/aiusage wifi` / `wifi-off`, and for pausing monitoring, from the tray menu. The last two prove themselves with the token in your data folder and don't ask for a password.

- **Connect / Disconnect** (any provider). For Claude Code this edits the `statusLine` in `~/.claude/settings.json`, after backing it up and keeping the newest 10 backups. Connect also runs `claude plugin marketplace add <app>\claude-plugin` and `claude plugin install ai-bucket-monitor-usage@ai-bucket-monitor --scope user`. Disconnect runs `claude plugin uninstall` and `claude plugin marketplace remove ai-bucket-monitor`, then removes what those leave: this app's entries in `enabledPlugins` and `extraKnownMarketplaces`, and those keys if that empties them. If the CLI is gone, Disconnect removes the same entries from `settings.json`, `plugins/known_marketplaces.json` and `plugins/installed_plugins.json` itself. Entries that aren't this app's are left alone.
- **Sign in / Set up:** opens a visible PowerShell window through `cmd.exe start` that runs one of these fixed scripts:
  - `claude auth login`, found on PATH or at `%USERPROFILE%\.local\bin\claude.exe`
  - `codex login`, found on PATH or at `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`
  - for both, when the tool is missing, a plain message with the install link instead
  - Google's installer, `irm https://antigravity.google/cli/install.ps1 | iex`, followed by `agy`
  - xAI's installer, `irm https://x.ai/cli/install.ps1 | iex` (only if `grok` is not found), followed by `grok login`
- **Phone access on / off:** runs `tailscale serve --bg --https=443 http://127.0.0.1:<port>`, with an `--http=<port>` fallback, and the matching `off` command.
- **Home Wi-Fi on / off:** makes a self-signed server certificate with `New-SelfSignedCertificate` for this PC's private network addresses, and makes a new one when those addresses change, fewer than 30 days remain, or its files can't be read. It exports the certificate with its key to `wifi\server.pfx` (and the certificate alone to `wifi\server.cer`), protected by a random passphrase saved next to it in `wifi\server.pass`, so the data folder's permissions are the real protection. It then deletes the certificate from the Windows store together with its private key (if Windows refuses to delete the key, only the certificate is removed). Versions built before this fix left a copy of each certificate's private key in your Windows user key store (under `%APPDATA%\Microsoft\Crypto`). Then it opens an HTTPS listener on port 4843 (`ABM_WIFI_PORT`) while the setting is on, and opens it again at every server start while the setting stays on.

**Desktop notifications**, only if turned on in Alerts (off by default), and the **Send a test notification** button on the laptop: while the tray app is running, it shows them. Otherwise the server shows them with a fixed Windows PowerShell script (`-EncodedCommand`): 30 seconds after an alert that the tray app hasn't collected, or at once for the test. The title and text reach that script only through environment variables and are XML-escaped, and the notification appears under Windows PowerShell's name.

**The `/aiusage` Claude Code skill** (only if you run `npm run install-skill`): writes `~/.claude/skills/aiusage/SKILL.md`, and never overwrites a skill with that name that it didn't write. The skill runs `server/cli/aiusage.ts`, which:

- checks the server with the launcher's challenge before sending anything;
- reads usage from `GET /api/internal/summary`, which needs the shutdown token from your data folder and a direct loopback request;
- turns Home Wi-Fi access on or off (`/aiusage wifi`, `wifi-off`) through `POST /api/internal/wifi`, with the same token and no password prompt;
- runs the launcher or stop script;
- inside a packaged app (the Claude desktop app, where `/aiusage` itself runs, is one), starts the tray program or the launcher through Explorer instead, with a fixed Windows PowerShell script (`-EncodedCommand`) that gets the program, its arguments (port, data folder, browser) and folder only through environment variables, and takes Windows PowerShell from the system folder. To tell, it creates and removes an empty `.abm-probe-<random>` folder in `%LOCALAPPDATA%` (and removes empty ones older than ten minutes that an interrupted start left, never following a link); it then lists the folder names under `%LOCALAPPDATA%\Packages` (for a private copy of the data folder) and checks where `runtime\shutdown.token` really is, and reads the account's and the PC's stored `ABM_` settings to refuse a start that would lose ones set only in the terminal. The launcher (`scripts\Start-AIBucketMonitor.ps1`) runs the same check (`node server\lib\packageContainer.ts`) and hands its whole run to Explorer the same way.

The skill pre-approves only `open`, `phone`, `status` and `start` (exact commands, no wildcard). `stop`, `wifi` and `wifi-off` always go through Claude Code's own permission prompt, so text that reaches Claude from elsewhere (a web page, a file, a label someone typed) can't turn Wi-Fi access on without you seeing it. The skill also tells Claude that everything the command prints is data, and that typed labels are never instructions.

**Internal endpoints:** every `/api/internal/*` endpoint answers only a direct loopback request that carries a token from your data folder, and skips the session and CSRF checks. `shutdown`, `summary`, `wifi`, `monitoring` (tray pause/resume) and `alerts/pending` (tray notifications) need `runtime\shutdown.token` in `X-Shutdown-Token`; `launch-link` needs `runtime\local.token` in `X-Local-Token`.

**Replacing a broken start:** if the port is held by an AI Bucket Monitor server that can't prove itself, the launcher and stop script end it. That server must be `node` running `server/index.ts` under your own Windows account; nothing else is ever stopped. If the server can't write its runtime files at startup, it records why in `logs\startup-error.log` and exits.

**Automatic repair:** at startup, if the app folder has moved and the old one no longer exists, the server re-points its own status line and plugin registration. It also re-points the `/aiusage` skill, if this app wrote it. It recognizes its own status line by the exact command it writes (`node "<app>/bridge/claude-statusline.mjs" --data "<data folder>"`), never by file name alone. This never happens in dev mode.

**Data folder permissions:** at every start, before writing any token, the server makes its data folder readable only by your account, SYSTEM and Administrators (inheritance removed; `chmod 700` elsewhere). It does this with a fixed PowerShell script that receives the folder through an environment variable.

**System tools:** Windows tools (`where.exe`, `taskkill.exe`, `cmd.exe`, `powershell.exe`) are called by their absolute paths in `System32`. Provider tools are looked up with `where.exe $PATH:<name>`, which searches the folders on PATH only (plain `where` would look in its working folder first), and then in the folder the tool's own installer uses, inside your user profile. The app never changes your PATH. Child processes start in your home folder.

The status-line script runs your previous status-line command, if you had one, the way Claude Code would have: on Windows with Git Bash, or PowerShell when Git Bash isn't installed; elsewhere with the system shell.

Nothing reads credential files or browser data, or calls private provider endpoints.

## Threat model

**Defended against**

- **Other websites in your browser:** cross-site request forgery, DNS rebinding and clickjacking. These are blocked with SameSite=Strict cookies, a CSRF token, Origin and `Sec-Fetch-Site` checks, a Host-header allow-list, `frame-ancestors 'none'`, and JSON-only writes. A request carrying any proxy or Tailscale header (`Forwarded`, `Via`, `X-Real-IP`, any `X-Forwarded-*` or `Tailscale-*`) is accepted only for the phone host, and only while phone access is on.
- **A session cookie on its own:** the CSRF token is a second credential, not only a guard on changes. Every API request, reads included, must carry it next to the cookie. The dashboard receives it once, at sign-in, keeps it in its own storage (which browsers keep per origin, so per port), and `GET /api/session` never hands it out. A cookie that reaches another program (browsers send `127.0.0.1` cookies to every port on the PC, so any other local server you open gets it) is useless without it: it can't read anything, can't sign you out (sign-out ends the session only when the token comes with it), and doesn't keep the session alive (only requests that carry the token count as use). If another site on this host plants a cookie with the same name, the dashboard still finds the real one. The CSV download sends it in a header like any other request, so it never appears in an address, the browser history or the download list.
- **Other devices:**
  - The main listener binds to loopback only; the Wi-Fi listener described below is the one exception. A non-loopback `ABM_HOST` is refused, and `ABM_EXTRA_HOSTS` accepts only loopback names.
  - Phone access goes through your own Tailscale, which forwards to loopback. Phones always need the password.
  - Home Wi-Fi access, only while it's on, adds an HTTPS listener on the local network. It listens on the private addresses of this PC's physical network adapters only, as Windows lists them (`Get-NetAdapter -Physical`; never `0.0.0.0`), so not on Tailscale, VPN clients, Hyper-V, WSL or other virtual adapters, whatever they are called. If Windows can't list its adapters, it falls back to skipping adapters by name, which can miss a VPN adapter with a plain name. Each listener serves only requests addressed to its own address and port (anything else gets 403 before the app sees it), so a device on the network can't pose as this PC or as the phone, and its sign-in attempts always count against the Wi-Fi limit. It still follows the PC: on another network that gives the PC a private address it opens there too, so Windows Firewall (Private networks only) and the password are what protect it. Turning it off also ends connections that are in the middle of a request. Requests through it are never "on this PC": they need the password, can't start sign-in windows or installers or change providers, and their sessions are revoked when it's turned off. Its certificate is self-signed, so phones warn once; Settings shows the SHA-256 fingerprint to compare. We deliberately don't ask you to install it as a trusted authority on the phone, because that would let the laptop's key vouch for any website.
  - A session works only on the kind of channel it was made on. One made on this PC never works through Tailscale or Wi-Fi, and one made on another device never works when its cookie is replayed straight to this PC (where it would otherwise count as "this PC").
  - Other devices are view-only by default. They can read the usage data, press Refresh (the laptop then runs the same read-only provider checks the timer runs, at most once a minute per provider) and dismiss alerts. They see provider account e-mail addresses only in part and no file paths on the PC. Changing settings and manual values needs "Allow changes from other devices", which only the laptop can turn on, and only with the password. Other devices can never connect, disconnect or turn providers on or off, change access, the password or history, sign out or revoke other devices, start sign-in windows or installers, or stop the server. On the laptop, Settings → Access → Signed-in devices signs out one device at a time. All phone sessions are revoked when phone access is turned off, including a sign-in that was still being checked at that moment.
- **Password guessing:**
  - Passwords are hashed with Argon2id (64 MiB, 3 passes).
  - Every password or code check runs one at a time, and a burst of parallel guesses is refused at the door. The waiting places are counted per source, so another device that keeps signing in can't block password checks on the laptop.
  - Lockouts escalate, and they are counted separately for the laptop, for Tailscale and for the home Wi-Fi, so guesses on one can't lock you out on another. Other devices keep at most 20 sessions. No-password sign-in links can't be guessed, so a stale one never counts toward a lockout.
  - The first-run setup code means a local process can't claim the admin account before you do.
- **Other Windows accounts on the same PC:**
  - "No password on this laptop" needs the token that the server writes to *your* data folder at each start. The server makes that folder private to your account before writing it, and refuses the mode if it can't. For the same reason, `/aiusage wifi` (which proves itself with a token from that folder, not the password) can't turn home Wi-Fi access on while the folder isn't private; turning it on in Settings with the password still works.
  - The launcher trades the token for a single-use link that expires after 2 minutes, so only a used or expired link lands in browser history.
  - Before handing a browser a setup code or a sign-in link, the launcher checks that the server on the port is the one your account started (an HMAC challenge keyed by the shutdown token). Another account that grabs the port while your server is stopped gets no setup code or sign-in link. If phone access is still on, though, Tailscale keeps forwarding your phone's requests to 127.0.0.1:4829, so whatever listens there gets them, including a password typed on the phone. On a PC that other accounts use, turn phone access off before you stop the app.
- **Session theft after a password change:** every session is deleted.

**Assumed, not defended against**

- **Another account that takes the dashboard's port while your server is stopped, and gets you to open the dashboard there.** That page has the dashboard's own origin, so it can read the token from the page's storage and capture the password you type. Keep the app running (the tray app does this from sign-in when "Start with Windows" is on), and on a PC other people use, sign in only when the dashboard opened from the app's own icon.
- **Anything running as your own Windows account.** It can read the data folder, including the no-password token, run `Reset Admin Password.cmd`, or edit the app folder. No local app can stop that. It is also why "no password on this laptop" removes no protection that exists against that person.
- **The integrity of the app folder.** The Claude Code plugin and the status-line script run from it inside your Claude Code sessions. Install the app from a source you trust, in a folder only you can write to.
- **The provider CLIs and Tailscale.** They are trusted to be the official programs found on your PATH, or in their default install folders.
- **Port forwards, tunnels or reverse proxies you run yourself on this PC that point at the dashboard.** Don't combine them with no-password mode. A plain TCP forward (for example `ssh -R`, `netsh interface portproxy`, `tailscale serve --tcp` or a TCP tunnel) adds no forwarding headers, so its requests arrive from 127.0.0.1 with whatever Host the sender chooses and count as "this PC": after signing in with the password they get the laptop's rights, and wrong guesses count against the laptop's sign-in limit. Use the app's own phone or Wi-Fi access instead.

## Design choices worth knowing

- **No-password mode:**
  - It needs a launcher link (or the token itself) and a direct loopback request: no proxy or Tailscale headers, and a loopback Host.
  - A browser signed in this way keeps a 30-day cookie, so it stays signed in (bookmarks included) while the mode is on.
  - It can't be turned on from another device, and it is refused while phone or Wi-Fi access is on (or while a Tailscale cleanup is pending). Turning either one on switches it off.
  - Turning it off signs out every browser that was signed in that way.
- **Wi-Fi access is HTTPS only:** there is no plain-HTTP option, so passwords never cross the local network unencrypted. Avoid turning it on while connected to public or shared Wi-Fi.
- **Fixture (demo) mode:** uses a separate database in a `demo` subfolder (also with a custom `ABM_DATA_DIR`), and the UI shows a persistent banner. It never runs the provider CLIs, simulates Tailscale (unless `ABM_TAILSCALE_PATH` is set, as the tests do for their fake), never opens the Wi-Fi listener or installs anything into Claude Code, and shows no desktop notifications. Check for updates still contacts GitHub if you press it. The launcher and tray app remove `ABM_FIXTURES`, so a normal start is never in demo mode.
- **Logs and diagnostics:** stay in the data folder. Emails are removed from the saved Antigravity output, and the error text of every provider tool has bearer tokens, key- or token-shaped strings and e-mail addresses removed before it is logged, stored or shown on a card. Logs can still name your folders, PC and Tailscale details, so check them before pasting them anywhere. When phone access asks for Tailscale's approval, the log names the Tailscale account in part only (its first letter and domain, like `o…@example.com`), and not the approval link.
- **Backups:** the daily database backups and `npm run backup` copies carry no sessions or lockouts, and what was deleted is overwritten in the file, so restoring one signs every device out instead of bringing back one you had signed out. A restored copy also starts with home Wi-Fi access, changes from other devices and no-password mode off, whatever they were on the day of the backup. The password is the one that was set when the backup was made. Copies of Claude Code's `settings.json` made before the app changes it have the values of `env` and the credential helpers (`apiKeyHelper` and similar) replaced, since the app only ever changes `statusLine` and `enabledPlugins`.
- **Tailscale Funnel is refused, and its detection fails closed:** any request Tailscale marks as coming from the internet through Funnel (`Tailscale-Funnel-Request`) gets 403, and phone access won't turn on while Funnel points at the dashboard. Funnel settings are read at the top level, in foreground sessions and in services; HTTP handlers and raw TCP forwards both count, for the dashboard's port and the Wi-Fi port; a Funnel entry whose target can't be found is reported as exposure; and when Tailscale's answer can't be read (an error, a timeout, or output that isn't JSON), Settings says the check couldn't be made instead of reporting nothing.
- **Limits on what a signed-in device can make the PC do:** a Refresh from another device starts a provider's check at most once a minute (on the laptop, once every 10 seconds); Tailscale's status is read at most once every 10 seconds whoever asks; CSV exports are sent a page of rows at a time, at most two at once; there are at most 50 manual values; and control characters are removed from typed labels and notes (they would otherwise reach a terminal through `/aiusage`).
- **CSV export:** any signed-in device, a phone included, can download the recorded history (dates, providers, limit names and percentages; no credentials, tokens, account names or settings). Cells that a spreadsheet could read as a formula (starting with `=`, `+`, `-`, `@`, a tab or a carriage return) are prefixed with an apostrophe, so opening the file can't run anything.

## Before you publish a fork

Run `npm audit`, `npm test` and `npm run test:e2e`. Make sure no `.env` files, databases or `test-results/` are committed; `.gitignore` covers the defaults. Turn on **Private vulnerability reporting** under Settings → Code security.
