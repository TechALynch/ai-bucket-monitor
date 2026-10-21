import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AlertsPayload, AppSettings, DashboardPayload, ManualEntry, ProviderId } from '../../shared/types.ts';
import { PROVIDER_IDS } from '../../shared/types.ts';
import { Header, Headline, ProviderStrip } from '../components/Header.tsx';
import { History } from '../components/History.tsx';
import { ManualEntryDialog } from '../components/ManualEntryDialog.tsx';
import { Onboarding } from '../components/Onboarding.tsx';
import { ProviderCard } from '../components/ProviderCard.tsx';
import { Recommendation } from '../components/Recommendation.tsx';
import { SettingsSheet } from '../components/SettingsSheet.tsx';
import { IconButton } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { TZ } from '../lib/format.ts';
import { VIEWS, useNow, useView } from '../lib/hooks.ts';
import { applyTheme } from '../lib/theme.ts';
import { ActivityView } from '../views/ActivityView.tsx';
import { CreditsView } from '../views/CreditsView.tsx';

const POLL_MS = 30_000;
const APP_NAME = 'AI Bucket Monitor';

function CardSkeleton() {
  return (
    <div className="card flex flex-col gap-4 p-5" aria-hidden>
      <div className="flex items-center gap-3">
        <div className="skeleton size-9" />
        <div className="grid flex-1 gap-2">
          <div className="skeleton h-4 w-24" />
          <div className="skeleton h-3 w-16" />
        </div>
      </div>
      <div className="skeleton h-3 w-4/5" />
      <div className="skeleton mt-4 h-10 w-full" />
      <div className="skeleton h-10 w-full" />
    </div>
  );
}

/**
 * Scrolls the settings sheet to one of its sections by title. The sheet is a separate component,
 * so this looks for the section heading once the sheet has opened.
 */
function scrollSettingsTo(title: string) {
  let tries = 0;
  const attempt = () => {
    const root = document.querySelector('[role="dialog"]');
    const want = title.toLowerCase();
    const el =
      document.getElementById(`settings-${want}`) ??
      [...(root?.querySelectorAll('h2, h3') ?? [])].find((h) => h.textContent?.trim().toLowerCase() === want) ??
      null;
    if (el) el.scrollIntoView({ block: 'start' });
    else if (++tries < 12) window.setTimeout(attempt, 100);
  };
  window.setTimeout(attempt, 150);
}

export function Dashboard({
  onLogout,
  passwordless,
  onThisPc,
  canEdit,
  onSessionChanged,
}: {
  onLogout: () => void;
  passwordless: boolean;
  /** The request came straight from the laptop that runs the monitor. */
  onThisPc: boolean;
  /** This device may change settings and manual values. */
  canEdit: boolean;
  onSessionChanged: () => void;
}) {
  const now = useNow(15_000);
  const view = useView();
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [manual, setManual] = useState<ManualEntry[]>([]);
  const [alerts, setAlerts] = useState<AlertsPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<ProviderId | null>(null);
  const [manualDialog, setManualDialog] = useState<{ provider: ProviderId; entry: ManualEntry | null } | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const mainRef = useRef<HTMLElement>(null);
  const firstView = useRef(true);

  const accept = useCallback((d: DashboardPayload) => {
    setData(d);
    setLoadError(null);
  }, []);

  const load = useCallback(async () => {
    try {
      accept(await api.dashboard());
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401) setLoadError(err.message);
    }
  }, [accept]);

  const loadManual = useCallback(async () => {
    try {
      setManual((await api.manualList()).entries);
    } catch {
      /* shown via dashboard errors */
    }
  }, []);

  const loadAlerts = useCallback(async () => {
    try {
      setAlerts(await api.alerts(50));
    } catch {
      /* keep the last list; the bell just doesn't update */
    }
  }, []);

  useEffect(() => {
    void load();
    void loadManual();
    void loadAlerts();
    api
      .settings()
      .then((s) => {
        setSettings(s);
        applyTheme(s.theme);
      })
      .catch(() => {});
    const id = window.setInterval(() => {
      if (!document.hidden) {
        void load();
        void loadAlerts();
      }
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) {
        void load();
        void loadAlerts();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, loadManual, loadAlerts]);

  // While any provider is mid-refresh, poll faster so the spinner clears promptly.
  useEffect(() => {
    if (!data?.providers.some((p) => p.refreshing)) return;
    const id = window.setTimeout(() => void load(), 1500);
    return () => window.clearTimeout(id);
  }, [data, load]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), toast.tone === 'error' ? 9000 : 6000);
    return () => window.clearTimeout(id);
  }, [toast]);

  // The active view is announced in the tab title, and to screen readers when it changes.
  useEffect(() => {
    const label = VIEWS.find((v) => v.id === view)?.label ?? 'Overview';
    document.title = `${label} · ${APP_NAME}`;
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    setAnnouncement(`${label} view`);
    window.scrollTo({ top: 0 });
  }, [view]);

  // Offer the first-run checklist while nothing is connected. Once it has been shown it stays
  // until finished, so connecting a provider doesn't make it vanish half way through.
  const eligibleForOnboarding = Boolean(
    data && settings && !settings.onboardingCompleted && !data.providers.some((p) => p.connection === 'connected'),
  );
  useEffect(() => {
    if (eligibleForOnboarding) setOnboardingOpen(true);
  }, [eligibleForOnboarding]);
  const showOnboarding = Boolean(onboardingOpen && data && settings && !settings.onboardingCompleted && canEdit && onThisPc);

  const report = (err: unknown) => setToast({ text: err instanceof ApiError ? err.message : 'Something went wrong.', tone: 'error' });

  const refreshAll = async () => {
    setRefreshingAll(true);
    try {
      accept(await api.refresh());
      setHistoryKey((k) => k + 1);
      void loadAlerts();
    } catch (err) {
      report(err);
    } finally {
      setRefreshingAll(false);
    }
  };

  const providerAction = async (id: ProviderId, action: 'connect' | 'disconnect' | 'signIn' | 'refresh') => {
    try {
      if (action === 'refresh') {
        accept(await api.refresh(id));
        setHistoryKey((k) => k + 1);
        void loadAlerts();
      } else if (action === 'signIn') {
        const r = await api.signIn(id);
        setToast({ text: r.message, tone: 'info' });
      } else {
        const r = action === 'connect' ? await api.connect(id) : await api.disconnect(id);
        accept(r.dashboard);
        setToast({ text: r.message, tone: 'info' });
        setSettings(await api.settings());
      }
    } catch (err) {
      report(err);
    }
  };

  const logout = async () => {
    try {
      await api.logout();
    } finally {
      onLogout();
    }
  };

  const openSettings = (section?: string) => {
    setSettingsFocus(null);
    setSettingsOpen(true);
    if (section) scrollSettingsTo(section);
  };

  const markAlertsRead = async () => {
    try {
      await api.ackAlerts();
      await loadAlerts();
    } catch (err) {
      report(err);
    }
  };

  // <History> is remounted (key={historyKey}) after refreshes, so this loader can stay stable.
  const loadHistory = useCallback(async (days: number) => (await api.history(days)).series, []);

  const applySettings = (s: AppSettings) => {
    setSettings(s);
    applyTheme(s.theme);
    void load();
  };

  return (
    <div className="mx-auto w-full max-w-[1320px] px-4 pb-16 pt-5 sm:px-6 lg:px-8 lg:pt-8">
      <button
        type="button"
        onClick={() => mainRef.current?.focus()}
        className="sr-only z-50 rounded-lg bg-surface-3 px-3 py-2 text-[13.5px] font-medium text-ink focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to main content
      </button>

      <Header
        data={data}
        now={now}
        view={view}
        canEdit={canEdit}
        refreshing={refreshingAll}
        alerts={alerts}
        alertSettings={settings?.alerts ?? null}
        onRefreshAll={() => void refreshAll()}
        onOpenSettings={() => openSettings()}
        onOpenAlertSettings={() => openSettings('Alerts')}
        onMarkAlertsRead={markAlertsRead}
        onAlertsOpened={() => void loadAlerts()}
        onLogout={() => void logout()}
        canSignOut={!passwordless}
      />

      <div className="sr-only" role="status" aria-live="polite" data-testid="view-announcement">
        {announcement}
      </div>

      {loadError && (
        <div role="alert" className="mt-6 rounded-xl border border-line-strong bg-surface-2 px-4 py-3 text-[13.5px] text-ink-2">
          {loadError}
        </div>
      )}

      <main id="main-content" ref={mainRef} tabIndex={-1} className="mt-6 flex flex-col gap-6 focus:outline-none" data-view={view}>
        {view === 'overview' && (
          <>
            {showOnboarding && data && settings && (
              <Onboarding
                data={data}
                settings={settings}
                onSettingsChange={applySettings}
                onProviderAction={providerAction}
                onOpenSettings={() => openSettings('Access')}
                onError={report}
              />
            )}

            <Headline data={data} now={now} />

            {data && <ProviderStrip providers={data.providers} />}

            {data?.recommendation && <Recommendation rec={data.recommendation} now={now} />}

            <h2 className="sr-only">Your providers</h2>
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 2xl:grid-cols-4">
              {data
                ? data.providers.map((p, i) => (
                    <ProviderCard
                      key={p.provider}
                      p={p}
                      now={now}
                      index={i}
                      onThisPc={onThisPc}
                      canEdit={canEdit}
                      actions={{
                        refresh: () => providerAction(p.provider, 'refresh'),
                        connect: () => providerAction(p.provider, 'connect'),
                        disconnect: () => providerAction(p.provider, 'disconnect'),
                        signIn: () => providerAction(p.provider, 'signIn'),
                        addManual: () => setManualDialog({ provider: p.provider, entry: null }),
                        editManual: (allowanceId) => {
                          const entry = manual.find((m) => `manual.${m.id}` === allowanceId) ?? null;
                          if (entry) setManualDialog({ provider: p.provider, entry });
                        },
                        showSources: () => {
                          setSettingsFocus(p.provider);
                          setSettingsOpen(true);
                        },
                      }}
                    />
                  ))
                : PROVIDER_IDS.map((id) => <CardSkeleton key={id} />)}
            </div>

            {data && <History key={historyKey} load={loadHistory} />}
          </>
        )}

        {view === 'activity' && <ActivityView now={now} canEdit={canEdit} />}

        {view === 'credits' &&
          (data ? (
            <CreditsView data={data} now={now} />
          ) : (
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2" aria-busy>
              <CardSkeleton />
              <CardSkeleton />
            </div>
          ))}
      </main>

      <footer className="mt-10 grid gap-2 border-t border-line pt-5 text-[12.5px] leading-relaxed text-ink-3 md:grid-cols-2 md:gap-8">
        <p>
          Runs only on this PC. Times are shown in your device&apos;s time zone ({TZ}).
          {data && data.timezone && data.timezone !== TZ ? ` The computer running the monitor is in ${data.timezone}.` : ''}
        </p>
        <p className="md:text-right">
          Numbers come from each provider&apos;s own tools. Estimates and values you typed in are labeled as such.
        </p>
      </footer>

      <SettingsSheet
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        onSettingsChange={applySettings}
        data={data}
        onProviderAction={providerAction}
        onHistoryCleared={() => setHistoryKey((k) => k + 1)}
        now={now}
        focusProvider={settingsFocus}
        onThisPc={onThisPc}
        canEdit={canEdit}
        onSessionChanged={onSessionChanged}
      />

      {manualDialog && canEdit && (
        <ManualEntryDialog
          open
          onOpenChange={(o) => !o && setManualDialog(null)}
          provider={manualDialog.provider}
          entry={manualDialog.entry}
          onSaved={() => {
            void loadManual();
            void load();
          }}
        />
      )}

      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
        {toast && (
          <div
            role={toast.tone === 'error' ? 'alert' : 'status'}
            className="pointer-events-auto flex max-w-xl items-start gap-3 rounded-xl border border-line-strong bg-surface-3 py-3 pl-4 pr-2 text-[13.5px] text-ink shadow-2xl"
          >
            <span
              aria-hidden
              className="mt-1.5 size-2 shrink-0 rounded-full"
              style={{ background: toast.tone === 'error' ? 'var(--crit)' : 'var(--ok)' }}
            />
            <span className="leading-relaxed">{toast.text}</span>
            <IconButton label="Dismiss" onClick={() => setToast(null)}>
              <X className="size-3.5" />
            </IconButton>
          </div>
        )}
      </div>
    </div>
  );
}
