import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AppSettings, DashboardPayload, ManualEntry, ProviderId } from '../../shared/types.ts';
import { Header } from '../components/Header.tsx';
import { History } from '../components/History.tsx';
import { ManualEntryDialog } from '../components/ManualEntryDialog.tsx';
import { ProviderCard } from '../components/ProviderCard.tsx';
import { SettingsSheet } from '../components/SettingsSheet.tsx';
import { IconButton } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useNow } from '../lib/hooks.ts';
import { checkAlerts } from '../lib/notify.ts';
import { applyTheme } from '../lib/theme.ts';

const POLL_MS = 30_000;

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

export function Dashboard({
  onLogout,
  passwordless,
  onThisPc,
  onSessionChanged,
}: {
  onLogout: () => void;
  passwordless: boolean;
  onThisPc: boolean;
  onSessionChanged: () => void;
}) {
  const now = useNow(15_000);
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [manual, setManual] = useState<ManualEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<ProviderId | null>(null);
  const [manualDialog, setManualDialog] = useState<{ provider: ProviderId; entry: ManualEntry | null } | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const prevData = useRef<DashboardPayload | null>(null);
  const settingsRef = useRef<AppSettings | null>(null);
  settingsRef.current = settings;

  const accept = useCallback((d: DashboardPayload) => {
    checkAlerts(prevData.current, d, settingsRef.current);
    prevData.current = d;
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

  useEffect(() => {
    void load();
    void loadManual();
    api
      .settings()
      .then((s) => {
        setSettings(s);
        applyTheme(s.theme);
      })
      .catch(() => {});
    const id = window.setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, loadManual]);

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

  const report = (err: unknown) => setToast({ text: err instanceof ApiError ? err.message : 'Something went wrong.', tone: 'error' });

  const refreshAll = async () => {
    setRefreshingAll(true);
    try {
      accept(await api.refresh());
      setHistoryKey((k) => k + 1);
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

  // <History> is remounted (key={historyKey}) after refreshes, so this loader can stay stable.
  const loadHistory = useCallback(async (days: number) => (await api.history(days)).series, []);

  return (
    <div className="mx-auto w-full max-w-[1320px] px-4 pb-16 pt-6 sm:px-6 lg:px-8 lg:pt-8">
      <Header
        data={data}
        now={now}
        refreshing={refreshingAll}
        onRefreshAll={() => void refreshAll()}
        onOpenSettings={() => {
          setSettingsFocus(null);
          setSettingsOpen(true);
        }}
        onLogout={() => void logout()}
        canSignOut={!passwordless}
      />

      {loadError && (
        <div role="alert" className="mt-6 rounded-xl border border-line-strong bg-surface-2 px-4 py-3 text-[13.5px] text-ink-2">
          {loadError}
        </div>
      )}

      <main className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {data
          ? data.providers.map((p, i) => (
              <ProviderCard
                key={p.provider}
                p={p}
                now={now}
                index={i}
                onThisPc={onThisPc}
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
          : [0, 1, 2].map((i) => <CardSkeleton key={i} />)}
      </main>

      {data && <History key={historyKey} load={loadHistory} />}

      <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5 text-[12.5px] text-ink-3">
        <span>Runs only on this PC. Times shown in Eastern Time (America/New_York).</span>
        <span>Numbers come from each provider's own tools. Nothing is estimated.</span>
      </footer>

      <SettingsSheet
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        onSettingsChange={(s) => {
          setSettings(s);
          applyTheme(s.theme);
          void load();
        }}
        data={data}
        onProviderAction={providerAction}
        onHistoryCleared={() => setHistoryKey((k) => k + 1)}
        now={now}
        focusProvider={settingsFocus}
        onThisPc={onThisPc}
        onSessionChanged={onSessionChanged}
      />

      {manualDialog && (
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
            <IconButton label="Dismiss" className="size-7" onClick={() => setToast(null)}>
              <X className="size-3.5" />
            </IconButton>
          </div>
        )}
      </div>
    </div>
  );
}
