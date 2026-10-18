import { useEffect, useId, useState, type ReactNode } from 'react';
import { Switch } from 'radix-ui';
import { Eye, ExternalLink } from 'lucide-react';
import type { InfoItem } from '../../../shared/types.ts';
import { cx } from '../ui.tsx';

/** True while the media query matches (re-renders when it changes). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

/** A bordered group of related settings. */
export function Panel({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  return (
    <div data-testid={testId} className={cx('rounded-xl border border-line bg-surface-2', className)}>
      {children}
    </div>
  );
}

/** One row inside a panel; rows are separated by a hairline. */
export function PanelRow({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('border-t border-line px-4 py-3.5 first:border-t-0', className)}>{children}</div>;
}

export function PanelTitle({ title, description, aside }: { title: string; description?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h4 className="text-[14px] font-semibold text-ink">{title}</h4>
        {description && <p className="mt-1 text-[13px] leading-relaxed text-ink-3">{description}</p>}
      </div>
      {aside}
    </div>
  );
}

/** One quiet line at the top of a section that this device may not change. */
export function ReadOnlyHint() {
  return (
    <p className="flex items-center gap-2 text-[12.5px] text-ink-3" data-testid="read-only-hint">
      <Eye className="size-3.5 shrink-0" aria-hidden />
      View only on this device. Change this on the laptop.
    </p>
  );
}

/** A small caps label that names a group of controls inside a section. */
export function GroupLabel({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h4 id={id} className="-mb-1 mt-3 text-[12px] font-semibold uppercase tracking-[0.08em] text-ink-3 first:mt-0">
      {children}
    </h4>
  );
}

export function StatePill({ on, onLabel = 'On', offLabel = 'Off' }: { on: boolean; onLabel?: string; offLabel?: string }) {
  return (
    <span className={cx('shrink-0 rounded-full border border-line px-2 py-px text-[12px] font-medium', on ? 'text-ink' : 'text-ink-3')}>
      {on ? onLabel : offLabel}
    </span>
  );
}

/** A switch with its label and explanation. The state is also written out ("On" / "Off"). */
export function SwitchRow({
  label,
  description,
  checked,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  description?: ReactNode;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  testId?: string;
}) {
  const id = useId();
  const descId = `${id}-desc`;
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className={cx('text-[14px] font-medium text-ink', !disabled && 'cursor-pointer')}>
          {label}
        </label>
        {description && (
          <p id={descId} className="mt-0.5 text-[13px] leading-snug text-ink-3">
            {description}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
        <span aria-hidden className="w-[22px] text-right text-[12px] font-medium text-ink-3">
          {checked ? 'On' : 'Off'}
        </span>
        <Switch.Root
          id={id}
          data-testid={testId}
          checked={checked}
          onCheckedChange={onChange}
          disabled={disabled}
          aria-describedby={description ? descId : undefined}
          className="relative h-6 w-11 shrink-0 rounded-full border border-line-strong bg-surface-3 transition-colors before:absolute before:-inset-y-2.5 before:inset-x-0 before:content-[''] data-[state=checked]:border-transparent data-[state=checked]:bg-ok disabled:opacity-50"
        >
          <Switch.Thumb className="block size-[18px] translate-x-[2px] rounded-full border border-transparent bg-[var(--text)] shadow transition-transform forced-colors:border-[CanvasText] data-[state=checked]:translate-x-[22px] data-[state=checked]:bg-white" />
        </Switch.Root>
      </div>
    </div>
  );
}

export function DetailList({ items, empty }: { items: InfoItem[]; empty?: string }) {
  if (items.length === 0) return <p className="text-[13px] text-ink-3">{empty ?? 'No details yet. Press Refresh on the card.'}</p>;
  return (
    <dl className="grid gap-1.5 text-[12.5px]">
      {items.map((i) => (
        <div key={i.label} className="grid gap-x-3 gap-y-0.5 sm:grid-cols-[minmax(110px,34%)_1fr]">
          <dt className="text-ink-3">{i.label}</dt>
          <dd className="break-words text-ink-2">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ExtLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-8 items-center gap-1 font-medium text-ink underline underline-offset-4 hover:no-underline"
    >
      {children}
      <ExternalLink className="size-3.5" aria-hidden />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

/** A native select styled like the app's inputs. */
export const selectClass =
  'h-[40px] w-full rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-3 text-sm text-ink focus:border-[var(--focus)] focus:outline-none disabled:opacity-50';
