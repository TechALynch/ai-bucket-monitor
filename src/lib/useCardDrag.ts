import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { flushSync } from 'react-dom';

// Dragging a provider card by its handle, with a mouse, a pen or a finger. The card follows the
// pointer while the others make room. The new order is previewed live through `data-order`
// without moving anything in the document, so the pointer stays captured. Dropping keeps the new
// order; Escape, or the browser cancelling the gesture, puts everything back.
//
// The handle needs `touch-action: none`, so a finger on it drags instead of scrolling the page.
// Near the top or bottom of the window the page scrolls by itself.

const START_DISTANCE = 4;
const EDGE = 64;
const MAX_SCROLL_STEP = 18;
const SETTLE_MS = 180;

export interface CardDragOptions {
  grid: HTMLElement | null;
  /** The cards' ids in their current order. */
  order: readonly string[];
  /** The order to show while dragging, or null when the drag is over. */
  onPreview: (order: string[] | null) => void;
  /** A finished drag that changed the order. */
  onDrop: (order: string[], movedId: string) => void;
  reducedMotion: boolean;
}

interface DragState {
  id: string;
  pointerId: number;
  handle: HTMLElement;
  item: HTMLElement;
  grab: { x: number; y: number };
  start: { x: number; y: number };
  last: { x: number; y: number };
  started: boolean;
  original: string[];
  current: string[];
  /**
   * Where the card last swapped with was, in grid coordinates. Until the pointer leaves that box
   * nothing else is swapped: after a swap the other cards move, and the pointer may suddenly be
   * over a different one, which would swap back, and again, every frame.
   */
  lock: Box | null;
  /** How far the page continues below the grid, to keep auto-scroll within the page. */
  tail: number;
  frame: number;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const inside = (x: number, y: number, b: Box) => x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height;

export interface CardDragController {
  start: (e: ReactPointerEvent<HTMLElement>, id: string) => void;
  /** Ends a drag without keeping it. `quiet` skips the animation and state updates (unmounting). */
  cancel: (quiet?: boolean) => void;
}

/** Where a card's place in the grid is, ignoring transforms and animations. */
function layoutBox(el: HTMLElement, grid: HTMLElement) {
  const g = grid.getBoundingClientRect();
  return { left: g.left + el.offsetLeft, top: g.top + el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
}

function createController(get: () => CardDragOptions): CardDragController {
  let s: DragState | null = null;
  const slotOf = (grid: HTMLElement) => grid.querySelector<HTMLElement>(':scope > [data-drop-slot]');

  // Every frame while dragging: scroll near the window's edges, and follow the cards' new places.
  const tick = () => {
    const grid = get().grid;
    if (!s || !grid) return;
    s.frame = requestAnimationFrame(tick);
    // Faster the nearer the edge, never more than MAX_SCROLL_STEP a frame (a captured mouse can be
    // far outside the window), and never past the end of the page as it was laid out: the card
    // being carried would otherwise make the page longer with every step.
    const up = Math.min(EDGE, EDGE - s.last.y);
    const down = Math.min(EDGE, s.last.y - (window.innerHeight - EDGE));
    let scroll = up > 0 ? -Math.ceil((up / EDGE) * MAX_SCROLL_STEP) : down > 0 ? Math.ceil((down / EDGE) * MAX_SCROLL_STEP) : 0;
    if (scroll > 0) {
      const maxScroll = grid.getBoundingClientRect().bottom + window.scrollY + s.tail - window.innerHeight;
      scroll = Math.min(scroll, Math.max(0, Math.floor(maxScroll - window.scrollY)));
    } else if (scroll < 0) {
      scroll = Math.max(scroll, -window.scrollY);
    }
    if (scroll !== 0) window.scrollBy(0, scroll);
    step();
  };

  // Moves the card to the pointer and, over another card, takes that card's place. Also run on
  // every pointer move and on release, so a quick flick still lands where it was let go.
  const step = () => {
    const grid = get().grid;
    if (!s || !grid) return;

    // The card follows the pointer from wherever its place in the grid is now.
    const box = layoutBox(s.item, grid);
    s.item.style.translate = `${s.last.x - s.grab.x - box.left}px ${s.last.y - s.grab.y - box.top}px`;
    const slot = slotOf(grid);
    if (slot) {
      slot.hidden = false;
      slot.style.left = `${s.item.offsetLeft}px`;
      slot.style.top = `${s.item.offsetTop}px`;
      slot.style.width = `${s.item.offsetWidth}px`;
      slot.style.height = `${s.item.offsetHeight}px`;
    }

    // Grid coordinates do not change when the page scrolls.
    const g = grid.getBoundingClientRect();
    const x = s.last.x - g.left;
    const y = s.last.y - g.top;
    if (s.lock) {
      if (inside(x, y, s.lock)) return;
      s.lock = null;
    }

    // Over another card: take its place.
    for (const el of grid.querySelectorAll<HTMLElement>(':scope > [data-masonry]')) {
      if (el === s.item) continue;
      const b: Box = { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
      if (!inside(x, y, b)) continue;
      const to = s.current.indexOf(el.dataset.id ?? '');
      if (to >= 0) {
        const next = s.current.filter((id) => id !== s!.id);
        next.splice(to, 0, s.id);
        s.current = next;
        s.lock = b;
        get().onPreview(next);
      }
      break;
    }
  };

  const onMove = (e: PointerEvent) => {
    if (!s || e.pointerId !== s.pointerId) return;
    s.last = { x: e.clientX, y: e.clientY };
    if (!s.started) {
      if (Math.hypot(s.last.x - s.start.x, s.last.y - s.start.y) < START_DISTANCE) return;
      s.started = true;
      s.item.setAttribute('data-dragging', '');
      s.item.setAttribute('data-lifted', '');
      document.documentElement.setAttribute('data-card-dragging', '');
      for (const a of s.item.getAnimations()) if (a.id === 'masonry-flip') a.cancel();
      tick();
      return;
    }
    step();
  };
  const onUp = (e: PointerEvent) => {
    if (!s || e.pointerId !== s.pointerId) return;
    if (s.started) {
      s.last = { x: e.clientX, y: e.clientY };
      step();
    }
    finish(true, false);
  };
  const onCancel = (e: PointerEvent) => {
    if (s && e.pointerId === s.pointerId) finish(false, false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && s) {
      e.preventDefault();
      e.stopPropagation();
      finish(false, false);
    }
  };

  function finish(commit: boolean, quiet: boolean) {
    const d = s;
    if (!d) return;
    s = null;
    cancelAnimationFrame(d.frame);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    try {
      if (d.handle.hasPointerCapture(d.pointerId)) d.handle.releasePointerCapture(d.pointerId);
    } catch {
      /* already released */
    }
    document.documentElement.removeAttribute('data-card-dragging');
    const grid = get().grid;
    const slot = grid ? slotOf(grid) : null;
    if (slot) slot.hidden = true;
    if (!d.started) {
      d.item.removeAttribute('data-dragging');
      return;
    }
    d.item.removeAttribute('data-lifted');

    const changed = commit && d.current.some((id, i) => id !== d.original[i]);
    if (quiet || !grid || !d.item.isConnected) {
      d.item.style.translate = '';
      d.item.removeAttribute('data-dragging');
      return;
    }
    // The new order is saved the moment the card is let go (or the old one comes back), and packed
    // before measuring, so the card knows where it is going. Settling there is only an animation.
    const from = d.item.getBoundingClientRect();
    flushSync(() => {
      if (changed) get().onDrop(d.current, d.id);
      else get().onPreview(null);
    });
    d.item.style.translate = '';
    const to = d.item.getBoundingClientRect();
    // A new drag of the same card may already have begun; it owns the card's state then.
    const done = () => {
      if (s?.item !== d.item) d.item.removeAttribute('data-dragging');
    };
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (!get().reducedMotion && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
      const settle = d.item.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }], {
        duration: SETTLE_MS,
        easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
      });
      settle.id = 'drag-settle';
      settle.onfinish = done;
      settle.oncancel = done;
    } else {
      done();
    }
  }

  return {
    start(e, id) {
      const grid = get().grid;
      if (!grid || s) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const handle = e.currentTarget;
      const item = handle.closest<HTMLElement>('[data-masonry]');
      if (!item) return;
      // No text selection or native image drag from a mouse press on the handle.
      if (e.pointerType === 'mouse') e.preventDefault();
      // A card still settling from the last drop, or sliding to a new place, is taken from where it is going.
      for (const a of item.getAnimations()) if (a.id === 'drag-settle' || a.id === 'masonry-flip') a.cancel();
      const r = item.getBoundingClientRect();
      const g = grid.getBoundingClientRect();
      const order = [...get().order];
      s = {
        id,
        pointerId: e.pointerId,
        handle,
        item,
        grab: { x: e.clientX - r.left, y: e.clientY - r.top },
        start: { x: e.clientX, y: e.clientY },
        last: { x: e.clientX, y: e.clientY },
        started: false,
        original: order,
        current: [...order],
        lock: null,
        tail: Math.max(0, document.documentElement.scrollHeight - (g.bottom + window.scrollY)),
        frame: 0,
      };
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {
        /* the window listeners still see the pointer */
      }
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKey, true);
    },
    cancel(quiet = false) {
      finish(false, quiet);
    },
  };
}

export function useCardDrag(options: CardDragOptions): CardDragController {
  const opts = useRef(options);
  opts.current = options;
  const [controller] = useState(() => createController(() => opts.current));
  // A drag still going when the grid goes away (the view changed, or the page is closing) is
  // dropped without a trace: nothing is saved when the pointer is let go later.
  useEffect(() => {
    if (!options.grid) controller.cancel(true);
  }, [options.grid, controller]);
  useEffect(() => () => controller.cancel(true), [controller]);
  return controller;
}
