import { MessagesSquare, Orbit, SquareTerminal, Zap, type LucideIcon } from 'lucide-react';
import type { ProviderId } from '../../shared/types.ts';
import { cx } from './ui.tsx';

// Neutral symbols, not the providers' logos: the app names each provider and says it is not
// affiliated with any of them (Settings > About). Each symbol takes its provider's series colour.
const SYMBOLS: Record<ProviderId, { icon: LucideIcon; color: string }> = {
  claude: { icon: MessagesSquare, color: 'var(--claude)' },
  openai: { icon: SquareTerminal, color: 'var(--openai)' },
  gemini: { icon: Orbit, color: 'var(--gemini-b)' },
  grok: { icon: Zap, color: 'var(--grok)' },
};

export function ProviderLogo({ provider, size = 18, className }: { provider: ProviderId; size?: number; className?: string }) {
  const { icon: Icon, color } = SYMBOLS[provider];
  return <Icon width={size} height={size} strokeWidth={2} color={color} aria-hidden className={className} />;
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
