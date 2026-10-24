import { forwardRef, useId, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactElement, type ReactNode } from 'react';
import { Popover, Switch, Tooltip as RTooltip } from 'radix-ui';
import { LoaderCircle } from 'lucide-react';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-ink text-bg hover:opacity-90 border border-transparent shadow-[0_1px_0_rgb(255_255_255/0.15)_inset] disabled:opacity-50',
  secondary: 'bg-surface-2 text-ink border border-line-strong hover:bg-surface-3 disabled:opacity-50',
  ghost: 'bg-transparent text-ink-2 hover:text-ink hover:bg-surface-2 border border-transparent disabled:opacity-50',
  danger: 'bg-transparent text-crit border border-line-strong hover:bg-surface-2 disabled:opacity-50',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  busy?: boolean;
  icon?: ReactNode;
}

// Touch layouts (narrow screens and coarse pointers) get 40px tap targets.
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', busy, icon, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-[var(--radius-ctl)] font-medium whitespace-nowrap transition-colors',
        size === 'sm' ? 'h-[40px] px-3 text-[13px] sm:h-8 [@media(pointer:coarse)]:h-[40px]' : 'h-[40px] px-3.5 text-sm sm:h-[36px] [@media(pointer:coarse)]:h-[40px]',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {busy ? <LoaderCircle aria-hidden className="size-4 animate-spin-slow" /> : icon}
      {children}
    </button>
  );
});

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { label: string }>(
  function IconButton({ label, className, children, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        aria-label={label}
        className={cx(
          'inline-flex size-[40px] items-center justify-center rounded-[var(--radius-ctl)] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-50 sm:size-[36px] [@media(pointer:coarse)]:size-[40px]',
          className,
        )}
        {...rest}
      >
        {children}
      </button>
    );
  },
);

export function Tip({ content, children, side = 'top' }: { content: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <RTooltip.Root delayDuration={250}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          side={side}
          sideOffset={6}
          collisionPadding={12}
          className="z-50 max-w-72 rounded-lg border border-line-strong bg-surface-3 px-3 py-2 text-[13px] leading-snug text-ink shadow-lg"
        >
          {content}
          <RTooltip.Arrow className="fill-[var(--surface-3)]" />
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

/**
 * An explanation that opens on click, tap or Enter, so it works on a phone as well as with a
 * mouse. Use it (not a tooltip) for anything the person may genuinely need to read.
 */
export function InfoPopover({
  trigger,
  children,
  label,
  side = 'bottom',
  align = 'start',
  width = 320,
}: {
  trigger: ReactElement;
  children: ReactNode;
  /** Accessible name of the popup. */
  label: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  width?: number;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={12}
          aria-label={label}
          style={{ width: `min(${width}px, calc(100vw - 24px))` }}
          className="z-50 rounded-xl border border-line-strong bg-surface-3 p-3.5 text-[13px] leading-snug text-ink shadow-xl focus:outline-none"
        >
          {children}
          <Popover.Arrow className="fill-[var(--surface-3)]" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export type ChipKind = 'neutral' | 'live' | 'manual' | 'estimate' | 'stale' | 'unavailable' | 'demo' | 'warn' | 'crit';

/**
 * A small labelled badge. The label is always text; the kind adds a colour and (for estimates)
 * a dashed outline, so the meaning never depends on colour alone.
 */
export const Chip = forwardRef<HTMLSpanElement, HTMLAttributes<HTMLSpanElement> & { kind?: ChipKind; icon?: ReactNode; wrap?: boolean }>(
  function Chip({ kind = 'neutral', icon, wrap, className, children, ...rest }, ref) {
    return (
      <span ref={ref} data-kind={kind} className={cx('chip', wrap && 'chip-wrap', className)} {...rest}>
        {icon}
        {children}
      </span>
    );
  },
);

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle aria-hidden className={cx('size-4 animate-spin-slow', className)} />;
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={cx(
        'h-[40px] w-full rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-3 text-sm text-ink placeholder:text-ink-3',
        'focus:border-[var(--focus)] focus:outline-none aria-[invalid=true]:border-crit',
        className,
      )}
      {...rest}
    />
  );
});

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode;
}) {
  const id = useId();
  const descId = `${id}-desc`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium text-ink-2">
        {label}
      </label>
      {children({ id, 'aria-describedby': hint || error ? descId : undefined, 'aria-invalid': error ? true : undefined })}
      {(error || hint) && (
        <p id={descId} className={cx('text-[13px]', error ? 'text-crit' : 'text-ink-3')}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

/** A waiting bar for something whose length isn't known; `label` is read out instead of a percentage. */
export function ProgressBar({ label, className }: { label: string; className?: string }) {
  return <div role="progressbar" aria-label={label} aria-busy="true" className={cx('progress-indeterminate', className)} />;
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'error' | 'success' | 'warning'; children: ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cx(
        'rounded-[var(--radius-ctl)] border px-3 py-2.5 text-[13px] leading-snug',
        tone === 'error' && 'border-[color-mix(in_oklab,var(--crit)_40%,transparent)] bg-[color-mix(in_oklab,var(--crit)_10%,transparent)] text-ink',
        tone === 'success' && 'border-[color-mix(in_oklab,var(--ok)_40%,transparent)] bg-[color-mix(in_oklab,var(--ok)_10%,transparent)] text-ink',
        tone === 'warning' && 'border-[color-mix(in_oklab,var(--warn)_50%,transparent)] bg-[color-mix(in_oklab,var(--warn)_12%,transparent)] text-ink',
        tone === 'info' && 'border-line-strong bg-surface-2 text-ink-2',
      )}
    >
      {children}
    </div>
  );
}

/** An on/off switch with its label and a one-line explanation. */
export function Toggle({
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
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="text-[14px] font-medium text-ink">
          {label}
        </label>
        {description && <p className="mt-0.5 text-[13px] leading-snug text-ink-3">{description}</p>}
      </div>
      <Switch.Root
        id={id}
        data-testid={testId}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-line-strong bg-surface-3 transition-colors disabled:opacity-50 data-[state=checked]:border-transparent data-[state=checked]:bg-ok"
      >
        <Switch.Thumb className="block size-[18px] translate-x-[2px] rounded-full bg-[var(--text)] shadow transition-transform data-[state=checked]:translate-x-[22px] data-[state=checked]:bg-white" />
      </Switch.Root>
    </div>
  );
}
