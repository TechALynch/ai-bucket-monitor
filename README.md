# AI Bucket Monitor

Your AI subscriptions. One place.

Developed by **AJace Holdings**. Not affiliated with Anthropic, OpenAI or Google.

A private dashboard that runs on your Windows PC and shows how much of your Claude, OpenAI (Codex) and Gemini allowances you have used, what is left, and when each one resets. It only reads data from each provider's own official tools. It never estimates numbers, never shows unknown values as zero, and never sends anything to analytics services.

## Requirements

- Windows 11
- Node.js 24.7 or newer ([nodejs.org](https://nodejs.org)). Run `node --version` to check.
- Optional, for live data:
  - **Claude Code** (signed in with your Claude account)
  - **Codex CLI** (`npm install -g @openai/codex`, signed in with ChatGPT)
  - **Antigravity CLI** (`agy`), for Gemini quotas

## Start it

Double-click the **AI Bucket Monitor** icon on your desktop. It starts the server if needed, with no console window, and opens the dashboard in Google Chrome. If anything goes wrong, a message box says what.

- **Create the icon again**, or for a different Chrome profile: double-click **`Create Desktop Icon.cmd`**, or run `.\scripts\Create-DesktopShortcut.ps1 -ChromeProfile "Profile 1"`. `Default` is your first Chrome profile.

You can also double-click **`AI Bucket Monitor.cmd`** in this folder, which shows its progress in a console and opens your default browser.

On first launch it installs dependencies and builds the dashboard, which takes about a minute. It then starts the server in the background and opens **http://127.0.0.1:4829** in your browser.

Later launches take a few seconds. If the server is already running, the launcher just opens the page.

- **Stop the server:** double-click **`Stop AI Bucket Monitor.cmd`**.
- **Change the port:** run `.\scripts\Start-AIBucketMonitor.ps1 -Port 4900`.
- **Run in a terminal instead:** `npm start`, then press Ctrl+C to stop. Build the UI first with `npm run build`.

The server listens on `127.0.0.1` only, so other devices can't reach it unless you turn on phone or Wi-Fi access. See [Open it on your phone](#open-it-on-your-phone).

**Moved the app folder?** Start it once with **`AI Bucket Monitor.cmd`** from the new location. That re-points the desktop icon, and the server re-points its Claude Code plugin, status line and `/aiusage` skill on its own.

## Open it from Claude Code: `/aiusage`

Run `npm run install-skill` once. That adds a personal Claude Code skill, `~/.claude/skills/aiusage/SKILL.md`. It works in any Claude Code session on this laptop: the desktop app, a terminal, or a session you control from your phone.

| Type | What happens |
|---|---|
| `/aiusage` | Starts the app if needed and opens the dashboard on the laptop, the same way the desktop icon does. Your usage is also shown in the chat. |
| `/aiusage phone` | Opens nothing on the laptop. Shows the phone link and a QR code (when phone access is on), plus your usage. |
| `/aiusage status` | Shows your usage in the chat. Starts nothing. |
| `/aiusage start`, `/aiusage stop` | Starts or stops the app. |

You can also just ask Claude something like "how much Claude usage do I have left?". The skill runs one command, `npm run aiusage -- <mode>` (`server/cli/aiusage.ts`). That command talks only to the dashboard on this laptop, after checking it is the one your account started. To remove the skill, run `npm run install-skill -- --remove`.

## First-time setup and your password

1. On first launch, the launcher prints a one-time **setup code** and opens the browser with it already filled in. The code is also saved as `setup-code.txt` in `%LOCALAPPDATA%\AIBucketMonitor`, so only someone who can see your screen or files can finish setup.
2. Create your password. The username is always `admin`, and the password must be at least 10 characters.
3. To change it later, open **Settings → Account → Change password**. Your other browsers are signed out.

- **Keep me signed in:** tick **Keep me signed in for 30 days** on the sign-in screen. A normal sign-in ends after 24 hours of inactivity, or after 7 days at most.
- **No password on this laptop:** open **Settings → Access → Don't ask for a password on this laptop**, and confirm with your password. From then on, opening the dashboard from the **AI Bucket Monitor icon** (or `AI Bucket Monitor.cmd`) signs you in without a password. The launcher reads a token that only your Windows account can read, and trades it for a single-use sign-in link that expires after 2 minutes. A browser opened that way stays signed in, including from a bookmark, for up to 30 days while this mode is on. Any other browser, a phone, another device, or another Windows account on this laptop still needs the password. This option can't be on while phone access is on.

**Forgot your password?** Double-click **`Reset Admin Password.cmd`** in the app folder on the laptop, or run `npm run reset-password`. It offers three choices:

1. **Set a new password.** It's hidden as you type, and every browser is signed out.
2. **Use no password on this laptop.** Refused while phone access is on.
3. **Only clear a sign-in lockout.** Five failed sign-ins within 15 minutes lock sign-in for 1 minute, and each further lockout doubles that, up to 15 minutes.

## Open it on your phone

There are two ways, both off until you turn them on in **Settings → Access**. Both always ask for your password, and neither lets a phone run programs on the laptop or change providers.

| | Tailscale | Home Wi-Fi |
|---|---|---|
| Works | Anywhere your phone has internet | Only on the same Wi-Fi as the laptop |
| Setup | Tailscale app on the laptop and phone | None; accept a certificate warning once |
| Encryption | Tailscale HTTPS certificate | HTTPS with a certificate the laptop makes itself |

**Add it to your home screen.** Once the dashboard is open on the phone, choose **Add to Home Screen** (Safari's Share menu on iPhone, or Chrome's menu on Android). It opens full screen with its own icon, like an app. No app store and no APK needed.

### Tailscale (anywhere)

The dashboard itself never listens beyond the laptop for this. Phone access goes through **[Tailscale](https://tailscale.com)**, a free private network that only your own signed-in devices can join.

When you turn phone access on, your Tailscale forwards requests from your devices to the dashboard on `127.0.0.1`. The traffic is encrypted end to end, and the phone still has to sign in with your password.

1. Install Tailscale on the laptop and sign in.
2. In the dashboard, open **Settings → Access → Turn on phone access** and confirm with your password.
   - **The first time only:** Tailscale may say **Serve** is off for your tailnet. The dashboard then shows Tailscale's own link to turn it on. Open it, approve, and press **Turn on phone access** again.
3. On the phone, install the Tailscale app and sign in with the same account.
4. Scan the QR code in Settings, or open the address it shows (`https://<laptop>.<tailnet>.ts.net/`), and sign in.

**Turn off phone access** removes only the forwarding this app added; your other Tailscale settings are left alone.

- **HTTPS certificates off for your tailnet:** the dashboard falls back to `http://<laptop>.<tailnet>.ts.net:4829`, which is still encrypted by Tailscale.

### Home Wi-Fi (no extra app)

1. In the dashboard on the laptop, open **Settings → Access → Turn on Wi-Fi access** and confirm with your password.
2. If Windows asks whether to allow Node.js on networks, choose **Private networks**. Your Wi-Fi must be set as a private network in Windows.
3. On a phone on the same Wi-Fi, scan the QR code or open the address it shows (like `https://192.168.1.20:4843/`).
4. The phone warns that the certificate isn't trusted, because the laptop made it itself. Compare the fingerprint shown in Settings, then continue (Android: **Advanced → Proceed**; iPhone: **Show Details → visit this website**).
5. Sign in with your password.

It uses its own HTTPS port (4843; set `ABM_WIFI_PORT` to change it), only while it's on. Turning it off closes that port and signs out every other device. Don't use it on public or shared Wi-Fi: anyone on that network can reach the sign-in page, though they still need your password.

## Connecting providers

Each card on the dashboard shows the next step it needs.

### Claude: connect Claude Code (one click)

Claude Code learns your plan usage (5-hour and weekly %) from every reply. **Connect Claude Code** on the Claude card sets up two documented ways for it to hand those numbers to this dashboard:

- **A Claude Code plugin**, `ai-bucket-monitor-usage`. It runs in the **Claude desktop app** and in terminals, and listens to Claude Code's `session.measure` event. It is installed at user scope from this app's `claude-plugin\` folder with `claude plugin install`.
- **A status-line command** for terminal sessions (`bridge\claude-statusline.mjs`). Any status line you already had keeps working: it runs with the same input and the same shell Claude Code uses (Git Bash on Windows, or PowerShell without it).

Both record only the usage percentages and reset times, in `%LOCALAPPDATA%\AIBucketMonitor\claude\rate-limits.json`. Your Claude settings are backed up to `%LOCALAPPDATA%\AIBucketMonitor\backups\` first.

- **When numbers appear:** after the first reply in a Claude Code session started after connecting. They then update after every reply.
- **Usage from claude.ai or the Claude chat app:** it is the same shared pool, so it shows up in the next Claude Code reading.
- **Disconnect** removes the plugin and the status line, and restores any previous status line.

**Live any time, plus per-model limits: sign in to Claude Code once.** If the `claude` command is signed in with your Claude account (the Claude card offers **Sign in to Claude Code**, which runs `claude auth login`), the dashboard asks Claude Code itself for its `/usage` data about every 5 minutes. It doesn't wait for a Claude Code reply, so time spent in the Claude app shows up within minutes. This also adds your **per-model weekly limits** (for example Sonnet, Opus or Fable, when your plan has them) and **extra usage** spend for the month.

- It uses Claude Code's headless `get_usage` control request (`claude -p --input-format stream-json`, the same data as its `/usage` screen). Claude Code labels this interface experimental, so a future Claude Code update could change it; the dashboard then falls back to the plugin readings.
- It sends only control requests and never a prompt, so it uses none of your limits. Every answer includes the check's own cost and model use, which must be zero. If one ever isn't, live checks pause until you reconnect Claude.
- This app never contacts Anthropic itself; Claude Code fetches the numbers with its own sign-in.
- The Claude desktop app keeps its own sign-in, so the `claude` command can be signed out even while the desktop app works. That's what the button fixes.

### Gemini: set up live quotas (one click, then sign in)

Google shares Gemini quotas with local tools only through its **Antigravity CLI** (`agy`). Google moved Google AI Pro and Ultra users to it from Gemini CLI in June 2026.

**Set up live Gemini quotas** on the Gemini card opens a terminal that does two things:

1. Runs Google's official installer: `irm https://antigravity.google/cli/install.ps1 | iex`.
2. Starts `agy`, where you sign in with your Google account. Type `/exit` when done, then press Refresh on the card.

From then on the dashboard reads `agy -p "/usage"` and `agy -p "/credits"`. Google documents that print mode answers these without starting an agent turn, so checking never uses your quota. The Antigravity desktop app on its own has no machine-readable export.

### OpenAI: nothing to do if Codex CLI is signed in with ChatGPT

The dashboard talks to Codex's official `app-server` protocol (`account/rateLimits/read`), using Codex's own sign-in. It never reads your tokens and never makes model requests.

If Codex is signed out, **Sign in with ChatGPT** opens a terminal that runs `codex login`, which takes you to OpenAI's own sign-in page.

## What is live, and what isn't

| Provider | Live from a supported source | Not readable automatically (link or manual value) |
|---|---|---|
| Claude (Pro/Max) | 5-hour session and weekly % with reset times; with Claude Code signed in, also per-model weekly limits (Sonnet, Opus, Fable…) and extra-usage spend, every ~5 minutes. Without the sign-in, 5-hour and weekly only, after each Claude Code reply. Claude apps and Claude Code share this pool. | Per-model limits and extra usage while the `claude` command is signed out (claude.ai/settings/usage). |
| OpenAI (ChatGPT plan) | Codex 5-hour and weekly windows % with reset times, any extra model-specific buckets (shown by name, e.g. GPT-6 Astra or Luna Reserve), credit balance, banked rate-limit resets, plan. Shared by Codex and ChatGPT Work everywhere: the ChatGPT desktop app, CLI, IDE, web and cloud tasks. | ChatGPT chat limits (Thinking, images, voice, Deep Research); credit history. The separately billed OpenAI API is not mixed in. |
| Gemini | Antigravity's quota groups as the CLI reports them (today: Gemini models, and Claude and GPT models, each with a 5-hour and a weekly window) and AI credits, when `agy` is installed. New or renamed groups appear automatically. | Gemini app 5-hour and weekly limits, which is where Gemini 4, Deep Research and image/video generation count on Google AI Pro (gemini.google.com → Settings → Usage limits); AI credits without `agy` (one.google.com/ai/activity); Gemini API quotas (billed separately). |

Unsupported methods are deliberately not used. This app never calls a provider's private endpoints itself (such as `api.anthropic.com/api/oauth/usage` or Google's `cloudcode-pa` quota calls), never reads credential files or browser cookies, and never logs in on your behalf. It only asks each provider's own installed tool, which uses its own sign-in.

### How readings are labeled

- **Verified:** read from the provider's official tool. Shows a freshness dot and how old it is; hover for the exact source.
- **Stale:** the last known reading. Kept, faded and labeled, because it is older than expected or the latest refresh failed.
- **Reset:** the window has reset since the last reading. Usage is shown as "—", never as 0, until a new reading arrives.
- **Manual:** a value you entered (striped bar). Use the card's ⋯ menu → **Add a manual value**.
- **Demo data:** fixtures used only in development. Shown with a banner across the top.

## Settings

Open Settings with the gear icon. It covers:

- Automatic refresh: start or stop it, and set the interval.
- Provider connect, reconnect and disconnect, with data-source details for each.
- Theme: dark (default), light or system.
- Optional browser alerts near a limit and when it resets. These are off by default.
- Password change.
- Clearing usage history.

The Claude reading is a local file, so it is checked every minute. Codex follows your interval (default 5 minutes). Antigravity is checked at most every 10 minutes. A provider with no live source is never polled.

## Your data

Everything lives in **`%LOCALAPPDATA%\AIBucketMonitor`**. Paste that into File Explorer's address bar to open it.

It is deliberately outside this app folder. Your Documents folder is synced by OneDrive/Google Drive, and sync tools can corrupt a live database and would upload data that should stay on this PC. Set the `ABM_DATA_DIR` environment variable to use a different folder. At every start the app makes its data folder readable only by your Windows account (plus SYSTEM and Administrators, as for your user profile). If that fails, no-password mode stays unavailable and the log says why. Demo mode keeps its data in a `demo` subfolder.

| Path | Contents |
|---|---|
| `monitor.db` | SQLite: admin password hash (Argon2id), sessions, settings, last readings, 35 days of history, manual values |
| `claude\` | Readings recorded by the Claude Code bridge |
| `backups\` | Copies of your Claude settings made before each change, plus database backups |
| `logs\server.log` | Server log |

- **Automatic backups:** once a day the server saves a consistent copy, `backups\monitor-auto-<date>.db`, and keeps the newest seven.
- **Back up now:** run `npm run backup`, which writes a copy to the `backups` folder. Copy it wherever you like.
- **Restore:** stop the app, then replace `monitor.db` with a backup (and delete `monitor.db-wal` and `monitor.db-shm` if they exist).
- **Crash safety:** if the app was stopped abruptly and its database journal can't be used safely, the next start sets the journal aside (`monitor.db-wal.set-aside-…`), after checking a copy of the database, and says so in the log.

## Troubleshooting

- **The launcher says the port is in use.** Another copy is probably running, so try `Stop AI Bucket Monitor.cmd`. Or start on another port: `.\scripts\Start-AIBucketMonitor.ps1 -Port 4900`.
- **The page says the server isn't responding.** Start it again with the launcher. Check `logs\server.log` and `logs\server.err.log` in the data folder.
- **Claude says "Waiting for data".** Start a new Claude Code chat (desktop app or terminal) and send a message; the reading appears after its reply.
- **The phone can't open the address.** Check that the phone's Tailscale app is connected and signed in to the same account. Check that phone access shows **On** in Settings. If Tailscale's app shows the laptop offline, open Tailscale on the laptop.
- **OpenAI says "Refresh failed".** Run `codex login status`. Codex may need an update (`npm install -g @openai/codex`) or a new sign-in.
- **Gemini shows "Links only".** Install the Antigravity CLI so `agy` is on your PATH, then press Refresh on the card.
- **Fonts or layout look broken after an update.** Run `.\scripts\Start-AIBucketMonitor.ps1 -Rebuild`.

## Security

See [SECURITY.md](SECURITY.md) for the full threat model and how to report a problem. In short:

- **Network:** binds to `127.0.0.1` only. A Host-header allow-list blocks DNS-rebinding attacks. Your tailnet name is accepted only while phone access is on. Home Wi-Fi access, when you turn it on, adds a separate HTTPS listener on the local network that accepts only this laptop's own addresses.
- **Account:** a single `admin` account with an Argon2id password hash (64 MiB, 3 passes), and a one-time setup code on first run.
- **Sessions:** cookies are `HttpOnly` and `SameSite=Strict`, plus `Secure` over Tailscale HTTPS. They last 24 hours idle and 7 days at most, or 30 days with "Keep me signed in". Sessions are stored hashed and signed out when the password changes.
- **No-password mode:** never available while phone or Wi-Fi access is on. It signs in only with a single-use link the launcher gets in exchange for the per-start token in your own data folder, and only for direct loopback requests with no proxy headers. The token itself never reaches the browser or its history. Turning the mode off signs out every browser signed in that way, and it can never be on together with phone access.
- **Launcher:** before it opens a setup code or a sign-in link, it checks that the server on the port is the one your account started, with a challenge only that server can answer.
- **Request protection:** CSRF token, Origin and `Sec-Fetch-Site` checks, JSON-only writes, and sign-in throttling with escalating lockouts.
- **Browser hardening:** strict Content-Security-Policy, `frame-ancestors 'none'`, `no-referrer`, `nosniff`.
- **Privacy:** no telemetry and no third-party requests. Fonts are bundled.
- **Provider commands:** read-only checks run without a shell and with fixed arguments, on a timer or when you press Refresh. Actions that change something, such as Connect, Disconnect, Sign in and phone access, run only when you press them on the laptop itself. [SECURITY.md](SECURITY.md) lists every program the app runs. Gemini checks pause themselves if the CLI ever reports a model turn, gives an unrecognized reply, or fails to answer 3 times in a row.

**Trust in the app folder.** The Claude Code plugin and status-line script run from this folder inside your Claude Code sessions. Treat the folder like any program you install, and keep it somewhere only you can write to.

**Gemini setup button.** It runs Google's official installer, `irm https://antigravity.google/cli/install.ps1 | iex`, in a visible terminal. You can read that script first, or install the Antigravity CLI yourself.

## Development

```bash
npm install
npm run dev              # API + Vite with hot reload → http://127.0.0.1:5173 (separate data in %LOCALAPPDATA%\AIBucketMonitor\dev)
npm run dev:fixtures     # same, with labeled demo data
npm run typecheck
npm test                 # server unit and integration tests (Vitest)
npm run test:e2e         # browser tests and accessibility scans (Playwright, uses Microsoft Edge)
npm run build
```

Architecture:

- `server/` is a Hono server on Node's built-in `node:sqlite` and `crypto.argon2`. It has no native modules and runs TypeScript directly through Node's type stripping.
- `server/providers/` holds one adapter per provider. Each maps into the shared `Allowance` model in `shared/types.ts`, where unknown values stay `null`.
- `src/` is the React 19 dashboard, built with Vite, Tailwind CSS 4 and Radix primitives.
- `bridge/` contains the Claude Code status-line bridge.

## License

MIT © 2026 AJace Holdings. See [LICENSE](LICENSE).

Claude, ChatGPT, Codex, Gemini and Antigravity are trademarks of their respective owners. This project uses only their official command-line tools and documented interfaces.
