import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AlertsPayload, AppSettings, DashboardPayload, ManualEntry, ProviderId, ProviderSnapshot } from '../../shared/types.ts';
import { PROVIDER_IDS } from '../../shared/types.ts';
import { recommendShown } from '../../shared/recommend.ts';
import { Header, Headline, PhoneFlag, ProviderStrip } from '../components/Header.tsx';
import { History } from '../components/History.tsx';
import { CustomizePanel, FocusBanner, LayoutEmpty, ProvidersHeading } from '../components/LayoutControls.tsx';
import { ManualEntryDialog } from '../components/ManualEntryDialog.tsx';
import { Onboarding } from '../components/Onboarding.tsx';
import { HiddenProviderCard, ProviderCard, type CardLayout, type MoveControl } from '../components/ProviderCard.tsx';
import { Recommendation } from '../components/Recommendation.tsx';
import { SettingsSheet } from '../components/SettingsSheet.tsx';
import { Button, IconButton, cx } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { TZ, connectionLabel } from '../lib/format.ts';
import { VIEWS, useNow, usePrefersReducedMotion, useView } from '../lib/hooks.ts';
import {
  DEFAULT_LAYOUT,
  arrange,
  isDefaultLayout,
  moveProvider,
  resolveLayout,
  serializeLayout,
  setBucketHidden,
  setCollapsed,
  setFocus,
  setOrder,
  setProviderHidden,
  showAllProviders,
  type DashboardLayout,
} from '../lib/layout.ts';
import { useMasonry } from '../lib/masonry.ts';
import { columnClass } from '../lib/pack.ts';
import { applyTheme } from '../lib/theme.ts';
import { useCardDrag } from '../lib/useCardDrag.ts';
import { useDashboardLayout } from '../lib/useDashboardLayout.ts';
import { ActivityView } from '../views/ActivityView.tsx';
import { CreditsView } from '../views/CreditsView.tsx';

const POLL_MS = 30_000;
const APP_NAME = 'AI Bucket Monitor';

interface Toast {
  text: string;
  tone: 'info' | 'error';
  /**
   * An optional button in the message, such as Undo. `run` may return where keyboard focus should
   * go next (a `data-focus-key` or a named place), since the message itself is about to go.
   */
  action?: { label: string; run: () => string | void };
  /** The message about restoring the default layout: it goes once the layout changes again. */
  kind?: 'restore';
}

/** The element marked `data-focus-key="<key>"`, or the fallback's, skipping disabled ones. */
function findByKey(key: string, fallback?: string): HTMLElement | null {
  for (const k of fallback ? [key, fallback] : [key]) {
    const el = [...document.querySelectorAll<HTMLElement>('[data-focus-key]')].find(
      (e) => e.dataset.focusKey === k && !(e instanceof HTMLButtonElement && e.disabled),
    );
    if (el) return el;
  }
  return null;
}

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
  const [checkingPhone, setCheckingPhone] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<ProviderId | null>(null);
  const [manualDialog, setManualDialog] = useState<{ provider: ProviderId; entry: ManualEntry | null } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const mainRef = useRef<HTMLElement>(null);
  const firstView = useRef(true);

  // ---------- Layout of the provider cards (saved in this browser; see lib/useDashboardLayout.ts) ----------
  const { layout, loadStatus, saved, newerSaved, update } = useDashboardLayout();
  const reducedMotion = usePrefersReducedMotion();
  const [editing, setEditing] = useState(false);
  // The layout before "Restore default layout", while Customize offers to undo it.
  const [restoreUndo, setRestoreUndo] = useState<DashboardLayout | null>(null);
  // The pointer is over the message, or focus is in it: it stays until that ends.
  const [toastHeld, setToastHeld] = useState(false);
  const [dragPreview, setDragPreview] = useState<string[] | null>(null);
  const [entered, setEntered] = useState(false);
  const [layoutNote, setLayoutNote] = useState('');
  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);
  const customizeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const showEverythingRef = useRef<HTMLButtonElement>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  // Where keyboard focus goes after a change that removes or moves the control that had it: a
  // `data-focus-key` value, or one of the named places.
  const refocus = useRef<string | null>(null);
  // For handlers that run later (a message's Undo): whether Customize is open at that moment.
  const editingRef = useRef(editing);
  editingRef.current = editing;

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
    // A message removed while hovered gets no pointerleave: the next one must still time out.
    if (!toast) {
      setToastHeld(false);
      return;
    }
    if (toastHeld) return;
    const id = window.setTimeout(() => setToast(null), toast.action ? 12_000 : toast.tone === 'error' ? 9000 : 6000);
    return () => window.clearTimeout(id);
  }, [toast, toastHeld]);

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

  // Asks Tailscale again whether a phone can reach the dashboard (Refresh all does this too).
  const checkPhone = async () => {
    setCheckingPhone(true);
    try {
      const access = await api.access(true);
      // No answer from Tailscale tells nothing about the phone: the flag keeps the last check that could.
      if (access.tailscale.unknown) setToast({ text: access.tailscale.detail, tone: 'info' });
      await load();
    } catch (err) {
      report(err);
    } finally {
      setCheckingPhone(false);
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

  // ---------- Provider cards: order, collapsed, hidden, "show only this" ----------
  // All of this changes only what this browser shows. Monitoring, alerts and connections are
  // untouched: a hidden or collapsed provider keeps being checked exactly as before.

  const byId = useMemo(() => new Map<string, ProviderSnapshot>((data?.providers ?? []).map((p) => [p.provider, p])), [data]);
  const present = useMemo(() => (data?.providers ?? []).map((p) => p.provider), [data]);
  const resolved = useMemo(() => (data ? resolveLayout(layout, data.providers) : null), [data, layout]);
  const nameOf = (id: string) => byId.get(id)?.displayName ?? id;
  // While customizing, every provider is in the grid; hidden ones appear as placeholders.
  const gridIds: string[] = resolved ? (editing ? resolved.ordered : resolved.visible) : [];
  const visualOrder = dragPreview ?? gridIds;

  const announce = (text: string) => setLayoutNote((prev) => (prev === text ? `${text} ` : text));

  useEffect(() => {
    if (loadStatus === 'invalid' || loadStatus === 'newer') {
      setToast({
        text:
          loadStatus === 'newer'
            ? 'This browser has a dashboard layout saved by a newer version of the app. The default layout is shown, and that one is kept as it is.'
            : "The dashboard layout saved in this browser couldn't be read, so the default layout is shown.",
        tone: 'info',
      });
    }
  }, [loadStatus]);

  // Undoing a restore is offered only until the layout changes again (by the button or by the
  // message): after that it would throw away the newer changes.
  useEffect(() => {
    if (isDefaultLayout(layout)) return;
    setRestoreUndo(null);
    setToast((t) => (t?.kind === 'restore' ? null : t));
  }, [layout]);

  // While customizing, keyboard focus never lands under the bar that sticks to the top.
  useEffect(() => {
    document.documentElement.toggleAttribute('data-customizing', editing);
    return () => document.documentElement.removeAttribute('data-customizing');
  }, [editing]);

  // The cards' entrance plays on the first load only: moving a card later must not replay it.
  useEffect(() => {
    if (!data || entered) return;
    const id = window.setTimeout(() => setEntered(true), 1500);
    return () => window.clearTimeout(id);
  }, [data, entered]);

  useEffect(() => {
    if (view !== 'overview') {
      setEditing(false);
      setDragPreview(null);
      setRestoreUndo(null);
    }
  }, [view]);

  useMasonry(gridEl, `${view}|${editing}|${gridIds.join(',')}|${visualOrder.join(',')}|${serializeLayout(layout)}|${data?.generatedAt ?? ''}`, reducedMotion);

  const drag = useCardDrag({
    grid: gridEl,
    order: gridIds,
    onPreview: setDragPreview,
    onDrop: (next, movedId) => {
      update((l) => setOrder(l, present, next));
      setDragPreview(null);
      announce(`${nameOf(movedId)} moved to position ${next.indexOf(movedId) + 1} of ${next.length}.`);
    },
    reducedMotion,
  });

  useLayoutEffect(() => {
    const key = refocus.current;
    if (!key) return;
    refocus.current = null;
    const [kind, ...rest] = key.split(':');
    const target =
      key === 'panel'
        ? panelRef.current
        : key === 'customize'
          ? customizeRef.current
          : key === 'banner'
            ? showEverythingRef.current
            : findByKey(key, kind === 'earlier' || kind === 'later' ? `handle:${rest.join(':')}` : undefined);
    if (!target) return;
    // Already there (a card that moved without its focused control leaving the page): focusing
    // it again would only make a screen reader repeat it.
    if (document.activeElement !== target) target.focus();
    // A card's menu that ran the action keeps focus inside itself until it has closed: try again
    // once it has gone (a few short tries, and only while nothing else took focus meanwhile).
    let tries = 0;
    const retry = () => {
      if (!target.isConnected || document.activeElement === target || ++tries > 8) return;
      const settled = !document.querySelector('[role="menu"]') && (document.activeElement === document.body || document.activeElement === null);
      if (settled) target.focus();
      else window.setTimeout(retry, 25);
    };
    window.setTimeout(retry, 0);
  });

  const startEditing = () => {
    if (layout.focus) update((l) => setFocus(l, null));
    setRestoreUndo(null);
    setEditing(true);
    refocus.current = 'panel';
    announce('Customizing the dashboard. Each card now has a drag handle, buttons to move it, and buttons to hide it or show only it.');
  };
  const stopEditing = () => {
    drag.cancel(true);
    setDragPreview(null);
    setEditing(false);
    setRestoreUndo(null);
    refocus.current = 'customize';
    announce(saved ? 'Done. The layout is saved in this browser.' : 'Done. This browser is not saving the layout, so it lasts until the page is reloaded.');
  };
  const move = (id: string, delta: number, control: MoveControl) => {
    const current: string[] = arrange(layout, present);
    const from = current.indexOf(id);
    const to = Math.max(0, Math.min(current.length - 1, from + delta));
    if (from < 0 || to === from) return;
    update((l) => moveProvider(l, present, id, to));
    refocus.current = `${control}:${id}`;
    announce(`${nameOf(id)} moved to position ${to + 1} of ${current.length}.`);
  };
  const toggleCollapsed = (id: string) => {
    const collapse = !layout.collapsed.includes(id);
    update((l) => setCollapsed(l, id, collapse));
    announce(collapse ? `${nameOf(id)} collapsed to a summary.` : `${nameOf(id)} expanded.`);
  };
  const hideProvider = (id: string) => {
    const focusBefore = layout.focus;
    update((l) => setProviderHidden(l, id, true));
    if (editing) {
      refocus.current = `show:${id}`;
      announce(`${nameOf(id)} hidden. Its monitoring and alerts stay as they are.`);
      return;
    }
    // Its card is gone; the "Show <name>" button next to the heading undoes this from the keyboard.
    refocus.current = `chip:${id}`;
    setToast({
      text: `${nameOf(id)} is hidden on this dashboard. Its monitoring and alerts stay as they are.`,
      tone: 'info',
      action: {
        label: 'Undo',
        run: () => {
          // Customize never runs with "Show only" on, so the focus that hiding ended stays ended there.
          const editingNow = editingRef.current;
          update((l) => ({ ...setProviderHidden(l, id, false), focus: editingNow ? l.focus : (l.focus ?? focusBefore) }));
          return editingNow ? `hide:${id}` : `collapse:${id}`;
        },
      },
    });
  };
  const showProvider = (id: string) => {
    update((l) => setProviderHidden(l, id, false));
    // The button that did it goes away: carry on from the card that came back.
    refocus.current = editing ? `hide:${id}` : `collapse:${id}`;
    announce(`${nameOf(id)} is shown again.`);
  };
  const setBucketsHidden = (provider: string, ids: string[], hidden: boolean) => {
    update((l) => ids.reduce((acc, id) => setBucketHidden(acc, id, hidden), l));
    const labels = ids.map((id) => byId.get(provider)?.allowances.find((a) => a.id === id)?.label ?? id);
    if (editing && ids.length === 1) refocus.current = `${hidden ? 'show-bucket' : 'hide-bucket'}:${ids[0]}`;
    else if (!hidden) refocus.current = `collapse:${provider}`;
    announce(`${nameOf(provider)} ${labels.join(', ')} ${hidden ? 'hidden' : 'shown again'}.`);
  };
  const focusLabel = (() => {
    const f = layout.focus;
    if (!f) return '';
    const bucket = f.bucket ? byId.get(f.provider)?.allowances.find((a) => a.id === f.bucket)?.label : null;
    return bucket ? `${nameOf(f.provider)} · ${bucket}` : nameOf(f.provider);
  })();
  // "Show only" points at something the latest reading doesn't have: say exactly what is missing.
  const focusMissing = (() => {
    const f = layout.focus;
    if (!f) return { title: '', body: '' };
    const p = byId.get(f.provider);
    if (!p) return { title: `${f.provider} isn't reported right now`, body: 'It may come back after the next check. Everything else is still on the dashboard.' };
    // Signed out, failing or turned off, the row won't come back by itself: say what the provider reports.
    const live = p.connection === 'connected';
    const status = live ? `${p.displayName}: ${connectionLabel(p)}.` : `${p.displayName}: ${connectionLabel(p)}. ${p.error ?? p.connectionDetail}`;
    if (f.bucket?.startsWith('manual.')) {
      return { title: `The ${p.displayName} value you chose no longer exists`, body: `It was a value typed in by hand, and it has been deleted. ${status}` };
    }
    return {
      title: `The ${p.displayName} row you chose isn't reported right now`,
      body: live ? `It may come back with the next reading. ${status}` : status,
    };
  })();
  const showOnly = (provider: string, bucket: string | null) => {
    update((l) => setFocus(l, { provider, bucket }));
    drag.cancel(true);
    setDragPreview(null);
    setEditing(false);
    refocus.current = 'banner';
    const bucketLabel = bucket ? byId.get(provider)?.allowances.find((a) => a.id === bucket)?.label : null;
    announce(`Showing only ${bucketLabel ? `${nameOf(provider)} ${bucketLabel}` : nameOf(provider)}. Nothing else changes.`);
  };
  const showEverything = () => {
    update((l) => setFocus(l, null));
    refocus.current = editing ? 'panel' : 'customize';
    announce('Showing everything again.');
  };
  const showAll = () => {
    update(showAllProviders);
    refocus.current = 'customize';
    announce('Every provider is shown again.');
  };
  const restoreDefaults = () => {
    const before: DashboardLayout = layout;
    drag.cancel(true);
    setDragPreview(null);
    update(() => DEFAULT_LAYOUT);
    // In Customize the Restore button turns into Undo right where focus is; elsewhere the button
    // that did it may be gone. The message below is a status message, so it is read out already.
    if (editing) {
      setRestoreUndo(before);
      refocus.current = 'undo-restore';
    } else {
      refocus.current = 'customize';
    }
    setToast({
      text: 'The default layout is back. Connections, monitoring, alerts and history are unchanged.',
      tone: 'info',
      kind: 'restore',
      action: {
        label: 'Undo',
        run: () => {
          const editingNow = editingRef.current;
          update(() => (editingNow ? { ...before, focus: null } : before));
          return editingNow ? 'restore' : 'customize';
        },
      },
    });
  };
  const undoRestore =
    editing && restoreUndo && isDefaultLayout(layout)
      ? () => {
          const back = restoreUndo;
          setRestoreUndo(null);
          setToast(null);
          update(() => back);
          refocus.current = 'restore';
          announce('The layout from before is back.');
        }
      : null;

  // Closing the message from the keyboard (Undo, Dismiss) would leave focus nowhere: carry on where
  // its action says, or back at the cards. A tap or click leaves focus alone, so the page doesn't jump.
  const closeToast = (next?: string) => {
    const active = document.activeElement;
    const keyboardInside = Boolean(toastRef.current && active && toastRef.current.contains(active) && active.matches(':focus-visible'));
    setToast(null);
    setToastHeld(false);
    if (keyboardInside && view === 'overview') refocus.current = next ?? (editing ? 'panel' : 'customize');
  };

  const cardLayout = (p: ProviderSnapshot, position: number): CardLayout => ({
    collapsed: layout.collapsed.includes(p.provider),
    editing,
    position,
    count: gridIds.length,
    visualIndex: visualOrder.indexOf(p.provider),
    focused: resolved?.focus?.provider === p.provider,
    focusedBucket: resolved?.focus?.provider === p.provider ? resolved.focus.bucket : null,
    bucketShown: (id) => resolved?.bucketShown(p.provider, id) ?? true,
    onToggleCollapsed: () => toggleCollapsed(p.provider),
    onHide: () => hideProvider(p.provider),
    onShow: () => showProvider(p.provider),
    onShowOnly: (bucket) => showOnly(p.provider, bucket),
    onShowEverything: showEverything,
    onBucketHidden: (ids, hidden) => setBucketsHidden(p.provider, ids, hidden),
    onMove: (delta, control) => move(p.provider, delta, control),
    onHandlePointerDown: (e) => drag.start(e, p.provider),
  });

  // What the headline and the provider strip sum up: only what is shown.
  const shownProviders: ProviderSnapshot[] = resolved
    ? resolved.visible.flatMap((id) => {
        const p = byId.get(id);
        return p ? [{ ...p, allowances: p.allowances.filter((a) => resolved.bucketShown(id, a.id)) }] : [];
      })
    : [];

  // "Where to spend next" compares only the providers shown here (each with all its limits), and is
  // left out when fewer than two are shown, since one provider can't be compared with itself.
  const recommendation = !data?.recommendation
    ? null
    : !resolved?.partial
      ? data.recommendation
      : resolved.visible.length < 2
        ? null
        : recommendShown(data.providers.filter((p) => resolved.visible.includes(p.provider)), now);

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

      {onThisPc && data?.phone && (
        // Refresh all asks the phone to answer too, so the flag waits for it as well.
        <PhoneFlag phone={data.phone} checking={checkingPhone || refreshingAll} onCheck={() => void checkPhone()} onOpenAccess={() => openSettings('Access')} />
      )}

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

            <Headline data={data} now={now} scope={resolved ? { providers: shownProviders, partial: resolved.partial } : undefined} />

            {resolved && resolved.visible.length > 0 && (
              <ProviderStrip providers={resolved.visible.flatMap((id) => (byId.get(id) ? [byId.get(id)!] : []))} />
            )}

            {recommendation && <Recommendation rec={recommendation} now={now} />}

            <section aria-labelledby="providers-title" className="flex flex-col gap-4" data-testid="providers-section">
              {(!data || editing) && (
                <h2 id="providers-title" className="sr-only">
                  Your providers
                </h2>
              )}
              {data && resolved && !editing && (
                <ProvidersHeading
                  ref={customizeRef}
                  // While "Show only this" is on, showing a hidden provider would change nothing on screen.
                  hidden={resolved.focus ? [] : resolved.hidden.map((id) => ({ id, name: nameOf(id) }))}
                  onCustomize={startEditing}
                  onShowProvider={showProvider}
                />
              )}
              {data && editing && (
                <CustomizePanel
                  ref={panelRef}
                  saved={saved}
                  newerSaved={newerSaved}
                  canRestore={!isDefaultLayout(layout)}
                  onRestore={restoreDefaults}
                  onUndoRestore={undoRestore}
                  onDone={stopEditing}
                />
              )}
              {!editing && resolved?.focus?.found && <FocusBanner label={focusLabel} onShowEverything={showEverything} buttonRef={showEverythingRef} />}

              {data && resolved && gridIds.length === 0 ? (
                <LayoutEmpty
                  kind={resolved.focus ? 'focus-missing' : 'all-hidden'}
                  title={focusMissing.title}
                  body={focusMissing.body}
                  onShowAll={resolved.focus ? showEverything : showAll}
                  onCustomize={startEditing}
                  onRestore={restoreDefaults}
                />
              ) : (
                <div
                  ref={setGridEl}
                  className={cx('masonry', columnClass(data ? gridIds.length : PROVIDER_IDS.length))}
                  data-testid="provider-grid"
                  data-editing={editing || undefined}
                >
                  {data
                    ? gridIds.map((id, i) => {
                        const p = byId.get(id)!;
                        const cl = cardLayout(p, i);
                        if (editing && resolved?.hidden.includes(p.provider)) return <HiddenProviderCard key={p.provider} p={p} layout={cl} />;
                        return (
                          <ProviderCard
                            key={p.provider}
                            p={p}
                            now={now}
                            index={i}
                            onThisPc={onThisPc}
                            canEdit={canEdit}
                            layout={cl}
                            entering={!entered}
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
                        );
                      })
                    : PROVIDER_IDS.map((id) => <CardSkeleton key={id} />)}
                  {editing && <div data-drop-slot hidden aria-hidden className="drop-slot" />}
                </div>
              )}
              <div className="sr-only" role="status" aria-live="polite" data-testid="layout-announcement">
                {layoutNote}
              </div>
            </section>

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
            ref={toastRef}
            role={toast.tone === 'error' ? 'alert' : 'status'}
            className="pointer-events-auto flex max-w-xl items-start gap-3 rounded-xl border border-line-strong bg-surface-3 py-3 pl-4 pr-2 text-[13.5px] text-ink shadow-2xl"
            onPointerEnter={() => setToastHeld(true)}
            onPointerLeave={() => setToastHeld(false)}
            onFocus={() => setToastHeld(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setToastHeld(false);
            }}
          >
            <span
              aria-hidden
              className="mt-1.5 size-2 shrink-0 rounded-full"
              style={{ background: toast.tone === 'error' ? 'var(--crit)' : 'var(--ok)' }}
            />
            <span className="leading-relaxed">{toast.text}</span>
            {toast.action && (
              <Button
                size="sm"
                className="-my-1 shrink-0"
                onClick={() => closeToast(toast.action!.run() || undefined)}
              >
                {toast.action.label}
              </Button>
            )}
            <IconButton label="Dismiss" onClick={() => closeToast()}>
              <X className="size-3.5" />
            </IconButton>
          </div>
        )}
      </div>
    </div>
  );
}
