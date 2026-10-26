import { randomUUID } from 'node:crypto';
import type { AlertSettings, Allowance, AllowanceUnit, AppSettings, ManualEntry, ProviderId, ThemePreference } from '../shared/types.ts';
import { PROVIDER_IDS } from '../shared/types.ts';
import { kvGet, kvSet, type Db } from './db.ts';

export const REFRESH_INTERVAL_OPTIONS = [2, 5, 10, 15, 30, 60] as const;

export const DEFAULT_ALERTS: AlertSettings = {
  enabled: true,
  thresholds: [80, 95],
  onLimit: true,
  onReset: true,
  // Desktop notifications are the person's choice: alerts always appear in the dashboard.
  desktop: false,
};

export const DEFAULT_SETTINGS: AppSettings = {
  monitoringEnabled: true,
  refreshIntervalMinutes: 5,
  theme: 'dark',
  alerts: DEFAULT_ALERTS,
  // Gemini and Grok are off until the person turns them on: Google's Antigravity terms restrict
  // third-party tools, and Grok is experimental. (Databases from before 1.0.0-beta.5 keep Gemini on; see db.ts.)
  providers: { claude: { enabled: true }, openai: { enabled: true }, gemini: { enabled: false }, grok: { enabled: false } },
  onboardingCompleted: false,
};

/**
 * Demo mode shows every provider but Grok, as a set-up install would: on a demo database that has
 * no settings yet, Gemini starts on. Never used outside demo mode.
 */
export function applyDemoDefaults(db: Db): void {
  if (kvGet(db, 'settings') !== null) return;
  kvSet(db, 'settings', { ...DEFAULT_SETTINGS, providers: { ...DEFAULT_SETTINGS.providers, gemini: { enabled: true } } });
}

const cleanThresholds = (raw: unknown[]): number[] =>
  [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n >= 50 && n <= 99))].sort((a, b) => a - b).slice(0, 4);

export function getSettings(db: Db): AppSettings {
  const stored = (kvGet<Record<string, unknown>>(db, 'settings') ?? {}) as Partial<AppSettings> & {
    notificationsEnabled?: boolean;
    notifyThresholdPercent?: number;
  };
  // Settings saved by earlier versions had one browser-only threshold.
  let alerts: AlertSettings = { ...DEFAULT_ALERTS, ...(stored.alerts ?? {}) };
  if (!stored.alerts && (stored.notificationsEnabled !== undefined || stored.notifyThresholdPercent !== undefined)) {
    alerts = {
      ...DEFAULT_ALERTS,
      desktop: stored.notificationsEnabled === true,
      thresholds: cleanThresholds([stored.notifyThresholdPercent ?? 80, 95]),
    };
  }
  if (!Array.isArray(alerts.thresholds) || alerts.thresholds.length === 0) alerts.thresholds = [...DEFAULT_ALERTS.thresholds];
  const { notificationsEnabled: _a, notifyThresholdPercent: _b, ...rest } = stored;
  void _a;
  void _b;
  return {
    ...DEFAULT_SETTINGS,
    ...rest,
    alerts: { ...alerts, thresholds: cleanThresholds(alerts.thresholds) },
    providers: { ...DEFAULT_SETTINGS.providers, ...(stored.providers ?? {}) },
  };
}

/** Validates and merges a partial settings update. Returns an error message or the new settings. */
export function updateSettings(db: Db, patch: unknown): AppSettings | string {
  if (!patch || typeof patch !== 'object') return 'Invalid settings.';
  const p = patch as Record<string, unknown>;
  const next = getSettings(db);
  if ('monitoringEnabled' in p) {
    if (typeof p.monitoringEnabled !== 'boolean') return 'monitoringEnabled must be true or false.';
    next.monitoringEnabled = p.monitoringEnabled;
  }
  if ('refreshIntervalMinutes' in p) {
    const n = Number(p.refreshIntervalMinutes);
    if (!(REFRESH_INTERVAL_OPTIONS as readonly number[]).includes(n)) return 'Choose a supported refresh interval.';
    next.refreshIntervalMinutes = n;
  }
  if ('theme' in p) {
    if (!['dark', 'light', 'system'].includes(p.theme as string)) return 'Unknown theme.';
    next.theme = p.theme as ThemePreference;
  }
  if ('onboardingCompleted' in p) {
    if (typeof p.onboardingCompleted !== 'boolean') return 'onboardingCompleted must be true or false.';
    next.onboardingCompleted = p.onboardingCompleted;
  }
  if ('alerts' in p) {
    const a = p.alerts as Record<string, unknown> | null;
    if (!a || typeof a !== 'object' || Array.isArray(a)) return 'Invalid alert settings.';
    for (const key of ['enabled', 'onLimit', 'onReset', 'desktop'] as const) {
      if (key in a) {
        if (typeof a[key] !== 'boolean') return `Alert setting "${key}" must be true or false.`;
        next.alerts[key] = a[key] as boolean;
      }
    }
    if ('thresholds' in a) {
      if (!Array.isArray(a.thresholds) || a.thresholds.length === 0 || a.thresholds.length > 4) return 'Choose between 1 and 4 alert levels.';
      const clean = cleanThresholds(a.thresholds);
      if (clean.length !== new Set(a.thresholds.map(Number)).size) return 'Alert levels must be whole numbers from 50 to 99.';
      next.alerts.thresholds = clean;
    }
  }
  if ('providers' in p) {
    const prov = p.providers as Record<string, unknown>;
    if (!prov || typeof prov !== 'object') return 'Invalid provider settings.';
    for (const [id, v] of Object.entries(prov)) {
      if (!PROVIDER_IDS.includes(id as ProviderId)) return `Unknown provider: ${id}`;
      const enabled = (v as { enabled?: unknown })?.enabled;
      if (typeof enabled !== 'boolean') return 'Provider enabled must be true or false.';
      next.providers[id as ProviderId] = { enabled };
    }
  }
  kvSet(db, 'settings', next);
  return next;
}

// ---------- Manual entries ----------

const UNITS: AllowanceUnit[] = ['percent', 'requests', 'credits', 'usd', 'count', 'messages', 'prompts'];

interface ManualRow {
  id: string;
  provider: string;
  label: string;
  unit: string;
  used: number | null;
  total: number | null;
  remaining: number | null;
  resets_at: string | null;
  note: string | null;
  window_type: string | null;
  updated_at: string;
}

const WINDOW_TYPES = ['five_hour', 'daily', 'weekly', 'monthly'] as const;
type ManualWindow = (typeof WINDOW_TYPES)[number];
const WINDOW_MS: Record<ManualWindow, number> = {
  five_hour: 5 * 3600000,
  daily: 24 * 3600000,
  weekly: 7 * 24 * 3600000,
  monthly: 31 * 24 * 3600000,
};

const toEntry = (r: ManualRow): ManualEntry => ({
  id: r.id,
  provider: r.provider as ProviderId,
  label: r.label,
  unit: r.unit as AllowanceUnit,
  used: r.used,
  total: r.total,
  remaining: r.remaining,
  resetsAt: r.resets_at,
  note: r.note,
  windowType: (WINDOW_TYPES as readonly string[]).includes(r.window_type ?? '') ? (r.window_type as ManualWindow) : null,
  updatedAt: r.updated_at,
});

export function listManualEntries(db: Db, provider?: ProviderId): ManualEntry[] {
  const rows = (provider
    ? db.prepare('SELECT * FROM manual_entries WHERE provider = ? ORDER BY label').all(provider)
    : db.prepare('SELECT * FROM manual_entries ORDER BY provider, label').all()) as unknown as ManualRow[];
  return rows.map(toEntry);
}

const optNum = (v: unknown): number | null | 'invalid' => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n < 1e12 ? n : 'invalid';
};

/** At most this many manual values (a device allowed to change things can't flood the dashboard). */
export const MAX_MANUAL_ENTRIES = 50;

export function countManualEntries(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM manual_entries').get() as { n: number }).n;
}

/**
 * Removes control and invisible formatting characters (zero-width and direction marks, Unicode tag
 * characters, line separators and the like) from text a person typed. The text is shown in the
 * dashboard and printed by /aiusage in a terminal and in Claude Code, where control sequences could
 * rewrite the screen and invisible text could carry instructions nobody sees. Exported for that printer.
 */
export function stripControl(s: string): string {
  return s.replace(/[\p{Cc}\p{Cf}\p{Co}\u2028\u2029]/gu, '');
}

export function validateManualEntry(input: unknown): Omit<ManualEntry, 'id' | 'updatedAt'> | string {
  if (!input || typeof input !== 'object') return 'Invalid entry.';
  const i = input as Record<string, unknown>;
  if (!PROVIDER_IDS.includes(i.provider as ProviderId)) return 'Choose a provider.';
  const label = typeof i.label === 'string' ? stripControl(i.label).trim() : '';
  if (!label || label.length > 80) return 'Give the allowance a name (up to 80 characters).';
  const unit = (i.unit ?? 'percent') as AllowanceUnit;
  if (!UNITS.includes(unit)) return 'Unknown unit.';
  const used = optNum(i.used);
  const total = optNum(i.total);
  const remaining = optNum(i.remaining);
  if (used === 'invalid' || total === 'invalid' || remaining === 'invalid') return 'Amounts must be positive numbers.';
  if (used === null && remaining === null) return 'Enter the amount used or the amount remaining.';
  if (unit === 'percent' && ((used ?? 0) > 100 || (remaining ?? 0) > 100)) return 'Percentages must be 100 or less.';
  if (total !== null && used !== null && used > total) return 'Used cannot be more than the total.';
  let resetsAt: string | null = null;
  if (i.resetsAt) {
    const t = Date.parse(String(i.resetsAt));
    if (!Number.isFinite(t)) return 'Reset date is not valid.';
    resetsAt = new Date(t).toISOString();
  }
  const cleanNote = typeof i.note === 'string' ? stripControl(i.note).trim() : '';
  const note = cleanNote ? cleanNote.slice(0, 200) : null;
  const windowType = i.windowType === null || i.windowType === undefined || i.windowType === '' ? null : String(i.windowType);
  if (windowType !== null && !(WINDOW_TYPES as readonly string[]).includes(windowType)) return 'Unknown limit type.';
  return { provider: i.provider as ProviderId, label, unit, used, total, remaining, resetsAt, note, windowType: windowType as ManualWindow | null };
}

export function saveManualEntry(db: Db, entry: Omit<ManualEntry, 'id' | 'updatedAt'>, id?: string): ManualEntry {
  const now = new Date().toISOString();
  const entryId = id ?? randomUUID();
  db.prepare(
    `INSERT INTO manual_entries (id, provider, label, unit, used, total, remaining, resets_at, note, window_type, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, label = excluded.label, unit = excluded.unit,
       used = excluded.used, total = excluded.total, remaining = excluded.remaining, resets_at = excluded.resets_at,
       note = excluded.note, window_type = excluded.window_type, updated_at = excluded.updated_at`,
  ).run(entryId, entry.provider, entry.label, entry.unit, entry.used, entry.total, entry.remaining, entry.resetsAt, entry.note, entry.windowType ?? null, now);
  return { ...entry, id: entryId, updatedAt: now };
}

export function deleteManualEntry(db: Db, id: string): boolean {
  return Number(db.prepare('DELETE FROM manual_entries WHERE id = ?').run(id).changes) > 0;
}

export function manualToAllowance(e: ManualEntry, now: Date): Allowance {
  let usedPercent: number | null = null;
  let remainingPercent: number | null = null;
  let used = e.used;
  let remaining = e.remaining;
  if (e.unit === 'percent') {
    usedPercent = e.used ?? (e.remaining !== null ? 100 - e.remaining : null);
    remainingPercent = usedPercent === null ? null : 100 - usedPercent;
    used = null;
    remaining = null;
  } else if (e.total !== null && e.total > 0) {
    if (used === null && remaining !== null) used = Math.max(0, e.total - remaining);
    if (remaining === null && used !== null) remaining = Math.max(0, e.total - used);
    if (used !== null) {
      usedPercent = Math.min(100, Math.round((used / e.total) * 1000) / 10);
      remainingPercent = Math.round((100 - usedPercent) * 10) / 10;
    }
  }
  const resetPassed = e.resetsAt !== null && new Date(e.resetsAt).getTime() <= now.getTime();
  // Without a reset time, a value for a known kind of limit goes stale once that window has passed.
  const aged = e.resetsAt === null && e.windowType != null && now.getTime() - Date.parse(e.updatedAt) > WINDOW_MS[e.windowType];
  const stale = resetPassed || aged;
  return {
    id: `manual.${e.id}`,
    provider: e.provider,
    label: e.label,
    product: 'Entered by you',
    model: null,
    unit: e.unit,
    usedPercent,
    remainingPercent,
    used,
    remaining,
    total: e.total,
    windowType: e.windowType ?? (e.resetsAt ? 'rolling' : 'none'),
    windowMinutes: e.windowType ? WINDOW_MS[e.windowType] / 60000 : null,
    resetsAt: e.resetsAt,
    observedAt: e.updatedAt,
    source: { name: 'Manual entry', kind: 'manual', detail: 'You entered this value. It is not read from the provider.' },
    verification: 'manual',
    status: stale ? 'stale' : 'ok',
    reason: resetPassed
      ? 'The reset date has passed. Update this entry with a fresh value.'
      : aged
        ? 'This limit has probably reset since you entered the value. Update it with a fresh one.'
        : null,
    note: e.note,
  };
}
