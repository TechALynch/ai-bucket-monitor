import { useEffect, useState } from 'react';

/** Current time, re-rendering every `intervalMs` (countdowns). Pauses while the tab is hidden. */
export function useNow(intervalMs = 15000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let id: number | undefined;
    const start = () => {
      setNow(new Date());
      id = window.setInterval(() => setNow(new Date()), intervalMs);
    };
    const stop = () => window.clearInterval(id);
    const onVis = () => (document.hidden ? stop() : start());
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [intervalMs]);
  return now;
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

// ---------- Views (hash routing) ----------

export type ViewId = 'overview' | 'activity' | 'credits';

export const VIEWS: { id: ViewId; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'activity', label: 'Activity' },
  { id: 'credits', label: 'Credits' },
];

/** `#/activity` -> 'activity'. Anything else (an empty hash, a setup or sign-in fragment) is the overview. */
export function viewFromHash(hash: string): ViewId {
  const m = /^#\/?(overview|activity|credits)\b/.exec(hash);
  return (m?.[1] as ViewId | undefined) ?? 'overview';
}

export function viewHref(view: ViewId): string {
  return `#/${view}`;
}

/** The active view, kept in the address bar's hash so it can be bookmarked and the back button works. */
export function useView(): ViewId {
  const [view, setView] = useState<ViewId>(() => viewFromHash(window.location.hash));
  useEffect(() => {
    const on = () => setView(viewFromHash(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return view;
}
