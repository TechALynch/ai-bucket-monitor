# Windows desktop packaging

AI Bucket Monitor can be installed like a normal Windows app: one installer, a notification-area icon,
and nothing else to install (no Node.js, no terminal). Copyright (c) 2026 AJACE Holdings LLC. MIT License.

| Folder / file | What it is |
|---|---|
| `desktop/AIBucketMonitor.cs` | The tray host, compiled to `AIBucketMonitor.exe` with the C# compiler built into Windows (C# 5, no extra tools). |
| `desktop/AssemblyInfo.cs`, `desktop/AIBucketMonitor.manifest` | Version, company and manifest of that exe. The version is replaced with `package.json`'s at build time. |
| `installer/AIBucketMonitor.iss` | The Inno Setup 6 script. `installer/what-this-app-does.txt` is its "what this app does" page. |
| `scripts/stage-release.ps1` | Builds the clean program folder `release/stage/`. |
| `scripts/build-installer.ps1` | Stages, then builds `release/AIBucketMonitor-Setup-<version>.exe` and `release/SHA256SUMS.txt`. |

## Build

```
npm run package          # stage + installer (needs Inno Setup 6)
npm run package:stage    # only the program folder, release/stage/
```

Needs Node.js 24.7+ on the PATH (its `node.exe` is copied into the package), the .NET Framework C#
compiler that ships with Windows, and Inno Setup 6 (`ISCC.exe`, per-user install is found automatically).
Nothing else is downloaded except what `npm ci --omit=dev` fetches for the production dependencies.

Output goes to `release/` (git-ignored). If the source folder is synced to a cloud drive, set
`ABM_RELEASE_DIR` to a new or empty folder elsewhere; the build keeps its files there instead.
The dashboard is built straight into the stage, so the working tree's `dist/` (which a running source
checkout serves) is never touched.

The staged folder holds only what a running copy needs: `server/`, `shared/`, the built `dist/`, `bridge/`,
`claude-plugin/`, four launcher scripts, `assets/`, production `node_modules/`, `node/node.exe`, and the
licenses. `stage-release.ps1` fails if sources, tests, source maps, git data, secrets or this PC's user and
folder names end up in it.

**Node.js license.** Staging takes the official LICENSE from `ABM_NODE_LICENSE`, else from beside `node.exe`
(a Node.js zip or the release workflow's runtime has it there), else `desktop/node-LICENSE.txt`, which is for the
version in `desktop/node-LICENSE.version`: a local build warns, and a release refuses, when the bundled runtime is
another version. With none of them, a local build gets a short notice that points at the official text. See
[docs/LICENSING.md](../docs/LICENSING.md) section 3.

**Signing.** Unsigned by default (Windows SmartScreen will warn). Set `ABM_SIGN_PFX` and
`ABM_SIGN_PFX_PASSWORD`, or `ABM_SIGN_THUMBPRINT`, in the environment of the build; `build-installer.ps1`
then signs `AIBucketMonitor.exe` and the setup program with `signtool` and verifies them. Secrets are never
written to a file or printed.

## What the tray host does

- One copy per program file (named mutex), so `--exit` always reaches the one that runs. Starting it again asks the
  running copy to open the dashboard, or, with `--no-browser`, to make sure the server runs (after the stop script
  stopped it, for example). Started with another port or data folder than the running copy's, it says so and exits
  (code 4) instead of passing on a request that copy would carry out with its own settings.
- Makes sure the local server is running (the bundled `node.exe` running `server\index.ts`, hidden, logs in
  `<data>\logs`). Before it trusts a server on the port it checks the HMAC proof against
  `runtime\shutdown.token`, the same check as `scripts/Start-AIBucketMonitor.ps1`.
- Opens the dashboard by running that PowerShell launcher, so the setup code and single-use sign-in link
  work exactly as they do from a source checkout. The bundled Node.js is put on the PATH of that child
  process only. The launcher runs from the home folder, so it never keeps the program folder in use. It ends
  itself after 150 seconds, the tray ends it after 3 minutes, and Exit and `--exit` end it at once through a
  named event (`-StopEvent`), one left by a tray that crashed included.
- Tooltip: "N of M providers live" (polled from `/api/internal/summary` once a minute). The icon first registers with the
  plain product name, because Windows keeps the first tooltip it sees as the icon's name, for good, and shows it in
  front of the current one.
  Menu: Open dashboard, Pause/Resume monitoring (`/api/internal/monitoring`), Start with Windows (per-user
  `Run` key), Open data folder, About, Exit. Usage alerts queued by the server
  (`/api/internal/alerts/pending`) are shown as notifications.
- Started from inside a packaged app (the Claude desktop app's Code tab, for one), where
  Windows would give it and the server a private copy of `%LOCALAPPDATA%` and so a separate data folder, it asks
  the Windows desktop (Explorer) to start it again outside the package, with the same switches plus `--port`,
  `--data-dir` and `--via-desktop`, and exits. It writes nothing before that, not even `tray.log`. `--exit` is not
  handed over: it works across the package boundary and the installer needs its exit code. See
  `server/lib/packageContainer.ts`.
- Closing the browser never stops monitoring; only Exit does. On resume from sleep it re-checks the server
  and restarts it if it died. A crashed server (runtime files left behind) is restarted, at most three times
  in 30 minutes.
- Talks only to `127.0.0.1`, never through a proxy, and sends the token only to a server that just proved it
  knows it. No telemetry.

Exit, and `--exit`, only stop a server that was started from this program folder (a `node.exe` running from
`node\node.exe`); a source checkout's server on the same port is left alone. A copy run with another port or data
folder than the defaults (its icon's name shows the port) stops only the server its data folder recorded for its port,
since the normal server of this program folder may be running too. A copy that changed only the port shares the
default data folder: when the server on the default port wrote its runtime files last, Exit leaves both servers
running (`tray.log` says so), and `--exit` with that `--port` exits with code 2. A plain `--exit` (no `--port` or `--data-dir`), as the installer runs it, ends every
server of this program folder whatever `ABM_PORT` and `ABM_DATA_DIR` say.

### Command line

| Switch | Effect |
|---|---|
| *(none)* | Start, or ask the running copy to open the dashboard. |
| `--no-browser` | Start without opening the dashboard; when a copy is already running, ask it to make sure the server runs. Used by "Start with Windows". |
| `--port N`, `--data-dir PATH` | The same as `ABM_PORT` and `ABM_DATA_DIR`, which they override. Used when a start is handed to the Windows desktop (see below), because environment variables don't go with it. |
| `--via-desktop` | This copy was started through the Windows desktop on purpose: if it still finds itself inside a package, it refuses (exit code 3) instead of handing over again. |
| `--exit` | Stop the running copy and its server. Exit code 0: nothing was running; 10: a running copy was stopped; 2: something could not be stopped; 4: given `--port` or `--data-dir`, and the copy that runs has other ones (it is left running). Used by the installer and uninstaller, without `--port` or `--data-dir`. |
| `--reset-password` | Run the admin-password reset in a console window. |

A start inside a package is not handed over, and says why, when `ABM_` settings were set that a program the desktop
starts would not get (anything but the port, the data folder, `ABM_NO_BROWSER`, `ABM_QUIET`, the ones the server
never inherits and the build scripts' own, unless the same value is stored for the account or the PC).

Environment: `ABM_DATA_DIR`, `ABM_PORT` (as for the server), and `ABM_NO_BROWSER=1` (the launcher runs but
never opens a browser; for tests).

## Installer

Per-user (`PrivilegesRequired=lowest`, `{localappdata}\Programs\AI Bucket Monitor`), no administrator rights.
Tasks: desktop shortcut (on) and Start with Windows (off). Before an update or uninstall it runs
`AIBucketMonitor.exe --exit`; if that cannot stop everything it refuses to continue instead of ending
other programs. Settings and history live in `%LOCALAPPDATA%\AIBucketMonitor`, outside the program folder,
so updates keep them; the uninstaller keeps them unless asked (the prompt defaults to No; a silent
uninstall keeps them unless `/DELETEDATA=1` is passed).

On an update the Start with Windows box starts from what the tray menu's switch is now, and a silent update
leaves the switch as it is unless `/TASKS` or `/MERGETASKS` asks for it. When `AIBucketMonitor.exe` is there
but Windows cannot start it (a damaged file, or one blocked by security software), Setup and the uninstaller
carry on instead of refusing, so the app can be repaired or removed.

Silent install, for scripts: `AIBucketMonitor-Setup-<version>.exe /CURRENTUSER /VERYSILENT /SUPPRESSMSGBOXES /TASKS=""`
