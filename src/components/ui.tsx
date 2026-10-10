import { forwardRef, useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { Tooltip as RTooltip } from 'radix-ui';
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
        size === 'sm' ? 'h-8 px-3 text-[13px]' : 'h-9 px-3.5 text-sm',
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
          'inline-flex size-9 items-center justify-center rounded-[var(--radius-ctl)] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-50',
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

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle aria-hidden className={cx('size-4 animate-spin-slow', className)} />;
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={cx(
        'h-10 w-full rounded-[var(--radius-ctl)] border border-line-strong bg-surface-2 px-3 text-sm text-ink placeholder:text-ink-3',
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

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'error' | 'success'; children: ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cx(
        'rounded-[var(--radius-ctl)] border px-3 py-2.5 text-[13px] leading-snug',
        tone === 'error' && 'border-[color-mix(in_oklab,var(--crit)_40%,transparent)] bg-[color-mix(in_oklab,var(--crit)_10%,transparent)] text-ink',
        tone === 'success' && 'border-[color-mix(in_oklab,var(--ok)_40%,transparent)] bg-[color-mix(in_oklab,var(--ok)_10%,transparent)] text-ink',
        tone === 'info' && 'border-line-strong bg-surface-2 text-ink-2',
      )}
    >
      {children}
    </div>
  );
}
