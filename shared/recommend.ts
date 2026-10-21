import type { Allowance, ProviderId, ProviderSnapshot, Recommendation, RecommendationRow } from './types.ts';

// "Which provider has the most room right now?" It compares only what each provider's own tool
// reported, for the window that limits it most. Providers' limits are different sizes and are
// not interchangeable, so this is a pointer, not a ranking of value, and it says so.

const NAMES: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI (Codex)', gemini: 'Gemini (Antigravity)', grok: 'Grok' };
const COUNTED = new Set(['five_hour', 'daily', 'weekly', 'monthly', 'rolling']);
/** Within this many points, two providers are called similar. */
const SIMILAR = 3;

const usable = (a: Allowance) =>
  a.verification !== 'manual' && a.unit === 'percent' && a.usedPercent !== null && COUNTED.has(a.windowType) && !/extra_usage/.test(a.id);

/** A provider's own pools of limits: Gemini's Claude-and-GPT group is a different pool from its Gemini one. */
function bindingWindows(snap: ProviderSnapshot): Allowance[] {
  const all = snap.allowances.filter(usable);
  if (snap.provider === 'gemini') {
    const gem = all.filter((a) => /gemini/i.test(a.model ?? '') || /^gemini\.gemini/.test(a.id));
    if (gem.length) return gem;
  }
  // Model-specific weekly rows only limit that model, so they don't decide the overall room.
  const general = all.filter((a) => !a.model || /all /i.test(a.model) || a.id === 'claude.five_hour' || a.id === 'claude.seven_day');
  return general.length ? general : all;
}

function rowFor(snap: ProviderSnapshot): RecommendationRow {
  const windows = bindingWindows(snap);
  const base = { provider: snap.provider, headroomPercent: null, bindingLabel: null, resetsAt: null, reliable: false } as const;
  if (snap.connection === 'disabled') return { ...base, note: 'Monitoring is turned off.' };
  if (windows.length === 0) {
    const why =
      snap.connection === 'signed_out' ? 'Signed out.' : snap.connection === 'not_installed' ? 'Its tool is not installed.' : snap.connection === 'needs_setup' ? 'Needs setup.' : 'No readings from its own tool yet.';
    return { ...base, note: why };
  }
  // The window with the least room decides.
  const tight = windows.reduce((m, a) => (a.usedPercent! > m.usedPercent! ? a : m), windows[0]!);
  const stale = windows.some((a) => a.status === 'stale' || a.status === 'expired');
  const connected = snap.connection === 'connected';
  const reliable = connected && !stale && tight.status === 'ok';
  const note = reliable
    ? null
    : !connected
      ? 'Its source is not answering right now, so this is the last known reading.'
      : 'The reading is older than expected.';
  return {
    provider: snap.provider,
    headroomPercent: Math.max(0, Math.round((100 - tight.usedPercent!) * 10) / 10),
    bindingLabel: tight.label,
    resetsAt: tight.resetsAt,
    reliable,
    note,
  };
}

export function recommend(snapshots: ProviderSnapshot[], now = new Date()): Recommendation {
  const rows = snapshots.map(rowFor);
  const ranked = [...rows].sort((a, b) => {
    if (a.reliable !== b.reliable) return a.reliable ? -1 : 1;
    return (b.headroomPercent ?? -1) - (a.headroomPercent ?? -1);
  });
  const caveats = [
    "Each provider's limits are a different size and aren't interchangeable. This compares how much is left in each one's tightest window, not tokens or messages.",
  ];
  const reliableRows = ranked.filter((r) => r.reliable && r.headroomPercent !== null);
  for (const r of ranked) if (r.note && r.headroomPercent !== null) caveats.push(`${NAMES[r.provider]}: ${r.note}`);
  for (const r of ranked) if (r.note && r.headroomPercent === null) caveats.push(`${NAMES[r.provider]}: ${r.note}`);

  if (reliableRows.length === 0) {
    return { provider: null, title: 'Not enough current readings to compare providers.', reasons: [], caveats, ranking: ranked };
  }
  const top = reliableRows[0]!;
  const similar = reliableRows.filter((r) => r !== top && top.headroomPercent! - r.headroomPercent! <= SIMILAR);
  const soon = (iso: string | null) => (iso ? new Date(iso).getTime() - now.getTime() : null);
  const reasons: string[] = [];
  reasons.push(`${NAMES[top.provider]} has ${top.headroomPercent}% left in its tightest window (${top.bindingLabel}).`);
  if (top.headroomPercent! <= 0) reasons.push('Everything compared is used up until its reset.');
  for (const r of similar) reasons.push(`${NAMES[r.provider]} is about the same: ${r.headroomPercent}% left (${r.bindingLabel}).`);
  for (const r of reliableRows.filter((x) => x !== top && !similar.includes(x))) {
    reasons.push(`${NAMES[r.provider]} has ${r.headroomPercent}% left (${r.bindingLabel}).`);
  }
  const ms = soon(top.resetsAt);
  if (ms !== null && ms > 0 && ms < 30 * 60000 && top.headroomPercent! < 100) {
    reasons.push(`${NAMES[top.provider]}'s ${top.bindingLabel} resets in under 30 minutes, which gives it more room soon.`);
  }
  const title = similar.length
    ? `${[top, ...similar].map((r) => NAMES[r.provider]).join(' and ')} have about the same room right now.`
    : top.headroomPercent! <= 0
      ? 'Every provider with a current reading is used up until its reset.'
      : `${NAMES[top.provider]} has the most room right now.`;
  return { provider: similar.length || top.headroomPercent! <= 0 ? null : top.provider, title, reasons, caveats, ranking: ranked };
}

/**
 * The same comparison over only the providers a dashboard shows (others are hidden there), saying
 * so right after the comparability caveat, which stays first. The dashboard leaves the banner out
 * when fewer than two are shown.
 */
export function recommendShown(shown: ProviderSnapshot[], now = new Date()): Recommendation {
  const r = recommend(shown, now);
  const [first, ...rest] = r.caveats;
  return { ...r, caveats: [first!, SHOWN_ONLY, ...rest] };
}

export const SHOWN_ONLY = 'Compares only the providers shown on this dashboard. Hidden ones are left out.';
