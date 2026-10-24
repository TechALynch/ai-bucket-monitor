import type { Allowance, ProviderId } from '../../shared/types.ts';
import type { AdapterContext, AdapterResult, ProviderAdapter } from './types.ts';

// Deterministic demo data for development and automated tests. Every value is marked
// `verification: 'fixture'` and the UI shows a persistent "demo data" banner in this mode.

export const FIXTURE_SCENARIOS = ['mixed', 'states', 'empty', 'exhausted', 'flaky'] as const;
export type FixtureScenario = (typeof FIXTURE_SCENARIOS)[number];

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

function a(
  provider: ProviderId,
  id: string,
  label: string,
  used: number | null,
  opts: Partial<Allowance> & { resetInMs?: number; observedAgoMs?: number; now: Date },
): Allowance {
  const { resetInMs, observedAgoMs = 0, now, ...rest } = opts;
  return {
    id: `${provider}.${id}`,
    provider,
    label,
    product: rest.product ?? '',
    model: rest.model ?? null,
    unit: rest.unit ?? 'percent',
    usedPercent: used,
    remainingPercent: used === null ? null : 100 - used,
    used: rest.used ?? null,
    remaining: rest.remaining ?? null,
    total: rest.total ?? null,
    windowType: rest.windowType ?? 'rolling',
    windowMinutes: rest.windowMinutes ?? null,
    resetsAt: resetInMs === undefined ? null : new Date(now.getTime() + resetInMs).toISOString(),
    observedAt: new Date(now.getTime() - observedAgoMs).toISOString(),
    source: { name: 'Demo data', kind: 'fixture', detail: 'Deterministic fixture used for development and testing. Not real account data.' },
    verification: 'fixture',
    status: 'ok',
    reason: null,
    note: rest.note ?? null,
  };
}

function baseResult(over: Partial<AdapterResult>): AdapterResult {
  return {
    connection: 'connected',
    connectionDetail: 'Demo data.',
    plan: null,
    accountLabel: null,
    liveCapable: true,
    allowances: [],
    info: [],
    unsupported: [],
    links: [],
    error: null,
    sourceDetails: [{ label: 'Mode', value: 'Fixture (demo data)' }],
    ...over,
  };
}

const claudeShared = 'Claude apps + Claude Code (shared)';
const codexShared = 'Codex (CLI, IDE, app, cloud) + ChatGPT Work';

function claude(s: FixtureScenario, now: Date, call: number): AdapterResult {
  const unsupported = [
    { label: 'Model-specific weekly limits (Opus, Sonnet, Fable)', why: "Shown only on Claude's usage page.", link: { label: 'Claude usage page', url: 'https://claude.ai/settings/usage' } },
  ];
  const links = [{ label: 'Claude usage page', url: 'https://claude.ai/settings/usage' }];
  if (s === 'empty') {
    return baseResult({ connection: 'needs_setup', connectionDetail: 'Turn on the Claude Code bridge to read your 5-hour and weekly usage.', plan: 'Pro', unsupported, links });
  }
  const common = { product: claudeShared, model: 'All models', now };
  if (s === 'states') {
    return baseResult({
      plan: 'Max',
      connectionDetail: 'Updates each time Claude Code replies.',
      unsupported,
      links,
      allowances: [
        a('claude', 'five_hour', '5-hour session', 71, { ...common, windowType: 'five_hour', windowMinutes: 300, resetInMs: -40 * MIN, observedAgoMs: 5 * HOUR }),
        a('claude', 'seven_day', 'Weekly', 42, { ...common, windowType: 'weekly', windowMinutes: 10080, resetInMs: 3 * 24 * HOUR, observedAgoMs: 5 * HOUR }),
      ],
    });
  }
  const level = s === 'exhausted' ? [100, 100] : [34, 81];
  if (s === 'flaky' && call > 1) throw new Error('Claude Code did not respond (simulated failure).');
  return baseResult({
    plan: 'Max',
    connectionDetail: 'Updates each time Claude Code replies.',
    unsupported,
    links,
    allowances: [
      a('claude', 'five_hour', '5-hour session', level[0]!, { ...common, windowType: 'five_hour', windowMinutes: 300, resetInMs: 2 * HOUR + 14 * MIN, observedAgoMs: 3 * MIN }),
      a('claude', 'seven_day', 'Weekly', level[1]!, { ...common, windowType: 'weekly', windowMinutes: 10080, resetInMs: 2 * 24 * HOUR + 5 * HOUR, observedAgoMs: 3 * MIN }),
    ],
  });
}

function openai(s: FixtureScenario, now: Date, call: number): AdapterResult {
  const links = [{ label: 'Codex usage dashboard', url: 'https://chatgpt.com/codex/settings/usage' }];
  const unsupported = [
    { label: 'ChatGPT chat limits (messages, image generation, voice, Deep Research, agent)', why: 'No API exposes these.', link: { label: 'Open ChatGPT', url: 'https://chatgpt.com/' } },
  ];
  if (s === 'empty') {
    return baseResult({ connection: 'signed_out', connectionDetail: 'Codex is not signed in. Sign in with ChatGPT to read your limits.', links, unsupported });
  }
  if (s === 'states' || (s === 'flaky' && call > 1)) {
    throw new Error('Codex did not answer within 25 seconds (simulated failure).');
  }
  const common = { product: codexShared, model: 'All Codex models', now };
  const level = s === 'exhausted' ? [100, 100] : [96, 58];
  return baseResult({
    plan: 'Plus',
    connectionDetail: 'Live from Codex. Codex CLI, IDE, app, cloud tasks and ChatGPT Work share these limits.',
    links,
    unsupported,
    allowances: [
      a('openai', 'codex.300', '5-hour window', level[0]!, { ...common, windowType: 'five_hour', windowMinutes: 300, resetInMs: 38 * MIN }),
      a('openai', 'codex.10080', 'Weekly', level[1]!, { ...common, windowType: 'weekly', windowMinutes: 10080, resetInMs: 4 * 24 * HOUR + 9 * HOUR }),
      a('openai', 'credits', 'Codex credits', null, { product: 'Used after plan limits are reached', unit: 'credits', windowType: 'balance', remaining: 0, note: 'No purchased credits', now }),
    ],
    info: [{ label: 'Banked resets', value: '3 available', hint: 'Earliest expires Oct 23. Redeem in Codex when you hit a limit.' }],
  });
}

function gemini(s: FixtureScenario, now: Date): AdapterResult {
  const links = [{ label: 'Gemini usage limits', url: 'https://support.google.com/gemini/answer/16275805' }];
  const unsupported = [
    { label: 'Gemini app limits (5-hour and weekly, compute-based)', why: 'Shown only in the Gemini app.', link: { label: 'Open Gemini', url: 'https://gemini.google.com/' } },
    { label: 'Google AI credits (Flow, Whisk)', why: 'Shown on your Google One AI activity page.', link: { label: 'AI credit activity', url: 'https://one.google.com/ai/activity' } },
  ];
  if (s === 'empty' || s === 'states') {
    return baseResult({
      connection: 'manual_only',
      liveCapable: false,
      connectionDetail: 'Gemini quotas can be read automatically only through the Antigravity CLI, which is not installed.',
      links,
      unsupported,
    });
  }
  const common = { product: 'Antigravity (CLI + app)', now };
  const level = s === 'exhausted' ? [100, 100] : [22, 61];
  return baseResult({
    plan: 'Google AI Pro',
    connectionDetail: 'Live from the Antigravity CLI.',
    links,
    unsupported,
    allowances: [
      a('gemini', 'five_hour', '5-hour window', level[0]!, { ...common, windowType: 'five_hour', windowMinutes: 300, resetInMs: 3 * HOUR + 41 * MIN, observedAgoMs: 6 * MIN }),
      a('gemini', 'weekly', 'Weekly', level[1]!, { ...common, windowType: 'weekly', windowMinutes: 10080, resetInMs: 5 * 24 * HOUR, observedAgoMs: 6 * MIN }),
      a('gemini', 'ai_credits', 'Google AI credits', s === 'exhausted' ? 100 : 18, {
        product: 'Flow, Whisk and other credit-based tools',
        unit: 'credits',
        windowType: 'monthly',
        remaining: s === 'exhausted' ? 0 : 820,
        total: 1000,
        used: s === 'exhausted' ? 1000 : 180,
        resetInMs: 12 * 24 * HOUR,
        observedAgoMs: 6 * MIN,
        now,
      }),
    ],
  });
}

function grok(s: FixtureScenario, now: Date, call: number): AdapterResult {
  const links = [
    { label: 'Grok usage (Settings → Usage)', url: 'https://grok.com/' },
    { label: 'Grok usage FAQ', url: 'https://docs.x.ai/grok/faq' },
    { label: 'xAI API usage', url: 'https://console.x.ai/team/default/usage' },
  ];
  const unsupported = [
    { label: 'Usage per product (chat, Imagine, Voice, Build)', why: 'Grok reports only the shared pool total.', link: { label: 'Grok usage FAQ', url: 'https://docs.x.ai/grok/faq' } },
    { label: 'xAI API (console.x.ai) usage and billing', why: 'Billed separately from Grok subscriptions.', link: { label: 'xAI API usage', url: 'https://console.x.ai/team/default/usage' } },
  ];
  if (s === 'empty') {
    return baseResult({ connection: 'not_installed', connectionDetail: "The Grok CLI is not installed. Install xAI's Grok CLI and sign in with your Grok account to read your usage.", links, unsupported });
  }
  if (s === 'states') {
    return baseResult({ connection: 'signed_out', connectionDetail: 'Your Grok CLI sign-in has expired. Sign in again (grok login), then press Refresh.', links, unsupported });
  }
  if (s === 'flaky' && call > 1) throw new Error('xAI is rate-limiting usage checks (simulated failure).');
  const pool = s === 'exhausted' ? 100 : 47;
  const product = 'One pool shared by Grok chat, Imagine, Voice, Build and API use';
  return baseResult({
    plan: 'SuperGrok',
    connectionDetail: 'Live from the Grok CLI. Grok chat, Imagine, Voice, Build and API use share this allowance.',
    links,
    unsupported,
    allowances: [
      a('grok', 'pool', 'Weekly usage', pool, { product, windowType: 'weekly', windowMinutes: 10080, resetInMs: 3 * 24 * HOUR + 7 * HOUR, observedAgoMs: 4 * MIN, now }),
      a('grok', 'credits', 'Grok credits', null, {
        product: 'Purchased credits, used after the plan allowance runs out',
        unit: 'usd',
        windowType: 'balance',
        remaining: s === 'exhausted' ? 0 : 12.5,
        note: s === 'exhausted' ? 'No purchased credits' : null,
        observedAgoMs: 4 * MIN,
        now,
      }),
    ],
    info: [{ label: 'Allowance', value: 'One shared pool', hint: 'Chat, Imagine, Voice, Build and API use all draw from the same pool.' }],
  });
}

const STATIC_LINKS: Record<ProviderId, { label: string; url: string }> = {
  claude: { label: 'Claude usage page', url: 'https://claude.ai/settings/usage' },
  openai: { label: 'Codex usage dashboard', url: 'https://chatgpt.com/codex/settings/usage' },
  gemini: { label: 'Gemini usage limits', url: 'https://support.google.com/gemini/answer/16275805' },  grok: { label: 'Grok usage (Settings → Usage)', url: 'https://grok.com/' },
};

export function fixtureAdapters(scenario: string): ProviderAdapter[] {
  const s = (FIXTURE_SCENARIOS as readonly string[]).includes(scenario) ? (scenario as FixtureScenario) : 'mixed';
  const calls: Record<ProviderId, number> = { claude: 0, openai: 0, gemini: 0, grok: 0 };
  const make = (id: ProviderId, displayName: string, fn: (s: FixtureScenario, now: Date, call: number) => AdapterResult): ProviderAdapter => ({
    id,
    displayName,
    minIntervalMinutes: 1,
    staticLinks: [STATIC_LINKS[id]],
    async refresh(ctx: AdapterContext) {
      calls[id] += 1;
      await new Promise((r) => setTimeout(r, 150));
      return fn(s, ctx.now, calls[id]);
    },
  });
  return [make('claude', 'Claude', claude), make('openai', 'OpenAI', openai), make('gemini', 'Gemini', (sc, now) => gemini(sc, now)), make('grok', 'Grok', grok)];
}
