import { SquareTerminal } from 'lucide-react';
import { useId } from 'react';
import { siClaude, siGooglegemini } from 'simple-icons';
import type { ProviderId } from '../../shared/types.ts';
import { cx } from './ui.tsx';

// OpenAI is shown with a neutral terminal symbol, not its logo: no source with clear terms for that
// mark could be found (simple-icons no longer carries it).

export function ProviderLogo({ provider, size = 18, className }: { provider: ProviderId; size?: number; className?: string }) {
  const gid = useId();
  if (provider === 'claude') {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={className}>
        <path d={siClaude.path} fill="var(--claude)" />
      </svg>
    );
  }
  if (provider === 'openai') {
    return <SquareTerminal width={size} height={size} strokeWidth={2} color="var(--openai)" aria-hidden className={className} />;
  }
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={className}>
      <defs>
        <linearGradient id={gid} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="var(--gemini-a)" />
          <stop offset="0.55" stopColor="var(--gemini-b)" />
          <stop offset="1" stopColor="var(--gemini-c)" />
        </linearGradient>
      </defs>
      <path d={siGooglegemini.path} fill={`url(#${gid})`} />
    </svg>
  );
}

export function ProviderMark({ provider, className }: { provider: ProviderId; className?: string }) {
  return (
    <span
      className={cx(
        'inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-line bg-surface-2',
        className,
      )}
    >
      <ProviderLogo provider={provider} size={19} />
    </span>
  );
}
