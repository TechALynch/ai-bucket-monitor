import { randomUUID } from 'node:crypto';
import type { Allowance, AllowanceUnit, AppSettings, ManualEntry, ProviderId, ThemePreference } from '../shared/types.ts';
import { PROVIDER_IDS } from '../shared/types.ts';
import { kvGet, kvSet, type Db } from './db.ts';

export const REFRESH_INTERVAL_OPTIONS = [2, 5, 10, 15, 30, 60] as const;

export const DEFAULT_SETTINGS: AppSettings = {
  monitoringEnabled: true,
  refreshIntervalMinutes: 5,
  theme: 'dark',
  notificationsEnabled: false,
  notifyThresholdPercent: 85,
  providers: { claude: { enabled: true }, openai: { enabled: true }, gemini: { enabled: true } },
};

export function getSettings(db: Db): AppSettings {
  const stored = kvGet<Partial<AppSettings>>(db, 'settings') ?? {};
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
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
  if ('notificationsEnabled' in p) {
    if (typeof p.notificationsEnabled !== 'boolean') return 'notificationsEnabled must be true or false.';
    next.notificationsEnabled = p.notificationsEnabled;
  }
  if ('notifyThresholdPercent' in p) {
    const n = Number(p.notifyThresholdPercent);
    if (!Number.isInteger(n) || n < 50 || n > 99) return 'Alert threshold must be between 50 and 99.';
    next.notifyThresholdPercent = n;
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
  updated_at: string;
}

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

export function validateManualEntry(input: unknown): Omit<ManualEntry, 'id' | 'updatedAt'> | string {
  if (!input || typeof input !== 'object') return 'Invalid entry.';
  const i = input as Record<string, unknown>;
  if (!PROVIDER_IDS.includes(i.provider as ProviderId)) return 'Choose a provider.';
  const label = typeof i.label === 'string' ? i.label.trim() : '';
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
  const note = typeof i.note === 'string' && i.note.trim() ? i.note.trim().slice(0, 200) : null;
  return { provider: i.provider as ProviderId, label, unit, used, total, remaining, resetsAt, note };
}

export function saveManualEntry(db: Db, entry: Omit<ManualEntry, 'id' | 'updatedAt'>, id?: string): ManualEntry {
  const now = new Date().toISOString();
  const entryId = id ?? randomUUID();
  db.prepare(
    `INSERT INTO manual_entries (id, provider, label, unit, used, total, remaining, resets_at, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, label = excluded.label, unit = excluded.unit,
       used = excluded.used, total = excluded.total, remaining = excluded.remaining, resets_at = excluded.resets_at,
       note = excluded.note, updated_at = excluded.updated_at`,
  ).run(entryId, entry.provider, entry.label, entry.unit, entry.used, entry.total, entry.remaining, entry.resetsAt, entry.note, now);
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
    windowType: e.resetsAt ? 'rolling' : 'none',
    windowMinutes: null,
    resetsAt: e.resetsAt,
    observedAt: e.updatedAt,
    source: { name: 'Manual entry', kind: 'manual', detail: 'You entered this value. It is not read from the provider.' },
    verification: 'manual',
    status: resetPassed ? 'stale' : 'ok',
    reason: resetPassed ? 'The reset date has passed. Update this entry with a fresh value.' : null,
    note: e.note,
  };
}
