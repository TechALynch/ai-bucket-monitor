# Security

AI Bucket Monitor is a personal dashboard that runs on your own PC. This page explains what it protects and how. It also covers what it relies on, and how to report a problem.

## Reporting a vulnerability

Report security problems privately with GitHub's **Report a vulnerability** button (Security → Advisories) on this repository. If that button is missing, open an issue that asks for a private contact, and leave out the details. Please include the steps to reproduce and the version or commit you tested.

## What runs where

| Part | Runs as | Reaches |
|---|---|---|
| Server (`server/`) | you, on `127.0.0.1:4829` only | your data folder (`%LOCALAPPDATA%\AIBucketMonitor`), and the programs listed below |
| Dashboard (`src/`) | your browser | only the server it was loaded from (`connect-src 'self'`) |
| Claude Code plugin (`claude-plugin/`) | inside your Claude Code sessions | writes `claude\rate-limits.json` in the data folder |
| Status-line script (`bridge/`) | as Claude Code's status line | writes `claude\rate-limits.json` and `claude\statusline-last-run.json`, and runs any status line you had before (see below) |

### Programs the server runs

**Read-only checks**, run on a timer or when someone signed in presses Refresh, without a shell and with fixed arguments:

- `claude auth status --json`
- `claude -p --input-format stream-json --output-format stream-json --verbose --strict-mcp-config --mcp-config {"mcpServers":{}} --no-session-persistence --disable-slash-commands --tools ""`, which receives only two control requests (`initialize`, then `get_usage` with `skip_behaviors`) and never a user message. It runs in an empty folder, at most every 5 minutes. It pauses itself if a reply ever reports any cost or model use, or if a model message appears.
- Claude Code commands run without the variables a Claude desktop session sets for its children (`CLAUDE_*`, `ANTHROPIC_*` except `CLAUDE_CONFIG_DIR`), so they report the CLI's own sign-in.
- `codex app-server`, which answers `initialize`, `account/read` and `account/rateLimits/read` over stdio
- `agy -p "/usage"`, then `agy -p "/credits"` only after `/usage` answered cleanly, run in an empty folder. They pause themselves if the CLI ever reports a model turn, gives an unrecognized reply, or fails to answer 3 times in a row.
- `tailscale status --json`

**Actions**, run only when you press the button on the laptop itself. They are refused from other devices.

- **Connect / Disconnect** (any provider). For Claude Code this edits the `statusLine` in `~/.claude/settings.json`, after backing it up and keeping the newest 10 backups. It also runs `claude plugin marketplace add|remove` and `claude plugin install|uninstall` for `ai-bucket-monitor-usage@ai-bucket-monitor`.
- **Sign in / Set up:** opens a visible PowerShell window through `cmd.exe start` that runs one of these fixed scripts:
  - `claude auth login`
  - `codex login`
  - Google's installer, `irm https://antigravity.google/cli/install.ps1 | iex`, followed by `agy`
- **Phone access on / off:** runs `tailscale serve --bg --https=443 http://127.0.0.1:<port>`, with an `--http=<port>` fallback, and the matching `off` command.
- **Home Wi-Fi on / off:** makes (once, and again only if the laptop's address changes) a self-signed server certificate with `New-SelfSignedCertificate` for this PC's private network addresses. It exports it with its key to a passphrase-protected PFX in the data folder and removes it from the Windows certificate store. Then it opens an HTTPS listener on port 4843 (`ABM_WIFI_PORT`) while the setting is on.

**The `/aiusage` Claude Code skill** (only if you run `npm run install-skill`): writes `~/.claude/skills/aiusage/SKILL.md`, and never overwrites a skill with that name that it didn't write. The skill runs `server/cli/aiusage.ts`, which:

- checks the server with the launcher's challenge before sending anything;
- reads usage from `GET /api/internal/summary`, which needs the shutdown token from your data folder and a direct loopback request;
- runs the launcher or stop script.

**Replacing a broken start:** if the port is held by an AI Bucket Monitor server that can't prove itself, the launcher and stop script end it. That server must be `node` running `server/index.ts` under your own Windows account; nothing else is ever stopped. If the server can't write its runtime files at startup, it records why in `logs\startup-error.log` and exits.

**Automatic repair:** at startup, if the app folder has moved and the old one no longer exists, the server re-points its own status line and plugin registration. It also re-points the `/aiusage` skill, if this app wrote it. It recognizes its own status line by the exact command it writes (`node "<app>/bridge/claude-statusline.mjs" --data "<data folder>"`), never by file name alone. This never happens in dev mode.

**Data folder permissions:** at every start, before writing any token, the server makes its data folder readable only by your account, SYSTEM and Administrators (inheritance removed; `chmod 700` elsewhere). It does this with a fixed PowerShell script that receives the folder through an environment variable.

**System tools:** Windows tools (`where.exe`, `taskkill.exe`, `cmd.exe`, `powershell.exe`) are called by their absolute paths in `System32`. Child processes start in your home folder.

The status-line script runs your previous status-line command, if you had one, the way Claude Code would have: on Windows with Git Bash, or PowerShell when Git Bash isn't installed; elsewhere with the system shell.

Nothing reads credential files or browser data, or calls private provider endpoints.

## Threat model

**Defended against**

- **Other websites in your browser:** cross-site request forgery, DNS rebinding and clickjacking. These are blocked with SameSite=Strict cookies, a CSRF token, Origin and `Sec-Fetch-Site` checks, a Host-header allow-list, `frame-ancestors 'none'`, and JSON-only writes. A request carrying any proxy or Tailscale header (`Forwarded`, `Via`, `X-Real-IP`, any `X-Forwarded-*` or `Tailscale-*`) is accepted only for the phone host, and only while phone access is on.
- **Other devices:**
  - The server binds to loopback only. A non-loopback `ABM_HOST` is refused, and `ABM_EXTRA_HOSTS` accepts only loopback names.
  - Phone access goes through your own Tailscale, which forwards to loopback. Phones always need the password.
  - Home Wi-Fi access, only while it's on, adds an HTTPS listener on the local network. It accepts only this PC's own private addresses as Host. Requests through it are never "on this PC": they need the password, can't run programs or change providers, and their sessions are revoked when it's turned off. Its certificate is self-signed, so phones warn once; Settings shows the SHA-256 fingerprint to compare. We deliberately don't ask you to install it as a trusted authority on the phone, because that would let the laptop's key vouch for any website.
  - Phones can't run programs on the laptop, connect or disconnect providers, turn phone access on or off, or stop the server. All phone sessions are revoked when phone access is turned off, including a sign-in that was still being checked at that moment.
- **Password guessing:**
  - Passwords are hashed with Argon2id (64 MiB, 3 passes).
  - Every password or code check runs one at a time, and a burst of parallel guesses is refused at the door.
  - Lockouts escalate, and they are counted separately for the laptop and for relayed (tailnet) requests, so a tailnet device can't lock you out at the laptop. No-password sign-in links can't be guessed, so a stale one never counts toward a lockout.
  - The first-run setup code means a local process can't claim the admin account before you do.
- **Other Windows accounts on the same PC:**
  - "No password on this laptop" needs the token that the server writes to *your* data folder at each start. The server makes that folder private to your account before writing it, and refuses the mode if it can't.
  - The launcher trades the token for a single-use link that expires after 2 minutes, so only a used or expired link lands in browser history.
  - Before handing a browser a setup code or a sign-in link, the launcher checks that the server on the port is the one your account started (an HMAC challenge keyed by the shutdown token). Another account that grabs the port while your server is stopped gets nothing.
- **Session theft after a password change:** every session is deleted.

**Assumed, not defended against**

- **Anything running as your own Windows account.** It can read the data folder, including the no-password token, run `Reset Admin Password.cmd`, or edit the app folder. No local app can stop that. It is also why "no password on this laptop" removes no protection that exists against that person.
- **The integrity of the app folder.** The Claude Code plugin and the status-line script run from it inside your Claude Code sessions. Install the app from a source you trust, in a folder only you can write to.
- **The provider CLIs and Tailscale.** They are trusted to be the official programs found on your PATH, or in their default install folders.
- **Port forwards, tunnels or reverse proxies you run yourself on this PC that point at the dashboard.** Don't combine them with no-password mode.

## Design choices worth knowing

- **No-password mode:**
  - It needs a launcher link (or the token itself) and a direct loopback request: no proxy or Tailscale headers, and a loopback Host.
  - A browser signed in this way keeps a 30-day cookie, so it stays signed in (bookmarks included) while the mode is on.
  - It can't be turned on from another device, and it is refused while phone or Wi-Fi access is on (or while a Tailscale cleanup is pending). Turning either one on switches it off.
  - Turning it off signs out every browser that was signed in that way.
- **Wi-Fi access is HTTPS only:** there is no plain-HTTP option, so passwords never cross the local network unencrypted. Avoid turning it on while connected to public or shared Wi-Fi.
- **Fixture (demo) mode:** uses a separate database in a `demo` subfolder (also with a custom `ABM_DATA_DIR`), and the UI shows a persistent banner.
- **Logs and diagnostics:** stay in the data folder. Emails are removed from the saved Antigravity output.

## Before you publish a fork

Run `npm audit`, `npm test` and `npm run test:e2e`. Make sure no `.env` files, databases or `test-results/` are committed; `.gitignore` covers the defaults. Turn on **Private vulnerability reporting** under Settings → Code security.
