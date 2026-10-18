import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Accordion, Dialog } from 'radix-ui';
import { Bell, ChevronDown, Database, Info, LifeBuoy, Plug, ShieldAlert, ShieldCheck, SlidersHorizontal, X, type LucideIcon } from 'lucide-react';
import type { AppSettings, DashboardPayload, InfoItem, ProviderId, SourceDetail } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { usePrefersReducedMotion } from '../lib/hooks.ts';
import { AccessSection } from './AccessSection.tsx';
import { AboutSection } from './settings/AboutSection.tsx';
import { AlertsSection } from './settings/AlertsSection.tsx';
import { DataSection } from './settings/DataSection.tsx';
import { GeneralSection } from './settings/GeneralSection.tsx';
import { HelpSection } from './settings/HelpSection.tsx';
import { useMediaQuery } from './settings/primitives.tsx';
import { ProvidersSection } from './settings/ProvidersSection.tsx';
import { useAccess } from './settings/useAccess.ts';
import { Button, IconButton, Notice, cx } from './ui.tsx';

type SectionId = 'general' | 'providers' | 'alerts' | 'access' | 'data' | 'help' | 'about';

const SECTIONS: { id: SectionId; title: string; icon: LucideIcon; description: string }[] = [
  { id: 'general', title: 'General', icon: SlidersHorizontal, description: 'How often the dashboard checks, and how it looks.' },
  {
    id: 'providers',
    title: 'Providers',
    icon: Plug,
    description: 'Connect, reconnect or turn off each provider. Turning one off never signs you out of the provider.',
  },
  {
    id: 'alerts',
    title: 'Alerts',
    icon: Bell,
    description: 'Get told when a limit is getting close, is used up, or is back. Checked on this computer, even with the dashboard closed.',
  },
  {
    id: 'access',
    title: 'Access',
    icon: ShieldCheck,
    description:
      'Open the dashboard on your phone (anywhere through Tailscale, or on your home Wi-Fi), choose whether this laptop asks for a password, and see who is signed in.',
  },
  { id: 'data', title: 'Data', icon: Database, description: 'Export your history, see where it is stored, or delete it.' },
  {
    id: 'help',
    title: 'Help & feedback',
    icon: LifeBuoy,
    description: 'Report a problem, suggest an improvement, or read the guides. Each link opens GitHub; nothing is sent from this app.',
  },
  { id: 'about', title: 'About', icon: Info, description: 'Version, updates and privacy.' },
];

const MAX_LAYOUT_QUERY = '(min-width: 768px)';

/** Marks a section that has something needing attention (text for screen readers, a mark for everyone). */
function AttentionMark() {
  return (
    <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-crit px-1.5 py-px text-[11px] font-semibold text-ink">
      <ShieldAlert className="size-3 text-crit" aria-hidden />
      <span>Warning</span>
    </span>
  );
}

function WideLayout({
  top,
  renderBody,
  flagged,
  jump,
}: {
  top: ReactNode;
  renderBody: (id: SectionId) => ReactNode;
  flagged: SectionId | null;
  jump: { id: SectionId; n: number } | null;
}) {
  const reduced = usePrefersReducedMotion();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<SectionId>('general');
  const lockUntil = useRef(0);

  const goTo = useCallback(
    (id: SectionId) => {
      const el = document.getElementById(`settings-${id}`);
      if (!el) return;
      lockUntil.current = Date.now() + 800;
      setActive(id);
      el.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
      // Keyboard users carry on from the section they chose.
      el.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
    },
    [reduced],
  );

  useEffect(() => {
    if (jump) goTo(jump.id);
  }, [jump, goTo]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (Date.now() < lockUntil.current) return;
      const base = el.getBoundingClientRect().top;
      let current: SectionId = SECTIONS[0]!.id;
      for (const s of SECTIONS) {
        const node = document.getElementById(`settings-${s.id}`);
        if (node && node.getBoundingClientRect().top - base <= 96) current = s.id;
      }
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4) current = SECTIONS[SECTIONS.length - 1]!.id;
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label="Settings sections" className="w-[200px] shrink-0 overflow-y-auto border-r border-line p-3">
        <ul className="m-0 grid list-none gap-0.5 p-0">
          {SECTIONS.map((s) => {
            const Icon = s.icon;
            const on = active === s.id;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  aria-current={on ? 'location' : undefined}
                  onClick={() => goTo(s.id)}
                  className={cx(
                    'flex min-h-[40px] w-full items-center gap-2.5 rounded-[var(--radius-ctl)] px-3 text-left text-[14px] font-medium transition-colors',
                    on ? 'bg-surface-3 text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
                  )}
                >
                  <Icon className="size-4 shrink-0" aria-hidden />
                  <span>{s.title}</span>
                  {flagged === s.id && <span className="ml-auto size-2 rounded-full bg-crit" aria-hidden />}
                  {flagged === s.id && <span className="sr-only">Needs attention</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
      <div ref={scrollRef} className="min-w-0 flex-1 overflow-y-auto px-6 pb-10" data-testid="settings-scroll">
        {top}
        {SECTIONS.map((s) => (
          <section
            key={s.id}
            id={`settings-${s.id}`}
            aria-labelledby={`settings-heading-${s.id}`}
            className="scroll-mt-2 border-t border-line py-6 first:border-t-0 first:pt-5"
          >
            <h3 id={`settings-heading-${s.id}`} tabIndex={-1} className="text-[16px] font-semibold text-ink">
              {s.title}
            </h3>
            <p className="mt-1 text-[13px] leading-relaxed text-ink-3">{s.description}</p>
            <div className="mt-4">{renderBody(s.id)}</div>
          </section>
        ))}
      </div>
    </div>
  );
}

function NarrowLayout({
  top,
  renderBody,
  flagged,
  value,
  onValueChange,
  jump,
}: {
  top: ReactNode;
  renderBody: (id: SectionId) => ReactNode;
  flagged: SectionId | null;
  value: SectionId | '';
  onValueChange: (id: SectionId | '') => void;
  jump: { id: SectionId; n: number } | null;
}) {
  const reveal = (id: string) => window.setTimeout(() => document.getElementById(`settings-${id}`)?.scrollIntoView({ block: 'start' }), 40);

  // The dashboard opens a section by scrolling to its heading by name. On a phone the section is
  // collapsed, so scrolling to its heading opens it first.
  const openRef = useRef(onValueChange);
  openRef.current = onValueChange;
  const headingRef = (id: SectionId) => (node: HTMLHeadingElement | null) => {
    if (!node) return;
    node.scrollIntoView = function (this: HTMLElement, arg?: boolean | ScrollIntoViewOptions) {
      openRef.current(id);
      Element.prototype.scrollIntoView.call(this, arg as boolean | ScrollIntoViewOptions | undefined);
    };
  };

  useEffect(() => {
    if (jump) {
      const t = reveal(jump.id);
      return () => window.clearTimeout(t);
    }
  }, [jump]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10" data-testid="settings-scroll">
      {top}
      <Accordion.Root
        type="single"
        collapsible
        value={value}
        onValueChange={(v) => {
          onValueChange(v as SectionId | '');
          if (v) reveal(v);
        }}
        className="mt-2"
      >
        {SECTIONS.map((s) => {
          const Icon = s.icon;
          return (
            <Accordion.Item key={s.id} value={s.id} className="border-b border-line first:border-t">
              <Accordion.Header id={`settings-${s.id}`} ref={headingRef(s.id)} className="m-0 text-[15px] font-semibold">
                <Accordion.Trigger
                  id={`settings-acc-${s.id}`}
                  className="group flex min-h-14 w-full items-center gap-3 py-3 text-left text-ink"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-ink-2">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <span>{s.title}</span>
                  {flagged === s.id && <AttentionMark />}
                  <ChevronDown
                    className={cx('size-4 shrink-0 text-ink-3 transition-transform group-data-[state=open]:rotate-180', flagged === s.id ? 'ml-1' : 'ml-auto')}
                    aria-hidden
                  />
                </Accordion.Trigger>
              </Accordion.Header>
              <Accordion.Content className="pb-6">
                <p className="mb-4 text-[13px] leading-relaxed text-ink-3">{s.description}</p>
                {renderBody(s.id)}
              </Accordion.Content>
            </Accordion.Item>
          );
        })}
      </Accordion.Root>
    </div>
  );
}

export function SettingsSheet({
  open,
  onOpenChange,
  settings,
  onSettingsChange,
  data,
  onProviderAction,
  onHistoryCleared,
  now,
  focusProvider,
  onThisPc,
  canEdit,
  onSessionChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: AppSettings | null;
  onSettingsChange: (s: AppSettings) => void;
  data: DashboardPayload | null;
  onProviderAction: (id: ProviderId, action: 'connect' | 'disconnect' | 'signIn' | 'refresh') => Promise<void>;
  onHistoryCleared: () => void;
  now: Date;
  focusProvider: ProviderId | null;
  onThisPc: boolean;
  /** This device may change settings. False on a phone unless the owner allowed it: the sheet is then read-only. */
  canEdit: boolean;
  onSessionChanged: () => void;
}) {
  const wide = useMediaQuery(MAX_LAYOUT_QUERY);
  const [sources, setSources] = useState<{ providers: SourceDetail[]; app: InfoItem[] } | null>(null);
  const [openSection, setOpenSection] = useState<SectionId | ''>('general');
  const [jump, setJump] = useState<{ id: SectionId; n: number } | null>(null);
  const { access, loadError, reload } = useAccess(open);
  // The sheet is opened from outside (it has no trigger of its own), so it remembers what had focus.
  const returnFocus = useRef<HTMLElement | null>(null);

  // Changing how this PC is exposed, signing devices out and deleting history are the laptop's alone.
  const laptop = onThisPc && canEdit;

  useEffect(() => {
    if (!open) return;
    api.sources().then(setSources).catch(() => setSources(null));
  }, [open, data?.generatedAt]);

  useEffect(() => {
    if (!open) return;
    setJump(null);
    setOpenSection(focusProvider ? 'providers' : 'general');
  }, [open, focusProvider]);

  useEffect(() => {
    if (!open || !focusProvider) return;
    const t = window.setTimeout(() => document.getElementById(`settings-provider-${focusProvider}`)?.scrollIntoView({ block: 'start' }), 120);
    return () => window.clearTimeout(t);
  }, [open, focusProvider]);

  const funnel = Boolean(access?.tailscale.funnel);
  const flagged: SectionId | null = funnel ? 'access' : null;

  const jumpTo = (id: SectionId) => {
    setOpenSection(id);
    setJump({ id, n: Date.now() });
  };

  const renderBody = (id: SectionId): ReactNode => {
    switch (id) {
      case 'general':
        return <GeneralSection settings={settings} onSettingsChange={onSettingsChange} canEdit={canEdit} />;
      case 'providers':
        return (
          <ProvidersSection
            data={data}
            sourceDetails={sources?.providers ?? null}
            onProviderAction={onProviderAction}
            onThisPc={onThisPc}
            canEdit={canEdit}
            now={now}
          />
        );
      case 'alerts':
        return <AlertsSection settings={settings} onSettingsChange={onSettingsChange} canEdit={canEdit} onThisPc={onThisPc} />;
      case 'access':
        return (
          <AccessSection
            access={access}
            loadError={loadError}
            onReload={reload}
            onThisPc={onThisPc}
            canEdit={canEdit}
            onSessionChanged={onSessionChanged}
            now={now}
          />
        );
      case 'data':
        return <DataSection appInfo={sources?.app ?? null} laptop={laptop} onHistoryCleared={onHistoryCleared} />;
      case 'help':
        return <HelpSection />;
      case 'about':
        return <AboutSection laptop={laptop} now={now} />;
    }
  };

  const top = (
    <div className="grid gap-3 pt-4 empty:hidden">
      {!canEdit && (
        <Notice tone="info">
          This device can look but not change things. Change settings on the laptop, or allow changes from other devices under Access.
        </Notice>
      )}
      {funnel && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-ctl)] border border-crit bg-[color-mix(in_oklab,var(--crit)_10%,transparent)] px-3 py-2.5 text-[13px] leading-snug text-ink"
        >
          <ShieldAlert className="size-4 shrink-0 text-crit" aria-hidden />
          <span className="min-w-0 flex-1">Security warning: this dashboard is open to the internet through Tailscale Funnel.</span>
          <Button size="sm" onClick={() => jumpTo('access')}>
            Show me how to fix it
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content
          data-testid="settings-sheet"
          className={cx(
            'fixed inset-y-0 right-0 z-50 flex w-[min(900px,100vw)] flex-col border-l border-line-strong bg-surface shadow-2xl focus:outline-none',
            // Red text on the light theme's tinted panels is a shade too pale at this size; darken it here.
            '[&_.text-crit]:text-[color-mix(in_oklab,var(--crit)_78%,var(--text))]',
            // Text fields and selects get the same visible keyboard outline as buttons.
            '[&_input:focus-visible]:[outline:2px_solid_var(--focus)] [&_input:focus-visible]:[outline-offset:2px]',
            '[&_select:focus-visible]:[outline:2px_solid_var(--focus)] [&_select:focus-visible]:[outline-offset:2px]',
            // Small buttons keep their look on a mouse; on touch layouts every button is at least 40px tall.
            'max-md:[&_button:not([role=switch])]:min-h-[40px] max-md:[&_input]:min-h-[40px] max-md:[&_select]:min-h-[40px]',
            'pointer-coarse:[&_button:not([role=switch])]:min-h-[40px] pointer-coarse:[&_input]:min-h-[40px] pointer-coarse:[&_select]:min-h-[40px]',
          )}
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const back = returnFocus.current?.isConnected ? returnFocus.current : document.querySelector<HTMLElement>('button[aria-label="Settings"]');
            back?.focus();
          }}
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-3 sm:px-6 sm:py-4">
            <Dialog.Title className="text-[18px] font-semibold text-ink">Settings</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label="Close settings" className="size-[40px]!">
                <X className="size-4" />
              </IconButton>
            </Dialog.Close>
          </div>
          {wide ? (
            <WideLayout top={top} renderBody={renderBody} flagged={flagged} jump={jump} />
          ) : (
            <NarrowLayout top={top} renderBody={renderBody} flagged={flagged} value={openSection} onValueChange={setOpenSection} jump={jump} />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
