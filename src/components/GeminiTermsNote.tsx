import { TriangleAlert } from 'lucide-react';
import { cx } from './ui.tsx';

const PROVIDER_TERMS = 'https://github.com/TechALynch/ai-bucket-monitor/blob/main/docs/PROVIDERS.md#provider-terms';

/**
 * Shown next to every control that turns Gemini monitoring on: Google's Antigravity terms restrict
 * third-party tools, so the person decides knowingly. Gemini is off until they do.
 */
export function GeminiTermsNote({ className }: { className?: string }) {
  return (
    <p className={cx('flex gap-2 text-[12.5px] leading-snug text-ink-2', className)} data-testid="gemini-terms-note">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
      <span>
        Before you turn it on: Google's Antigravity terms call using third-party software or tools with the service a breach
        that can lead to suspension. This app runs Google's own <code>agy</code> CLI with your own sign-in, but Google hasn't said
        whether that is allowed. If that concerns you, leave it off and type Gemini values in by hand.{' '}
        <a href={PROVIDER_TERMS} target="_blank" rel="noreferrer" className="underline decoration-dotted underline-offset-2 hover:text-ink">
          Provider terms
        </a>
      </span>
    </p>
  );
}
