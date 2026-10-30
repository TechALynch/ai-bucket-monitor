import path from 'node:path';
import type { Allowance, DataSource, InfoItem } from '../../shared/types.ts';
import { DISPLAY_TIMEZONE } from '../config.ts';
import { resolveCli } from '../lib/exec.ts';
import { readCodexUsage, type CodexRateLimitSnapshot, type CodexRateLimitsResponse } from './codexClient.ts';
import { clampPercent, epochToIso, windowLabel, type AdapterContext, type AdapterResult, type ProviderAdapter } from './types.ts';

const USAGE_PAGE = 'https://chatgpt.com/codex/settings/usage';
/** ChatGPT's own usage page. A link only: it is a signed-in web page with no interface for other programs. */
const CHATGPT_USAGE_PAGE = 'https://chatgpt.com/settings/usage?tab=overview';

const SOURCE: DataSource = {
  name: 'Codex app-server',
  kind: 'official-cli-protocol',
  detail:
    "Codex CLI's official app-server protocol (account/rateLimits/read), using Codex's own ChatGPT sign-in. Read-only; no model requests.",
};

const PLAN_NAMES: Record<string, string> = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro',
  prolite: 'Pro Lite',
  promax: 'Pro Max',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
};

function planName(p: string | null | undefined): string | null {
  if (!p || p === 'unknown') return null;
  return PLAN_NAMES[p] ?? p.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function productFor(limitId: string): string {
  return limitId === 'codex' ? 'Codex + ChatGPT Work (desktop app, CLI, IDE, web, cloud)' : 'Codex + ChatGPT Work';
}

/** A readable name for a model-specific bucket: "gpt-6-astra" → "GPT-6 Astra"; the reserve → "Luna Reserve". */
export function bucketDisplayName(raw: string): string {
  if (/reserve/i.test(raw)) return 'Luna Reserve';
  return raw
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (/^gpt$/i.test(w) ? 'GPT' : /^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
    .replace(/^GPT (\d)/, 'GPT-$1');
}

function snapshotAllowances(id: string, snap: CodexRateLimitSnapshot, observedAt: string): Allowance[] {
  const out: Allowance[] = [];
  const scope = id === 'codex' && !snap.limitName ? 'All Codex models' : bucketDisplayName(snap.limitName || snap.normalModelSlug || id);
  const windows = [snap.primary, snap.secondary].filter((w): w is NonNullable<typeof w> => Boolean(w));
  for (const w of windows) {
    const { label, type } = windowLabel(w.windowDurationMins);
    const used = clampPercent(w.usedPercent);
    out.push({
      id: `openai.${id}.${w.windowDurationMins ?? 'window'}`,
      provider: 'openai',
      label: id === 'codex' ? label : `${scope} · ${label}`,
      product: productFor(id),
      model: scope,
      unit: 'percent',
      usedPercent: used,
      remainingPercent: used === null ? null : Math.round((100 - used) * 10) / 10,
      used: null,
      remaining: null,
      total: null,
      windowType: type,
      windowMinutes: w.windowDurationMins,
      resetsAt: epochToIso(w.resetsAt),
      observedAt,
      source: SOURCE,
      verification: 'verified',
      status: 'ok',
      reason: null,
      // A window starts with the first message after the previous one ends; until then it has no reset time.
      note: w.resetsAt === null || w.resetsAt === undefined ? 'Not started: the window starts with your next Codex or Work message.' : /reserve/i.test(scope) ? 'Fallback allowance once regular plan usage runs out.' : null,
    });
  }
  if (snap.individualLimit) {
    const lim = snap.individualLimit;
    const limit = Number(lim.limit);
    const used = Number(lim.used);
    const remainingPct = clampPercent(lim.remainingPercent);
    out.push({
      id: `openai.${id}.spend_control`,
      provider: 'openai',
      label: 'Spend limit',
      product: productFor(id),
      model: scope,
      unit: 'credits',
      usedPercent: remainingPct === null ? null : Math.round((100 - remainingPct) * 10) / 10,
      remainingPercent: remainingPct,
      used: Number.isFinite(used) ? used : null,
      remaining: Number.isFinite(limit) && Number.isFinite(used) ? Math.max(0, limit - used) : null,
      total: Number.isFinite(limit) ? limit : null,
      windowType: 'monthly',
      windowMinutes: null,
      resetsAt: epochToIso(lim.resetsAt),
      observedAt,
      source: SOURCE,
      verification: 'verified',
      status: 'ok',
      reason: null,
      note: 'Set by your workspace',
    });
  }
  return out;
}

const fmtDate = (sec: number) =>
  new Intl.DateTimeFormat('en-US', { timeZone: DISPLAY_TIMEZONE, month: 'short', day: 'numeric' }).format(new Date(sec * 1000));

export function mapCodexRateLimits(r: CodexRateLimitsResponse, observedAt: string): { allowances: Allowance[]; info: InfoItem[]; plan: string | null } {
  const allowances: Allowance[] = [];
  const info: InfoItem[] = [];
  const buckets = r.rateLimitsByLimitId && Object.keys(r.rateLimitsByLimitId).length > 0
    ? r.rateLimitsByLimitId
    : { [r.rateLimits.limitId ?? 'codex']: r.rateLimits };
  // Put the main `codex` bucket first.
  const ids = Object.keys(buckets).sort((a, b) => (a === 'codex' ? -1 : b === 'codex' ? 1 : a.localeCompare(b)));
  for (const id of ids) {
    const snap = buckets[id];
    if (snap) allowances.push(...snapshotAllowances(id, snap, observedAt));
  }

  const credits = r.rateLimits.credits;
  if (credits) {
    if (credits.unlimited) {
      info.push({ label: 'Codex credits', value: 'Unlimited' });
    } else if (credits.balance !== null && credits.balance !== undefined && Number.isFinite(Number(credits.balance))) {
      const balance = Number(credits.balance);
      allowances.push({
        id: 'openai.credits',
        provider: 'openai',
        label: 'Codex credits',
        product: 'Used after plan limits are reached',
        model: null,
        unit: 'credits',
        usedPercent: null,
        remainingPercent: null,
        used: null,
        remaining: balance,
        total: null,
        windowType: 'balance',
        windowMinutes: null,
        resetsAt: null,
        observedAt,
        source: SOURCE,
        verification: 'verified',
        status: 'ok',
        reason: null,
        note: balance > 0 ? null : 'No purchased credits',
      });
    }
  }

  const resets = r.rateLimitResetCredits;
  if (resets && Number(resets.availableCount) > 0) {
    const count = Number(resets.availableCount);
    const expiries = (resets.credits ?? [])
      .filter((c) => c.status === 'available' && typeof c.expiresAt === 'number')
      .map((c) => c.expiresAt as number)
      .sort((a, b) => a - b);
    info.push({
      label: 'Banked resets',
      value: `${count} available`,
      hint: expiries.length ? `Earliest expires ${fmtDate(expiries[0]!)}. Redeem in Codex when you hit a limit.` : 'Redeem in Codex when you hit a limit.',
    });
  }
  if (r.ordinaryUsageAllowed === false) {
    info.push({ label: 'Status', value: 'Plan usage is currently blocked', hint: 'Wait for the reset, use credits or a banked reset.' });
  }
  if (r.rateLimits.rateLimitReachedType) {
    info.push({ label: 'Limit reached', value: r.rateLimits.rateLimitReachedType.replace(/_/g, ' ') });
  }
  return { allowances, info, plan: planName(r.rateLimits.planType) };
}

export const openaiAdapter: ProviderAdapter = {
  id: 'openai',
  displayName: 'OpenAI',
  minIntervalMinutes: 2,
  staticLinks: [{ label: 'Codex usage dashboard', url: USAGE_PAGE }],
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
          label: 'ChatGPT chat limits (Thinking, image generation, voice, Deep Research)',
          why: 'OpenAI offers no API or sign-in scope that exposes these to other programs. ChatGPT shows your usage on its own usage page while you are signed in.',
          link: { label: 'ChatGPT usage page', url: CHATGPT_USAGE_PAGE },
        },
        {
          label: 'Credit purchase history and usage breakdown',
          why: 'Available on the Codex usage dashboard only.',
          link: { label: 'Codex usage dashboard', url: USAGE_PAGE },
        },
        {
          label: 'OpenAI API platform usage',
          why: 'Billed separately from ChatGPT plans and needs an admin API key, so it is intentionally not mixed in here.',
          link: { label: 'API usage', url: 'https://platform.openai.com/usage' },
        },
      ],
      links: [
        { label: 'ChatGPT usage page', url: CHATGPT_USAGE_PAGE },
        { label: 'Codex usage dashboard', url: USAGE_PAGE },
        { label: 'Codex pricing and limits', url: 'https://developers.openai.com/codex/pricing' },
      ],
      error: null,
      sourceDetails: [],
    };

    if (ctx.config.disableProviderProcesses) {
      base.connectionDetail = 'Provider checks are disabled in this environment.';
      return base;
    }

    const cli = await resolveCli('codex', {
      envOverride: 'ABM_CODEX_PATH',
      npmEntry: '@openai/codex/bin/codex.js',
      // Where OpenAI's Windows installer puts it. That folder reaches PATH only for programs started afterwards.
      fallbacks: process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')] : [],
    });
    base.sourceDetails.push({ label: 'Codex CLI', value: cli ? cli.display : 'not found' });
    if (!cli) {
      base.connection = 'not_installed';
      base.connectionDetail =
        "The Codex CLI isn't installed on this PC. It is a separate install from the Codex app in the Microsoft Store, and this app needs it: install it and sign in with ChatGPT to read live Codex limits.";
      base.links.unshift({ label: 'Install Codex CLI', url: 'https://developers.openai.com/codex/cli' });
      return base;
    }

    const observedAt = new Date().toISOString();
    try {
      const res = await readCodexUsage(cli, { resetCreditDetails: ctx.manual });
      const acct = res.account;
      if (!acct) {
        base.connection = 'signed_out';
        base.connectionDetail = 'Codex is not signed in. Sign in with ChatGPT to read your limits.';
        return base;
      }
      if (acct.type !== 'chatgpt') {
        base.connection = 'manual_only';
        base.liveCapable = false;
        base.connectionDetail =
          'Codex is signed in with an API key. ChatGPT plan limits do not apply; API usage is billed separately. Sign in with ChatGPT to monitor plan limits.';
        return base;
      }
      const chatgpt = acct as { type: 'chatgpt'; email: string | null; planType: string };
      base.accountLabel = chatgpt.email;
      base.plan = planName(chatgpt.planType);
      base.sourceDetails.push({ label: 'Sign-in', value: 'ChatGPT account' });
      if (!res.rateLimits) {
        base.connection = 'error';
        base.error = res.rateLimitsError ?? 'Codex did not return usage limits.';
        base.connectionDetail = base.error;
        return base;
      }
      const mapped = mapCodexRateLimits(res.rateLimits, observedAt);
      base.allowances = mapped.allowances;
      base.info = mapped.info;
      base.plan = mapped.plan ?? base.plan;
      base.connection = 'connected';
      base.connectionDetail = 'Live from Codex. Codex CLI, IDE, app, cloud tasks and ChatGPT Work share these limits.';
      base.sourceDetails.push({ label: 'Last reading', value: observedAt });
      return base;
    } catch (err) {
      base.connection = 'error';
      base.error = (err as Error).message;
      base.connectionDetail = `Couldn't reach Codex: ${base.error}`;
      return base;
    }
  },
};
