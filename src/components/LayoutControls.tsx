import { forwardRef } from 'react';
import { Check, Eye, EyeOff, Focus, LayoutGrid, RotateCcw, SearchX, Undo2 } from 'lucide-react';
import { DRAG_HINT_ID } from './ProviderCard.tsx';
import { Button, Tip } from './ui.tsx';

// The controls for arranging the Overview: the "Customize" button above the cards, the panel shown
// while customizing, the banner for "Show only this", and what is shown when nothing is left.
//
// Their wording never claims more than the layout can know: hiding changes only what this browser
// shows, so whatever monitoring and alerts were doing, they keep doing (they may be off).

const SCOPE_SAVED = 'Saved in this browser on this device. Other browsers and devices keep their own layout.';
const SCOPE_UNSAVED = 'Each browser and device has its own layout.';
const SCOPE_EFFECT = 'Hiding or collapsing changes only what is shown here: what is checked, how often, and which alerts you get stay as they are.';

/** The heading above the cards, with the "Customize" button and any hidden providers. */
export const ProvidersHeading = forwardRef<
  HTMLButtonElement,
  { hidden: { id: string; name: string }[]; onCustomize: () => void; onShowProvider: (id: string) => void }
>(function ProvidersHeading({ hidden, onCustomize, onShowProvider }, ref) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2" data-testid="providers-heading">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 id="providers-title" className="t-section">
          Your providers
        </h2>
        {hidden.length > 0 && (
          <span className="flex flex-wrap items-center gap-1.5 text-[13px] text-ink-3" data-testid="hidden-providers">
            <EyeOff className="size-3.5" aria-hidden />
            Hidden:
            {hidden.map((h) => (
              <button
                key={h.id}
                type="button"
                onClick={() => onShowProvider(h.id)}
                aria-label={`Show ${h.name}`}
                data-focus-key={`chip:${h.id}`}
                className="chip hit"
                data-kind="neutral"
              >
                {h.name}
                <Eye className="size-3.5" aria-hidden />
              </button>
            ))}
          </span>
        )}
      </div>
      <Button ref={ref} size="sm" icon={<LayoutGrid className="size-4" aria-hidden />} onClick={onCustomize} data-testid="customize-button">
        Customize
      </Button>
    </div>
  );
});

/**
 * Shown while customizing: what can be done, where it is saved, and the way out. The bar sticks to
 * the top of the window while the cards scroll, so it must sit directly in the section that holds
 * the cards: a sticky element never leaves its parent.
 */
export const CustomizePanel = forwardRef<
  HTMLDivElement,
  {
    saved: boolean;
    newerSaved: boolean;
    canRestore: boolean;
    onRestore: () => void;
    /** Set right after restoring: the Restore button becomes Undo until something else changes. */
    onUndoRestore: (() => void) | null;
    onDone: () => void;
  }
>(function CustomizePanel({ saved, newerSaved, canRestore, onRestore, onUndoRestore, onDone }, ref) {
  return (
    <>
      <div
        ref={ref}
        tabIndex={-1}
        role="region"
        aria-labelledby="customize-title"
        data-testid="customize-panel"
        className="card sticky top-3 z-30 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 shadow-xl focus:outline-none"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[9px] border border-line bg-surface-2 text-ink-2 max-sm:hidden">
            <LayoutGrid className="size-4" aria-hidden />
          </span>
          <h2 id="customize-title" className="t-section">
            Customize dashboard
          </h2>
        </div>
        {/* On a phone the bar stays one line (it sticks to the top while scrolling): Restore is an icon there. */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          {onUndoRestore ? (
            <Tip content="Undo restore">
              <Button
                size="sm"
                variant="ghost"
                className="max-sm:w-[40px] max-sm:px-0"
                icon={<Undo2 className="size-4" aria-hidden />}
                aria-label="Undo restore"
                data-focus-key="undo-restore"
                onClick={onUndoRestore}
              >
                <span className="max-sm:hidden">Undo restore</span>
              </Button>
            </Tip>
          ) : (
            <Tip content="Restore default layout">
              <Button
                size="sm"
                variant="ghost"
                className="max-sm:w-[40px] max-sm:px-0"
                icon={<RotateCcw className="size-4" aria-hidden />}
                aria-label="Restore default layout"
                data-focus-key="restore"
                onClick={onRestore}
                disabled={!canRestore}
              >
                <span className="max-sm:hidden">Restore default layout</span>
              </Button>
            </Tip>
          )}
          <Button size="sm" variant="primary" icon={<Check className="size-4" aria-hidden />} onClick={onDone}>
            Done
          </Button>
        </div>
      </div>
      <div className="t-meta -mt-1.5 grid max-w-[78ch] gap-1 px-1">
        <p>
          Drag a card by its handle, or use the arrow buttons, to change the order. Hide the providers or rows you don&apos;t need, or show
          only one of them. Collapse a card to a short summary with the button next to its refresh button.
        </p>
        <p data-testid="layout-scope">
          {saved ? SCOPE_SAVED : SCOPE_UNSAVED} {SCOPE_EFFECT}
        </p>
        {newerSaved ? (
          <p className="text-ink-2" role="status">
            A newer version of the app saved a layout in this browser. It is kept as it is, so changes made here last until the page is
            reloaded.
          </p>
        ) : (
          !saved && (
            <p className="text-ink-2" role="status">
              This browser isn&apos;t saving the layout (its storage is turned off or full), so changes last until the page is reloaded.
            </p>
          )
        )}
      </div>
      <p id={DRAG_HINT_ID} className="sr-only">
        Press the arrow keys to move the card earlier or later, Home or End to move it first or last. You can also drag it.
      </p>
    </>
  );
});

/** "Show only this" is on: what is being shown, and the way back. */
export function FocusBanner({ label, onShowEverything, buttonRef }: { label: string; onShowEverything: () => void; buttonRef?: React.Ref<HTMLButtonElement> }) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-[color-mix(in_oklab,var(--ok)_38%,var(--line))] bg-[color-mix(in_oklab,var(--ok)_8%,transparent)] px-4 py-2.5 text-[13.5px] leading-snug text-ink"
      data-testid="focus-banner"
    >
      <span className="flex min-w-0 items-start gap-2.5">
        <Focus className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
        <span>
          Showing only <strong className="font-semibold">{label}</strong>. Nothing else changes: monitoring and alerts stay as they are.
        </span>
      </span>
      <Button ref={buttonRef} size="sm" icon={<Eye className="size-4" aria-hidden />} onClick={onShowEverything}>
        Show everything
      </Button>
    </div>
  );
}

/** Nothing to show: every provider is hidden, or "Show only" points at something that isn't reported now. */
export function LayoutEmpty({
  kind,
  title,
  body,
  onShowAll,
  onCustomize,
  onRestore,
}: {
  kind: 'all-hidden' | 'focus-missing';
  /** For 'focus-missing': what is missing, and what is known about it. */
  title?: string;
  body?: string;
  onShowAll: () => void;
  onCustomize: () => void;
  onRestore: () => void;
}) {
  const allHidden = kind === 'all-hidden';
  return (
    <div className="card flex flex-col items-center gap-3 px-6 py-10 text-center" data-testid="layout-empty" data-kind={kind}>
      <span className="inline-flex size-11 items-center justify-center rounded-full border border-line bg-surface-2 text-ink-3">
        {allHidden ? <EyeOff className="size-5" aria-hidden /> : <SearchX className="size-5" aria-hidden />}
      </span>
      <h3 className="t-title">{allHidden ? 'Every provider is hidden' : title}</h3>
      <p className="t-body max-w-[52ch]">
        {allHidden ? 'Hiding changes only this dashboard: monitoring and alerts stay as they are. Show them again, or choose what to show.' : body}
      </p>
      <div className="mt-1 flex flex-wrap justify-center gap-2">
        <Button variant="primary" icon={<Eye className="size-4" aria-hidden />} onClick={onShowAll}>
          {allHidden ? 'Show all providers' : 'Show everything'}
        </Button>
        <Button icon={<LayoutGrid className="size-4" aria-hidden />} onClick={onCustomize}>
          Customize
        </Button>
      </div>
      <button
        type="button"
        onClick={onRestore}
        className="hit mt-1 rounded-md text-[13px] text-ink-3 underline decoration-dotted underline-offset-4 hover:text-ink-2"
      >
        Restore the default layout
      </button>
    </div>
  );
}
