import { useState } from 'react';
import { Collapsible, DropdownMenu } from 'radix-ui';
import { ChevronDown, Ellipsis, ExternalLink, Info, Pencil, Plug, Plus, Power, RefreshCw, Terminal } from 'lucide-react';
import type { Allowance, ProviderSnapshot } from '../../shared/types.ts';
import { connectionLabel, connectionTone, formatAgo, formatFull, nextStepFor } from '../lib/format.ts';
import { Meter } from './Meter.tsx';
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
        <p className="t-body">Monitoring is off for {p.displayName}. Nothing is checked until you turn it back on.</p>
        <Button className="mt-3" icon={<Power className="size-4" />} {...run('connect', actions.connect)}>
          Turn on monitoring
        </Button>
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

export function ProviderCard({
  p,
  now,
  actions,
  index,
  onThisPc = true,
  canEdit = true,
}: {
  p: ProviderSnapshot;
  now: Date;
  actions: CardActions;
  index: number;
  /** False on a phone: actions that run programs on the laptop are hidden. */
  onThisPc?: boolean;
  /** False on a view-only device: manual values can't be added or changed from here. */
  canEdit?: boolean;
}) {
  const [busy, setBusy] = useState<string | null>(null);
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
  const providerAllowances = p.allowances.filter((a) => a.verification !== 'manual');
  const manualAllowances = p.allowances.filter((a) => a.verification === 'manual');
  const primarySource = providerAllowances[0]?.source.name;
  const showEmpty = p.allowances.length === 0 && p.connection !== 'disabled';
  const hasCallout = nextStepFor(p) !== null;

  return (
    <section
      aria-labelledby={`card-${p.provider}-title`}
      data-testid={`card-${p.provider}`}
      data-connection={p.connection}
      className="card enter relative flex min-w-0 flex-col overflow-hidden"
      style={{ animationDelay: `${index * 70}ms` }}
    >
      <span aria-hidden className={cx('absolute left-5 top-0 h-[3px] w-14 rounded-b-full', `brand-rule-${p.provider}`)} />

      <header className="flex items-start gap-3 px-5 pt-5">
        <ProviderMark provider={p.provider} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h3 id={`card-${p.provider}-title`} className="t-title">
              {p.displayName}
            </h3>
            {p.plan && <span className="rounded-md border border-line px-1.5 py-px text-[12px] font-medium text-ink-2">{p.plan}</span>}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px] text-ink-2" data-testid={`status-${p.provider}`}>
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: TONE_COLOR[tone] }} />
            <span className="shrink-0 whitespace-nowrap">{connectionLabel(p)}</span>
            {p.accountLabel && (
              <Tip content={`Signed in as ${p.accountLabel}`}>
                <span className="ml-1 min-w-0 truncate border-l border-line-strong pl-2 text-ink-3" tabIndex={0}>
                  {p.accountLabel}
                </span>
              </Tip>
            )}
          </div>
        </div>
        <div className="-mr-2 -mt-1 flex items-center">
          <Tip content={p.liveCapable ? `Refresh ${p.displayName}` : 'Check again'}>
            <IconButton label={`Refresh ${p.displayName}`} onClick={() => void wrapped.refresh()} disabled={refreshing || p.connection === 'disabled'}>
              {refreshing ? <Spinner /> : <RefreshCw className="size-4" aria-hidden />}
            </IconButton>
          </Tip>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <IconButton label={`${p.displayName} options`}>
                <Ellipsis className="size-4" aria-hidden />
              </IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={4}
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
                {onThisPc && <DropdownMenu.Separator className="my-1 h-px bg-[var(--line)]" />}
                {!onThisPc ? null : p.connection === 'disabled' ? (
                  <MenuItem onSelect={() => void wrapped.connect()} icon={<Power className="size-4" />}>
                    Turn on monitoring
                  </MenuItem>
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

      {!hasCallout && <p className="px-5 pt-3 text-[13px] leading-relaxed text-ink-3">{p.connectionDetail}</p>}
      {p.error && p.allowances.length > 0 && (
        <p className="mx-5 mt-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2" role="status">
          Latest refresh failed: {p.error} Showing the last known reading.
        </p>
      )}

      <div className={cx('flex flex-1 flex-col px-5 pb-2', hasCallout ? 'pt-4' : 'pt-3')}>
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

        {providerAllowances.length > 0 && (
          <div className="divide-y divide-[var(--line)]">
            {providerAllowances.map((a) => (
              <Meter key={a.id} a={a} now={now} />
            ))}
          </div>
        )}

        {manualAllowances.length > 0 && (
          <div className={cx('divide-y divide-[var(--line)]', providerAllowances.length > 0 && 'border-t border-line')}>
            {manualAllowances.map((a: Allowance) => (
              <Meter
                key={a.id}
                a={a}
                now={now}
                action={
                  canEdit ? (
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
              />
            ))}
          </div>
        )}

        {showEmpty && p.connection !== 'needs_setup' && p.connection !== 'signed_out' && (
          <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-line-strong px-4 py-4">
            <p className="text-[13.5px] leading-relaxed text-ink-2">
              {p.connection === 'manual_only'
                ? canEdit
                  ? `You can record a value you read on ${p.displayName}'s own pages. It will be labeled as manual.`
                  : `${p.displayName}'s numbers can't be read automatically. Values typed in on the laptop show up here, labeled as manual.`
                : p.connection === 'waiting'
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

        {p.info.length > 0 && p.connection !== 'disabled' && (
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

        {p.unsupported.length > 0 && (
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

      <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line bg-[color-mix(in_oklab,var(--surface-2)_55%,transparent)] px-5 py-3">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {p.links.slice(0, 2).map((l) => (
            <ExtLink key={l.url} href={l.url}>
              {l.label}
            </ExtLink>
          ))}
        </div>
        <InfoPopover
          label={`Last check of ${p.displayName}`}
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
