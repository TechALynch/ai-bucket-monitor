import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_LAYOUT, LAYOUT_STORAGE_KEY, parseLayout, serializeLayout, type DashboardLayout, type LayoutLoadStatus } from './layout.ts';

// The Overview layout lives in this browser's local storage, next to the theme. The server's
// settings are shared by every device and only the laptop (or a device allowed to make changes)
// may write them, but a layout is a personal view: a view-only phone can arrange its own.

function read(): { layout: DashboardLayout; status: LayoutLoadStatus } {
  try {
    return parseLayout(localStorage.getItem(LAYOUT_STORAGE_KEY));
  } catch {
    return { layout: DEFAULT_LAYOUT, status: 'empty' };
  }
}

function write(layout: DashboardLayout): boolean {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, serializeLayout(layout));
    return true;
  } catch {
    return false;
  }
}

export interface DashboardLayoutState {
  layout: DashboardLayout;
  /** What was found in storage when the page opened. */
  loadStatus: LayoutLoadStatus;
  /**
   * Whether changes are being saved. Not when this browser refuses to store them (a private
   * window, storage turned off or full), and not while the saved layout comes from a newer version
   * of the app, which is kept as it is. Either way changes last until the page is reloaded.
   */
  saved: boolean;
  /** The saved layout is from a newer version of the app, so this one leaves it alone. */
  newerSaved: boolean;
  update: (change: (layout: DashboardLayout) => DashboardLayout) => void;
}

export function useDashboardLayout(): DashboardLayoutState {
  const [initial] = useState(read);
  const [layout, setLayout] = useState<DashboardLayout>(initial.layout);
  const [storageWorks, setStorageWorks] = useState(true);
  const [newerSaved, setNewerSaved] = useState(initial.status === 'newer');
  // Only a change made on this page is written back: a layout another tab saved, or one that
  // couldn't be read, is left as it is until the person changes something here.
  const dirty = useRef(false);

  const update = useCallback((change: (layout: DashboardLayout) => DashboardLayout) => {
    setLayout((prev) => {
      const next = change(prev);
      if (next !== prev) dirty.current = true;
      return next;
    });
  }, []);

  useEffect(() => {
    if (!dirty.current) return;
    dirty.current = false;
    if (!newerSaved) setStorageWorks(write(layout));
  }, [layout, newerSaved]);

  // Another tab of this dashboard changed the layout: follow it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== LAYOUT_STORAGE_KEY && e.key !== null) return;
      const next = read();
      setNewerSaved(next.status === 'newer');
      setLayout(next.layout);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return { layout, loadStatus: initial.status, saved: storageWorks && !newerSaved, newerSaved, update };
}
