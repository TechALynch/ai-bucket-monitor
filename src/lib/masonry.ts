import { useLayoutEffect, useRef } from 'react';
import { packCards } from './pack.ts';

// Keeps the provider cards packed (see packCards in pack.ts for the rules). The grid's columns
// still come from CSS, through the `--cols` custom property set per breakpoint; this only writes
// each card's row and column. Until it has run (or without ResizeObserver) the grid is an ordinary
// CSS grid.
//
// A card takes part when it has `data-masonry`. Its natural height is the sum of its direct
// children marked `data-part`, which never stretch, so a card can be stretched to its line's
// height and still be measured. `data-stretch="true"` lets a card share its line's height.
// `data-order` overrides the document order while a card is being dragged.

const FLIP_MS = 240;

function itemsOf(grid: HTMLElement): HTMLElement[] {
  const items = [...grid.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute('data-masonry'));
  const order = (el: HTMLElement) => {
    const n = Number(el.dataset.order);
    return el.dataset.order !== undefined && Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
  };
  return items
    .map((el, i) => ({ el, i }))
    .sort((a, b) => order(a.el) - order(b.el) || a.i - b.i)
    .map((x) => x.el);
}

function partsOf(item: HTMLElement): HTMLElement[] {
  return [...item.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute('data-part'));
}

function naturalHeight(item: HTMLElement): number {
  const cs = getComputedStyle(item);
  const frame = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const parts = partsOf(item);
  const content = parts.length > 0 ? parts.reduce((sum, p) => sum + p.getBoundingClientRect().height, 0) : item.scrollHeight;
  return Math.ceil(content + frame);
}

/**
 * Keeps the cards in `grid` packed. `signature` should change whenever React changes something
 * that moves cards (order, which cards exist, collapsed state, editing): the grid is then packed
 * before the browser paints. Size changes inside a card (a section opening, text wrapping, a new
 * reading) are picked up by a ResizeObserver.
 */
export function useMasonry(grid: HTMLElement | null, signature: string, reducedMotion: boolean) {
  const packRef = useRef<() => void>(() => {});
  const motionRef = useRef(reducedMotion);
  motionRef.current = reducedMotion;

  useLayoutEffect(() => {
    if (!grid || typeof ResizeObserver === 'undefined') return;
    let width = -1;
    // The grid's width and columns at the last packing: when the window changes size, cards go
    // straight to their new places instead of sliding across the screen.
    let packedAt = '';
    const placed = new WeakSet<HTMLElement>();

    const pack = () => {
      const items = itemsOf(grid);
      if (items.length === 0) {
        delete grid.dataset.packed;
        return;
      }
      const cs = getComputedStyle(grid);
      const cols = Math.max(1, Math.round(Number(cs.getPropertyValue('--cols')) || 1));
      const gap = Math.round(parseFloat(cs.columnGap) || 0);
      const plan = packCards(
        items.map(naturalHeight),
        items.map((el) => el.dataset.stretch === 'true'),
        cols,
        gap,
      );

      // Where each card is on screen now, so it can slide from there to its new place. A card
      // being dragged follows the pointer instead.
      const at = `${Math.round(grid.getBoundingClientRect().width)}x${cols}`;
      const animate = !motionRef.current && grid.dataset.packed === 'true' && at === packedAt;
      packedAt = at;
      const before = new Map<HTMLElement, DOMRect>();
      if (animate) for (const el of items) if (placed.has(el) && !el.hasAttribute('data-dragging')) before.set(el, el.getBoundingClientRect());
      for (const el of items) for (const a of el.getAnimations()) if (a.id === 'masonry-flip') a.cancel();

      items.forEach((el, k) => {
        const p = plan[k]!;
        el.style.gridColumn = `${p.col + 1} / span ${p.span}`;
        el.style.gridRow = `${p.top + 1} / span ${p.height}`;
        placed.add(el);
      });
      grid.dataset.packed = 'true';

      for (const [el, was] of before) {
        const now = el.getBoundingClientRect();
        const dx = was.left - now.left;
        const dy = was.top - now.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        const flip = el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }], {
          duration: FLIP_MS,
          easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
        });
        flip.id = 'masonry-flip';
      }
    };
    packRef.current = pack;

    // Packed straight from the observer, which runs after layout and before the browser paints:
    // waiting for an animation frame instead would show cards overlapping for a moment, and for
    // much longer in a tab the browser is throttling. The grid's own height follows the packing,
    // so only a change of its width matters.
    const ro = new ResizeObserver((entries) => {
      let relevant = false;
      for (const e of entries) {
        if (e.target !== grid) relevant = true;
        else if (Math.round(e.contentRect.width) !== width) {
          width = Math.round(e.contentRect.width);
          relevant = true;
        }
      }
      if (relevant) pack();
    });
    const observe = () => {
      ro.disconnect();
      ro.observe(grid);
      for (const el of itemsOf(grid)) for (const part of partsOf(el)) ro.observe(part);
    };
    // Cards and their parts come and go as React renders: observe the new ones (the observer then
    // reports their sizes, which packs). A changed order or stretch packs at once.
    const mo = new MutationObserver((records) => {
      observe();
      if (records.some((r) => r.type === 'attributes')) pack();
    });
    mo.observe(grid, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-stretch', 'data-order'] });
    observe();
    pack();
    return () => {
      ro.disconnect();
      mo.disconnect();
      packRef.current = () => {};
    };
  }, [grid]);

  useLayoutEffect(() => {
    packRef.current();
  }, [signature]);
}
