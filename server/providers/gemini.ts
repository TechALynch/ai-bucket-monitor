import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Allowance, DataSource } from '../../shared/types.ts';
import { ensureDir } from '../config.ts';
import { kvGet, kvSet } from '../db.ts';
import { resolveCli, runCommand, type RunResult } from '../lib/exec.ts';
import { log } from '../lib/log.ts';
import { clampPercent, isoTimeOrNull, type AdapterContext, type AdapterResult, type ProviderAdapter } from './types.ts';

// Google moved Google AI Pro/Ultra (Google One) users from Gemini CLI to the Antigravity CLI
// (`agy`) in June 2026. `agy -p "/usage"` and `agy -p "/credits"` print quota without starting
// an agent turn (Antigravity CLI changelog, v1.1.11). Their JSON shape is not formally
// documented, so parsing is deliberately strict: a value is shown only when its meaning is
// unambiguous, and the raw output is kept locally for diagnosis.

const SOURCE: DataSource = {
  name: 'Antigravity CLI',
  kind: 'official-cli',
  detail: 'Output of `agy -p "/usage"` and `agy -p "/credits"` (official Antigravity CLI; does not start an agent turn).',
};

const LINKS = {
  geminiApp: 'https://gemini.google.com/',
  limits: 'https://support.google.com/gemini/answer/16275805',
  credits: 'https://one.google.com/ai/activity',
  agyDocs: 'https://antigravity.google/docs/cli',
  plans: 'https://antigravity.google/docs/plans',
  aiStudio: 'https://aistudio.google.com/rate-limit',
};

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const num = (v: Json | undefined): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};

function pick(o: Record<string, Json>, keys: string[]): Json | undefined {
  for (const k of keys) if (k in o) return o[k];
  return undefined;
}

function toIso(v: Json | undefined): string | null {
  // Since about December 2026 the CLI sends "1970-01-01T00:00:00Z" as the reset time of a
  // window that hasn't started (seen on the "Claude and GPT models" group), so placeholder
  // times are read as "not reported" rather than as a reset long past.
  if (typeof v === 'string') return isoTimeOrNull(v);
  const n = num(v);
  if (n !== null && n > 1e9) return new Date(n > 1e12 ? n : n * 1000).toISOString();
  return null;
}

function humanize(key: string): string {
  return key
    .replace(/[-_]+/g, ' ')
    .replace(/\bgemini\b/gi, 'Gemini')
    .replace(/^\w/, (c) => c.toUpperCase());
}

/** Extracts quota buckets that state a fraction/percentage unambiguously. Exported for tests. */
export function parseAgyUsage(input: unknown, observedAt: string): Allowance[] {
  const out: Allowance[] = [];
  const seen = new Set<string>();
  const visit = (node: Json, key: string, depth: number) => {
    if (depth > 6 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((child, i) => visit(child, `${key}[${i}]`, depth + 1));
      return;
    }
    const o = node as Record<string, Json>;
    const remainingFraction = num(pick(o, ['remaining_fraction', 'remainingFraction']));
    const usedFraction = num(pick(o, ['used_fraction', 'usedFraction']));
    const remainingPct = num(pick(o, ['remaining_percent', 'remainingPercent', 'percent_remaining']));
    const usedPct = num(pick(o, ['used_percent', 'usedPercent', 'percent_used', 'used_percentage']));
    let used: number | null = null;
    if (remainingFraction !== null && remainingFraction >= 0 && remainingFraction <= 1) used = (1 - remainingFraction) * 100;
    else if (usedFraction !== null && usedFraction >= 0 && usedFraction <= 1) used = usedFraction * 100;
    else if (remainingPct !== null && remainingPct >= 0 && remainingPct <= 100) used = 100 - remainingPct;
    else if (usedPct !== null && usedPct >= 0 && usedPct <= 100) used = usedPct;

    if (used !== null) {
      const name = pick(o, ['display_name', 'displayName', 'label', 'name', 'model', 'bucket']);
      const label = typeof name === 'string' && name.trim() ? name.trim() : humanize(key.replace(/\[\d+\]$/, '') || 'Quota');
      let resetsAt = toIso(pick(o, ['reset_time', 'resetTime', 'resets_at', 'resetsAt', 'reset_at']));
      const resetIn = num(pick(o, ['reset_in_seconds', 'resetInSeconds']));
      if (!resetsAt && resetIn !== null && resetIn >= 0) resetsAt = new Date(Date.parse(observedAt) + resetIn * 1000).toISOString();
      const lower = `${key} ${label}`.toLowerCase();
      const windowType: Allowance['windowType'] = lower.includes('week')
        ? 'weekly'
        : lower.includes('day') || lower.includes('daily')
          ? 'daily'
          : lower.includes('5h') || lower.includes('five') || lower.includes('hour')
            ? 'five_hour'
            : 'rolling';
      const id = `gemini.${label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
      if (!seen.has(id)) {
        seen.add(id);
        const u = clampPercent(used);
        out.push({
          id,
          provider: 'gemini',
          label,
          product: 'Antigravity (CLI + app)',
          model: null,
          unit: 'percent',
          usedPercent: u,
          remainingPercent: u === null ? null : Math.round((100 - u) * 10) / 10,
          used: null,
          remaining: null,
          total: null,
          windowType,
          windowMinutes: windowType === 'weekly' ? 10080 : windowType === 'daily' ? 1440 : windowType === 'five_hour' ? 300 : null,
          resetsAt,
          observedAt,
          source: SOURCE,
          verification: 'verified',
          status: 'ok',
          reason: null,
          note: null,
        });
      }
      return;
    }
    for (const [k, v] of Object.entries(o)) visit(v, k, depth + 1);
  };
  visit(input as Json, 'quota', 0);
  return out;
}

/** Extracts an AI-credit balance only when a clearly named balance field exists. */
export function parseAgyCredits(input: unknown, observedAt: string): Allowance | null {
  let found: { remaining: number; total: number | null; resetsAt: string | null } | null = null;
  const visit = (node: Json, depth: number) => {
    if (found || depth > 6 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((c) => visit(c, depth + 1));
    const o = node as Record<string, Json>;
    const remaining = num(pick(o, ['balance', 'remaining_credits', 'remainingCredits', 'credits_remaining', 'available_credits']));
    if (remaining !== null && remaining >= 0) {
      const total = num(pick(o, ['total', 'total_credits', 'monthly_credits', 'monthlyCredits', 'allowance']));
      found = { remaining, total: total !== null && total >= remaining ? total : null, resetsAt: toIso(pick(o, ['reset_time', 'resets_at', 'refresh_time', 'expires_at'])) };
      return;
    }
    for (const v of Object.values(o)) visit(v, depth + 1);
  };
  visit(input as Json, 0);
  if (!found) return null;
  const f = found as { remaining: number; total: number | null; resetsAt: string | null };
  const usedPct = f.total ? clampPercent(((f.total - f.remaining) / f.total) * 100) : null;
  return {
    id: 'gemini.ai_credits',
    provider: 'gemini',
    label: 'Google AI credits',
    product: 'Flow, Whisk and other credit-based tools',
    model: null,
    unit: 'credits',
    usedPercent: usedPct,
    remainingPercent: usedPct === null ? null : Math.round((100 - usedPct) * 10) / 10,
    used: f.total !== null ? f.total - f.remaining : null,
    remaining: f.remaining,
    total: f.total,
    windowType: 'monthly',
    windowMinutes: null,
    resetsAt: f.resetsAt,
    observedAt,
    source: SOURCE,
    verification: 'verified',
    status: 'ok',
    reason: null,
    note: null,
  };
}

/**
 * Settings key of the safety latch that pauses automatic checks: set when the CLI answers with a model
 * turn, gives no answer several times in a row, or gives a reply that isn't recognized.
 */
export const TURN_LATCH_KEY = 'gemini.agyTurnLatch';
/** Checks in a row that ended with no answer at all (timeout, or an error with no output). */
export const NO_ANSWER_KEY = 'gemini.agyNoAnswerStreak';
const NO_ANSWER_LIMIT = 3;
/**
 * A pause after repeated non-answers is tried again on its own once it is this old, and that one
 * check decides whether it lifts. A pause for a model turn or an unrecognized reply stays until
 * the person reconnects Gemini.
 */
export const NO_ANSWER_RETRY_MS = 6 * 60 * 60 * 1000;
/** Time limit for one print-mode call. */
const AGY_TIMEOUT_MS = 45000;

type PauseReason = 'turn' | 'no-answer' | 'unrecognized';
export interface GeminiPause {
  at: string;
  detail: string;
  reason?: PauseReason;
}

/** Why checks were paused. Pauses saved before 1.0.0-beta.7 carry only `detail`. */
function pauseReason(p: GeminiPause): PauseReason {
  if (p.reason) return p.reason;
  if (/in a row ended without an answer/.test(p.detail)) return 'no-answer';
  if (p.detail === 'unrecognized reply') return 'unrecognized';
  return 'turn';
}

/** What the card says while checks stay paused. */
export function pauseMessage(p: GeminiPause): string {
  const again = 'Reconnect Gemini in Settings to try again.';
  switch (pauseReason(p)) {
    case 'no-answer':
      return `Automatic Gemini checks are paused: on ${p.at} the Antigravity CLI gave no answer (${p.detail}), and a missing answer can't prove that no quota was used. Gemini is tried again automatically 6 hours after the pause. To try sooner, check that agy still runs and is signed in, then reconnect Gemini in Settings.`;
    case 'unrecognized':
      return `Automatic Gemini checks are paused: on ${p.at} the Antigravity CLI gave a reply this app didn't recognize, which could mean it treated the command as a prompt. ${again}`;
    default:
      return `Automatic Gemini checks are paused: on ${p.at} the Antigravity CLI started a model turn instead of answering locally (${p.detail}). ${again}`;
  }
}

/** Whether a pause after repeated non-answers is old enough to try one check again. */
export function pauseRetryDue(p: GeminiPause, now: Date): boolean {
  if (pauseReason(p) !== 'no-answer') return false;
  const at = Date.parse(p.at);
  // A pause with an unreadable time is tried again rather than kept forever.
  return !Number.isFinite(at) || now.getTime() - at >= NO_ANSWER_RETRY_MS;
}

/**
 * Whether a call ran far past its time limit, which means sleep or hibernation cut it short: the
 * limit ends a running call within seconds, so only a PC that wasn't running overruns it by a minute.
 */
export function interruptedBySleep(wallMs: number, limitMs = AGY_TIMEOUT_MS): boolean {
  return wallMs > limitMs + 60000;
}

/**
 * Errors that mean the CLI never got a connection to Google: the server name didn't resolve, or
 * the connection itself failed ("dial tcp" is Go's wording for opening one, and agy is written in
 * Go). No request was sent then, so no quota can have been used. A read timeout after connecting
 * ("read tcp ...: i/o timeout") is deliberately not among them.
 */
const OFFLINE_ERROR =
  /\bdial tcp\b|\bno such host\b|\bTLS handshake timeout\b|\btemporary error during hostname resolution\b|\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED)\b/i;

/** Whether the CLI's own error says it couldn't reach Google at all, as when this PC is offline. */
export function offlineError(text: string): boolean {
  return OFFLINE_ERROR.test(text);
}

/**
 * Describes the model work a print-mode reply did ("1 turn, 2299 tokens"), or null when it
 * was answered locally. Local slash-command answers report num_turns 0 and zero tokens.
 */
export function spentTurn(reply: unknown): string | null {
  if (!reply || typeof reply !== 'object') return null;
  const r = reply as { num_turns?: unknown; usage?: { total_tokens?: unknown } };
  const turns = typeof r.num_turns === 'number' ? r.num_turns : 0;
  const tokens = typeof r.usage?.total_tokens === 'number' ? r.usage.total_tokens : 0;
  return turns > 0 || tokens > 0 ? `${turns} turn${turns === 1 ? '' : 's'}, ${tokens} tokens` : null;
}

/** A print-mode reply that says outright that no model turn ran (0 turns and 0 tokens). */
export function provablyNoTurn(reply: unknown): boolean {
  if (!reply || typeof reply !== 'object') return false;
  const r = reply as { num_turns?: unknown };
  return r.num_turns === 0 && spentTurn(reply) === null;
}

const WINDOW_OF: Record<string, { type: Allowance['windowType']; minutes: number | null; label: string }> = {
  '5h': { type: 'five_hour', minutes: 300, label: '5-hour window' },
  weekly: { type: 'weekly', minutes: 10080, label: 'Weekly' },
  daily: { type: 'daily', minutes: 1440, label: 'Daily' },
};

/**
 * Reads the structured payload of `agy -p "/usage" --output-format json`:
 * `command.data.groups[].buckets[]` with `remaining_fraction`, `reset_time` and `window`.
 * Each model group (e.g. "Gemini Models", "Claude and GPT models") has its own 5-hour and
 * weekly limits. Exported for tests.
 */
export function parseAgyUsageCommand(reply: unknown, observedAt: string): Allowance[] {
  const cmd = (reply as { command?: { name?: string; data?: { groups?: unknown } } } | null)?.command;
  if (!cmd || cmd.name !== 'usage' || !Array.isArray(cmd.data?.groups)) return [];
  const out: Allowance[] = [];
  for (const g of cmd.data.groups as { name?: unknown; description?: unknown; buckets?: unknown }[]) {
    if (!g || !Array.isArray(g.buckets)) continue;
    const groupName = typeof g.name === 'string' && g.name.trim() ? g.name.trim() : 'Models';
    const isGemini = /gemini/i.test(groupName);
    // Only the main "Gemini Models" group is shown with plain window names. Any other group,
    // including another Gemini one such as "Gemini 4 Argon" (a separate quota on paid Pro
    // plans), carries its own name, so it can't be mistaken for the main group's limits.
    const isMainGemini = /^gemini models?$/i.test(groupName);
    // The CLI's own description of the group, e.g. "Models within this group: Gemini Flash, Gemini Pro".
    const described = typeof g.description === 'string' ? /models within this group:\s*(.+)$/i.exec(g.description.trim())?.[1]?.replace(/\.$/, '').trim() : undefined;
    for (const b of g.buckets as Record<string, unknown>[]) {
      const remaining = num(b.remaining_fraction as Json);
      if (remaining === null || remaining < 0 || remaining > 1) continue;
      const win = WINDOW_OF[String(b.window ?? '').toLowerCase()] ?? { type: 'rolling' as const, minutes: null, label: typeof b.name === 'string' ? b.name : 'Limit' };
      const used = clampPercent((1 - remaining) * 100);
      const idPart = typeof b.id === 'string' && b.id ? b.id : `${groupName}-${String(b.window ?? 'limit')}`;
      out.push({
        id: `gemini.${idPart.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
        provider: 'gemini',
        label: isMainGemini ? win.label : `${groupName.replace(/ models?$/i, '')} · ${win.label}`,
        product: 'Antigravity (CLI + app)',
        model: described ? `${described}${isGemini ? '' : ' (in Antigravity)'}` : isMainGemini ? 'Gemini models' : isGemini ? groupName : `${groupName} in Antigravity`,
        unit: 'percent',
        usedPercent: used,
        remainingPercent: used === null ? null : Math.round((100 - used) * 10) / 10,
        used: null,
        remaining: null,
        total: null,
        windowType: win.type,
        windowMinutes: win.minutes,
        resetsAt: toIso(b.reset_time as Json),
        observedAt,
        source: SOURCE,
        verification: 'verified',
        status: 'ok',
        reason: null,
        note: null,
      });
    }
  }
  return out;
}

/** Reads `agy -p "/credits" --output-format json`: `command.data.remaining_credits`. */
export function parseAgyCreditsCommand(reply: unknown, observedAt: string): Allowance | null {
  const cmd = (reply as { command?: { name?: string; data?: { remaining_credits?: unknown } } } | null)?.command;
  if (!cmd || cmd.name !== 'credits') return null;
  const remaining = num(cmd.data?.remaining_credits as Json);
  if (remaining === null || remaining < 0) return null;
  return {
    id: 'gemini.ai_credits',
    provider: 'gemini',
    label: 'Google AI credits',
    product: 'Used when plan limits run out, and by credit-based tools',
    model: null,
    unit: 'credits',
    usedPercent: null,
    remainingPercent: null,
    used: null,
    remaining,
    total: null,
    windowType: 'balance',
    windowMinutes: null,
    resetsAt: null,
    observedAt,
    source: SOURCE,
    verification: 'verified',
    status: 'ok',
    reason: null,
    note: remaining > 0 ? null : 'No AI credits',
  };
}

/**
 * Parses the CLI's print-mode text form ("one tab-separated record per line"). A row counts
 * only when its percentage is labeled as used or remaining, by the header or by the cell
 * itself (e.g. "93.8% remaining"); anything ambiguous is skipped. Exported for tests.
 */
export function parseAgyTsv(text: string, observedAt: string): Allowance[] {
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.includes('\t'))
    .map((l) => l.split('\t').map((c) => c.trim()));
  if (rows.length === 0) return [];
  const pct = /^(\d+(?:\.\d+)?)\s*%(?:\s*(used|remaining|left))?$/i;
  const header = rows[0]!.every((c) => !pct.test(c) && !Number.isFinite(Number(c))) ? rows.shift()!.map((c) => c.toLowerCase()) : null;
  const out: Allowance[] = [];
  for (const cells of rows) {
    let used: number | null = null;
    let resetsAt: string | null = null;
    cells.forEach((cell, i) => {
      const m = pct.exec(cell);
      if (m && used === null) {
        const value = Number(m[1]);
        const word = (m[2] ?? header?.[i] ?? '').toLowerCase();
        if (/remain|left/.test(word) && value <= 100) used = 100 - value;
        else if (/used|usage/.test(word) && value <= 100) used = value;
        return;
      }
      const t = /\d{4}-\d{2}-\d{2}T/.test(cell) ? Date.parse(cell) : NaN;
      if (Number.isFinite(t) && !resetsAt) resetsAt = new Date(t).toISOString();
    });
    const label = cells.find((c) => c && !pct.test(c) && !/\d{4}-\d{2}-\d{2}T/.test(c) && !Number.isFinite(Number(c)));
    if (used === null || !label) continue;
    const lower = label.toLowerCase();
    const windowType: Allowance['windowType'] = lower.includes('week') ? 'weekly' : lower.includes('day') ? 'daily' : /5h|five|hour/.test(lower) ? 'five_hour' : 'rolling';
    const u = clampPercent(used);
    out.push({
      id: `gemini.${lower.replace(/[^a-z0-9]+/g, '_')}`,
      provider: 'gemini',
      label: humanize(label),
      product: 'Antigravity (CLI + app)',
      model: null,
      unit: 'percent',
      usedPercent: u,
      remainingPercent: u === null ? null : Math.round((100 - u) * 10) / 10,
      used: null,
      remaining: null,
      total: null,
      windowType,
      windowMinutes: windowType === 'weekly' ? 10080 : windowType === 'daily' ? 1440 : windowType === 'five_hour' ? 300 : null,
      resetsAt,
      observedAt,
      source: SOURCE,
      verification: 'verified',
      status: 'ok',
      reason: null,
      note: null,
    });
  }
  return out;
}

function tryJson(text: string): unknown {
  const t = text.trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    const start = t.indexOf('{');
    const end = t.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(t.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Diagnostics copy only: trimmed, with email addresses removed. */
const redact = (text: string) => text.slice(0, 200000).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');

function antigravityAppInstalled(): boolean {
  const local = process.env.LOCALAPPDATA;
  if (!local) return false;
  return ['antigravity', 'Antigravity', 'Antigravity IDE'].some((d) => existsSync(path.join(local, 'Programs', d)));
}

export const geminiAdapter: ProviderAdapter = {
  id: 'gemini',
  displayName: 'Gemini',
  minIntervalMinutes: 10,
  staticLinks: [{ label: 'Gemini usage limits', url: LINKS.limits }],
  async refresh(ctx: AdapterContext): Promise<AdapterResult> {
    const base: AdapterResult = {
      connection: 'manual_only',
      connectionDetail: '',
      plan: null,
      accountLabel: null,
      liveCapable: false,
      allowances: [],
      info: [],
      unsupported: [
        {
          label: 'Gemini app limits (5-hour and weekly), including Gemini 4',
          why: "Gemini 4, Deep Research, and image and video generation in the Gemini app (web or desktop) use the app's own compute-based limits. Google shows them only in the app under Settings → Usage limits, with no API or CLI. Antigravity's own quotas are separate from these. When your plan has a separate Gemini 4 Argon quota in Antigravity, it is read automatically and shown on this card.",
          link: { label: 'Open Gemini', url: LINKS.geminiApp },
        },
        {
          label: 'Google AI credits (Flow, Whisk)',
          why: 'Balance and history are on your Google One AI activity page.',
          link: { label: 'AI credit activity', url: LINKS.credits },
        },
        {
          label: 'Gemini API (AI Studio) quotas',
          why: 'Billed per Cloud project, separate from your subscription, so not combined here.',
          link: { label: 'AI Studio rate limits', url: LINKS.aiStudio },
        },
      ],
      links: [
        { label: 'Gemini usage limits', url: LINKS.limits },
        { label: 'Antigravity plans', url: LINKS.plans },
      ],
      error: null,
      sourceDetails: [],
    };

    const appInstalled = antigravityAppInstalled();
    if (appInstalled) {
      base.info.push({
        label: 'Antigravity app',
        value: 'Installed',
        hint: 'Its model quota is shown in the app under Settings → Models; the app has no machine-readable export.',
      });
    }

    if (ctx.config.disableProviderProcesses) {
      base.connectionDetail = 'Provider checks are disabled in this environment.';
      return base;
    }

    const agy = await resolveCli('agy', {
      envOverride: 'ABM_AGY_PATH',
      // Google's installer default: %LOCALAPPDATA%\agy\bin\agy.exe
      fallbacks: process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')] : [],
    });
    const geminiCli = await resolveCli('gemini', { envOverride: 'ABM_GEMINI_PATH', npmEntry: '@google/gemini-cli/dist/index.js' });
    base.sourceDetails.push(
      { label: 'Antigravity CLI (agy)', value: agy ? agy.display : 'not found on PATH' },
      { label: 'Gemini CLI', value: geminiCli ? geminiCli.display : 'not found on PATH' },
      { label: 'Antigravity app', value: appInstalled ? 'installed' : 'not found' },
    );
    if (geminiCli) {
      base.info.push({
        label: 'Gemini CLI',
        value: 'Installed',
        hint: 'Gemini CLI shows quota only inside the CLI (/model). It has no non-interactive quota command.',
      });
    }

    if (!agy) {
      base.connection = 'manual_only';
      base.connectionDetail =
        'Gemini quotas can be read automatically only through the Antigravity CLI, which is not installed. Use the links below or add manual entries.';
      base.links.unshift({ label: 'Install Antigravity CLI', url: LINKS.agyDocs });
      return base;
    }

    base.liveCapable = true;

    // Safety latch: if the CLI ever answered with a model turn, stop calling it until the
    // person reconnects Gemini. Checking usage must never spend usage. A pause after repeated
    // non-answers is tried again once it is old enough, and that one check decides.
    const latch = kvGet<GeminiPause>(ctx.db, TURN_LATCH_KEY);
    const retryingPause = latch !== null && pauseRetryDue(latch, ctx.now);
    if (latch && !retryingPause) {
      base.connection = 'error';
      base.error = pauseMessage(latch);
      base.connectionDetail = base.error;
      return base;
    }
    // Any answer ends a pause after non-answers; a reply that needs a new pause sets it afterwards.
    const liftPause = () => {
      if (!retryingPause) return;
      kvSet(ctx.db, TURN_LATCH_KEY, null);
      log.info('Gemini checks resumed: the Antigravity CLI answered again after a pause');
    };

    const observedAt = new Date().toISOString();
    // Arguments go straight to the CLI (no shell), so "/usage" reaches it exactly as written.
    const printArgs = (cmd: string) => ['-p', cmd, '--output-format', 'json', '--print-timeout', '30s'];
    // Run in an empty folder of our own, so the CLI never picks up a project or workspace.
    const agyCwd = ensureDir(path.join(ctx.config.dataDir, 'gemini', 'cwd'));
    // Without this, agy starts its background updater (at most every 15 minutes). The updater runs
    // with no console, so on Windows the `agy --version` it starts gets a new, visible console window:
    // a terminal that flashes up while usage refreshes. The CLI still updates itself when the person
    // runs it. agy 1.4.5 accepts only "true" here ("1" still starts the updater).
    const agyEnv = { ...process.env, NO_COLOR: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
    // Pausing always starts the no-answer count afresh.
    const pause = (detail: string, reason: PauseReason) => {
      kvSet(ctx.db, TURN_LATCH_KEY, { at: observedAt, detail, reason } satisfies GeminiPause);
      kvSet(ctx.db, NO_ANSWER_KEY, null);
    };
    const startedAt = Date.now();
    const usageRes = await runCommand(agy, printArgs('/usage'), AGY_TIMEOUT_MS, { cwd: agyCwd, env: agyEnv });
    const usageMs = Date.now() - startedAt;
    const usageJsonRaw = tryJson(usageRes.stdout);
    const usageTurn = spentTurn(usageJsonRaw);
    if (usageTurn) {
      pause(usageTurn, 'turn');
      base.connection = 'error';
      base.error = `The Antigravity CLI started a model turn for /usage (${usageTurn}). Automatic Gemini checks are paused so they never spend your quota.`;
      base.connectionDetail = base.error;
      return base;
    }
    // Prefer the structured command payload (`command.data`), then generic shapes, then text.
    const structured = parseAgyUsageCommand(usageJsonRaw, observedAt);
    const usageJson = structured.length ? structured : parseAgyUsage(usageJsonRaw, observedAt);
    const usage = usageJson.length ? usageJson : parseAgyTsv(usageRes.stdout, observedAt);

    // Ask for credits only after /usage answered cleanly and locally.
    let creditsRes: RunResult | null = null;
    let credits: Allowance | null = null;
    let creditsTurn: string | null = null;
    if (usage.length) {
      creditsRes = await runCommand(agy, printArgs('/credits'), AGY_TIMEOUT_MS, { cwd: agyCwd, env: agyEnv });
      const creditsJsonRaw = tryJson(creditsRes.stdout);
      creditsTurn = spentTurn(creditsJsonRaw);
      if (creditsTurn) pause(creditsTurn, 'turn');
      else credits = parseAgyCreditsCommand(creditsJsonRaw, observedAt) ?? parseAgyCredits(creditsJsonRaw, observedAt);
    }
    try {
      const dir = ensureDir(path.join(ctx.config.dataDir, 'gemini'));
      writeFileSync(
        path.join(dir, 'last-agy-output.json'),
        JSON.stringify({ observedAt, usage: redact(usageRes.stdout), credits: creditsRes ? redact(creditsRes.stdout) : null }, null, 2),
      );
    } catch {
      /* diagnostics only */
    }

    if (!usage.length) {
      // Only an explicit sign-in message counts (not words like "AbortSignal" or "OAuth" in a crash),
      // and never a run that was cut off.
      if (usageRes.code !== 0 && !usageRes.timedOut && /\b(?:sign(?:ed)?[ -]?in|log(?:ged)?[ -]?in|unauthenticated|not authenticated|authentication required)\b/i.test(usageRes.stderr)) {
        liftPause();
        kvSet(ctx.db, NO_ANSWER_KEY, null);
        base.connection = 'signed_out';
        base.connectionDetail = 'Antigravity CLI is not signed in. Run `agy` once and sign in with Google.';
        return base;
      }
      // A failed run, no output, or a reply that itself shows no model turn (0 turns, 0 tokens) is
      // retried. Only missing answers while this PC was online count toward a pause, since such an
      // answer can't prove nothing was spent.
      if (usageRes.code !== 0 || !usageRes.stdout.trim() || provablyNoTurn(usageJsonRaw)) {
        const replyError = (usageJsonRaw as { error?: unknown } | null)?.error;
        const stderrLine = usageRes.stderr
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .pop();
        const cleanButUnrecognized = usageRes.code === 0 && provablyNoTurn(usageJsonRaw);
        const msg = usageRes.timedOut
          ? 'Antigravity CLI took too long to answer.'
          : typeof replyError === 'string' && replyError.trim()
            ? replyError.trim()
            : cleanButUnrecognized
              ? "Antigravity CLI answered locally (no model turn), but its usage format wasn't recognized."
              : (stderrLine ?? `Antigravity CLI failed (exit code ${usageRes.code ?? 'unknown'}).`);
        if (cleanButUnrecognized) base.sourceDetails.push({ label: 'Raw output', value: path.join(ctx.config.dataDir, 'gemini', 'last-agy-output.json') });
        base.connection = 'error';
        // None of these can have used quota, so none counts toward a pause: a reply that itself
        // shows no model turn, a call cut short by sleep, and a call that couldn't reach Google
        // (an hour without internet used to pause checks until Gemini was reconnected).
        if (provablyNoTurn(usageJsonRaw)) {
          // It is an answer, so it also ends a run of checks without one.
          liftPause();
          kvSet(ctx.db, NO_ANSWER_KEY, null);
          base.error = msg.slice(0, 300);
          base.connectionDetail = `Couldn't read Antigravity usage: ${base.error}`;
          return base;
        }
        if (interruptedBySleep(usageMs)) {
          base.error = 'The Gemini check was cut short when the PC went to sleep. It runs again automatically.';
          base.connectionDetail = base.error;
          return base;
        }
        if (offlineError([stderrLine ?? '', typeof replyError === 'string' ? replyError : ''].join('\n'))) {
          // Go puts the underlying cause last ("...: dial tcp: lookup <host>: no such host").
          const cause = msg.length > 120 ? `…${msg.slice(-120)}` : msg;
          base.error = `Antigravity CLI couldn't reach Google's servers, so this PC seems to be offline. Gemini is checked again automatically. (${cause})`;
          base.connectionDetail = base.error;
          return base;
        }
        base.error = msg.slice(0, 300);
        if (retryingPause) {
          // The one check after a pause got no answer either: stay paused, counted from now.
          pause('the check 6 hours after an earlier pause ended without an answer too', 'no-answer');
          base.connectionDetail = `Couldn't read Antigravity usage (${base.error}) on the check after a pause, so automatic Gemini checks stay paused for another 6 hours. Reconnect Gemini in Settings to try sooner.`;
          return base;
        }
        const streak = (kvGet<number>(ctx.db, NO_ANSWER_KEY) ?? 0) + 1;
        if (streak >= NO_ANSWER_LIMIT) pause(`${streak} checks in a row ended without an answer`, 'no-answer');
        else kvSet(ctx.db, NO_ANSWER_KEY, streak);
        base.connectionDetail =
          streak >= NO_ANSWER_LIMIT
            ? `Couldn't read Antigravity usage (${base.error}) ${streak} times in a row, so automatic Gemini checks are paused for 6 hours. Reconnect Gemini in Settings to try sooner.`
            : `Couldn't read Antigravity usage: ${base.error}`;
        return base;
      }
      // Fail closed: an unrecognized reply might mean the CLI treated the command as a prompt.
      pause('unrecognized reply', 'unrecognized');
      base.connection = 'error';
      base.error =
        "Antigravity CLI answered, but its output format wasn't recognized, so nothing is shown and automatic Gemini checks are paused. Reconnect Gemini in Settings to try again.";
      base.connectionDetail = base.error;
      base.sourceDetails.push({ label: 'Raw output', value: path.join(ctx.config.dataDir, 'gemini', 'last-agy-output.json') });
      return base;
    }

    base.allowances = [...usage, ...(credits ? [credits] : [])];
    if (creditsTurn) {
      base.connection = 'error';
      base.error = `The Antigravity CLI started a model turn for /credits (${creditsTurn}). Automatic Gemini checks are paused so they never spend your quota; the quotas shown come from this check.`;
      base.connectionDetail = base.error;
      return base;
    }
    liftPause();
    kvSet(ctx.db, NO_ANSWER_KEY, null);
    base.connection = 'connected';
    base.connectionDetail =
      'Live from the Antigravity CLI (print-mode /usage and /credits, answered locally with no model turn). Gemini app limits are separate and shown only in the Gemini app.';
    return base;
  },
};
