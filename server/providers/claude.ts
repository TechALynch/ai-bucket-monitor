import type { Allowance, DataSource } from '../../shared/types.ts';
import { resolveCli, runCommand } from '../lib/exec.ts';
import { getBridgeState, readBridgeData, readBridgeLastRun } from './claudeBridge.ts';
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

interface AuthStatus {
  loggedIn: boolean;
  authMethod: string | null;
  subscriptionType: string | null;
  email: string | null;
}

let authCache: { at: number; value: AuthStatus | null; error: string | null } | null = null;
const AUTH_CACHE_MS = 10 * 60 * 1000;

async function readAuthStatus(force: boolean): Promise<{ value: AuthStatus | null; error: string | null; installed: boolean; path: string | null }> {
  const cli = await resolveCli('claude', { envOverride: 'ABM_CLAUDE_PATH' });
  if (!cli) return { value: null, error: null, installed: false, path: null };
  if (!force && authCache && Date.now() - authCache.at < AUTH_CACHE_MS) {
    return { value: authCache.value, error: authCache.error, installed: true, path: cli.display };
  }
  // `claude auth status --json` is an official, local command: it makes no model request.
  const res = await runCommand(cli, ['auth', 'status', '--json'], 20000);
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
      { label: 'Claude Code', value: auth.installed ? auth.path ?? 'found' : 'not found on PATH' },
      { label: 'Sign-in', value: auth.value ? (auth.value.loggedIn ? `${auth.value.authMethod ?? 'signed in'}` : 'signed out') : auth.error ?? 'unknown' },
      { label: 'Settings file', value: bridge.settingsPath },
      { label: 'Claude Code plugin (desktop + terminal)', value: bridge.pluginInstalled ? 'installed' : 'not installed' },
      { label: 'Status-line bridge (terminal)', value: bridge.installed ? 'enabled' : 'not enabled' },
      { label: 'Last status-line run', value: lastRun?.ranAt ?? 'never' },
      { label: 'Last reading', value: data ? `${data.updatedAt} (${data.source === 'claude-code-plugin' ? 'plugin' : 'status line'})` : 'none yet' },
    );

    if (!auth.installed) {
      base.connection = 'not_installed';
      base.connectionDetail = 'Claude Code is not installed on this PC. Install it to read live 5-hour and weekly usage.';
      base.links.unshift({ label: 'Install Claude Code', url: 'https://code.claude.com/docs/en/setup' });
      return base;
    }
    if (auth.value) {
      base.plan = auth.value.subscriptionType ? PLAN_NAMES[auth.value.subscriptionType] ?? auth.value.subscriptionType : null;
      base.accountLabel = auth.value.email;
      if (!auth.value.loggedIn) {
        // The desktop app keeps its own sign-in; the terminal CLI can be signed out while the
        // plugin still records readings from the desktop app. Only block when nothing arrives.
        if (!data || !bridge.pluginInstalled) {
          base.connection = 'signed_out';
          base.connectionDetail = 'Claude Code is signed out. Sign in with your Claude account to read usage.';
          return base;
        }
        base.info.push({
          label: 'Claude Code in terminals',
          value: 'Signed out',
          hint: 'Readings come from the Claude desktop app through the plugin. Sign in to the CLI only if you also use Claude Code in a terminal.',
        });
      }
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

    if (bridge.settingsError) {
      base.connection = 'error';
      base.connectionDetail = bridge.settingsError;
      base.error = bridge.settingsError;
      return base;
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
      base.connection = 'needs_setup';
      base.connectionDetail = data
        ? 'The Claude Code connection is off. Showing the last reading it recorded.'
        : 'Connect Claude Code to read your 5-hour and weekly usage.';
      return base;
    }

    if (!data || base.allowances.length === 0) {
      base.connection = 'waiting';
      base.connectionDetail = bridge.pluginInstalled
        ? 'Connected. Usage appears after your next Claude Code reply in a session started since the plugin was installed (desktop app or terminal).'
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
