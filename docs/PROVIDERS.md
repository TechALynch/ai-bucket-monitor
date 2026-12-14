# Providers

This page says exactly what AI Bucket Monitor reads for each provider, from which official tool, which limits that covers, and what it cannot see. Everything here is taken from the adapters in `server/providers/` and their tests.

Related pages: [ARCHITECTURE.md](ARCHITECTURE.md), [PRIVACY.md](PRIVACY.md), [CONTRIBUTING.md](../CONTRIBUTING.md) (how to add a provider).

## Status labels

| Label | Meaning |
|---|---|
| **Supported** | Read from an interface the provider documents or ships as its official, machine-readable interface. The app only ever uses its read-only parts. The format can still change when the provider updates its tool. |
| **Experimental** | Works today, but the interface is labeled experimental or early access by its provider, or its output shape is not formally documented, so the app parses it strictly and shows nothing rather than guess. It may stop working after a provider update. |
| **Manual tracking** | A value you type in yourself. It is labeled "Manual" and "Entered by hand", is never mixed with provider-reported values, and is not used for history, pace, alerts or the recommendation. |
| **Planned** | Nothing is promised. No provider source is currently planned in this repository. Ideas that were evaluated and not built are listed on the relevant page (for example [REMOTE-ACCESS.md](REMOTE-ACCESS.md#cloudflare-tunnel-with-cloudflare-access-evaluation)). |

Unsupported methods are deliberately not used: this app never calls a provider's private endpoints, never reads credential files, never reads browser cookies, and never signs in for you. It only asks each provider's own installed tool, which uses its own sign-in.

## At a glance

| Provider | Official tool | Source | Status | Default check rate |
|---|---|---|---|---|
| Claude (Pro and Max; Team untested) | Claude Code (`claude`) | Live `get_usage` control request | Experimental | Every minute tick; the CLI runs at most every 5 minutes |
| Claude | Claude Code plugin | `session.measure` event, after each reply | Experimental | Per Claude Code reply; file read every minute |
| Claude | Claude Code status line | Documented status-line input, after each reply | Supported | Per Claude Code reply; file read every minute |
| OpenAI (ChatGPT plans) | Codex CLI (`codex`) | `app-server`: `account/rateLimits/read` | Experimental | Your interval (default 5 min), never faster than 2 min |
| Gemini (Google AI Pro and Ultra), optional, off by default | Antigravity CLI (`agy`) | `agy -p "/usage"` and `agy -p "/credits"` | Experimental | Your interval, never faster than 10 min |
| Grok (SuperGrok, SuperGrok Heavy, X Premium), optional, off by default | Grok CLI (`grok`) | `grok agent stdio`: `x.ai/billing` | Experimental | Your interval, never faster than 5 min |
| Any | You | Manual entry | Manual tracking | Not polled |

## Claude

**What is read:** your Claude plan usage, as Claude Code itself reports it. The Claude apps (claude.ai, desktop, mobile) and Claude Code draw from one shared pool, so one reading covers all of them.

### Sources, in order of preference

1. **Live check (Experimental).** If the `claude` command is signed in with a Claude plan, the server runs Claude Code headless and sends two control requests, `initialize` and `get_usage`, over its stream-json protocol. This is the same data as Claude Code's `/usage` screen. It does not wait for a Claude Code reply, so time spent in the Claude apps shows up within minutes. Anthropic documents the stream-json input but, as far as we could find, not the `get_usage` request itself, so an update could change it. When it stops working, the card falls back to the plugin or status-line readings.
2. **Plugin (Experimental).** `claude-plugin/ai-bucket-monitor-usage` listens for Claude Code's `session.measure` event and records the usage figures Claude Code has already computed. It runs in the Claude desktop app as well as terminals. It depends on Claude Code's plugin hook modules, which Claude Code's own `claude plugin test` command describes as early access.
3. **Status line (Supported).** `bridge/claude-statusline.mjs` is run by Claude Code as its status line, receives Claude Code's documented status-line JSON, and keeps only `rate_limits`. It works in terminal sessions only; the desktop app does not run status lines.

Connect (on the Claude card, from this PC) installs the plugin and, when a Node.js other than the app's own is on PATH, the status line: its command runs `node`, and the installed app never puts its own Node.js on PATH. If Claude Code is missing, Connect changes nothing. The live check needs only the `claude` command signed in; the card offers **Sign in to Claude Code** (`claude auth login`) when it is not.

### Buckets

| Bucket (id) | From | Notes |
|---|---|---|
| 5-hour session (`claude.five_hour`) | all three | Window of 300 minutes. |
| Weekly, all models (`claude.seven_day`) | all three | Window of 10,080 minutes. |
| Weekly · Sonnet (`claude.seven_day_sonnet`) | live check | Shown only for Max and Team plans (or an unknown plan), as Claude Code's `/usage` does. |
| Weekly · `<model>` (`claude.model_<name>`) | live check | One row per entry Claude Code lists as model-scoped (for example Opus or Fable, when your plan has them). Named by Claude Code. |
| Claude Code and Cowork credit (`claude.cinder_cove`) | live check | A one-time credit; "resets" is when it expires. |
| Usage credits this month (`claude.extra_usage`) | live check | Spend beyond plan limits. Dollar amounts are shown for USD accounts; other currencies show a percentage only. |
| Spend limit (`claude.spend_limit`) | plugin, status line | Only when Claude Code reports it. |

Not shown, on purpose: the Opus-only and third-party-app weekly rows, which Claude Code's `/usage` screen does not show either. On a Pro plan with no Fable allowance, the card says Fable requests are billed from usage credits.

### What cannot be tracked

- Per-model weekly limits and extra-usage spend while the `claude` command is signed out. The plugin and status line carry only the 5-hour, weekly and spend-limit figures. The card links to `claude.ai/settings/usage`.
- Saved one-time limit resets. Claude shows them only on its usage page and when you reach a limit.
- Claude Code signed in with an API key or a cloud provider. Plan limits do not apply to it, so the card is manual-only.

### How often, and how fresh

- The monitor checks Claude every minute. `claude auth status --json` is cached for 10 minutes. The live check runs at most every 5 minutes on automatic refresh and at most every 30 seconds on manual Refresh. After a failed check the adapter tries again after a minute, but when the failure is reported as an error the normal failure back-off applies (2, 4, 8, then at most 12 minutes for Claude).
- A reading from Claude Code's saved copy (up to an hour old) is shown stale and kept out of history. The adapter recognises it by the absence of the per-model rows that a fresh answer lists, once it has seen a fresh answer with those rows for this account.
- If a live check fails after live readings worked, the last live reading is kept and marked stale, rather than older plugin numbers, unless the plugin recorded something newer.

### Why reading costs no quota

- `claude auth status --json` is an official, local command and makes no model request.
- The live check sends only control requests, never a user message. It runs with no tools (`--tools ""`), no MCP servers (`--strict-mcp-config` with an empty config), no slash commands, no hooks (`--settings {"disableAllHooks":true}`, so neither your own hooks nor plugins' hooks run for it), no session persistence, and from an empty folder (`claude\cwd` in the data folder). It runs without the `CLAUDE_*` and `ANTHROPIC_*` variables a Claude desktop session sets (except `CLAUDE_CONFIG_DIR`), so it reports the CLI's own sign-in.
- Every `get_usage` answer includes the check session's own cost and model usage. **Automatic pause:** if a check ever shows a non-zero cost, any model usage, any API duration, or any `assistant` or `result` message, the app records a latch (`claude.getUsageLatch`) and stops the live checks. The card says why. Pressing Connect on the Claude card clears it. The behaviour is covered in `tests/server/claude.test.ts`.
- The plugin and the status line add no request at all. They record numbers Claude Code already had.

## OpenAI (Codex and ChatGPT Work)

**What is read:** your ChatGPT plan's Codex limits, through the Codex CLI's official `app-server` protocol (JSON-RPC over stdio), using Codex's own ChatGPT sign-in. **Status: Experimental**: OpenAI documents the `account/read` and `account/rateLimits/read` methods and the default stdio transport, but labels the `app-server` command itself Experimental, which it defines as unstable and something it may remove or change.

### Methods used

`initialize`, then `initialized`, then `account/read` (with `refreshToken: false`), then, only for a ChatGPT sign-in, `account/rateLimits/read`. Nothing else is ever sent. The client's source forbids `account/rateLimitResetCredit/consume` and `account/sendAddCreditsNudgeEmail`, and never sends `supportsLunaReserve`.

### Buckets

| Bucket | Notes |
|---|---|
| 5-hour window, Weekly | The `primary` and `secondary` windows, named by their length (300 and 10,080 minutes). A plan with only a weekly window shows only that. Ids look like `openai.codex.300`. |
| Model-specific buckets | One set per `limitId` in `rateLimitsByLimitId`, shown by name (for example "GPT-5.5 Spark · Weekly" in the tests, or the Luna Reserve fallback allowance). Names come from the CLI's own bucket name. |
| Codex credits (`openai.credits`) | The credit balance, used after plan limits are reached. "Unlimited" is shown as a fact, not a number. |
| Spend limit | A workspace-set limit, when the plan has one. |
| Banked resets | A count of available rate-limit resets. Their expiry dates are requested only on a manual Refresh. |
| Plan | Free, Go, Plus, Pro, Pro Lite, Pro Max, Team, Business, Enterprise, Edu. |

A window with no reset time yet is labeled "not started": it begins with your next Codex or Work message. Codex CLI, IDE, desktop app, cloud tasks and ChatGPT Work share these limits.

### What cannot be tracked

- ChatGPT chat limits (Thinking, image generation, voice, Deep Research). OpenAI exposes no API or sign-in scope for them. ChatGPT's own usage page (`chatgpt.com/settings/usage`) shows your usage while you are signed in; the card links to it. The app does not read that page: it is a signed-in web page, and reading it would mean using your browser's sign-in, which this app never does.
- Credit purchase history and usage breakdown (Codex usage dashboard only).
- OpenAI API platform usage. It is billed separately and needs an admin API key, so it is intentionally not mixed in.
- Codex signed in with an API key: plan limits do not apply, so the card is manual-only.

### How often, and how fresh

Follows your refresh interval (2, 5, 10, 15, 30 or 60 minutes; default 5), never faster than every 2 minutes. Each check starts `codex app-server`, waits up to 25 seconds, and ends its process tree.

### Why reading costs no quota

Only account and rate-limit read methods are called. The client never sends a method that can start a model turn, so there is no model request to pause on and no latch is needed. `tests/server/providers.test.ts` runs the adapter against `tests/fixtures/fake-codex.mjs`, which speaks only this subset. The response shape in the tests was captured from Codex CLI 0.159.2 with identifiers removed.

## Gemini (Antigravity)

**What is read:** quotas from Google's Antigravity CLI (`agy`), which Google moved Google AI Pro and Ultra users to from Gemini CLI. **Status: Experimental**, because the JSON shape of `/usage` and `/credits` is not formally documented. The adapter was written against agy 1.3.2 output.

**Off by default**, because of Google's terms (see [Provider terms](#provider-terms)): nothing runs `agy` until you turn Gemini on, and every control that does (the card, Settings → Providers, the first-run checklist) shows a note about those terms next to it. Manual values work while it is off. A database set up by an earlier version keeps Gemini as it was: on, unless it had been turned off (migration in `server/db.ts`; demo mode turns it on).

### Commands used

`agy -p "/usage" --output-format json --print-timeout 30s`, then `agy -p "/credits" ...` only after `/usage` answered cleanly and locally. Arguments go straight to the program with no shell, from an empty folder (`gemini\cwd`), with a 45 second limit and `AGY_CLI_DISABLE_AUTO_UPDATE=true`. Without that variable agy starts its background updater (at most every 15 minutes); the updater has no console, so on Windows the `agy --version` it runs gets a new console window, which flashed on screen. agy 1.4.5 accepts only `true` (`1` still starts the updater). agy still updates itself when you run it. `agy` is found on PATH, in `%LOCALAPPDATA%\agy\bin\agy.exe`, or through `ABM_AGY_PATH`. If `agy` is not installed, the Gemini card offers a button that runs Google's official installer in a visible terminal.

### Buckets

- Each model group `agy` reports with its own windows, from `remaining_fraction` and `reset_time`. On a Google AI Pro account in October 2026 these were "Gemini Models" and "Claude and GPT models" (5-hour and weekly each) and "Gemini 4 Argon" (a separate weekly quota on paid Pro plans). Only the main "Gemini Models" group is shown with plain window names; every other group carries its own name (for example "Gemini 4 Argon · Weekly"). The model list is the CLI's own description, and new or renamed groups appear automatically. A window that hasn't started can come without a real reset time: since about December 2026 agy sends the Unix epoch (1 January 1970) for the "Claude and GPT models" windows then. The card shows such a window without a reset time, not as one whose reset has passed.
- Google AI credits: the balance from `/credits` (`remaining_credits`), including zero.
- If the structured shape is not recognised, two fallbacks run (generic JSON shapes, and tab-separated text where the percentage is explicitly labeled used or remaining). A value is shown only when its meaning is unambiguous.

### What cannot be tracked

- **Gemini app limits** (5-hour and weekly, compute-based): Gemini 4, Deep Research, and image and video generation in the Gemini app. Google shows them only in the app under Settings, Usage limits, with no API or CLI. These are separate from Antigravity's own quotas, including its Gemini 4 Argon quota, which is read automatically. Use manual tracking for the app limits.
- Google AI credits (Flow, Whisk) without `agy`: your Google One AI activity page.
- Gemini API (AI Studio) quotas: billed per Cloud project and separate from the subscription.
- The Antigravity desktop app's own model quota display: it has no machine-readable export. The app only notes that the desktop app is installed.
- Gemini CLI quota: it has no non-interactive quota command. The app notes that it exists and never runs it.

### How often, and how fresh

At most every 10 minutes (your interval, never faster). A provider with no `agy` is re-checked hourly.

### Why reading costs no quota, and the automatic pauses

Print mode answers `/usage` and `/credits` without starting an agent turn, per the Antigravity CLI changelog noted in the comment at the top of `server/providers/gemini.ts`. A local answer reports `num_turns: 0` and zero tokens. The adapter does not rely on that alone:

- **Model turn:** if any reply shows a turn or tokens, the adapter sets `gemini.agyTurnLatch` and stops calling the CLI.
- **Unrecognised reply:** if agy exits cleanly with output the adapter cannot read, and the reply does not itself say it ran zero turns and used no tokens, it fails closed in case the CLI treated the command as a prompt: it sets the same latch and shows nothing. A reply that does say zero turns, whether an error or a format the adapter doesn't know, has provably spent nothing: the card shows the error and the next check tries again, with no pause.
- **No answer, three times in a row:** a run of timeouts or failures without a readable reply pauses checks for 6 hours, since a missing answer cannot prove nothing was spent. Three kinds of failure don't count, because none of them can have used quota: agy's own error says it never reached Google (the server name didn't resolve, or the connection didn't open, as on a PC without internet); the check ran more than a minute past its 45-second limit, which only happens when the PC slept during it; or the reply itself shows zero turns. The app opens no connection of its own to find this out.
- **The pause after no answers lifts itself:** 6 hours after it began, one check runs. If agy answers, checks resume; if it again gives no answer while it could reach Google, the pause starts over from then; if it couldn't reach Google, the pause stays as it was and the next check tries again. Before 1.0.0-beta.10 this pause lasted until Gemini was reconnected, so an hour without internet could stop Gemini checks for weeks.
- `/credits` is asked only after `/usage` answered cleanly, and a turn on `/credits` pauses checks while keeping the quotas just read.
- Pressing Connect on the Gemini card clears the latches at once; the model-turn and unrecognised-reply latches lift only that way. The model-turn, no-answer, offline, retry and `/credits` behaviours are covered in `tests/server/providers.test.ts` against `tests/fixtures/fake-agy.mjs`; the unrecognised-reply latch is not yet covered by a test.

A diagnostic copy of the last output is kept in `gemini\last-agy-output.json`, with email addresses removed.

## Grok (xAI)

**What is read:** your Grok subscription's usage pool, from xAI's Grok Build CLI (`grok`), with the CLI's own grok.com sign-in. **Status: Experimental**, because the request used is in xAI's open-source CLI but not in xAI's user documentation. Grok is optional and off until you turn it on.

### Why this method

xAI documents no interface for consumer subscription usage. The [Management API](https://docs.x.ai/developers/rest-api-reference/management) (`management-api.x.ai/v1/billing/teams/...`) covers xAI API teams and their prepaid or postpaid API billing only, so it is not used: API billing must not be shown as subscription usage. grok.com shows the pool under Settings → Usage, a signed-in web page that the app does not read. The Grok CLI's own `/usage` screen reads the pool through its agent mode, and that is what this adapter asks.

### Request used

`grok agent stdio` speaks the Agent Client Protocol (JSON-RPC over stdin and stdout, one object per line). The adapter sends `initialize` (offering no file or terminal capabilities), then the extension request `_x.ai/billing` with empty parameters (retried once as `x.ai/billing` if the CLI answers "method not found"), takes the reply and closes the CLI. It never sends `session/new`, `session/prompt` or `authenticate`, and refuses any request the CLI makes of it. The program runs with no shell, from an empty folder (`grok\cwd`), with a 25 second limit, with `XAI_API_KEY` and `GROK_DEPLOYMENT_KEY` removed from its environment (so the grok.com sign-in is used) and `GROK_TELEMETRY_ENABLED=0`. `grok` is found on PATH, in `%USERPROFILE%\.grok\bin\grok.exe`, or through `ABM_GROK_PATH`. If it is not installed, the Grok card offers a button that runs xAI's official installer and then `grok login` in a visible terminal.

The CLI answers `x.ai/billing` by fetching `https://cli-chat-proxy.grok.com/v1/billing?format=credits` with its saved sign-in (see `crates/codegen/xai-grok-shell/src/extensions/billing.rs` in [xai-org/grok-build](https://github.com/xai-org/grok-build)). The CLI refuses the request when it is signed in with an API key ("Billing data requires auth with grok.com"), so API billing can never come back this way.

### Buckets

| Reply field | Shown as |
|---|---|
| `config.creditUsagePercent`, `config.currentPeriod` | **Weekly usage** (or **Monthly usage**): one meter, `grok.pool`, percent used, reset at `currentPeriod.end`. With `isUnifiedBillingUser: true` the card says the pool is shared by chat, Imagine, Voice, Build and API use. With `false` it is labelled **Grok Build credits**, with a note that it covers Grok Build only. When the reply doesn't say, the label claims neither. |
| `config.monthlyLimit`, `config.used`, `config.billingPeriodEnd` (older replies) | The same meter, computed as used ÷ limit, monthly, labelled **Grok Build credits** (this older shape is Grok Build's own billing configuration). Used only when there is no `creditUsagePercent`. |
| `config.prepaidBalance` | **Grok credits** (`grok.credits`), a dollar balance, also on the Credits tab. Shown only when the field is present. |
| `config.onDemandUsed`, `config.onDemandCap` with `onDemandEnabled: true` | **On-demand spend** (`grok.on_demand`), dollars against your cap. |
| `subscriptionTier` | The plan name on the card. |

The reply's numbers follow proto3 JSON, which leaves out zero values: a `{}` amount is $0, and a reply with a current period but no percentage is read as 0% (as xAI's own CLI does). A reply with none of the known fields is reported as a changed format and shows nothing. `config: null` means the account reports no allowance (shown as such, with no meters).

### What cannot be tracked

- Usage per product (chat, Imagine, Voice, Build). xAI counts them against [one shared pool](https://docs.x.ai/grok/faq). The backend may send a per-product figure, but the CLI does not pass it on, and nothing is estimated.
- Message or token counts. xAI publishes allowances only as percentages of each plan.
- xAI API (console.x.ai) usage and billing: separate from the subscription. The card and the Credits tab link to it (`console.x.ai/team/default/usage`); nothing from it is read.

### How often, and how fresh

At most every 5 minutes (your interval, never faster); a manual Refresh asks again after 30 seconds at the earliest, and after an error the next try waits a minute. The pool's freshness budget is the weekly or monthly one. If xAI rate-limits a check (HTTP 429), the adapter does not ask again for 15 minutes, doubling up to an hour, and the last reading stays, marked stale.

### Errors

| What the CLI says | Card |
|---|---|
| Authentication required | Signed out, with **Sign in to Grok** |
| HTTP 401 or 403, an expired or invalid token | Signed out ("sign-in has expired") |
| Billing requires auth with grok.com (API key sign-in) | Links only; explains that subscription usage needs `grok login` |
| HTTP 429, rate limit | Refresh failed, with back-off as above |
| Method not found | Refresh failed: update the CLI |
| Unparseable or unrecognised reply | Refresh failed: the reply changed format |
| Network failure, timeout, the CLI exits | Refresh failed, with the reason |

Error text from the CLI has anything shaped like a token, key or email address removed before it is stored or shown.

### Why reading costs no quota

`x.ai/billing` only reads the billing configuration. No session exists, so no model turn can start. `tests/server/grok.test.ts` checks against `tests/fixtures/fake-grok.mjs` that only `initialize` and the billing request are ever sent.

## Manual tracking

Use **Add a manual value** in a card's menu for anything the app cannot read: Gemini app limits, ChatGPT chat limits, a credit balance you looked up.

- Fields: provider, a name, unit (percent, credits, requests, messages, prompts or US dollars), used, total, remaining, a reset date and time, and a note. You can also say which kind of limit it is (5-hour, daily, weekly or monthly), so a value with no reset time is marked stale once that window has passed.
- It is shown with a striped bar and a "Manual" tag, its source line reads "Entered by hand", and its source is "Manual entry".
- It is marked stale once its reset date has passed. A value is never changed by the app.
- It is stored in `monitor.db` (table `manual_entries`) and is never recorded in history. Alerts, pace estimates and the provider recommendation use provider-reported values only.

## Freshness budgets

A reading older than its budget is marked **stale** (kept, faded and labeled). A window past its reset time is marked **expired**: usage is unknown, shown as a dash, never as zero. Budgets are `STALE_AFTER_MS` in `server/providers/types.ts`:

| Window type | Stale after |
|---|---|
| 5-hour (`five_hour`) | 20 minutes |
| Daily (`daily`) | 2 hours |
| Weekly (`weekly`) | 3 hours |
| Monthly (`monthly`) | 12 hours |
| Other rolling windows (`rolling`) | 30 minutes |
| Balances such as credits (`balance`) | 6 hours (a balance has no window to expire) |
| No window (`none`) | 24 hours |

While a provider's source is failing, its last readings are marked stale regardless of age, unless that check produced fresh readings itself.

## Polling intervals

| Setting | Value |
|---|---|
| Monitor wake-up | Every 30 seconds |
| Claude | Every minute (cheap local sources); live CLI check at most every 5 minutes |
| OpenAI | Your interval, at least 2 minutes |
| Gemini | Your interval, at least 10 minutes |
| Grok | Your interval, at least 5 minutes; after a rate limit, 15 minutes doubling up to an hour |
| Your interval choices | 2, 5, 10, 15, 30, 60 minutes (default 5) |
| Providers with no live source | Once an hour |
| After a failure | Doubles per consecutive failure, up to 12 times the interval and 60 minutes |
| Manual Refresh | Ignored within 10 seconds of the last attempt |
| History | A reading is recorded when its value moved by 0.5 points or more, or at least 15 minutes after the last recorded one |

## Provider terms

No provider has reviewed or approved this app. It runs each provider's own, unmodified tool with your own sign-in, and never handles your credentials, but some providers' terms restrict automated or third-party access, and whether a check like this is allowed is for you to judge:

- Anthropic's [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (section 3) restrict accessing its services "through automated or non-human means" except with an API key or where Anthropic explicitly permits it. The Claude checks run Claude Code on a timer.
- Google's [Antigravity terms](https://antigravity.google/terms) (section 6) call using "third party software, tools, or services to access the Service" a breach, and say such actions may lead to suspension of Antigravity or Gemini CLI accounts. The Gemini checks run the `agy` CLI from this app, so Gemini is off until you turn it on, and the app shows this note next to every control that does. If that concerns you, leave Gemini off and use manual values.
- OpenAI and xAI: the methods used are listed above (OpenAI documents its `app-server` methods; xAI's request is in its open-source CLI only).

Every provider can be turned off in Settings → Providers, and manual values never contact anyone.

## Everything that is not tracked, in one place

| Not trackable automatically | Why | Where to see it |
|---|---|---|
| Gemini app limits, including where Gemini 4 counts on Google AI Pro | No API or CLI | Gemini app, Settings, Usage limits |
| ChatGPT chat limits | No API or sign-in scope | ChatGPT's usage page (`chatgpt.com/settings/usage`), linked from the card |
| Claude per-model limits and extra usage, with `claude` signed out | Plugin and status line carry only 5-hour, weekly and spend limit | Claude usage page, or sign in to Claude Code once |
| Google AI credits without `agy` | No local source | Google One AI activity |
| API platform usage (OpenAI API, Gemini API, xAI API) | Billed separately, needs API keys | Each provider's console |
| Grok usage per product (chat, Imagine, Voice, Build) | xAI reports only the shared pool total | grok.com, Settings, Usage |
| Antigravity desktop app quota display | No machine-readable export | Inside the app |
