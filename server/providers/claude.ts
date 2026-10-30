import path from 'node:path';
import type { Allowance, DataSource, InfoItem } from '../../shared/types.ts';
import { ensureDir } from '../config.ts';
import { kvGet, kvSet } from '../db.ts';
import { resolveClaudeCli, runCommand, type ResolvedCommand } from '../lib/exec.ts';
import { getBridgeState, readBridgeData, readBridgeLastRun } from './claudeBridge.ts';
import { claudeChildEnv, readClaudeUsage, type ClaudeUsageReply, type ClaudeUsageWindow } from './claudeUsage.ts';
import { clampPercent, epochToIso, type AdapterContext, type AdapterResult, type ProviderAdapter } from './types.ts';

const USAGE_PAGE = 'https://claude.ai/settings/usage';

const STATUS_LINE_SOURCE: DataSource = {
  name: 'Claude Code status line',
  kind: 'official-cli',
  detail:
    "Claude Code's documented status-line input (rate_limits.five_hour / seven_day), recorded locally each time Claude Code updates its status line.",
};

const PLUGIN_SOURCE: DataSource = {
  name: 'Claude Code plugin',
  kind: 'official-cli',
  detail:
    "Claude Code's plugin API (session.measure → rateLimits), recorded locally after each Claude Code reply in the desktop app or a terminal.",
};

const GET_USAGE_SOURCE: DataSource = {
  name: 'Claude Code /usage data',
  kind: 'official-cli',
  detail:
    "Claude Code's headless get_usage control request (the same data as its /usage screen), asked locally with no prompt and no model request.",
};

/** Set when a usage check ever showed signs of a model turn; checks stay paused until reconnect. */
export const CLAUDE_USAGE_LATCH_KEY = 'claude.getUsageLatch';
/** get_usage starts Claude Code, so it runs at most this often (manual refresh: 30 s). */
const USAGE_EVERY_MS = 5 * 60 * 1000;
const USAGE_MANUAL_MIN_MS = 30 * 1000;
/** A failed check is retried sooner. */
const USAGE_RETRY_MS = 60 * 1000;
let usageCache: { at: number; reply: ClaudeUsageReply | null; error: string | null } | null = null;
/** When the last live reading was taken, so an older plugin reading never replaces it. */
let lastLiveAt: number | null = null;
/** When Claude Code first failed to answer a check since it last did. */
let unansweredSince: number | null = null;
/** Claude Code can be slow to answer after an install or a restart: the card waits this long before asking for setup. */
const FIRST_ANSWER_GRACE_MS = 5 * 60 * 1000;
/** Set once a fresh answer listed its per-model rows; afterwards an answer without them was served from Claude Code's saved copy. */
const SAW_MODEL_ROWS_KEY = 'claude.getUsageSawModelRows';

export function clearClaudeUsageCache(opts: { keepLastLive?: boolean } = {}): void {
  usageCache = null;
  if (!opts.keepLastLive) {
    lastLiveAt = null;
    unansweredSince = null;
  }
}

interface AuthStatus {
  loggedIn: boolean;
  authMethod: string | null;
  subscriptionType: string | null;
  email: string | null;
}

let authCache: { at: number; value: AuthStatus | null; error: string | null } | null = null;
const AUTH_CACHE_MS = 10 * 60 * 1000;

async function readAuthStatus(force: boolean): Promise<{ value: AuthStatus | null; error: string | null; installed: boolean; path: string | null }> {
  const cli = await resolveClaudeCli();
  if (!cli) return { value: null, error: null, installed: false, path: null };
  // A check that got no answer is tried again soon.
  if (!force && authCache && Date.now() - authCache.at < (authCache.error ? USAGE_RETRY_MS : AUTH_CACHE_MS)) {
    return { value: authCache.value, error: authCache.error, installed: true, path: cli.display };
  }
  // `claude auth status --json` is an official, local command: it makes no model request. It runs
  // without a Claude desktop session's variables, so it reports the CLI's own sign-in.
  const res = await runCommand(cli, ['auth', 'status', '--json'], 20000, { env: claudeChildEnv() });
  let value: AuthStatus | null = null;
  let error: string | null = null;
  try {
    const j = JSON.parse(res.stdout) as Record<string, unknown>;
    value = {
      loggedIn: j.loggedIn === true,
      authMethod: typeof j.authMethod === 'string' ? j.authMethod : null,
      subscriptionType: typeof j.subscriptionType === 'string' ? j.subscriptionType : null,
      email: typeof j.email === 'string' ? j.email : null,
    };
  } catch {
    error = res.timedOut ? 'Claude Code took too long to report its sign-in status.' : 'Could not read Claude Code sign-in status.';
  }
  authCache = { at: Date.now(), value, error };
  return { value, error, installed: true, path: cli.display };
}

export function clearClaudeAuthCache(): void {
  authCache = null;
}


const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * Allowances from Claude Code's /usage data, following Claude Code's own /usage rules so the card
 * shows what Claude Code shows: windows with no value are skipped, and the Sonnet-only weekly row
 * applies only to Max and Team plans. `observedAt` is null when the answer may be Claude Code's
 * saved copy (up to an hour old): those readings show as stale and stay out of history.
 */
export function mapClaudeUsage(reply: ClaudeUsageReply, observedAt: string | null): Allowance[] {
  const r = reply.rate_limits;
  if (!r) return [];
  const cachedReason = observedAt === null ? 'Claude Code answered from its saved copy, so this reading may be up to an hour old.' : null;
  const shared = 'Claude apps + Claude Code (shared)';
  const out: Allowance[] = [];
  const pct = (
    id: string,
    label: string,
    w: ClaudeUsageWindow,
    windowType: Allowance['windowType'],
    windowMinutes: number | null,
    model: string | null,
  ) => {
    if (w.utilization === null || w.utilization === undefined) return;
    const used = clampPercent(w.utilization);
    out.push({
      id,
      provider: 'claude',
      label,
      product: shared,
      model,
      unit: 'percent',
      usedPercent: used,
      remainingPercent: used === null ? null : Math.round((100 - used) * 10) / 10,
      used: null,
      remaining: null,
      total: null,
      windowType,
      windowMinutes,
      resetsAt: w.resets_at ? new Date(w.resets_at).toISOString() : null,
      observedAt,
      source: GET_USAGE_SOURCE,
      verification: 'verified',
      status: 'ok',
      reason: cachedReason,
      note: null,
    });
  };
  if (r.five_hour) pct('claude.five_hour', '5-hour session', r.five_hour, 'five_hour', 300, 'All models');
  if (r.seven_day) pct('claude.seven_day', 'Weekly', r.seven_day, 'weekly', 10080, 'All models');
  // Claude Code shows the Sonnet-only weekly row for Max and Team plans only, and never shows the
  // Opus or third-party-app rows, so neither does this card.
  const plan = reply.subscription_type;
  if (r.seven_day_sonnet && (plan === 'max' || plan === 'team' || plan === null)) {
    pct('claude.seven_day_sonnet', 'Weekly · Sonnet', r.seven_day_sonnet, 'weekly', 10080, 'Sonnet');
  }
  for (const m of r.model_scoped ?? []) {
    if (!m || typeof m.display_name !== 'string' || !m.display_name.trim()) continue;
    const id = `claude.model_${slug(m.display_name)}`;
    if (out.some((a) => a.id === id)) continue;
    pct(id, `Weekly · ${m.display_name}`, { utilization: m.utilization, resets_at: m.resets_at }, 'weekly', 10080, m.display_name);
  }
  if (r.cinder_cove) {
    pct('claude.cinder_cove', 'Claude Code and Cowork credit', r.cinder_cove, 'none', null, 'One-time credit');
    const last = out[out.length - 1];
    if (last?.id === 'claude.cinder_cove') last.note = 'A one-time credit; it expires at the time shown.';
  }
  const extra = r.extra_usage;
  if (extra && extra.is_enabled && (extra.monthly_limit !== null || extra.used_credits !== null || extra.utilization !== null)) {
    // Amounts are in minor units of the currency (cents for USD).
    const usd = !extra.currency || extra.currency.toUpperCase() === 'USD';
    const toMajor = (n: number | null) => (n === null ? null : Math.round(n) / 100);
    const used = usd ? toMajor(extra.used_credits) : null;
    const total = usd ? toMajor(extra.monthly_limit) : null;
    const usedPercent = extra.utilization !== null ? clampPercent(extra.utilization) : used !== null && total ? clampPercent((used / total) * 100) : null;
    out.push({
      id: 'claude.extra_usage',
      provider: 'claude',
      label: 'Usage credits this month',
      product: 'Paid usage beyond plan limits',
      model: null,
      unit: usd ? 'usd' : 'percent',
      usedPercent,
      remainingPercent: usedPercent === null ? null : Math.round((100 - usedPercent) * 10) / 10,
      used,
      remaining: used !== null && total !== null ? Math.max(0, Math.round((total - used) * 100) / 100) : null,
      total,
      windowType: 'monthly',
      windowMinutes: null,
      resetsAt: null,
      observedAt,
      source: GET_USAGE_SOURCE,
      verification: 'verified',
      status: 'ok',
      reason: cachedReason,
      note: usd ? null : `Amounts are in ${extra.currency}; shown as a percentage only.`,
    });
  }
  return out;
}

async function readUsageCached(cli: ResolvedCommand, ctx: AdapterContext): Promise<{ reply: ClaudeUsageReply | null; error: string | null; spent: string | null }> {
  const age = usageCache ? Date.now() - usageCache.at : Infinity;
  const ttl = usageCache?.error ? USAGE_RETRY_MS : ctx.manual ? USAGE_MANUAL_MIN_MS : USAGE_EVERY_MS;
  if (usageCache && age < ttl) return { reply: usageCache.reply, error: usageCache.error, spent: null };
  // An empty folder of our own, so Claude Code never picks up a project or its settings.
  const cwd = ensureDir(path.join(ctx.config.dataDir, 'claude', 'cwd'));
  const r = await readClaudeUsage(cli, { cwd });
  usageCache = { at: Date.now(), reply: r.ok ? r.reply : null, error: r.ok ? null : r.error };
  return { reply: usageCache.reply, error: usageCache.error, spent: r.ok ? null : r.spent ?? null };
}

const PLAN_NAMES: Record<string, string> = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise', free: 'Free' };

export const claudeAdapter: ProviderAdapter = {
  id: 'claude',
  displayName: 'Claude',
  minIntervalMinutes: 1,
  staticLinks: [{ label: 'Claude usage page', url: USAGE_PAGE }],
  async refresh(ctx: AdapterContext): Promise<AdapterResult> {
    const { config } = ctx;
    const base: AdapterResult = {
      connection: 'needs_setup',
      connectionDetail: '',
      plan: null,
      accountLabel: null,
      liveCapable: true,
      allowances: [],
      info: [],
      unsupported: [
        {
          label: 'Model-specific weekly limits (Opus, Sonnet, Fable)',
          why: "Shown only on Claude's usage page and in Claude Code's /usage screen. No supported machine-readable source.",
          link: { label: 'Claude usage page', url: USAGE_PAGE },
        },
        {
          label: 'Usage credits balance and monthly spend',
          why: 'Visible on the usage page only. Claude Code does not expose it to local tools.',
          link: { label: 'Claude usage page', url: USAGE_PAGE },
        },
      ],
      links: [
        { label: 'Claude usage page', url: USAGE_PAGE },
        { label: 'About usage limits', url: 'https://support.claude.com/en/articles/11145838' },
      ],
      error: null,
      sourceDetails: [],
    };

    if (config.disableProviderProcesses) {
      base.connection = 'error';
      base.connectionDetail = 'Provider checks are disabled in this environment.';
      return base;
    }

    const auth = await readAuthStatus(ctx.manual);
    const bridge = getBridgeState(config);
    const data = readBridgeData(config);
    const lastRun = readBridgeLastRun(config);

    base.sourceDetails.push(
      { label: 'Claude Code', value: auth.installed ? auth.path ?? 'found' : 'not found' },
      { label: 'Sign-in', value: auth.value ? (auth.value.loggedIn ? `${auth.value.authMethod ?? 'signed in'}` : 'signed out') : auth.error ?? 'unknown' },
      { label: 'Settings file', value: bridge.settingsPath },
      { label: 'Claude Code plugin (desktop + terminal)', value: bridge.pluginInstalled ? 'installed' : 'not installed' },
      { label: 'Status-line bridge (terminal)', value: bridge.installed ? 'enabled' : 'not enabled' },
      { label: 'Last status-line run', value: lastRun?.ranAt ?? 'never' },
      { label: 'Last reading', value: data ? `${data.updatedAt} (${data.source === 'claude-code-plugin' ? 'plugin' : 'status line'})` : 'none yet' },
    );

    if (!auth.installed) {
      base.connection = 'not_installed';
      base.connectionDetail =
        "Claude Code's command-line tool (claude) isn't installed on this PC. This app needs it even if you use the Claude desktop app: install it to read live 5-hour and weekly usage.";
      base.links.unshift({ label: 'Install Claude Code', url: 'https://code.claude.com/docs/en/setup' });
      return base;
    }
    const cliSignedIn = auth.value?.loggedIn === true && (auth.value.authMethod === null || auth.value.authMethod === 'claude.ai');
    if (auth.value) {
      base.plan = auth.value.subscriptionType ? PLAN_NAMES[auth.value.subscriptionType] ?? auth.value.subscriptionType : null;
      base.accountLabel = auth.value.email;
      if (auth.value.loggedIn && auth.value.authMethod && auth.value.authMethod !== 'claude.ai') {
        base.connection = 'manual_only';
        base.liveCapable = false;
        base.connectionDetail =
          'Claude Code is using an API key or cloud provider, so Claude plan limits do not apply to it. Check plan usage on the Claude usage page.';
        return base;
      }
    } else if (auth.error) {
      base.sourceDetails.push({ label: 'Sign-in check', value: auth.error });
    }

    // 1. Live: Claude Code's own /usage data, when the CLI is signed in with a Claude plan.
    const latch = kvGet<{ at: string; detail: string }>(ctx.db, CLAUDE_USAGE_LATCH_KEY);
    let usageNote: InfoItem | null = null;
    let unanswered = !auth.value;
    if (cliSignedIn && latch) {
      usageNote = {
        label: 'Live usage checks',
        value: 'Paused',
        hint: `On ${latch.at} a check showed signs of model use (${latch.detail}), so automatic checks stopped. Reconnect Claude in Settings to resume.`,
      };
    } else if (cliSignedIn) {
      const cli = await resolveClaudeCli();
      const u = cli ? await readUsageCached(cli, ctx) : { reply: null, error: 'Claude Code not found.', spent: null };
      if (u.spent) {
        kvSet(ctx.db, CLAUDE_USAGE_LATCH_KEY, { at: new Date().toISOString(), detail: u.spent });
        usageNote = { label: 'Live usage checks', value: 'Paused', hint: `A check showed signs of model use (${u.spent}), so automatic checks stopped. Reconnect Claude in Settings to resume.` };
      } else if (u.reply?.rate_limits_available && u.reply.rate_limits) {
        const checkedAt = usageCache?.at ?? Date.now();
        // A fresh answer lists its per-model rows (possibly none); one served from Claude Code's
        // saved copy leaves them out. Once seen for this account, their absence means "saved copy".
        const hasModelRows = Object.prototype.hasOwnProperty.call(u.reply.rate_limits, 'model_scoped');
        if (hasModelRows) kvSet(ctx.db, SAW_MODEL_ROWS_KEY, true);
        const possiblySaved = !hasModelRows && kvGet<boolean>(ctx.db, SAW_MODEL_ROWS_KEY) === true;
        const live = mapClaudeUsage(u.reply, possiblySaved ? null : new Date(checkedAt).toISOString());
        if (live.length > 0) {
          if (!possiblySaved) lastLiveAt = checkedAt;
          unansweredSince = null;
          base.allowances = live;
          if (u.reply.subscription_type) base.plan = PLAN_NAMES[u.reply.subscription_type] ?? u.reply.subscription_type;
          // Per-model weekly limits and usage-credit spend come from the same data now.
          base.unsupported = [
            {
              label: 'Saved one-time limit resets',
              why: "Shown only on Claude's usage page and when you reach a limit.",
              link: { label: 'Claude usage page', url: USAGE_PAGE },
            },
          ];
          if (u.reply.subscription_type === 'pro' && !live.some((a) => /fable/i.test(a.label))) {
            base.info.push({
              label: 'Fable models',
              value: 'Billed from usage credits',
              hint: 'Pro has no Fable allowance: Fable requests draw on usage credits from the first one.',
            });
          }
          base.sourceDetails.push({ label: 'Live usage check', value: 'Claude Code /usage data (every ~5 minutes)' });
          base.connection = 'connected';
          base.connectionDetail =
            "Live from Claude Code's /usage data, checked about every 5 minutes with no prompt. Covers claude.ai, the desktop app and Claude Code.";
          return base;
        }
      } else {
        const why = u.error ?? 'Claude Code says plan limits are not available to it right now.';
        base.sourceDetails.push({ label: 'Live usage check', value: why });
        unanswered = Boolean(u.error);
        // A check failed after live readings worked: keep those (the monitor marks them stale)
        // unless the plugin has recorded something newer since.
        const pluginNewest = Math.max(
          0,
          ...Object.values(data?.windows ?? {}).map((w) => (w && typeof w.observed_at === 'string' ? Date.parse(w.observed_at) || 0 : 0)),
        );
        if (lastLiveAt !== null && pluginNewest <= lastLiveAt) {
          base.connection = 'error';
          base.error = `Live check failed: ${why}`;
          base.connectionDetail = `Couldn't read Claude usage just now (${why}). Showing the last live reading; it is retried in about a minute.`;
          return base;
        }
      }
    }

    if (bridge.settingsError) {
      base.connection = 'error';
      base.connectionDetail = bridge.settingsError;
      base.error = bridge.settingsError;
      return base;
    }

    // 2. Fallback: readings the Claude Code plugin (or status line) recorded at its last reply.
    if (auth.value && !auth.value.loggedIn && (!data || !bridge.pluginInstalled)) {
      base.connection = 'signed_out';
      base.connectionDetail = 'Claude Code is signed out. Sign in with your Claude account to read usage.';
      return base;
    }
    if (usageNote) base.info.push(usageNote);
    else if (auth.value && !auth.value.loggedIn) {
      base.suggestion = {
        text: 'These numbers update only when Claude Code replies, so using claude.ai shows up late. Sign in to Claude Code once and the dashboard reads your usage every few minutes, including per-model weekly limits, without using any of it.',
        action: 'signIn',
        actionLabel: 'Sign in to Claude Code',
      };
    }

    // Allowances come from the bridge file even if the bridge was later disabled (shown as stale).
    if (data) {
      const windows = data.windows ?? {};
      const fiveHour = windows.five_hour;
      const sevenDay = windows.seven_day;
      const spend = windows.spend_limit;
      const shared = 'Claude apps + Claude Code (shared)';
      const mk = (
        id: string,
        label: string,
        w: { used_percentage: number; resets_at: number | null; observed_at: string },
        windowType: Allowance['windowType'],
        windowMinutes: number | null,
        model: string | null,
      ): Allowance => {
        const used = clampPercent(w.used_percentage);
        return {
          id,
          provider: 'claude',
          label,
          product: shared,
          model,
          unit: 'percent',
          usedPercent: used,
          remainingPercent: used === null ? null : Math.round((100 - used) * 10) / 10,
          used: null,
          remaining: null,
          total: null,
          windowType,
          windowMinutes,
          resetsAt: epochToIso(w.resets_at),
          observedAt: w.observed_at,
          source: data.source === 'claude-code-plugin' ? PLUGIN_SOURCE : STATUS_LINE_SOURCE,
          verification: 'verified',
          status: 'ok',
          reason: null,
          note: null,
        };
      };
      if (fiveHour) base.allowances.push(mk('claude.five_hour', '5-hour session', fiveHour, 'five_hour', 300, 'All models'));
      if (sevenDay) base.allowances.push(mk('claude.seven_day', 'Weekly', sevenDay, 'weekly', 10080, 'All models'));
      if (spend) base.allowances.push(mk('claude.spend_limit', 'Spend limit', spend, 'monthly', null, null));
      if (data.claudeVersion) base.info.push({ label: 'Reported by', value: `Claude Code ${data.claudeVersion}` });
    }

    if (!bridge.installed && !bridge.pluginInstalled) {
      // No answer yet is not the same as nothing set up: a signed-in Claude Code usually answers
      // within a few minutes, and offering Connect until then sends people to a step they don't need.
      unansweredSince = unanswered ? (unansweredSince ?? ctx.now.getTime()) : null;
      if (!data && unansweredSince !== null && ctx.now.getTime() - unansweredSince < FIRST_ANSWER_GRACE_MS) {
        base.connection = 'checking';
        base.connectionDetail = 'Checking Claude Code. It can take a few minutes to answer after an install or a restart.';
        return base;
      }
      base.connection = 'needs_setup';
      base.connectionDetail = data
        ? 'The Claude Code connection is off. Showing the last reading it recorded.'
        : 'Connect Claude Code to read your 5-hour and weekly usage.';
      return base;
    }

    if (!data || base.allowances.length === 0) {
      base.connection = 'waiting';
      base.connectionDetail = bridge.pluginInstalled
        ? 'Connected. Usage appears after your next Claude Code reply in a session started since the plugin was installed (desktop app or terminal). Sign in to Claude Code in a terminal to read it any time.'
        : lastRun && !lastRun.hadRateLimits
          ? "Claude Code ran the bridge but hasn't reported plan limits yet. They appear after its first reply in a session."
          : 'Bridge is on for terminal sessions, but the Claude desktop app does not run status lines. Reconnect to add the Claude Code plugin, which works in the desktop app too.';
      return base;
    }

    base.connection = 'connected';
    base.connectionDetail = 'Updates each time Claude Code replies. Usage from claude.ai since then is included at the next reply.';
    return base;
  },
};
