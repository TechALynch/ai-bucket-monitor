# Architecture

This page describes how AI Bucket Monitor is put together and how data moves through it. It is written from the code in this repository.

Related pages: [PROVIDERS.md](PROVIDERS.md) (what each provider source reads), [PRIVACY.md](PRIVACY.md) (every data flow), [REMOTE-ACCESS.md](REMOTE-ACCESS.md) (phone and Wi-Fi access), [NOTIFICATIONS.md](NOTIFICATIONS.md) (alerts and desktop notifications), [DEVELOPMENT.md](DEVELOPMENT.md), [TESTING.md](TESTING.md), and [../SECURITY.md](../SECURITY.md) (threat model and the list of programs the app runs).

## In one paragraph

AI Bucket Monitor is one local Node.js server that runs on your Windows PC and listens on `127.0.0.1`. The one opt-in exception is home Wi-Fi access: while you have it on, the same process also runs an HTTPS listener on port 4843 that serves only requests addressed to the PC's private network addresses, behind the same password (see [REMOTE-ACCESS.md](REMOTE-ACCESS.md)). It asks each provider's own official command-line tool for your usage limits, keeps the answers in a SQLite database in your own data folder, and serves a React dashboard from the same process. It has no cloud component and no account system other than one local `admin` password. It makes no outbound network requests of its own, with one optional exception: the update check in Settings → About, which sends a single request to `api.github.com` only when you press its button (see [PRIVACY.md](PRIVACY.md)).

## Components

| Part | Where | What it does |
|---|---|---|
| Server entry | `server/index.ts` | Starts everything, in order (see [Startup and shutdown](#startup-and-shutdown)). |
| HTTP app | `server/app.ts` | A Hono app: request checks, the JSON API, and the built dashboard from `dist/`. |
| Access rules | `server/access.ts` | Who may reach the server and how: loopback, Tailscale, home Wi-Fi, no-password mode. Host and Origin allow-lists. Runs `tailscale` for phone access. |
| Wi-Fi listener | `server/wifi.ts` | An extra HTTPS listener on the local network, only while turned on. Makes its self-signed certificate with Windows PowerShell. |
| Authentication | `server/auth/password.ts`, `server/auth/store.ts` | Argon2id password hashing, sessions, sign-in throttling. |
| Monitor | `server/monitor.ts` | The scheduler. Calls each provider adapter when due, keeps the last reading, marks it stale or expired, records history. |
| Provider adapters | `server/providers/` | One adapter per provider (`claude.ts`, `openai.ts`, `gemini.ts`, `grok.ts`) plus their helpers and the demo-data adapter `fixtures.ts`. |
| Database | `server/db.ts` | `node:sqlite`, migrations, journal safety checks, daily backups. |
| Settings and manual values | `server/settings.ts` | User settings and clearly labeled manual entries. |
| Configuration | `server/config.ts` | Environment variables, ports, and the data-folder layout (`dataPaths`). |
| Process helpers | `server/lib/exec.ts`, `server/lib/scrub.ts` | Finds provider CLIs without a shell, runs them with timeouts, opens the sign-in terminal, makes the data folder private to your Windows account. `scrubSecrets` removes token-shaped strings and e-mail addresses from provider errors before they are logged, stored or shown. |
| Command-line tools | `server/cli/` | `aiusage.ts` (the `/aiusage` skill engine), `backup.ts`, `install-skill.ts`, `reset-password.ts`. |
| Shared types | `shared/types.ts` | The contract between server and UI. Unknown values are `null`, never zero. |
| Dashboard | `src/` | React 19 UI, built by Vite into `dist/`. |
| Status-line script | `bridge/claude-statusline.mjs` | Run by Claude Code as its status line. Records usage percentages. |
| Claude Code plugin | `claude-plugin/ai-bucket-monitor-usage/` | Records the same figures from inside Claude Code, including the desktop app. |
| Launcher scripts | `scripts/*.ps1`, `scripts/launch-hidden.vbs`, `*.cmd` | Start, stop, repair and reset on Windows. |

The server also has these modules, each small and single-purpose: `server/history.ts` (daily roll-ups and the activity calendar data), `server/pace.ts` (usage pace estimates), `server/alerts.ts` (server-side alerts), `shared/recommend.ts` (provider recommendation, also run by the dashboard over the providers it shows), `server/summary.ts` (weekly summary), `server/export.ts` (CSV export), `server/updates.ts` (the update check), `server/lib/toast.ts` (Windows desktop notification fallback), `server/lib/time.ts` (calendar days in the PC's own time zone) and `server/demo.ts` (seeds demo history in demo mode only). The repository also builds a Windows installer and a tray host. See [DEVELOPMENT.md](DEVELOPMENT.md) for how those are built.

## Data flow

```mermaid
flowchart LR
  subgraph PC["Your Windows PC"]
    direction LR
    subgraph TOOLS["Official provider tools, run as you"]
      CC["Claude Code CLI"]
      CX["Codex CLI app-server"]
      AGY["Antigravity CLI agy"]
      GRK["Grok CLI agent stdio<br/>(optional)"]
    end
    HOOKS["Claude Code plugin and status-line script"]
    FILE[("claude/rate-limits.json")]
    SRV["AI Bucket Monitor server<br/>Node, 127.0.0.1:4829"]
    DB[("monitor.db<br/>in the data folder")]
    LAN["Wi-Fi HTTPS listener<br/>port 4843, only while on"]
    TS["Tailscale on this PC"]
    UI["Dashboard in a browser on this PC"]
  end
  SRV -- "get_usage control request, stdio" --> CC
  SRV -- "JSON-RPC, stdio" --> CX
  SRV -- "-p /usage and /credits" --> AGY
  SRV -- "initialize, x.ai/billing, stdio" --> GRK
  CC -- "status-line input and plugin events" --> HOOKS
  HOOKS --> FILE
  FILE --> SRV
  SRV <--> DB
  UI -- "HTTP on loopback" --> SRV
  TS -- "tailscale serve forwards to 127.0.0.1" --> SRV
  LAN --- SRV
  PHONE["Phone with Tailscale"] -- "encrypted tailnet" --> TS
  WIFIPHONE["Phone on home Wi-Fi"] -- "HTTPS, self-signed certificate" --> LAN
  CC -. "its own sign-in" .-> ANTH["Anthropic"]
  CX -. "its own sign-in" .-> OAI["OpenAI"]
  AGY -. "its own sign-in" .-> GOOG["Google"]
  GRK -. "its own sign-in" .-> XAI["xAI"]
```

Solid arrows are things this project's code does or receives. Dotted arrows are the provider tools talking to their own provider with their own sign-in. This project never sees those credentials and never makes those requests itself.

One refresh cycle:

```mermaid
sequenceDiagram
  participant M as Monitor tick every 30 s
  participant AD as Provider adapter
  participant CLI as Official provider CLI
  participant DB as monitor.db
  M->>AD: refresh when due
  AD->>CLI: read-only command, no shell, fixed arguments
  CLI-->>AD: JSON on stdout
  AD-->>M: Allowances, with null for anything unknown
  M->>M: Mark stale or expired by freshness budget
  M->>DB: Save last reading and history samples
```

### Scheduling

- The monitor wakes every 30 seconds and refreshes any enabled provider that is due. Concurrent refreshes of one provider share a single in-flight call. A manual Refresh within 10 seconds of the last attempt is ignored.
- Claude is checked every minute, because its sources are local (see [PROVIDERS.md](PROVIDERS.md) for how often the Claude Code check itself actually runs). OpenAI, Gemini and Grok follow the interval you choose in Settings (2, 5, 10, 15, 30 or 60 minutes, default 5), but never faster than the adapter allows: 2 minutes for OpenAI, 10 for Gemini, 5 for Grok (which also backs off for 15 minutes to an hour after xAI rate-limits a check).
- A provider with no supported live source is re-checked once an hour.
- After a failed refresh the interval doubles per consecutive failure (capped at 12 times, and never more than 60 minutes). The last known reading is kept and shown as stale; it is never replaced by zero.

### What a reading becomes

Each adapter returns `Allowance` objects (`shared/types.ts`). The monitor then applies time-based status when building the dashboard:

- past its reset time: `expired`, usage shown as unknown (never 0)
- older than its freshness budget (`STALE_AFTER_MS` in `server/providers/types.ts`), or the source is failing: `stale`
- otherwise `ok`

Only provider-reported readings are written to history; manual values are never recorded. In demo mode the demo readings are recorded too, but only into the separate demo database.

## Processes

| Process | Lifetime | Notes |
|---|---|---|
| The server (`node server/index.ts`) | Until you stop it | One process. Started by the launcher through a hidden `cmd.exe` that redirects output to `logs\server.log` and `logs\server.err.log`. Runs as your Windows account. |
| Provider CLIs (`claude`, `codex app-server`, `agy`, `grok agent stdio`) | Seconds, per check | Started by the server without a shell, with fixed arguments and a timeout. The Claude usage check, `agy` and `grok` run in empty folders the app owns (`claude\cwd`, `gemini\cwd`, `grok\cwd`); `codex app-server`, `claude auth status` and the other helper commands run in your home folder, never in the app folder. Killed with their child processes on timeout. |
| `tailscale` | Seconds | Status checks always (and every 2 minutes while phone access is on, `server/phoneWatch.ts`, to notice a phone that dropped off); `ping` to a phone on Check again, Refresh all and opening Settings → Access (`verifyPhones`); `serve` only when you turn phone access on or off. |
| `powershell.exe` | Seconds | The server uses it for five fixed tasks: making the data folder private, listing the physical network adapters, making the Wi-Fi certificate, opening a sign-in terminal, and a desktop notification. Inputs go in environment variables, never into the script text. |
| Status-line script and Claude Code plugin | Per Claude Code event | Run by Claude Code itself, inside your Claude Code sessions. The plugin writes one JSON file (`claude\rate-limits.json`); the status-line script writes that file and `claude\statusline-last-run.json`. |
| Launcher, stop and reset scripts | Seconds | Windows PowerShell 5.1 scripts in `scripts/`. |
| Tray host | While you are logged in | A small Windows program (`desktop/AIBucketMonitor.cs`) with one notification-area icon. It starts the server when it is not running, opens the dashboard through the launcher script, and offers pause monitoring, start with Windows, open data folder and exit. It contacts only `127.0.0.1`, with the per-start token. |

## Where data lives

Everything is under the data folder, `%LOCALAPPDATA%\AIBucketMonitor` by default (set `ABM_DATA_DIR` to change it). It is deliberately outside the app folder, because the app folder may sit in a OneDrive or Google Drive synced Documents folder. Demo mode uses a `demo` subfolder; `npm run dev` uses a `dev` subfolder.

**Packaged apps.** Windows gives an app installed as a package (MSIX, Microsoft Store) and everything it starts a private copy of `%LOCALAPPDATA%`; the Claude desktop app's Code tab is inside one. A folder created there goes to `%LOCALAPPDATA%\Packages\<family>\LocalCache\Local`, and where a private copy and the real folder both have a file, programs in the package see the private one and save new files to the private copy. Those programs report no package identity, so `server/lib/packageContainer.ts` checks where Windows really puts a new folder (`GetFinalPathNameByHandle`, which `fs.realpathSync.native` uses). The launcher, the tray host and `/aiusage` then hand the start to the Windows desktop (Explorer's `ShellExecute`), the server logs a warning, and `openDb` refuses a database whose files are a mix of the two.

| Path (under the data folder) | Contents |
|---|---|
| `monitor.db` (and `-wal`, `-shm`) | SQLite: the admin password hash, hashed session tokens, sign-in throttle counters, settings, access settings, the last reading per provider, history samples, manual values. Also the daily roll-up and the alert log. |
| `runtime\server.pid`, `server.url` | Which process is the server and its address. |
| `runtime\shutdown.token`, `local.token` | Random tokens made at every start. Removed when the server stops. |
| `setup-code.txt` | The first-run setup code. Deleted once the admin password exists. |
| `claude\rate-limits.json`, `statusline-last-run.json`, `previous-statusline.json` | What the bridge records, when it last ran, and the status line you had before. |
| `claude\cwd\`, `gemini\cwd\`, `grok\cwd\` | Empty folders the app runs provider CLIs in, so they never pick up a project. |
| `gemini\last-agy-output.json` | The last Antigravity CLI output, with email addresses removed, for diagnosis. |
| `wifi\server.pfx`, `server.cer`, `server.pass` | The Wi-Fi certificate, its passphrase, and the public certificate used to show the fingerprint. |
| `backups\` | Copies of your Claude `settings.json` made before each change (newest 10), `monitor-auto-<date>.db` (newest 7), and `monitor-<timestamp>.db` from `npm run backup`. |
| `logs\` | `server.log`, `server.err.log`, `tray.log` (the tray app's own log, installer builds only, where the launcher also says why it stopped early), and `startup-error.log` when startup fails. |

Three preferences are not in the data folder but in each browser's local storage: the theme it shows until the server's setting arrives, whether "keep me signed in" is ticked, and the Overview layout (`abm.dashboardLayout`: card order, hidden and collapsed cards, "show only"). The layout is per browser on purpose: it is presentation only, and a view-only phone can arrange its own without being allowed to change the server's settings. `src/lib/layout.ts` reads it: unusable parts are dropped, a damaged layout is shown as the default and written over only once the person changes something, and one saved by a newer version (a higher `v`) is never written over (`src/lib/useDashboardLayout.ts`). `src/lib/pack.ts` places the cards.

At every start, before any token is written, the server makes the data folder readable only by your Windows account, SYSTEM and Administrators. If that fails, no-password mode stays unavailable.

Tables in `monitor.db` (see the migrations in `server/db.ts`): `admin`, `sessions`, `auth_throttle_buckets` (and a legacy `auth_throttle`), `kv` (settings, access settings, safety latches), `provider_state`, `usage_samples`, `manual_entries`, `usage_daily`, `alert_events`.

## Trust boundaries

| Boundary | Who is on the other side | What protects it |
|---|---|---|
| Browser on this PC to the server | You | Loopback only. Host allow-list. Password, or a single-use launcher link when no-password mode is on. |
| Other devices to the server | Your phone or another device on your tailnet or home Wi-Fi | Never trusted as "this PC". Password always required. They cannot run programs, change providers or turn access on or off. They are view-only unless you allow changes on this PC. |
| Server to provider CLIs | The official programs found on your PATH | Run without a shell, with fixed arguments and timeouts. The Claude usage check and agy run in empty working folders; the other checks run in your home folder. Output is parsed strictly. Safety latches pause checks if a check might ever spend quota. |
| Server to the data folder | Your Windows account | Windows permissions, set at every start. |
| Claude Code to the bridge | The status-line script and plugin, run from the app folder | They only write usage percentages and reset times. Keep the app folder somewhere only you can write to. |
| Other Windows accounts, and anything running as you | Outside the model | See "Assumed, not defended against" in [../SECURITY.md](../SECURITY.md). |

## Request path and session model

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser or phone
  participant P as Tailscale Serve or Wi-Fi listener
  participant S as Server middleware
  participant A as Session store in monitor.db
  B->>P: HTTPS request
  P->>S: HTTP to 127.0.0.1 for Tailscale, direct for Wi-Fi
  S->>S: Host allow-list and forwarding-header rule
  S->>S: Origin, Sec-Fetch-Site and JSON-only checks on writes
  S->>A: Look up the hashed session cookie
  A-->>S: Session kind, CSRF token and expiry
  S->>S: CSRF check and view-only rule for other devices
  S-->>B: JSON response with Cache-Control no-store
```

**Request checks, in order** (`server/app.ts`):

1. The `Host` header must be on the allow-list: `127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`, plus the tailnet name while phone access is on, plus the Wi-Fi addresses while Wi-Fi access is on. Anything else gets 403. This blocks DNS rebinding.
2. A request that carries any proxy header (`Forwarded`, `Via`, `X-Real-IP`, `True-Client-IP`, `X-Client-IP`, `CF-Connecting-IP`, or any `X-Forwarded-*`, `X-Original-*` or `Tailscale-*`) is accepted only for the phone host, and only while phone access is on.
3. Security headers: a strict Content-Security-Policy (`default-src 'self'`, `connect-src 'self'`, no third-party origins), `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`.
4. API requests: bodies over 64 KiB are refused, responses are `Cache-Control: no-store`, and writes must be `application/json`, from an allowed `Origin`, and not `Sec-Fetch-Site: cross-site`.
5. Everything except the public endpoints needs a valid session: the session cookie together with that session's CSRF token in `X-CSRF-Token`, on reads as well as writes. The token is a second credential; a cookie on its own is not signed in.

**"This PC" is a strict test.** A request counts as made on this PC only if its socket is a loopback address, its `Host` is a loopback name, and it carries no proxy header. A request relayed by `tailscale serve` also arrives on loopback, but has a tailnet `Host` and proxy headers, so it is never "this PC". Everything that runs programs (connect, disconnect, sign-in, turning access on or off, provider on/off) requires "this PC".

**Account and sessions.**

- One account, `admin`. The password must be 10 to 256 characters and is hashed with Argon2id (64 MiB, 3 passes) using Node's built-in `crypto.argon2`.
- First run: the server makes a random setup code and writes it to `setup-code.txt` (never to the log). Creating the password needs it, so a local process cannot claim the account before you do. Once the password exists the code is forgotten and the file deleted, and `/api/setup` answers 409.
- A session token is 32 random bytes. Only its SHA-256 is stored. The cookie is `abm_session`, `HttpOnly`, `SameSite=Strict`, and `Secure` over Tailscale HTTPS and Wi-Fi.
- Lifetimes: 24 hours idle and 7 days absolute; 30 days with "Keep me signed in".
- Each session has its own CSRF token. A password change deletes every session.
- Sign-in throttling: 5 failures within 15 minutes lock sign-in for 1 minute, doubling per lockout up to 15 minutes. The laptop, Tailscale and home Wi-Fi are counted in three separate buckets, each with its own few places in the sign-in queue, so guesses on one can't lock you out on another. A request on the Wi-Fi listener must be addressed to that listener (anything else gets 403), so it can't pose as the laptop or the phone. Password and code checks run strictly one at a time.
- Sessions created by a relayed request are marked `remote`. Turning phone access or Wi-Fi access off deletes every `remote` session, which includes sessions of the other kind of remote access.
- The server can list signed-in devices (`GET /api/sessions`) and revoke one from this PC.

**No-password mode** (off by default, this PC only). The server writes `runtime\local.token` at each start. The launcher trades it for a single-use sign-in link that expires after 2 minutes, so the token never reaches the browser or its history. The mode is refused while phone or Wi-Fi access is on, and turning either on switches it off.

**Internal endpoints** under `/api/internal/` are for the launcher, stop script, `/aiusage` skill and the tray host. They require a direct loopback request and the per-start `shutdown.token` (or `local.token` for launch links). The server proves it is the right server to the launcher: `/api/health?challenge=...` answers with an HMAC of the challenge keyed by the shutdown token and bound to the port.

## The three ways in

### On this PC

The server binds to `127.0.0.1` on port 4829 (`ABM_PORT` changes it). A non-loopback `ABM_HOST` is refused at startup. The launcher (`scripts/Start-AIBucketMonitor.ps1`) does this, in order:

1. Checks for Node.js 24.7 or newer.
2. Re-points the desktop icon if the app folder moved.
3. If a server already answers on the port, verifies it with the health challenge and opens it. A half-started server of this app (same account, `node` running this folder's `server\index.ts`) is replaced. Anything else on the port is never touched.
4. First run only: `npm ci`. Rebuilds the dashboard with `vite build` when sources are newer than `dist\index.html`.
5. Starts the server hidden, waits up to 25 seconds for `/api/health`, then verifies the proof.
6. Opens the browser: `#setup=<code>` on first run, `#local=<single-use link>` in no-password mode, otherwise the plain address.

`/aiusage` (the Claude Code skill written by `npm run install-skill`) runs `server/cli/aiusage.ts`, which uses the same challenge before it sends anything and then calls `GET /api/internal/summary`.

### Tailscale (phone, anywhere)

`server/access.ts` runs `tailscale serve --bg --https=443 http://127.0.0.1:<port>` on your PC (falling back to `--http=<port>` inside the tailnet if HTTPS certificates are off for the tailnet). Tailscale receives the phone's request over the encrypted tailnet and forwards it to loopback, so the server itself never listens beyond the PC. The forwarded request carries `Tailscale-*` headers and a tailnet `Host`, which the request checks above treat as relayed. Turning it off removes the tailnet name from the allow-list, deletes remote sessions, then runs `tailscale serve ... off`. Details and caveats are in [REMOTE-ACCESS.md](REMOTE-ACCESS.md).

### Home Wi-Fi

`server/wifi.ts` starts a second HTTPS listener in the same process, on port 4843 (`ABM_WIFI_PORT` changes it), only while you have turned it on. It uses a self-signed certificate made once for this PC's private IPv4 addresses (and again if those change). Requests through it are handled by the same app and are never "this PC". Details in [REMOTE-ACCESS.md](REMOTE-ACCESS.md).

## The Claude Code bridge

Claude Code can hand its plan usage to local tools in three ways. This app uses all three, in this order of preference (`server/providers/claude.ts`):

1. **Live check.** If the `claude` command is signed in with a Claude plan, the server runs it headless and sends only two control requests, `initialize` and `get_usage`, never a prompt. The reply also reports the check's own cost and model usage, which must be zero.
2. **Plugin** (`claude-plugin/ai-bucket-monitor-usage`, installed with `claude plugin install` at user scope when you press Connect). It listens for Claude Code's `session.measure` event after each reply and records the 5-hour, weekly and spend-limit figures. Unlike a status-line command it also runs in the Claude desktop app. It writes only to `claude\rate-limits.json`, makes no network or model requests, and is covered by `claude-plugin/ai-bucket-monitor-usage/hooks/register.test.ts`.
3. **Status-line script** (`bridge/claude-statusline.mjs`). Claude Code passes its documented status-line JSON on stdin. The script keeps only `rate_limits` and writes it to the same file. If you had a status line before, it is saved to `claude\previous-statusline.json`, run for you with the same input, and restored on Disconnect.

Connect runs `claude plugin marketplace add` and `claude plugin install` first, and writes nothing if Claude Code is missing or too old for that. It then edits `~/.claude/settings.json` (the `statusLine` entry) after backing it up, but only when a Node.js other than the app's own is on PATH: the status-line command runs `node`, and an installed copy never puts its own Node.js on PATH. Otherwise, or when a folder path can't be written into that command safely, Connect adds the plugin alone and takes back a status line an earlier Connect left, which restores the one you had. A `settings.json` that starts with a byte-order mark is read. Disconnect reverses both the plugin and the status line. The server recognises its own status line only by the exact command shape it writes. If the app folder moves, the server re-points its own status line, plugin registration and `/aiusage` skill at startup, and only if the old location no longer exists.

## Startup and shutdown

**Startup** (`server/index.ts`):

1. Load configuration and create the data, runtime and logs folders.
2. Refuse a non-loopback host.
3. Make the data folder private to your Windows account.
4. Open the database. A leftover journal is checked on a copy first, and set aside only if it would damage the database and the database passes SQLite's integrity check. A damaged database stops startup with a message and an entry in `logs\startup-error.log`.
5. Prune expired sessions, take the day's backup, and schedule hourly pruning and journal checkpoints.
6. Create the first-run setup code if there is no admin yet.
7. Make this run's shutdown and local tokens (kept in memory), listen on loopback, then write `runtime\shutdown.token`, `local.token`, `server.pid` and `server.url`. If those cannot be written, the server records why and exits.
8. Start the monitor. If Wi-Fi access was on, start its listener again (and turn it off if it cannot start). Re-point the Claude Code integration if the app folder moved (not in demo or dev mode).

**Shutdown** (`Stop AI Bucket Monitor.cmd`, `/aiusage stop`, Ctrl+C):

- The stop script confirms the server is this app's own (health challenge), then posts to `/api/internal/shutdown` with the token. The server stops the monitor and the Wi-Fi listener, closes the HTTP server (3 second cap), folds the database journal into the main file, closes the database and removes the runtime files.
- If the server does not answer, the script ends only a process it can verify is this app's `node` server under your account.
- Stopping the app does not turn phone or Wi-Fi access off. The settings are remembered; Wi-Fi access starts again with the app.

## Provider sources

| Provider | Source | Details |
|---|---|---|
| Claude | Claude Code: live `get_usage` check, plugin, status line | [PROVIDERS.md](PROVIDERS.md#claude) |
| OpenAI | Codex CLI `app-server`: `account/rateLimits/read` | [PROVIDERS.md](PROVIDERS.md#openai-codex-and-chatgpt-work) |
| Gemini | Antigravity CLI: `agy -p "/usage"` and `agy -p "/credits"` | [PROVIDERS.md](PROVIDERS.md#gemini-antigravity) |
| Grok (optional) | Grok CLI: `grok agent stdio`, `x.ai/billing` | [PROVIDERS.md](PROVIDERS.md#grok-xai) |
| Any | Manual values you type in, labeled as such | [PROVIDERS.md](PROVIDERS.md#manual-tracking) |

## Honesty rules the code enforces

- Unknown values are `null`, never zero. A window that has reset since the last reading shows as unknown until a new reading arrives.
- Every number carries its source (`DataSource`) and a verification kind: `verified` (from an official machine-readable source), `manual`, or `fixture`.
- Stale readings stay visible and labeled. They are never silently refreshed from another source or dropped.
- Demo data lives in its own database and is never mixed with real data.
- No private provider endpoints, no credential files, no browser cookies. If a provider offers no supported source, the card says so and links to where you can see the number yourself.
