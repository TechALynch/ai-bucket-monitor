import path from 'node:path';
import { homedir } from 'node:os';
import type { Allowance, DataSource, InfoItem } from '../../shared/types.ts';
import { DISPLAY_TIMEZONE, ensureDir } from '../config.ts';
import { resolveCli } from '../lib/exec.ts';
import { readGrokBilling, type GrokBillingResponse, type GrokCent, type GrokFailureKind } from './grokClient.ts';
import { clampPercent, isoTimeOrNull, type AdapterContext, type AdapterResult, type ProviderAdapter } from './types.ts';

const LINKS = {
  faq: 'https://docs.x.ai/grok/faq',
  usage: 'https://grok.com/',
  cli: 'https://docs.x.ai/build/overview',
  pricing: 'https://docs.x.ai/x-subscription/pricing',
  // xAI's console takes "default" for the signed-in person's team, so no team id is needed.
  apiUsage: 'https://console.x.ai/team/default/usage',
};

const SOURCE: DataSource = {
  name: 'Grok CLI agent mode',
  kind: 'official-cli-protocol',
  detail:
    "xAI's Grok Build CLI (`grok agent stdio`), the x.ai/billing request its own /usage screen uses, with the CLI's own grok.com sign-in. Read-only; no model requests. The request is in xAI's open-source CLI but not in xAI's user documentation.",
};

/** How often the CLI is asked (a check starts a short-lived process). */
const CHECK_EVERY_MS = 5 * 60 * 1000;
const CHECK_MANUAL_MIN_MS = 30 * 1000;
const RETRY_AFTER_ERROR_MS = 60 * 1000;
/** After xAI rate-limits a check: 15 minutes, doubling, at most an hour. */
const RATE_LIMIT_BASE_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_MS = 60 * 60 * 1000;

type Check = { at: number; billing: GrokBillingResponse | null; kind: GrokFailureKind | null; error: string | null };
let lastCheck: Check | null = null;
let rateLimit: { until: number; strikes: number } | null = null;

export function clearGrokCache(): void {
  lastCheck = null;
  rateLimit = null;
}

const cents = (c: GrokCent | undefined): number | null => {
  if (!c || typeof c !== 'object') return null;
  // proto3 JSON leaves out zero values, so a $0 amount arrives as `{}`.
  const v = c.val === undefined ? 0 : c.val;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};
const usd = (n: number) => Math.round(n) / 100;
// proto3 JSON writes an unset Timestamp as "1970-01-01T00:00:00Z"; that counts as not reported,
// so a period end falls back to the billing period's end.
const isoOrNull = isoTimeOrNull;

const fmtTime = (ms: number) =>
  new Intl.DateTimeFormat('en-US', { timeZone: DISPLAY_TIMEZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));

function periodWindow(type: string | undefined): { type: Allowance['windowType']; minutes: number | null; label: string } {
  if (type && /WEEKLY/.test(type)) return { type: 'weekly', minutes: 10080, label: 'Weekly' };
  if (type && /MONTHLY/.test(type)) return { type: 'monthly', minutes: null, label: 'Monthly' };
  return { type: 'none', minutes: null, label: 'Current period' };
}

export interface GrokMapped {
  allowances: Allowance[];
  info: InfoItem[];
  plan: string | null;
  /** True when the reply carried no usage allowance at all (an account without one). */
  noAllowance: boolean;
  /** True when xAI says the pool is shared by all Grok products. */
  shared: boolean;
}

/**
 * Maps the CLI's `x.ai/billing` reply. Returns null when the reply is not in a shape this
 * version understands, so the card says so instead of showing made-up numbers.
 */
export function mapGrokBilling(r: GrokBillingResponse, observedAt: string): GrokMapped | null {
  if (!r || typeof r !== 'object') return null;
  const plan = typeof r.subscriptionTier === 'string' && r.subscriptionTier.trim() ? r.subscriptionTier.trim() : null;
  const info: InfoItem[] = [];
  const allowances: Allowance[] = [];
  if (r.config === null || r.config === undefined) {
    if (!('config' in r)) return null;
    return { allowances, info, plan, noAllowance: true, shared: false };
  }
  const c = r.config;
  if (typeof c !== 'object' || Array.isArray(c)) return null;

  const base = {
    provider: 'grok' as const,
    model: null,
    observedAt,
    source: SOURCE,
    verification: 'verified' as const,
    status: 'ok' as const,
    reason: null,
  };

  // The usage pool: the credits shape reports a percentage, older backends a used/limit pair.
  let pct: number | null = null;
  let resetsAt: string | null = null;
  let win = periodWindow(c.currentPeriod?.type);
  let note: string | null = null;
  let legacy = false;
  const legacyLimit = cents(c.monthlyLimit);
  if (typeof c.creditUsagePercent === 'number') {
    pct = clampPercent(c.creditUsagePercent);
    resetsAt = isoOrNull(c.currentPeriod?.end) ?? isoOrNull(c.billingPeriodEnd);
  } else if (c.currentPeriod && typeof c.currentPeriod === 'object') {
    // The credits shape with no percentage: proto3 leaves out a zero, and Grok's own CLI reads it as 0%.
    pct = 0;
    resetsAt = isoOrNull(c.currentPeriod.end);
    note = 'Grok reported no usage this period.';
  } else if (legacyLimit !== null && legacyLimit > 0) {
    const used = cents(c.used) ?? 0;
    pct = clampPercent((used / legacyLimit) * 100);
    resetsAt = isoOrNull(c.billingPeriodEnd);
    win = { type: 'monthly', minutes: null, label: 'Monthly' };
    legacy = true;
  }
  if (c.creditUsagePercent !== undefined && typeof c.creditUsagePercent !== 'number') return null;

  // xAI says whether the pool is the shared subscription pool; the older used/limit shape is Grok
  // Build's own billing. When the reply doesn't say, the label claims neither.
  const scope = c.isUnifiedBillingUser === true ? 'shared' : c.isUnifiedBillingUser === false || legacy ? 'build' : 'unknown';
  const unified = scope === 'shared';
  const product =
    scope === 'shared'
      ? 'One pool shared by Grok chat, Imagine, Voice, Build and API use'
      : scope === 'build'
        ? 'Grok Build (coding CLI)'
        : 'Your Grok plan, as the Grok CLI reports it';

  if (pct !== null) {
    allowances.push({
      ...base,
      id: 'grok.pool',
      label: scope === 'build' ? `${win.label} Grok Build credits` : `${win.label} usage`,
      product,
      unit: 'percent',
      usedPercent: pct,
      remainingPercent: Math.round((100 - pct) * 10) / 10,
      used: null,
      remaining: null,
      total: null,
      windowType: win.type,
      windowMinutes: win.minutes,
      resetsAt,
      note: note ?? (scope === 'build' ? 'Grok Build allowance only. Grok reports no separate figure for chat, Imagine or Voice on this account.' : null),
    });
  }

  const prepaid = c.prepaidBalance !== undefined ? cents(c.prepaidBalance) : null;
  if (prepaid !== null) {
    allowances.push({
      ...base,
      id: 'grok.credits',
      label: 'Grok credits',
      product: 'Purchased credits, used after the plan allowance runs out',
      unit: 'usd',
      usedPercent: null,
      remainingPercent: null,
      used: null,
      remaining: usd(Math.max(0, prepaid)),
      total: null,
      windowType: 'balance',
      windowMinutes: null,
      resetsAt: null,
      note: prepaid > 0 ? null : 'No purchased credits',
    });
  }

  const cap = cents(c.onDemandCap);
  if (r.onDemandEnabled === true && cap !== null && cap > 0) {
    const used = c.onDemandUsed !== undefined ? cents(c.onDemandUsed) : null;
    const usedPct = used === null ? null : clampPercent((used / cap) * 100);
    allowances.push({
      ...base,
      id: 'grok.on_demand',
      label: 'On-demand spend',
      product: 'Pay-as-you-go usage beyond the plan allowance',
      unit: 'usd',
      usedPercent: usedPct,
      remainingPercent: usedPct === null ? null : Math.round((100 - usedPct) * 10) / 10,
      used: used === null ? null : usd(used),
      remaining: used === null ? null : usd(Math.max(0, cap - used)),
      total: usd(cap),
      windowType: win.type === 'none' ? 'monthly' : win.type,
      windowMinutes: win.minutes,
      resetsAt,
      note: 'Spending cap you set with xAI',
    });
  }

  if (c.isUnifiedBillingUser !== undefined) {
    info.push({
      label: 'Allowance',
      value: unified ? 'One shared pool' : 'Grok Build only',
      hint: unified ? 'Chat, Imagine, Voice, Build and API use all draw from the same pool.' : undefined,
    });
  }
  if (c.currentPeriod?.start) {
    const start = isoOrNull(c.currentPeriod.start);
    if (start) info.push({ label: 'Period started', value: fmtTime(Date.parse(start)) });
  }

  if (pct === null && allowances.length === 0) {
    // A config with nothing usable in it: either an account without an allowance, or a new format.
    const known = ['creditUsagePercent', 'currentPeriod', 'monthlyLimit', 'used', 'prepaidBalance', 'onDemandCap', 'onDemandUsed', 'isUnifiedBillingUser', 'history', 'billingPeriodStart', 'billingPeriodEnd'];
    const keys = Object.keys(c);
    if (keys.length > 0 && !keys.some((k) => known.includes(k))) return null;
    return { allowances, info, plan, noAllowance: true, shared: false };
  }
  return { allowances, info, plan, noAllowance: false, shared: unified };
}

async function check(ctx: AdapterContext, cli: Parameters<typeof readGrokBilling>[0]): Promise<Check> {
  const now = Date.now();
  if (rateLimit && now < rateLimit.until) {
    return { at: lastCheck?.at ?? now, billing: null, kind: 'rate_limited', error: 'waiting' };
  }
  const age = lastCheck ? now - lastCheck.at : Infinity;
  const ttl = lastCheck?.error ? RETRY_AFTER_ERROR_MS : ctx.manual ? CHECK_MANUAL_MIN_MS : CHECK_EVERY_MS;
  if (lastCheck && age < ttl) return lastCheck;
  const cwd = ensureDir(path.join(ctx.config.dataDir, 'grok', 'cwd'));
  const r = await readGrokBilling(cli, { cwd });
  lastCheck = r.ok
    ? { at: Date.now(), billing: r.billing, kind: null, error: null }
    : { at: Date.now(), billing: null, kind: r.kind, error: r.error };
  if (!r.ok && r.kind === 'rate_limited') {
    const strikes = (rateLimit?.strikes ?? 0) + 1;
    rateLimit = { strikes, until: Date.now() + Math.min(RATE_LIMIT_BASE_MS * 2 ** (strikes - 1), RATE_LIMIT_MAX_MS) };
  } else if (r.ok) {
    rateLimit = null;
  }
  return lastCheck;
}

export const grokAdapter: ProviderAdapter = {
  id: 'grok',
  displayName: 'Grok',
  minIntervalMinutes: 5,
  staticLinks: [{ label: 'Grok usage (Settings → Usage)', url: LINKS.usage }],
  async refresh(ctx: AdapterContext): Promise<AdapterResult> {
    const base: AdapterResult = {
      connection: 'error',
      connectionDetail: '',
      plan: null,
      accountLabel: null,
      liveCapable: true,
      allowances: [],
      info: [],
      unsupported: [
        {
          label: 'Usage per product (chat, Imagine, Voice, Build)',
          why: 'Grok counts these against one shared pool. The CLI reports only the pool total, so no per-product split is shown or estimated.',
          link: { label: 'Grok usage FAQ', url: LINKS.faq },
        },
        {
          label: 'Message or token counts',
          why: 'xAI publishes the allowance only as a percentage of each plan, never as a number of messages or tokens.',
          link: { label: 'Plans and included usage', url: LINKS.pricing },
        },
        {
          label: 'xAI API (console.x.ai) usage and billing',
          why: 'API keys are billed separately from Grok subscriptions, so API spend is intentionally not mixed in here.',
          link: { label: 'xAI API usage', url: LINKS.apiUsage },
        },
      ],
      links: [
        { label: 'Grok usage (Settings → Usage)', url: LINKS.usage },
        { label: 'Grok usage FAQ', url: LINKS.faq },
        { label: 'xAI API usage', url: LINKS.apiUsage },
      ],
      error: null,
      sourceDetails: [],
    };

    if (ctx.config.disableProviderProcesses) {
      base.connectionDetail = 'Provider checks are disabled in this environment.';
      return base;
    }

    const cli = await resolveCli('grok', {
      envOverride: 'ABM_GROK_PATH',
      // xAI's installer puts the CLI here and adds it to PATH for new processes only.
      fallbacks: [path.join(process.env.USERPROFILE ?? homedir(), '.grok', 'bin', process.platform === 'win32' ? 'grok.exe' : 'grok')],
    });
    base.sourceDetails.push({ label: 'Grok CLI', value: cli ? cli.display : 'not found on PATH' });
    if (!cli) {
      base.connection = 'not_installed';
      base.connectionDetail = "The Grok CLI is not installed. Install xAI's Grok CLI and sign in with your Grok account to read your usage.";
      base.links.unshift({ label: 'Install the Grok CLI', url: LINKS.cli });
      return base;
    }

    const res = await check(ctx, cli);
    const observedAt = new Date(res.at).toISOString();
    if (res.billing) {
      const mapped = mapGrokBilling(res.billing, observedAt);
      if (!mapped) {
        base.error = "Grok's usage reply changed format. Readings are paused until AI Bucket Monitor is updated.";
        base.connectionDetail = base.error;
        return base;
      }
      base.plan = mapped.plan;
      base.info = mapped.info;
      base.sourceDetails.push({ label: 'Sign-in', value: 'grok.com account (the CLI’s own sign-in)' });
      if (mapped.noAllowance) {
        base.connection = 'manual_only';
        base.liveCapable = false;
        base.connectionDetail = 'Grok did not report a usage allowance for this account. A free account, or a plan without Grok usage limits, has nothing to show here.';
        return base;
      }
      base.allowances = mapped.allowances;
      base.connection = 'connected';
      base.connectionDetail = mapped.shared
        ? 'Live from the Grok CLI. Grok chat, Imagine, Voice, Build and API use share this allowance.'
        : 'Live from the Grok CLI.';
      base.sourceDetails.push({ label: 'Last reading', value: observedAt });
      return base;
    }

    switch (res.kind) {
      case 'signed_out':
        base.connection = 'signed_out';
        base.connectionDetail = 'The Grok CLI is not signed in. Sign in with your Grok account (grok login) to read your usage.';
        return base;
      case 'expired':
        base.connection = 'signed_out';
        base.connectionDetail = 'Your Grok CLI sign-in has expired. Sign in again (grok login), then press Refresh.';
        return base;
      case 'api_key':
        base.connection = 'manual_only';
        base.liveCapable = false;
        base.connectionDetail =
          'The Grok CLI is signed in with an xAI API key. Subscription usage is only available with a grok.com sign-in (grok login); API usage is billed separately and is not shown here.';
        return base;
      case 'rate_limited':
        base.error = `xAI is rate-limiting usage checks. The next try is after ${fmtTime(rateLimit?.until ?? Date.now())}.`;
        base.connectionDetail = base.error;
        return base;
      case 'unsupported_version':
        base.error = 'This Grok CLI version does not report usage. Update it (grok update), then press Refresh.';
        base.connectionDetail = base.error;
        return base;
      case 'format':
        base.error = "Grok's usage reply changed format. Readings are paused until AI Bucket Monitor is updated.";
        base.connectionDetail = base.error;
        return base;
      default:
        base.error = res.error ?? 'Unknown error.';
        base.connectionDetail = `Couldn't reach Grok: ${base.error}`;
        return base;
    }
  },
};
