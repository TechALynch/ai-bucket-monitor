# Development

How to build, run and debug AI Bucket Monitor from source. For the contribution process (style, pull requests, the rules for provider adapters) see [../CONTRIBUTING.md](../CONTRIBUTING.md). For tests see [TESTING.md](TESTING.md). For how the pieces fit together see [ARCHITECTURE.md](ARCHITECTURE.md).

## Requirements

- Windows 11. The launcher, folder permissions, certificate generation and desktop notifications use Windows tools. Much of the server also runs elsewhere, but it is only supported and tested on Windows.
- Node.js 24.7 or newer. The server uses `node:sqlite`, `crypto.argon2` and Node's TypeScript type stripping, so there is no build step for the server and no native module.
- Optional: Microsoft Edge (the browser tests use it), or Playwright's own Chromium (run `npx playwright install chromium` once, then set `PW_CHANNEL=chromium`), and the provider tools if you want live data.

```
npm ci
```

## Scripts

From `package.json`:

| Command | What it does |
|---|---|
| `npm run dev` | `scripts/dev.mjs`: the API server (restarts when `server/` or `shared/` changes) and the Vite dev server (hot reload). Open <http://127.0.0.1:5173>. Real providers; data in `%LOCALAPPDATA%\AIBucketMonitor\dev` unless `ABM_DATA_DIR` is set. |
| `npm run dev:fixtures` | The same, with labeled demo data (`ABM_FIXTURES=mixed`). Data in the `demo` subfolder of the data folder. It also seeds a believable demo history (`ABM_DEMO_HISTORY=1`). |
| `npm run typecheck` | `tsc` over `tsconfig.app.json` (`src`, `shared`), `tsconfig.server.json` (`server`, `shared`, `tests`) and `tsconfig.e2e.json` (`e2e`). No output files. |
| `npm run build` | Typecheck, then `vite build` into `dist/`. |
| `npm start` | Runs the server (`server/index.ts`) on port 4829, serving `dist/`. |
| `npm test` | Vitest: `tests/**/*.test.ts`. |
| `npm run test:e2e` | Playwright: `e2e/*.spec.ts`. Needs `dist/`; run `npm run build` first. |
| `npm run backup` | Writes a consistent copy of the database into the data folder's `backups` folder (safe while the server runs). |
| `npm run reset-password` | Sets a new admin password, or clears a sign-in lockout (`-- --unlock`), from this PC. |
| `npm run install-skill` | Installs or updates the `/aiusage` Claude Code skill (`-- --remove` removes it). |
| `npm run aiusage -- <mode>` | The skill's engine: `open`, `phone`, `status`, `start`, `stop`, `wifi`, `wifi-off`. |
| `npm run package:stage` | Builds the self-contained program folder the installer packages. See [Installer and tray host](#installer-and-tray-host). |
| `npm run package` | Builds the installer from the staged folder. |

Other scripts in `scripts/` (run with `node` unless noted):

| Script | Purpose |
|---|---|
| `Start-AIBucketMonitor.ps1`, `Stop-AIBucketMonitor.ps1`, `ServerProcess.ps1` | Launcher, stop script, and the shared check that recognises this app's own server process. PowerShell 5.1. |
| `Create-DesktopShortcut.ps1`, `launch-hidden.vbs` | The desktop icon and its hidden-window starter. |
| `Reset-AdminPassword.ps1` | Wrapper for the reset tool. |
| `adapter-smoke.ts` | Runs each real adapter once against this PC and prints a summary (no account identifiers). Reads real provider tools. `node --disable-warning=ExperimentalWarning scripts/adapter-smoke.ts` |
| `repair-integration.ts` | Re-points this app's Claude Code status line and plugin at the current app folder (the server does this at startup). |
| `demo-setup.mjs` | Completes first-time setup on a throwaway demo or test instance, using the test-only password in `e2e/test-credentials.ts`. Run it from the repository root: `node scripts/demo-setup.mjs <port> <folder that holds setup-code.txt>`. In demo mode that folder is the `demo` subfolder of `ABM_DATA_DIR`. |
| `screenshot.mjs` | Desktop and phone screenshots of a running instance (`--login` signs in with the test password). |
| `capture-docs-screenshots.mjs` | Regenerates `docs/images` from a throwaway demo instance. Build first. |
| `make-icon.mjs` | Redraws the `.ico` and the home-screen icons, using Edge through Playwright. |
| `license-report.mjs` | Inventory of dependency licenses. `--summary` and `--check` modes. |
| `stage-release.ps1` | Stages the release program folder (PowerShell). |
| `build-installer.ps1` | What `npm run package` runs: stages the folder, signs when signing variables are set, and compiles the installer (PowerShell). |

## Running modes

| Mode | Command | Data folder | UI |
|---|---|---|---|
| Development, real | `npm run dev` | `...\AIBucketMonitor\dev` | Vite on 5173, API on 4839 |
| Development, demo | `npm run dev:fixtures` | `...\AIBucketMonitor\demo` | Vite on 5173, API on 4839 |
| From source, production-like | `npm run build`, then `npm start` | `...\AIBucketMonitor` (default) | Served by the server on 4829 |
| The launcher | `AI Bucket Monitor.cmd` | `...\AIBucketMonitor` (default) | Served by the server on 4829 |

In development the Vite dev server proxies `/api` to the API port, and the server accepts the Vite host through `ABM_EXTRA_HOSTS` (loopback names only). Development mode (`ABM_DEV=1`) does not run the startup repair of the Claude Code integration.

**Keep development away from a real install.** If you also run the real app on the same PC, set `ABM_DATA_DIR` to a scratch folder before `npm run dev`. The default dev and demo folders are subfolders of the real data folder.

**Terminals inside a packaged app.** In the Claude desktop app's Code tab (or any MSIX-packaged app), Windows redirects new folders in `%LOCALAPPDATA%` to the app's private copy. Use a scratch data folder under `%TEMP%`, which is not redirected. The launcher, the tray host and `/aiusage` hand their starts to the Windows desktop there; `npm start` and `npm run dev` don't, and the server logs a warning. Anything the desktop starts gets Explorer's environment, so only the port and the data folder (passed as `-Port`/`-DataDir`, `--port`/`--data-dir`) carry over. If other `ABM_` settings are set only in that terminal (`ABM_CLAUDE_CONFIG_DIR`, `ABM_NO_PROVIDER_PROCESSES`, `ABM_DIST_DIR`, ...), they refuse to hand over rather than start a copy without them: run that test from a terminal outside the packaged app.

**Be careful with Connect.** Pressing Connect on the Claude card in development edits the Claude Code `settings.json` and installs the plugin, for real. Point `ABM_CLAUDE_CONFIG_DIR` at a scratch folder while testing that, or use demo mode.

## Environment variables

None is required. The app never reads a `.env` file by itself; set variables in your shell, or copy [`.env.example`](../.env.example) to `.env` (git-ignored) and start with `node --env-file=.env --disable-warning=ExperimentalWarning server/index.ts`. The installed app ignores both.

| Variable | Meaning |
|---|---|
| `ABM_PORT` | Server port. Default 4829 (`npm run dev` uses 4839). |
| `ABM_HOST` | Must be a loopback address. The server refuses anything else. |
| `ABM_DATA_DIR` | Data folder. Demo mode adds a `demo` subfolder to it. |
| `ABM_FIXTURES` | Demo mode: `1` for `mixed`, or a scenario name (`mixed`, `states`, `empty`, `exhausted`, `flaky`). `--fixtures=<scenario>` on the command line does the same. |
| `ABM_DEMO_HISTORY` | `1` seeds demo history in the `mixed` scenario. |
| `ABM_EXTRA_HOSTS` | Extra `Host` values (loopback names with a port) the server accepts. For the dev proxy. |
| `ABM_DIST_DIR` | Serve the built dashboard from another folder. |
| `ABM_TIMEZONE` | Time zone used for calendar days. Default is the PC's own. |
| `ABM_WIFI_PORT` | Port of the Wi-Fi listener. Default 4843. |
| `ABM_CLAUDE_CONFIG_DIR`, `CLAUDE_CONFIG_DIR` | Claude Code's configuration folder. Default `~/.claude`. |
| `ABM_CLAUDE_PATH`, `ABM_CODEX_PATH`, `ABM_AGY_PATH`, `ABM_GEMINI_PATH`, `ABM_GROK_PATH`, `ABM_TAILSCALE_PATH` | Use this executable (or `.js` entry point) instead of searching PATH. Used as given or not at all. Tests point these at the fakes in `tests/fixtures/`. |
| `ABM_DEV` | `1` for development mode. Set by `scripts/dev.mjs`. |
| `ABM_NO_PROVIDER_PROCESSES` | `1` never starts a provider tool (tests). |
| `ABM_NO_REAL_TAILSCALE` | `1` never runs this PC's own Tailscale: only a fake named in `ABM_TAILSCALE_PATH`, and without one, Tailscale counts as not installed. The unit and browser tests set it, so a test that times out can't change your real Serve settings. |
| `ABM_QUIET` | `1` silences info and warning logs (tests). |
| `ABM_DIAGNOSTICS` | `1` logs slow database calls, a blocked event loop and slow requests (SQL text only, never values). The browser tests set it. |
| `CLAUDE_CODE_GIT_BASH_PATH` | Claude Code's own setting, read by the status-line script (`bridge/claude-statusline.mjs`) to find Git Bash when it runs a status line you had before. |
| `PW_CHANNEL` | Playwright browser channel. Default `msedge`. |
| `ABM_NO_BROWSER` | `1`: the tray app opens no browser and starts the launcher with `-NoBrowser` (tests). |
| `ABM_TOAST_AUMID` | App id used for the server's fallback desktop notifications. Default: Windows PowerShell's. |
| `ABM_RELEASE_DIR` | Packaging output folder instead of `release\`. It must be new or empty. Use it when the source folder is cloud-synced. |
| `ABM_NODE_LICENSE` | Path to the official Node.js `LICENSE` for the bundled `node.exe`. |
| `ABM_STRICT_NODE_LICENSE` | `1` makes staging stop, instead of warning, when `desktop/node-LICENSE.txt` belongs to another Node.js version than the bundled one (the release workflow sets it). |
| `ABM_ISCC` | Path to `ISCC.exe` (Inno Setup 6) when it is somewhere unusual. |
| `ABM_SIGN_PFX`, `ABM_SIGN_PFX_PASSWORD`, `ABM_SIGN_THUMBPRINT`, `ABM_SIGN_TIMESTAMP_URL` | Code signing for `npm run package`. See [RELEASING.md](RELEASING.md). |

## How the pieces connect

- `server/index.ts` builds the config (`server/config.ts`), opens the database, creates the `Monitor` with the provider adapters, creates the Hono app with `createApp` (`server/app.ts`), and listens on loopback. The Wi-Fi listener reuses the same app.
- The UI talks only to `/api/*` on its own origin (`src/lib/api.ts`). Types shared with the server are in `shared/types.ts`; the UI imports them with `import type`, and a few formatting helpers (`src/lib/format.ts`) are used by the command-line tool as well.
- Provider adapters are pure-ish: they take an `AdapterContext`, run the official tool, and return an `AdapterResult`. Scheduling, staleness and history are the monitor's job. See "Adding a provider adapter" in [../CONTRIBUTING.md](../CONTRIBUTING.md).
- The database layer opens `monitor.db` with a journal safety check and runs the migrations in `server/db.ts` in order. To change the schema, append a migration; never edit one that has shipped.
- Writes to the Claude Code `settings.json` always back it up first, write atomically, and refuse to touch a file that is not valid JSON (a byte-order mark at its start is ignored).

## Debugging

- Logs: the console when you run the server yourself (`npm run dev`, `npm start`). When the launcher or the tray app started it, `logs\server.log` and `logs\server.err.log` in the data folder. The server itself writes `logs\startup-error.log` when a start fails. The tray app writes `logs\tray.log`.
- The data-source details in the dashboard's Settings show what each adapter found: tool paths, sign-in state, last reading and the raw-output path for Gemini.
- `scripts/adapter-smoke.ts` shows exactly what each adapter returns for your accounts.
- If a CLI's output changes, capture one reply from the real tool, remove identifiers, and add it to `tests/server/providers.test.ts` as the failing case before changing the parser.
- The Gemini adapter keeps the raw output of its last check in `gemini\last-agy-output.json` (emails removed).

## Installer and tray host

The release adds a Windows tray host and an installer.

- **Tray host.** `desktop/AIBucketMonitor.cs`, with `desktop/AIBucketMonitor.manifest` and `desktop/AssemblyInfo.cs`. It is a small C# program, built with the .NET Framework C# compiler that ships with Windows (`csc.exe` under `%windir%\Microsoft.NET\Framework64\v4.0.30319\`), so it needs no extra SDK. The comment at the top of the source lists its command-line options (`--no-browser`, `--exit`, `--reset-password`) and the environment variables it honours.
- **Staging.** `npm run package:stage` runs `scripts/stage-release.ps1`. It type-checks, builds the dashboard, installs the production dependencies (`npm ci --omit=dev`), copies the server, scripts and a Node.js runtime, compiles the tray host, writes third-party notices, and checks that the result contains no tests, sources or personal files. The output goes under `release\`; the program folder is `release\stage\`. It needs Node.js 24.7 or newer and `npm` on PATH, and downloads nothing beyond what `npm ci` fetches from `package-lock.json`.
- **Installer.** Built with Inno Setup 6, from the staged folder. `npm run package` runs `scripts/build-installer.ps1`. A per-user installation of Inno Setup puts its compiler at `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`.

## Dependencies

The server's dependencies are deliberately few: Hono, its Node adapter, and `uqr` for QR codes (drawn locally, never fetched). The dashboard's libraries (React, Radix, Lucide and the bundled font) are compiled into `dist/` by Vite. Adding any dependency needs a reason and a discussion first. Prefer Node built-ins.

`node scripts/license-report.mjs --summary` lists the licenses of the whole dependency tree and flags anything that is not on its allow-list.
