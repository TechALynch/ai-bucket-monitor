import { useRef, type KeyboardEvent } from 'react';
import { CalendarDays, Coins, LayoutDashboard } from 'lucide-react';
import { VIEWS, viewHref, type ViewId } from '../lib/hooks.ts';
import { cx } from './ui.tsx';

const ICONS = { overview: LayoutDashboard, activity: CalendarDays, credits: Coins } as const;

/**
 * The three views as a row of links (the address bar's hash is the state, so the back button and
 * bookmarks work). It is a navigation landmark, not an ARIA tab widget: each item is a real link,
 * the current one carries aria-current, and left/right arrows move between them as a convenience.
 */
export function Nav({ view, className }: { view: ViewId; className?: string }) {
  const ref = useRef<HTMLElement>(null);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const links = [...(ref.current?.querySelectorAll<HTMLAnchorElement>('a') ?? [])];
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (at < 0) return;
    e.preventDefault();
    const next =
      e.key === 'Home' ? 0 : e.key === 'End' ? links.length - 1 : (at + (e.key === 'ArrowRight' ? 1 : -1) + links.length) % links.length;
    links[next]?.focus();
  };

  return (
    <nav ref={ref} aria-label="Views" className={cx('seg', className)} onKeyDown={onKeyDown} data-testid="views-nav">
      {VIEWS.map((v) => {
        const Icon = ICONS[v.id];
        return (
          <a key={v.id} href={viewHref(v.id)} aria-current={view === v.id ? 'page' : undefined} className="seg-item" data-testid={`nav-${v.id}`}>
            <Icon className="size-4 shrink-0" aria-hidden />
            {v.label}
          </a>
        );
      })}
    </nav>
  );
}
