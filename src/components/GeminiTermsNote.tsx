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
        Automatic monitoring may conflict with Google’s terms; manual entry is also available.{' '}
        <a href={PROVIDER_TERMS} target="_blank" rel="noreferrer" className="whitespace-nowrap underline decoration-dotted underline-offset-2 hover:text-ink">
          Provider terms
        </a>
      </span>
    </p>
  );
}
