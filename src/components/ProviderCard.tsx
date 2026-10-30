import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Collapsible, DropdownMenu } from 'radix-ui';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  Focus,
  GripVertical,
  Info,
  Pencil,
  Plug,
  Plus,
  Power,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import type { Allowance, ProviderSnapshot } from '../../shared/types.ts';
import { connectionLabel, connectionTone, formatAgo, formatFull, nextStepFor } from '../lib/format.ts';
import { GeminiTermsNote } from './GeminiTermsNote.tsx';
import { Meter, MeterCompact } from './Meter.tsx';
import { ProviderMark } from './ProviderLogo.tsx';
import { Button, IconButton, InfoPopover, Spinner, Tip, cx } from './ui.tsx';

const TONE_COLOR = { live: 'var(--ok)', pending: 'var(--warn)', problem: 'var(--crit)', neutral: 'var(--idle)' } as const;

export interface CardActions {
  refresh: () => Promise<void>;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  signIn: () => Promise<void>;
  addManual: () => void;
  editManual: (allowanceId: string) => void;
  showSources: () => void;
}

/** Which move control had focus, so it can have it again after the card has moved. */
export type MoveControl = 'handle' | 'earlier' | 'later';

/**
 * The Overview layout as it applies to one card. It only changes what this dashboard shows:
 * hiding or collapsing a card never touches monitoring, alerts or the connection.
 */
export interface CardLayout {
  collapsed: boolean;
  /** Customize mode: drag handle, move, show-only and hide controls are shown. */
  editing: boolean;
  /** Place among the cards (0-based) and how many there are, for the move controls. */
  position: number;
  count: number;
  /** The card's place in the packed grid, which differs from `position` while a card is being dragged. */
  visualIndex: number;
  /** This provider (or one bucket of it) is what "Show only this" is showing. */
  focused: boolean;
  /** The bucket in focus on this card, if the focus is on one bucket. */
  focusedBucket: string | null;
  bucketShown: (bucketId: string) => boolean;
  onToggleCollapsed: () => void;
  onHide: () => void;
  onShow: () => void;
  onShowOnly: (bucketId: string | null) => void;
  onShowEverything: () => void;
  onBucketHidden: (bucketIds: string[], hidden: boolean) => void;
  onMove: (delta: number, control: MoveControl) => void;
  onHandlePointerDown: (e: PointerEvent<HTMLElement>) => void;
}

/** The id of the hidden hint that tells keyboard and screen-reader users how the drag handle works. */
export const DRAG_HINT_ID = 'layout-drag-hint';

function ExtLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="hit inline-flex items-center gap-1 rounded-md text-[13px] font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline"
    >
      {children}
      <ExternalLink className="size-3.5" aria-hidden />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

function SetupCallout({ p, actions, busy }: { p: ProviderSnapshot; actions: CardActions; busy: string | null }) {
  const run = (key: string, fn: () => Promise<void>) => ({ busy: busy === key, onClick: () => void fn() });
  const step = nextStepFor(p);
  if (!step) return null;
  if (step.kind === 'turnOn') {
    return (
      <div className="inset p-4">
        <p className="t-body">
          {p.provider === 'gemini' ? 'Gemini monitoring is off.' : `Monitoring is off for ${p.displayName}. Nothing is checked until you turn it on.`}
        </p>
        {p.provider === 'gemini' && <GeminiTermsNote className="mt-2" />}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button icon={<Power className="size-4" />} {...run('connect', actions.connect)}>
            Turn on monitoring
          </Button>
          {/* Values typed in by hand need no Google tool, so they are offered while Gemini stays off. */}
          {p.provider === 'gemini' && (
            <Button icon={<Plus className="size-4" />} onClick={actions.addManual}>
              Add a manual value
            </Button>
          )}
        </div>
      </div>
    );
  }
  if (step.kind === 'connect') {
    return (
      <div className="inset p-4">
        <p className="t-body">
          Claude Code knows your 5-hour and weekly usage after every reply. Connecting installs a small Claude Code plugin from this
          app&apos;s folder, which works in the desktop app and the terminal, and records only those numbers on this PC. Your settings
          are backed up first, and any status line you already use keeps working.
        </p>
        <Button variant="primary" className="mt-3" icon={<Plug className="size-4" />} {...run('connect', actions.connect)}>
          {step.label}
        </Button>
      </div>
    );
  }
  // Sign in (Claude, ChatGPT, Grok) or set up the Antigravity CLI (Gemini) or Grok CLI.
  const body =
    p.provider === 'grok' ? (
      p.connection === 'not_installed' ? (
        "xAI shares Grok usage with local tools only through its Grok CLI. Setting it up opens a terminal that runs xAI's official installer, then \"grok login\" so you can sign in with your Grok account in the browser. Reading usage never uses it."
      ) : (
        <>
          Sign-in opens a terminal running{' '}
          <code className="rounded bg-surface-3 px-1 py-px text-[12.5px] text-ink">grok login</code>, which takes you to xAI&apos;s own sign-in page. Use your
          Grok account, not an API key. This dashboard never sees your password or tokens.
        </>
      )
    ) : p.provider === 'gemini' ? (
      p.connection === 'signed_out' ? (
        'The Antigravity CLI is installed but not signed in. Signing in opens it in a terminal, where you sign in with your Google account.'
      ) : (
        "Google shares Gemini quotas with local tools only through its Antigravity CLI. Setting it up opens a terminal that runs Google's official installer, then starts the CLI so you can sign in with your Google account. Reading quotas never uses them."
      )
    ) : (
      <>
        Sign-in opens a terminal running{' '}
        <code className="rounded bg-surface-3 px-1 py-px text-[12.5px] text-ink">{p.provider === 'claude' ? 'claude auth login' : 'codex login'}</code>, which
        takes you to {p.provider === 'claude' ? "Claude's" : "OpenAI's"} own sign-in page. This dashboard never sees your password or tokens.
      </>
    );
  return (
    <div className="inset p-4">
      <p className="t-body">{body}</p>
      <Button variant="primary" className="mt-3" icon={<Terminal className="size-4" />} {...run('signin', actions.signIn)}>
        {step.label}
      </Button>
    </div>
  );
}

/**
 * The strip a card gets while customizing: the drag handle (which also moves the card with the
 * arrow keys), buttons to move it earlier or later, and whatever else the card adds.
 */
function EditStrip({ name, provider, layout, children }: { name: string; provider: string; layout: CardLayout; children?: React.ReactNode }) {
  const { position, count } = layout;
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const delta =
      e.key === 'ArrowUp' || e.key === 'ArrowLeft'
        ? -1
        : e.key === 'ArrowDown' || e.key === 'ArrowRight'
          ? 1
          : e.key === 'Home'
            ? -position
            : e.key === 'End'
              ? count - 1 - position
              : 0;
    if (!['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    if (delta !== 0) layout.onMove(delta, 'handle');
  };
  return (
    <div
      className="flex flex-wrap items-center gap-1 border-b border-line bg-[color-mix(in_oklab,var(--surface-2)_75%,transparent)] px-2 py-1.5"
      data-testid={`edit-${provider}`}
    >
      <button
        type="button"
        className="drag-handle inline-flex h-[40px] items-center gap-1.5 rounded-[var(--radius-ctl)] px-2 text-[12.5px] font-medium text-ink-2 hover:bg-surface-3 hover:text-ink sm:h-[36px] [@media(pointer:coarse)]:h-[40px]"
        data-drag-handle={provider}
        data-focus-key={`handle:${provider}`}
        aria-label={`Move ${name}, position ${position + 1} of ${count}`}
        aria-describedby={DRAG_HINT_ID}
        onPointerDown={layout.onHandlePointerDown}
        onKeyDown={onKeyDown}
      >
        <GripVertical className="size-4" aria-hidden />
        <span aria-hidden className="t-num">
          {position + 1} of {count}
        </span>
      </button>
      <IconButton
        label={`Move ${name} earlier`}
        disabled={position === 0}
        data-move="earlier"
        data-focus-key={`earlier:${provider}`}
        onClick={() => layout.onMove(-1, 'earlier')}
      >
        <ArrowUp className="size-4 md:hidden" aria-hidden />
        <ArrowLeft className="hidden size-4 md:block" aria-hidden />
      </IconButton>
      <IconButton
        label={`Move ${name} later`}
        disabled={position >= count - 1}
        data-move="later"
        data-focus-key={`later:${provider}`}
        onClick={() => layout.onMove(1, 'later')}
      >
        <ArrowDown className="size-4 md:hidden" aria-hidden />
        <ArrowRight className="hidden size-4 md:block" aria-hidden />
      </IconButton>
      <span className="flex-1" />
      {children}
    </div>
  );
}

/** A small pill button for a bucket row while customizing (it grows to a 40px tap target). */
function RowTool({
  label,
  icon,
  children,
  onClick,
  focusKey,
}: {
  label: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  onClick: () => void;
  focusKey?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      data-focus-key={focusKey}
      className="hit inline-flex h-[24px] items-center gap-1 rounded-full border border-line px-2 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:bg-surface-2 hover:text-ink"
    >
      {icon}
      {children}
    </button>
  );
}

export function ProviderCard({
  p,
  now,
  actions,
  index,
  onThisPc = true,
  canEdit = true,
  layout,
  entering = true,
}: {
  p: ProviderSnapshot;
  now: Date;
  actions: CardActions;
  index: number;
  /** False on a phone: actions that run programs on the laptop are hidden. */
  onThisPc?: boolean;
  /** False on a view-only device: manual values can't be added or changed from here. */
  canEdit?: boolean;
  /** The Overview layout for this card (order, collapsed, hidden rows, customizing). */
  layout?: CardLayout;
  /** Play the entrance animation (the first load only). */
  entering?: boolean;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  // A layout action from the menu moves focus itself (to the "Show everything" button, or away
  // from a card that is now hidden), so the menu must not put it back on its trigger.
  const keepFocus = useRef(false);
  const fromMenu = (fn: () => void) => () => {
    keepFocus.current = true;
    fn();
  };
  const tone = connectionTone(p);
  const wrap = (key: string, fn: () => Promise<void>) => async () => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };
  const wrapped: CardActions = {
    ...actions,
    refresh: wrap('refresh', actions.refresh),
    connect: wrap('connect', actions.connect),
    disconnect: wrap('disconnect', actions.disconnect),
    signIn: wrap('signin', actions.signIn),
  };
  const refreshing = p.refreshing || busy === 'refresh';
  const collapsed = layout?.collapsed ?? false;
  const editing = layout?.editing ?? false;
  const bucketFocus = layout?.focusedBucket ?? null;
  const shown = (a: Allowance) => (layout ? layout.bucketShown(a.id) : true);
  const providerAllowances = p.allowances.filter((a) => a.verification !== 'manual');
  const manualAllowances = p.allowances.filter((a) => a.verification === 'manual');
  // Provider-reported rows first, then values typed in by hand, as before.
  const rows = [...providerAllowances, ...manualAllowances];
  const visibleRows = rows.filter(shown);
  const hiddenRows = bucketFocus ? [] : rows.filter((a) => !shown(a));
  const primarySource = providerAllowances[0]?.source.name;
  const showEmpty = p.allowances.length === 0 && p.connection !== 'disabled';
  const hasCallout = nextStepFor(p) !== null;
  const name = p.displayName;

  const header = (
    <header className={cx('flex items-start gap-3 px-5', editing ? 'pt-4' : 'pt-5')}>
      <ProviderMark provider={p.provider} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h3 id={`card-${p.provider}-title`} className="t-title">
            {name}
          </h3>
          {p.plan && <span className="rounded-md border border-line px-1.5 py-px text-[12px] font-medium text-ink-2">{p.plan}</span>}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px] text-ink-2" data-testid={`status-${p.provider}`}>
          <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: TONE_COLOR[tone] }} />
          {/* On a narrow phone (three buttons beside it) the account gives way first, then the status wraps. */}
          <span className="min-w-0">{connectionLabel(p)}</span>
          {p.accountLabel && (
            <Tip content={`Signed in as ${p.accountLabel}`}>
              <span className="ml-1 min-w-0 shrink-[100] truncate border-l border-line-strong pl-2 text-ink-3" tabIndex={0}>
                {p.accountLabel}
              </span>
            </Tip>
          )}
        </div>
      </div>
      <div className="-mr-2 -mt-1 flex items-center">
        <Tip content={p.liveCapable ? `Refresh ${name}` : 'Check again'}>
          <IconButton label={`Refresh ${name}`} onClick={() => void wrapped.refresh()} disabled={refreshing || p.connection === 'disabled'}>
            {refreshing ? <Spinner /> : <RefreshCw className="size-4" aria-hidden />}
          </IconButton>
        </Tip>
        {layout && (
          <Tip content={collapsed ? 'Expand' : 'Collapse to a summary'}>
            <IconButton
              label={collapsed ? `Expand ${name}` : `Collapse ${name}`}
              onClick={layout.onToggleCollapsed}
              data-testid={`collapse-${p.provider}`}
              data-focus-key={`collapse:${p.provider}`}
            >
              {collapsed ? <ChevronsUpDown className="size-4" aria-hidden /> : <ChevronsDownUp className="size-4" aria-hidden />}
            </IconButton>
          </Tip>
        )}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <IconButton label={`${name} options`}>
              <Ellipsis className="size-4" aria-hidden />
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={4}
              onCloseAutoFocus={(e) => {
                if (!keepFocus.current) return;
                keepFocus.current = false;
                e.preventDefault();
              }}
              className="z-50 min-w-56 max-w-[min(20rem,calc(100vw-24px))] rounded-xl border border-line-strong bg-surface-3 p-1 text-[13.5px] text-ink shadow-xl"
            >
              {canEdit ? (
                <MenuItem onSelect={actions.addManual} icon={<Plus className="size-4" />}>
                  Add a manual value
                </MenuItem>
              ) : (
                <MenuItem disabled icon={<Plus className="size-4" />} hint="View only here. Add values on the laptop.">
                  Add a manual value
                </MenuItem>
              )}
              <MenuItem onSelect={actions.showSources} icon={<Info className="size-4" />}>
                Data source details
              </MenuItem>
              {onThisPc && (p.provider === 'claude' || p.provider === 'openai' || p.provider === 'grok') && p.connection !== 'disabled' && (
                <MenuItem onSelect={() => void wrapped.signIn()} icon={<Terminal className="size-4" />}>
                  Sign in again
                </MenuItem>
              )}
              {layout && (
                <>
                  <DropdownMenu.Separator className="my-1 h-px bg-[var(--line)]" />
                  {layout.focused ? (
                    <MenuItem onSelect={fromMenu(layout.onShowEverything)} icon={<Eye className="size-4" />}>
                      Show everything
                    </MenuItem>
                  ) : (
                    <MenuItem onSelect={fromMenu(() => layout.onShowOnly(null))} icon={<Focus className="size-4" />}>
                      Show only {name}
                    </MenuItem>
                  )}
                  <MenuItem
                    onSelect={fromMenu(layout.onHide)}
                    icon={<EyeOff className="size-4" />}
                    hint="Only on this dashboard. Monitoring and alerts stay as they are."
                  >
                    Hide {name}
                  </MenuItem>
                </>
              )}
              {onThisPc && <DropdownMenu.Separator className="my-1 h-px bg-[var(--line)]" />}
              {!onThisPc ? null : p.connection === 'disabled' ? (
                // Gemini is turned on from the card itself, next to the note about Google's terms.
                p.provider === 'gemini' ? null : (
                  <MenuItem onSelect={() => void wrapped.connect()} icon={<Power className="size-4" />}>
                    Turn on monitoring
                  </MenuItem>
                )
              ) : (
                <MenuItem onSelect={() => void wrapped.disconnect()} icon={<Power className="size-4" />}>
                  {p.provider === 'claude' ? 'Disconnect Claude Code' : 'Turn off monitoring'}
                </MenuItem>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </header>
  );

  const strip = layout?.editing ? (
    <EditStrip name={name} provider={p.provider} layout={layout}>
      {/* Words from a small tablet up; on a phone the icons alone keep the strip on one line. */}
      <Button
        size="sm"
        variant="ghost"
        className="max-sm:w-[40px] max-sm:px-0"
        icon={<Focus className="size-4" aria-hidden />}
        aria-label={`Show only ${name}`}
        onClick={() => layout.onShowOnly(null)}
      >
        <span className="max-sm:hidden">Show only</span>
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="max-sm:w-[40px] max-sm:px-0"
        icon={<EyeOff className="size-4" aria-hidden />}
        aria-label={`Hide ${name}`}
        data-focus-key={`hide:${p.provider}`}
        onClick={layout.onHide}
      >
        <span className="max-sm:hidden">Hide</span>
      </Button>
    </EditStrip>
  ) : null;

  const sectionProps = {
    'aria-labelledby': `card-${p.provider}-title`,
    'data-testid': `card-${p.provider}`,
    'data-connection': p.connection,
    'data-collapsed': collapsed || undefined,
    ...(layout ? { 'data-masonry': '', 'data-id': p.provider, 'data-order': layout.visualIndex, 'data-stretch': String(!collapsed) } : {}),
    style: entering ? { animationDelay: `${index * 70}ms` } : undefined,
  };
  const sectionClass = cx('card @container relative flex min-w-0 flex-col overflow-hidden', entering && 'enter');
  const brandRule = <span aria-hidden className={cx('absolute left-5 top-0 z-[1] h-[3px] w-14 rounded-b-full', `brand-rule-${p.provider}`)} />;

  if (collapsed) {
    // The summary: name, connection, each shown bucket's use and reset, and a failed refresh.
    return (
      <section {...sectionProps} className={sectionClass}>
        {brandRule}
        <div data-part className="pb-4">
          {strip}
          {header}
          <div className="px-5 pt-3">
            {/* Without any reading, the connection detail below is the error itself. */}
            {p.error && p.allowances.length > 0 && (
              <p className="mb-2.5 rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-[12.5px] text-ink-2" role="status">
                Latest refresh failed. Showing the last known reading.
              </p>
            )}
            {visibleRows.length > 0 ? (
              <ul
                className={cx(
                  'grid grid-cols-1 gap-x-8 gap-y-3',
                  // Side by side when the card is wide, never more columns than rows.
                  visibleRows.length >= 2 && '@xl:grid-cols-2',
                  visibleRows.length >= 3 && '@4xl:grid-cols-3',
                )}
                aria-label={`${name} summary`}
              >
                {visibleRows.map((a) => (
                  <MeterCompact key={a.id} a={a} now={now} />
                ))}
              </ul>
            ) : hiddenRows.length > 0 ? (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-relaxed text-ink-3">
                <span>Every row of {name} is hidden here.</span>
                <button
                  type="button"
                  className="hit rounded-md font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline"
                  aria-label={`Show the hidden rows of ${name}`}
                  onClick={() =>
                    layout?.onBucketHidden(
                      hiddenRows.map((a) => a.id),
                      false,
                    )
                  }
                >
                  Show
                </button>
              </p>
            ) : (
              <p className="text-[13px] leading-relaxed text-ink-3">{p.connectionDetail}</p>
            )}
            {/* Row controls live on the full card, which has room for them. */}
            {editing && visibleRows.length > 0 && (
              <p className="mt-2.5 text-[12.5px] text-ink-3">Expand this card to hide single rows or show only one.</p>
            )}
            {/* How fresh the summary is: the full card says this per row and in its footer. */}
            <p className="mt-3 flex flex-wrap justify-between gap-x-3 gap-y-1 text-[12.5px] text-ink-3" data-testid={`compact-meta-${p.provider}`}>
              <span>{hiddenRows.length > 0 && visibleRows.length > 0 ? `${hiddenRows.length} hidden ${hiddenRows.length === 1 ? 'row' : 'rows'}` : ''}</span>
              <span>{p.lastSuccessAt ? `Checked ${formatAgo(p.lastSuccessAt, now)}` : 'Not checked yet'}</span>
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section {...sectionProps} className={sectionClass}>
      {brandRule}
      <div data-part>
        {strip}
        {header}

        {!hasCallout && <p className="px-5 pt-3 text-[13px] leading-relaxed text-ink-3">{p.connectionDetail}</p>}
        {p.error && p.allowances.length > 0 && (
          <p className="mx-5 mt-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2" role="status">
            Latest refresh failed: {p.error} Showing the last known reading.
          </p>
        )}

        <div className={cx('flex flex-col px-5 pb-2', hasCallout ? 'pt-4' : 'pt-3')}>
          {onThisPc && p.suggestion && !hasCallout && (
            <div className="inset mb-3 p-3.5" data-testid={`suggestion-${p.provider}`}>
              <p className="text-[13px] leading-relaxed text-ink-2">{p.suggestion.text}</p>
              <Button size="sm" className="mt-2.5" icon={<Terminal className="size-4" />} busy={busy === 'signin'} onClick={() => void wrapped.signIn()}>
                {p.suggestion.actionLabel}
              </Button>
            </div>
          )}
          {onThisPc ? (
            <SetupCallout p={p} actions={wrapped} busy={busy} />
          ) : hasCallout ? (
            <div className="inset p-4 text-[13.5px] leading-relaxed text-ink-2">{p.connectionDetail} Set this up on the laptop itself.</div>
          ) : null}

          {(editing ? rows : visibleRows).length > 0 && (
            <div className="meters" data-span={Math.min(3, (editing ? rows : visibleRows).length)}>
              {(editing ? rows : visibleRows).map((a) => {
                const isManual = a.verification === 'manual';
                if (editing && !shown(a)) {
                  return (
                    <div key={a.id} className="flex items-center justify-between gap-3 py-2.5" data-testid={`hidden-bucket-${a.id}`}>
                      <span className="flex min-w-0 items-center gap-2 text-[13px] text-ink-3">
                        <EyeOff className="size-4 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate">
                          <span className="font-medium text-ink-2">{a.label}</span> · hidden
                        </span>
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Eye className="size-4" aria-hidden />}
                        aria-label={`Show ${name} ${a.label}`}
                        data-focus-key={`show-bucket:${a.id}`}
                        onClick={() => layout?.onBucketHidden([a.id], false)}
                      >
                        Show
                      </Button>
                    </div>
                  );
                }
                return (
                  <Meter
                    key={a.id}
                    a={a}
                    now={now}
                    action={
                      isManual && canEdit ? (
                        <button
                          type="button"
                          onClick={() => actions.editManual(a.id)}
                          className="hit inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-[12px] text-ink-3 hover:bg-surface-2 hover:text-ink"
                          aria-label={`Edit manual value ${a.label}`}
                        >
                          <Pencil className="size-3.5" aria-hidden /> Edit
                        </button>
                      ) : null
                    }
                    tools={
                      editing && layout ? (
                        <span className="inline-flex items-center gap-3">
                          <RowTool label={`Show only ${name} ${a.label}`} icon={<Focus className="size-3.5" aria-hidden />} onClick={() => layout.onShowOnly(a.id)}>
                            Show only
                          </RowTool>
                          <RowTool
                            label={`Hide ${name} ${a.label}`}
                            icon={<EyeOff className="size-3.5" aria-hidden />}
                            focusKey={`hide-bucket:${a.id}`}
                            onClick={() => layout.onBucketHidden([a.id], true)}
                          >
                            Hide
                          </RowTool>
                        </span>
                      ) : null
                    }
                  />
                );
              })}
            </div>
          )}

          {!editing && hiddenRows.length > 0 && (
            <p
              className={cx('flex flex-wrap items-center gap-x-2 gap-y-1 py-3 text-[12.5px] text-ink-3', visibleRows.length > 0 && 'border-t border-line')}
              data-testid={`hidden-note-${p.provider}`}
            >
              <EyeOff className="size-3.5 shrink-0" aria-hidden />
              <span>Hidden here: {hiddenRows.map((a) => a.label).join(', ')}.</span>
              <button
                type="button"
                className="hit rounded-md font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline"
                aria-label={`Show the hidden rows of ${name}`}
                onClick={() =>
                  layout?.onBucketHidden(
                    hiddenRows.map((a) => a.id),
                    false,
                  )
                }
              >
                Show
              </button>
            </p>
          )}

          {showEmpty && p.connection !== 'needs_setup' && p.connection !== 'signed_out' && (
            <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-line-strong px-4 py-4">
              <p className="text-[13.5px] leading-relaxed text-ink-2">
                {p.connection === 'manual_only'
                  ? canEdit
                    ? `You can record a value you read on ${name}'s own pages. It will be labeled as manual.`
                    : `${name}'s numbers can't be read automatically. Values typed in on the laptop show up here, labeled as manual.`
                  : p.connection === 'waiting' || p.connection === 'checking'
                    ? 'No readings yet.'
                    : p.connection === 'error'
                      ? 'No readings yet because the last refresh failed.'
                      : 'No readings available.'}
              </p>
              <div className="flex flex-wrap gap-2">
                {p.connection === 'error' && (
                  <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void wrapped.refresh()} busy={busy === 'refresh'}>
                    Try again
                  </Button>
                )}
                {canEdit && (
                  <Button size="sm" icon={<Plus className="size-3.5" />} onClick={actions.addManual}>
                    Add a manual value
                  </Button>
                )}
              </div>
            </div>
          )}

          {p.info.length > 0 && p.connection !== 'disabled' && !bucketFocus && (
            <dl className="mt-1 grid gap-2 border-t border-line py-3.5">
              {p.info.map((i) => (
                <div key={i.label} className="flex items-baseline justify-between gap-3 text-[13px]">
                  <dt className="text-ink-3">{i.label}</dt>
                  <dd className="text-right text-ink-2">
                    {i.hint ? (
                      <InfoPopover
                        label={i.label}
                        align="end"
                        trigger={
                          <button type="button" className="hit rounded-md underline decoration-dotted underline-offset-4">
                            {i.value}
                          </button>
                        }
                      >
                        <p className="text-ink-2">{i.hint}</p>
                      </InfoPopover>
                    ) : (
                      i.value
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {p.unsupported.length > 0 && !bucketFocus && (
            <Collapsible.Root className="border-t border-line">
              <Collapsible.Trigger className="group flex min-h-[40px] w-full items-center justify-between py-2 text-left text-[13px] font-medium text-ink-2 hover:text-ink">
                <span>Not tracked automatically ({p.unsupported.length})</span>
                <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden />
              </Collapsible.Trigger>
              <Collapsible.Content>
                <ul className="space-y-3 pb-4">
                  {p.unsupported.map((u) => (
                    <li key={u.label} className="text-[13px] leading-snug">
                      <div className="font-medium text-ink">{u.label}</div>
                      <div className="mt-0.5 text-ink-3">{u.why}</div>
                      {u.link && (
                        <div className="mt-1">
                          <ExtLink href={u.link.url}>{u.link.label}</ExtLink>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </Collapsible.Content>
            </Collapsible.Root>
          )}
        </div>
      </div>

      {/* Takes up the extra height when the card shares a line with a taller one, keeping the footer at the bottom. */}
      <div className="flex-1" aria-hidden />

      <footer
        data-part
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line bg-[color-mix(in_oklab,var(--surface-2)_55%,transparent)] px-5 py-3"
      >
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {p.links.slice(0, 2).map((l) => (
            <ExtLink key={l.url} href={l.url}>
              {l.label}
            </ExtLink>
          ))}
        </div>
        <InfoPopover
          label={`Last check of ${name}`}
          align="end"
          trigger={
            <button type="button" className="hit rounded-md text-[12px] text-ink-3 hover:text-ink-2" data-testid={`checked-${p.provider}`}>
              {p.lastSuccessAt ? `Checked ${formatAgo(p.lastSuccessAt, now)}` : 'Not checked yet'}
            </button>
          }
        >
          <p className="text-ink-2">
            {p.lastSuccessAt
              ? `Last successful check ${formatFull(p.lastSuccessAt)}${primarySource ? ` via ${primarySource}` : ''}.`
              : 'No successful check yet.'}
          </p>
          {p.nextRefreshAt && <p className="mt-1.5 text-ink-3">Next automatic check: {formatFull(p.nextRefreshAt)}.</p>}
        </InfoPopover>
      </footer>
    </section>
  );
}

/** A hidden provider, shown only while customizing, so it can be shown again or put in its place. */
export function HiddenProviderCard({ p, layout }: { p: ProviderSnapshot; layout: CardLayout }) {
  return (
    <section
      aria-labelledby={`card-${p.provider}-title`}
      data-testid={`ghost-${p.provider}`}
      data-masonry=""
      data-id={p.provider}
      data-order={layout.visualIndex}
      data-stretch="false"
      className="card-ghost relative min-w-0 overflow-hidden"
    >
      <div data-part>
        <EditStrip name={p.displayName} provider={p.provider} layout={layout} />
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
          <ProviderMark provider={p.provider} className="opacity-75" />
          <div className="min-w-0 flex-1">
            <h3 id={`card-${p.provider}-title`} className="text-[15px] font-semibold text-ink-2">
              {p.displayName} <span className="font-normal text-ink-3">· hidden</span>
            </h3>
            <p className="text-[12.5px] leading-snug text-ink-3">Not on this dashboard. Its monitoring and alerts stay as they are.</p>
          </div>
          <Button
            size="sm"
            icon={<Eye className="size-4" aria-hidden />}
            aria-label={`Show ${p.displayName}`}
            data-focus-key={`show:${p.provider}`}
            onClick={layout.onShow}
          >
            Show
          </Button>
        </div>
      </div>
    </section>
  );
}

function MenuItem({
  children,
  icon,
  onSelect,
  disabled,
  hint,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      disabled={disabled}
      className="flex min-h-[40px] cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2.5 text-ink-2 outline-none data-[disabled]:cursor-default data-[disabled]:opacity-70 data-[highlighted]:bg-surface-2 data-[highlighted]:text-ink"
    >
      <span className="mt-0.5 text-ink-3">{icon}</span>
      <span>
        {children}
        {hint && <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-3">{hint}</span>}
      </span>
    </DropdownMenu.Item>
  );
}
