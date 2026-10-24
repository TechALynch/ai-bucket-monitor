# Contributing to AI Bucket Monitor

Thank you for considering a contribution. AI Bucket Monitor is maintained by AJACE Holdings LLC. It is a small, local-first Windows dashboard, and the most valuable contributions keep it honest, private and easy to reason about.

Please read the [Code of Conduct](CODE_OF_CONDUCT.md) first. Report security problems privately, as described in [SECURITY.md](SECURITY.md), not in a public issue.

**One maintainer, in spare time.** Replies to issues and reviews of pull requests can take a while, and no response time is promised. Small, focused pull requests with tests are the quickest to review. For anything bigger than a bug fix, open an issue first so the approach can be agreed before you spend time on it. How issues are labeled and triaged is described in [docs/MAINTAINING.md](docs/MAINTAINING.md).

## What this project promises

Changes are judged against these. If a change weakens one, say so plainly in the pull request.

- **Honest numbers.** Unknown is `null`, never zero. Every number says where it came from and how fresh it is. Stale readings are labeled, not hidden.
- **Official sources only.** Usage is read through each provider's own installed tool. No private endpoints, no credential files, no browser cookies, no signing in on the user's behalf.
- **Reading costs nothing.** A check must never spend the quota it is measuring.
- **Local-first.** No telemetry, no analytics, no server run by the maintainers. See [docs/PRIVACY.md](docs/PRIVACY.md).
- **No new runtime dependencies without a discussion.** The server runs on Node built-ins and Hono.

## Set up

You need:

- Windows 11. The launcher, the folder permissions and the Wi-Fi certificate use Windows tools.
- Node.js 24.7 or newer (`node --version`). The app uses Node's built-in SQLite, Argon2id and TypeScript type stripping.
- Git.
- Optional: Microsoft Edge for the browser tests, or Playwright's own Chromium (run `npx playwright install chromium` once, then set `PW_CHANNEL=chromium`), and the provider tools (Claude Code, Codex CLI, Antigravity CLI, Grok CLI) if you want live data.

```
git clone <your fork's URL>
cd <the cloned folder>
npm ci
npm run dev:fixtures
```

`npm run dev:fixtures` starts the API with labeled demo data and the Vite dev server with hot reload, at <http://127.0.0.1:5173>. It does not need any provider tool. The first time, create the admin password with the setup code printed in the log or saved as `setup-code.txt` in the demo data folder.

Useful commands:

| Command | What it does |
|---|---|
| `npm run dev:fixtures` | Demo data. API on port 4839, UI on 5173. Data in `%LOCALAPPDATA%\AIBucketMonitor\demo`, or `<ABM_DATA_DIR>\demo`. |
| `npm run dev` | Real providers. API on 4839, UI on 5173. Data in `%LOCALAPPDATA%\AIBucketMonitor\dev`. |
| `npm run typecheck` | Type-checks the dashboard, the server and the browser tests. |
| `npm test` | Server unit and integration tests (Vitest). |
| `npm run build` | Typecheck, then build the dashboard into `dist/`. |
| `npm run test:e2e` | Browser tests and accessibility scans (Playwright). Run `npm run build` first. |
| `npm start` | Run the built server on port 4829. |

Set `ABM_DATA_DIR` to a scratch folder if you also use a real install on the same PC, so development never shares its folder. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) has the full list of scripts and environment variables, and [docs/TESTING.md](docs/TESTING.md) explains the test layers and what is not automated.

### Demo (fixture) mode

Demo mode replaces the real providers with deterministic fake ones (`server/providers/fixtures.ts`). Every value is marked `fixture`, the UI shows a banner, and the data goes to its own `demo` subfolder so it never mixes with real data.

```
npm run build
set ABM_PORT=4830
set ABM_DATA_DIR=%TEMP%\abm-demo
node --disable-warning=ExperimentalWarning server/index.ts --fixtures=mixed
```

(In PowerShell: `$env:ABM_PORT = '4830'` and `$env:ABM_DATA_DIR = "$env:TEMP\abm-demo"`.) The server stores demo data in the `demo` subfolder of that folder. The scenarios are `mixed`, `states`, `empty`, `exhausted` and `flaky`. `.claude/launch.json` has one launch entry per scenario. To finish first-time setup on a throwaway demo instance without typing, run `node scripts/demo-setup.mjs 4830 %TEMP%\abm-demo\demo` from the repository root (PowerShell: `"$env:TEMP\abm-demo\demo"`; the second argument is the folder that holds `setup-code.txt`, which in demo mode is the `demo` subfolder). It uses the test-only password in `e2e/test-credentials.ts`.

## Project layout

| Folder | Contents |
|---|---|
| `server/` | The Node server: `app.ts` (HTTP), `access.ts` (who may connect), `monitor.ts` (scheduler), `db.ts`, `settings.ts`, `wifi.ts`, `auth/`, `cli/`, `lib/` |
| `server/providers/` | One adapter per provider, plus the demo-data adapter and shared helpers |
| `shared/` | `types.ts`, the contract between server and UI |
| `src/` | The React dashboard |
| `bridge/` | The Claude Code status-line script |
| `claude-plugin/` | The Claude Code plugin and its marketplace manifest |
| `scripts/` | Launcher, stop and reset scripts (PowerShell), icon and screenshot helpers, dev runner |
| `tests/` | Vitest tests and fake provider CLIs in `tests/fixtures/` |
| `e2e/` | Playwright tests |
| `docs/` | Architecture, privacy, remote access, providers, development, testing |

## Adding a provider adapter

An adapter turns one provider's official tool into `Allowance` objects. The interface is in `server/providers/types.ts`:

```ts
export interface ProviderAdapter {
  id: ProviderId;
  displayName: string;
  /** Default minimum minutes between automatic refreshes (cheap sources can be faster). */
  minIntervalMinutes: number;
  /** Links shown even when a refresh fails outright. */
  staticLinks: ProviderLink[];
  refresh(ctx: AdapterContext): Promise<AdapterResult>;
}
```

- `AdapterContext` gives you `config`, `db`, `manual` (true when the user pressed Refresh) and `now`.
- `AdapterResult` holds `connection` and `connectionDetail`, `plan`, `accountLabel`, `liveCapable`, `allowances`, `info`, `unsupported` (what cannot be read, with why and a link), `links`, `error`, and `sourceDetails` for the Settings data-source panel.
- The monitor does the rest: scheduling and backoff, keeping the last reading when a refresh fails, marking readings stale or expired against `STALE_AFTER_MS`, and recording history.

Steps:

1. Add the id to `ProviderId` and `PROVIDER_IDS` in `shared/types.ts`, then run `npm run typecheck`. The compiler lists every `Record<ProviderId, ...>` that needs an entry.
2. Write `server/providers/<name>.ts` and register the adapter in the `adapters` list in `server/index.ts`. Use `resolveCli` and `runCommand` from `server/lib/exec.ts` to find and run the tool.
3. Add deterministic demo data to `server/providers/fixtures.ts` so the UI and browser tests can show it.
4. Add a fake version of the tool in `tests/fixtures/` (see `fake-codex.mjs`, `fake-agy.mjs` and `fake-grok.mjs`) and tests in `tests/server/providers.test.ts`. Tests point the adapter at the fake with an `ABM_<TOOL>_PATH` override.
5. Add the logo and any sign-in or setup flow in the UI and in `server/lib/exec.ts`.
6. Describe the source in [docs/PROVIDERS.md](docs/PROVIDERS.md), and in [docs/PRIVACY.md](docs/PRIVACY.md) if anything new leaves the PC. If the app now runs a new program, [SECURITY.md](SECURITY.md) lists it: mention that in the pull request so the maintainer can update it.

### The honesty rules for adapters

These are not style preferences. A reviewer will check each one.

1. **Unknown is `null`, never zero.** Never turn a missing, unparseable or ambiguous value into `0`. A window that has reset since the reading is "unknown until the next reading".
2. **Use only the provider's own installed tool.** The app never calls a provider's web endpoints itself. Prefer what the provider documents; if a request the tool answers is not documented, or the provider calls it experimental, label the source **Experimental** and say so in [docs/PROVIDERS.md](docs/PROVIDERS.md). No private endpoints, no reading credential files (`~/.claude/.credentials.json`, `~/.codex/auth.json`, `oauth_creds.json` and the like), no browser cookies or storage, no scraping a signed-in page, no automating a sign-in.
3. **Label the source.** Every allowance carries a `source` (`DataSource`: a short name, a kind, and one sentence saying exactly where the number comes from). Use `verification: 'verified'` only for values read from the official machine-readable source. Set `observedAt` to when the provider produced the value.
4. **Reading must not spend quota.** If the tool could start a model turn, inspect its reply for turns, tokens or cost, pause automatic checks (store a latch in the `kv` table, as `claude.ts` and `gemini.ts` do) the first time one appears, and fail closed on a reply you do not recognise.
5. **Derive windows from what the provider reports.** Use the reported duration or name (`windowLabel`), not an assumed plan size.
6. **Fail honestly.** On an error set `error` and return no invented readings. The monitor keeps the last reading as stale.
7. **Say what cannot be read.** Fill `unsupported` with the reason and a link to where the user can see it.
8. **Run tools safely.** No shell, fixed arguments, a timeout, an empty working folder the app owns, and never any request input interpolated into a command line.
9. **Parse strictly.** Show a value only when its meaning is unambiguous. Keep raw output only in the local data folder, with email addresses removed.
10. **Manual values stay manual.** Provider-reported values and values the user typed are never merged into one number.

## Code style

- TypeScript with `strict`. ESM everywhere. Relative imports include the `.ts` extension.
- The server runs TypeScript directly through Node's type stripping, so use only erasable syntax: no `enum`, no `namespace`, no constructor parameter properties (`erasableSyntaxOnly`). Use `import type` for types (`verbatimModuleSyntax`). Unused locals and parameters are errors.
- No native modules. Prefer Node built-ins.
- There is no formatter configuration. Match the code around you: two-space indentation, single quotes, semicolons, trailing commas.
- Comments say why, not what. User-facing text is plain, specific and calm: say what happened and what to do next. No marketing language and no emojis.
- React 19 function components, Tailwind CSS 4, Radix primitives. Keep the UI usable at phone width and with a keyboard; the browser tests run accessibility scans.
- Line endings are LF, except `*.cmd`, which are CRLF (see `.gitattributes`).
- PowerShell scripts run by Windows PowerShell 5.1 must be plain ASCII.

## Commits and pull requests

- Branch from `main`. Keep each pull request to one concern, and keep unrelated reformatting out of it.
- Write the commit message as an imperative summary line of about 72 characters, a blank line, then a body that explains why. Look at `git log` for the tone.
- Describe in the pull request what changed, why, how you tested it, and anything you could not test (for example "not tried on a real tailnet").
- For UI changes include a screenshot at desktop and phone width.
- Before you open it, run `npm run typecheck` and `npm test`, and `npm run test:e2e` when you changed the UI or server behaviour.
- Add or update tests with the change, and update the relevant page in `docs/`. Add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.
- Never commit data folders, databases, tokens, `.env` files, certificates, or `test-results/`. `.gitignore` covers the usual names, but check your diff.
- Pull requests are checked by the workflows in `.github/workflows/`. For a first-time contributor, GitHub waits for the maintainer to approve the run.

## Security-sensitive changes

Treat these areas as sensitive: sign-in, sessions and tokens (`server/auth/`, the session code in `server/app.ts`), access rules (`server/access.ts`, `server/wifi.ts`), anything that starts a process (`server/lib/exec.ts`, the provider adapters), the Claude Code bridge and plugin, the launcher and stop scripts, and the data-folder permissions.

For a change in those areas:

- Explain in the pull request what the change lets someone do that they could not before, and what it blocks.
- Fail closed. When a check cannot be made, refuse.
- Keep "this PC" strict: never widen what counts as a direct local request, and never let a request that arrived through a proxy or tunnel perform an action that runs a program or changes access.
- Add tests next to the existing ones in `tests/server/access.test.ts` and `tests/server/app.test.ts`.
- Do not add an outbound network request without updating [docs/PRIVACY.md](docs/PRIVACY.md), and expect it to be questioned: the answer to "can this be done by the provider's own tool?" is usually yes.
- Do not weaken the Content-Security-Policy, the Host allow-list, or the CSRF and Origin checks to make a feature easier.
- Update the threat model in [SECURITY.md](SECURITY.md) if the change moves a boundary. Flag it in the pull request; the maintainer owns that file.

## Reporting a bug or asking for a feature

Use the issue forms: [report a bug](https://github.com/TechALynch/ai-bucket-monitor/issues/new?template=bug_report.yml) or [request a feature](https://github.com/TechALynch/ai-bucket-monitor/issues/new?template=feature_request.yml). The app links to them from **Settings → Help & feedback**. Check the [open bugs](https://github.com/TechALynch/ai-bucket-monitor/issues?q=is%3Aissue%20is%3Aopen%20label%3Abug) first; a thumbs-up on an existing issue helps more than a duplicate.

For a bug, the form asks for the app version (Settings → About), your Windows version, the provider, and how you opened the dashboard (on the PC, through Tailscale, or on the home Wi-Fi). If you run from source, add your Node version. Copy the relevant lines of `logs\server.log` from the data folder, and remove anything personal first: the log can contain file paths, account names and your Tailscale account or tailnet name. Never paste passwords, tokens, setup codes or the contents of credential files.

## License

By submitting a contribution, you agree that it is licensed under the project's license, as stated in [LICENSE](LICENSE). Only submit work you have the right to contribute.
