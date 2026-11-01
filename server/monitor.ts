import type { DashboardPayload, HistorySeries, ProviderId, ProviderSnapshot } from '../shared/types.ts';
import { PROVIDER_IDS } from '../shared/types.ts';
import type { AppConfig } from './config.ts';
import { DISPLAY_TIMEZONE } from './config.ts';
import type { Db } from './db.ts';
import { evaluateAlerts } from './alerts.ts';
import { pruneDaily, RAW_RETENTION_DAYS, rollupSample } from './history.ts';
import { log } from './lib/log.ts';
import { scrubSecrets } from './lib/scrub.ts';
import { desktopToast } from './lib/toast.ts';
import { localDay } from './lib/time.ts';
import { computePace } from './pace.ts';
import { applyTimeStatus, type AdapterResult, type ProviderAdapter } from './providers/types.ts';
import { recommend } from '../shared/recommend.ts';
import { getSettings, listManualEntries, manualToAllowance, updateSettings } from './settings.ts';

const TICK_MS = 30 * 1000;
const MANUAL_COOLDOWN_MS = 10 * 1000;
const HISTORY_MIN_GAP_MS = 15 * 60 * 1000;
/** The tray app collects desktop notifications while it is polling; otherwise they are shown directly. */
const TRAY_POLL_FRESH_MS = 90 * 1000;
const TOAST_FALLBACK_MS = 30 * 1000;

export interface DesktopNotice {
  title: string;
  body: string;
}

interface ProviderRuntime {
  adapter: ProviderAdapter;
  last: (AdapterResult & { lastSuccessAt: string | null }) | null;
  lastAttemptAt: number;
  lastSuccessAt: number;
  failures: number;
  inflight: Promise<void> | null;
  /** The last check reported a problem but its readings are its own fresh ones (they age normally). */
  freshDespiteError: boolean;
}

/**
 * Read-only monitoring service. One refresh per provider at a time; manual refreshes join
 * an in-flight refresh instead of starting another. Failed refreshes back off exponentially
 * and keep the last known reading (marked stale) instead of clearing it.
 */
export class Monitor {
  private runtimes = new Map<ProviderId, ProviderRuntime>();
  private timer: NodeJS.Timeout | null = null;
  private lastPrune = 0;
  private db: Db;
  private config: AppConfig;
  private pendingDesktop: DesktopNotice[] = [];
  private lastTrayPoll = 0;

  constructor(db: Db, config: AppConfig, adapters: ProviderAdapter[]) {
    this.db = db;
    this.config = config;
    for (const adapter of adapters) {
      this.runtimes.set(adapter.id, { adapter, last: null, lastAttemptAt: 0, lastSuccessAt: 0, failures: 0, inflight: null, freshDespiteError: false });
    }
    this.loadPersisted();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async idle(): Promise<void> {
    await Promise.all([...this.runtimes.values()].map((r) => r.inflight).filter(Boolean));
  }

  private intervalMs(rt: ProviderRuntime): number {
    const settings = getSettings(this.db);
    // Cheap local sources (minIntervalMinutes <= 1) are checked every minute; sources that make
    // network requests follow the user's interval, never faster than the adapter allows.
    const minutes = rt.adapter.minIntervalMinutes <= 1 ? 1 : Math.max(settings.refreshIntervalMinutes, rt.adapter.minIntervalMinutes);
    const backoff = rt.failures > 0 ? Math.min(2 ** rt.failures, 12) : 1;
    return Math.min(minutes * backoff, 60) * 60 * 1000;
  }

  private nextRefreshAt(rt: ProviderRuntime): number | null {
    const settings = getSettings(this.db);
    if (!settings.monitoringEnabled || !settings.providers[rt.adapter.id].enabled) return null;
    // Providers without a supported live source are not polled continuously.
    if (rt.last && !rt.last.liveCapable && rt.lastAttemptAt) return rt.lastAttemptAt + 60 * 60 * 1000;
    return rt.lastAttemptAt + this.intervalMs(rt);
  }

  private async tick(): Promise<void> {
    const settings = getSettings(this.db);
    const now = Date.now();
    if (now - this.lastPrune > 24 * 60 * 60 * 1000) this.prune();
    if (!settings.monitoringEnabled) return;
    for (const rt of this.runtimes.values()) {
      if (!settings.providers[rt.adapter.id].enabled || rt.inflight) continue;
      const due = this.nextRefreshAt(rt);
      if (due !== null && now >= due) void this.refresh(rt.adapter.id, false);
    }
  }

  /**
   * Refreshes one provider. Concurrent callers share the same in-flight refresh. A manual refresh
   * within `cooldownMs` of the last attempt does nothing (other devices get a longer one).
   */
  refresh(id: ProviderId, manual: boolean, cooldownMs = MANUAL_COOLDOWN_MS): Promise<void> {
    const rt = this.runtimes.get(id);
    if (!rt) return Promise.resolve();
    if (rt.inflight) return rt.inflight;
    if (manual && Date.now() - rt.lastAttemptAt < cooldownMs) return Promise.resolve();
    const settings = getSettings(this.db);
    if (!settings.providers[id].enabled) return Promise.resolve();

    rt.lastAttemptAt = Date.now();
    const run = (async () => {
      try {
        const result = await rt.adapter.refresh({ config: this.config, db: this.db, manual, now: new Date() });
        if (result.error) {
          this.onFailure(rt, result);
        } else {
          rt.freshDespiteError = false;
          rt.failures = 0;
          rt.lastSuccessAt = Date.now();
          rt.last = { ...result, lastSuccessAt: new Date(rt.lastSuccessAt).toISOString() };
          this.persist(id);
          this.recordHistory(result);
          this.raiseAlerts();
        }
      } catch (err) {
        this.onFailure(rt, null, (err as Error).message);
      } finally {
        rt.inflight = null;
      }
    })();
    rt.inflight = run;
    return run;
  }

  refreshAll(manual: boolean, cooldownMs?: number): Promise<void> {
    return Promise.all(PROVIDER_IDS.map((id) => this.refresh(id, manual, cooldownMs))).then(() => undefined);
  }

  private onFailure(rt: ProviderRuntime, failed: AdapterResult | null, message?: string): void {
    rt.failures += 1;
    // A CLI's error text can carry a token or an e-mail address; it is logged, stored and shown.
    const result = failed && {
      ...failed,
      error: failed.error && scrubSecrets(failed.error),
      connectionDetail: failed.connectionDetail && scrubSecrets(failed.connectionDetail),
    };
    const error = result?.error ?? scrubSecrets(message ?? 'Refresh failed.');
    log.warn(`refresh failed for ${rt.adapter.id}: ${error}`);
    rt.freshDespiteError = Boolean(result && result.allowances.length > 0);
    if (result && result.allowances.length > 0) {
      // The check reported a problem but still read fresh, real values (e.g. Gemini quotas read
      // just before a safety pause): show and record those rather than older ones.
      rt.last = { ...result, lastSuccessAt: rt.last?.lastSuccessAt ?? null };
      this.persist(rt.adapter.id);
      this.recordHistory(result);
      this.raiseAlerts();
    } else if (rt.last && rt.last.allowances.length > 0) {
      // Keep the last known allowances; they are marked stale when the snapshot is built.
      rt.last = {
        ...rt.last,
        ...(result ? { connection: result.connection, connectionDetail: result.connectionDetail, sourceDetails: result.sourceDetails } : {}),
        connection: 'error',
        error,
      };
    } else if (result) {
      rt.last = { ...result, lastSuccessAt: null };
    } else {
      rt.last = {
        connection: 'error',
        connectionDetail: error,
        plan: null,
        accountLabel: null,
        liveCapable: true,
        allowances: [],
        info: [],
        unsupported: [],
        links: rt.adapter.staticLinks,
        error,
        sourceDetails: [],
        lastSuccessAt: null,
      };
    }
  }

  /** Forgets cached data for a provider (used when the user disconnects it). */
  clear(id: ProviderId): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    rt.last = null;
    rt.failures = 0;
    rt.lastAttemptAt = 0;
    rt.lastSuccessAt = 0;
    this.db.prepare('DELETE FROM provider_state WHERE provider = ?').run(id);
  }

  snapshot(id: ProviderId, now = new Date()): ProviderSnapshot {
    const rt = this.runtimes.get(id)!;
    const settings = getSettings(this.db);
    const enabled = settings.providers[id].enabled;
    const last = rt.last;
    // Readings from a failed check are marked stale, unless that check produced them itself.
    const failing = Boolean(last?.error) && !rt.freshDespiteError;
    const manual = listManualEntries(this.db, id).map((e) => manualToAllowance(e, now));
    const allowances = enabled && last ? last.allowances.map((a) => applyTimeStatus(a, now, failing)) : [];
    const next = this.nextRefreshAt(rt);
    // Nothing runs while monitoring is paused, so a card must not say a check is under way.
    const connection = last?.connection ?? 'checking';
    const paused = !settings.monitoringEnabled && connection === 'checking';
    return {
      provider: id,
      displayName: rt.adapter.displayName,
      connection: !enabled ? 'disabled' : paused ? 'waiting' : connection,
      connectionDetail: !enabled
        ? 'Monitoring is turned off for this provider.'
        : paused
          ? 'Monitoring is paused, so nothing is being checked.'
          : last?.connectionDetail ?? 'Checking connection…',
      plan: last?.plan ?? null,
      accountLabel: last?.accountLabel ?? null,
      liveCapable: last?.liveCapable ?? true,
      monitoringEnabled: enabled,
      allowances: [...allowances, ...manual],
      info: enabled ? last?.info ?? [] : [],
      unsupported: last?.unsupported ?? [],
      suggestion: enabled ? last?.suggestion ?? null : null,
      links: last?.links ?? [],
      lastAttemptAt: rt.lastAttemptAt ? new Date(rt.lastAttemptAt).toISOString() : null,
      lastSuccessAt: last?.lastSuccessAt ?? (rt.lastSuccessAt ? new Date(rt.lastSuccessAt).toISOString() : null),
      nextRefreshAt: next ? new Date(next).toISOString() : null,
      error: enabled ? last?.error ?? null : null,
      refreshing: Boolean(rt.inflight),
    };
  }

  dashboard(): DashboardPayload {
    const settings = getSettings(this.db);
    const now = new Date();
    const providers = PROVIDER_IDS.filter((id) => this.runtimes.has(id)).map((id) => this.snapshot(id, now));
    // Pace estimates ride on each provider-reported allowance; they are estimates, labelled as such in the UI.
    for (const p of providers) {
      p.allowances = p.allowances.map((a) => {
        try {
          return { ...a, pace: computePace(this.db, a, now) };
        } catch {
          return a;
        }
      });
    }
    return {
      generatedAt: now.toISOString(),
      timezone: DISPLAY_TIMEZONE,
      fixtureMode: Boolean(this.config.fixtureScenario),
      monitoring: { enabled: settings.monitoringEnabled, intervalMinutes: settings.refreshIntervalMinutes },
      providers,
      recommendation: recommend(providers, now),
    };
  }

  /** Evaluates alert rules against the current readings, and routes desktop notifications. */
  private raiseAlerts(): void {
    try {
      const settings = getSettings(this.db);
      const snaps = PROVIDER_IDS.filter((id) => this.runtimes.has(id)).map((id) => this.snapshot(id));
      const fresh = evaluateAlerts(this.db, snaps, settings.alerts);
      if (!fresh.length || !settings.alerts.desktop) return;
      if (this.config.fixtureScenario || this.config.disableProviderProcesses) return;
      for (const n of fresh) this.pendingDesktop.push({ title: n.title, body: n.body });
      // If the tray app doesn't collect them soon, show them directly.
      const timer = setTimeout(() => void this.flushDesktopFallback(), TOAST_FALLBACK_MS);
      timer.unref();
    } catch (err) {
      log.warn(`alert check failed: ${(err as Error).message}`);
    }
  }

  private async flushDesktopFallback(): Promise<void> {
    if (Date.now() - this.lastTrayPoll < TRAY_POLL_FRESH_MS) return;
    const items = this.pendingDesktop.splice(0);
    if (items.length === 0) return;
    // One notification for a burst, so a refresh can never produce a flurry.
    if (items.length > 2) await desktopToast(`${items.length} usage alerts`, items.map((i) => i.title).join('\n'));
    else for (const i of items) await desktopToast(i.title, i.body);
  }

  /** True while the tray app is collecting notifications, so anything queued is shown by it. */
  trayActive(): boolean {
    return Date.now() - this.lastTrayPoll < TRAY_POLL_FRESH_MS;
  }

  /**
   * Hands one notification to the tray app (the test button uses this, so the test takes the same
   * path as real alerts). If the tray stops collecting, the usual PowerShell fallback shows it.
   */
  queueDesktopNotice(notice: DesktopNotice): void {
    this.pendingDesktop.push(notice);
    const timer = setTimeout(() => void this.flushDesktopFallback(), TOAST_FALLBACK_MS);
    timer.unref();
  }

  /** Desktop notifications waiting for the tray app. Calling this marks the tray app as active. */
  takePendingDesktopNotices(): DesktopNotice[] {
    this.lastTrayPoll = Date.now();
    return this.pendingDesktop.splice(0);
  }

  /** Pause or resume automatic monitoring (used by the tray app). */
  setMonitoring(enabled: boolean): void {
    const settings = getSettings(this.db);
    if (settings.monitoringEnabled === enabled) return;
    updateSettings(this.db, { monitoringEnabled: enabled });
    if (enabled) void this.refreshAll(false);
  }

  sourceDetails(id: ProviderId) {
    return this.runtimes.get(id)?.last?.sourceDetails ?? [];
  }

  // ---------- persistence ----------

  private persist(id: ProviderId): void {
    const rt = this.runtimes.get(id);
    if (!rt?.last) return;
    this.db
      .prepare(
        'INSERT INTO provider_state (provider, snapshot, updated_at) VALUES (?, ?, ?) ON CONFLICT(provider) DO UPDATE SET snapshot = excluded.snapshot, updated_at = excluded.updated_at',
      )
      .run(id, JSON.stringify(rt.last), new Date().toISOString());
  }

  private loadPersisted(): void {
    const rows = this.db.prepare('SELECT provider, snapshot FROM provider_state').all() as { provider: string; snapshot: string }[];
    for (const row of rows) {
      const rt = this.runtimes.get(row.provider as ProviderId);
      if (!rt) continue;
      try {
        const saved = JSON.parse(row.snapshot) as ProviderRuntime['last'];
        // Fixture data never survives into a real run, and vice versa.
        const isFixture = saved?.allowances.some((a) => a.verification === 'fixture');
        if (saved && Boolean(isFixture) === Boolean(this.config.fixtureScenario)) {
          rt.last = saved;
          rt.lastSuccessAt = saved.lastSuccessAt ? Date.parse(saved.lastSuccessAt) : 0;
        }
      } catch {
        /* ignore corrupt cache */
      }
    }
  }

  private recordHistory(result: AdapterResult): void {
    const insert = this.db.prepare(
      'INSERT INTO usage_samples (provider, allowance_id, label, used_percent, observed_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const lastStmt = this.db.prepare(
      'SELECT used_percent, observed_at, recorded_at FROM usage_samples WHERE allowance_id = ? ORDER BY id DESC LIMIT 1',
    );
    const now = Date.now();
    for (const a of result.allowances) {
      // Only provider-reported values are kept as history.
      if (a.verification === 'manual' || a.usedPercent === null || !a.observedAt) continue;
      const prev = lastStmt.get(a.id) as { used_percent: number; observed_at: string; recorded_at: string } | undefined;
      if (prev) {
        if (prev.observed_at === a.observedAt) continue;
        const changed = Math.abs(prev.used_percent - a.usedPercent) >= 0.5;
        if (!changed && now - Date.parse(prev.recorded_at) < HISTORY_MIN_GAP_MS) continue;
      }
      insert.run(a.provider, a.id, a.label, a.usedPercent, a.observedAt, new Date(now).toISOString());
      try {
        rollupSample(
          this.db,
          { provider: a.provider, allowanceId: a.id, label: a.label, windowType: a.windowType, used: a.usedPercent, observedAt: a.observedAt, prevUsed: prev ? prev.used_percent : null },
          DISPLAY_TIMEZONE,
        );
      } catch (err) {
        log.warn(`history roll-up failed: ${(err as Error).message}`);
      }
    }
  }

  history(days: number): HistorySeries[] {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare(
        'SELECT provider, allowance_id, label, used_percent, observed_at FROM usage_samples WHERE observed_at >= ? ORDER BY observed_at',
      )
      .all(since) as { provider: string; allowance_id: string; label: string; used_percent: number; observed_at: string }[];
    const byId = new Map<string, HistorySeries>();
    for (const r of rows) {
      let s = byId.get(r.allowance_id);
      if (!s) {
        s = { allowanceId: r.allowance_id, provider: r.provider as ProviderId, label: r.label, points: [] };
        byId.set(r.allowance_id, s);
      }
      s.label = r.label;
      s.points.push({ t: r.observed_at, usedPercent: r.used_percent });
    }
    return [...byId.values()].filter((s) => s.points.length >= 2);
  }

  /** Deletes all recorded history: the readings, the daily history and the alert log. */
  clearHistory(): number {
    const n = Number(this.db.prepare('DELETE FROM usage_samples').run().changes);
    this.db.prepare('DELETE FROM usage_daily').run();
    this.db.prepare('DELETE FROM alert_events').run();
    return n;
  }

  private prune(): void {
    this.lastPrune = Date.now();
    const cutoff = new Date(Date.now() - RAW_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    this.db.prepare('DELETE FROM usage_samples WHERE observed_at < ?').run(cutoff);
    pruneDaily(this.db, localDay(new Date(), DISPLAY_TIMEZONE));
  }
}
