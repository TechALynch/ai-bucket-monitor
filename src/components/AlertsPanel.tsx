import { useState } from 'react';
import { Popover } from 'radix-ui';
import { Bell, CheckCheck, OctagonX, RotateCcw, Smartphone, TriangleAlert } from 'lucide-react';
import type { AlertEvent, AlertKind, AlertSettings, AlertsPayload } from '../../shared/types.ts';
import { formatAgo, formatFull, formatWhen } from '../lib/format.ts';
import { Button, Chip, cx } from './ui.tsx';

const KIND: Record<AlertKind, { label: string; Icon: typeof Bell }> = {
  threshold: { label: 'Getting close', Icon: TriangleAlert },
  limit: { label: 'Limit reached', Icon: OctagonX },
  reset: { label: 'Reset', Icon: RotateCcw },
  phone: { label: 'Phone access', Icon: Smartphone },
};

function AlertRow({ alert, now }: { alert: AlertEvent; now: Date }) {
  const { label, Icon } = KIND[alert.kind];
  return (
    <li
      className={cx('flex gap-3 px-4 py-3', !alert.acknowledged && 'bg-[color-mix(in_oklab,var(--ok)_5%,transparent)]')}
      data-testid={`alert-${alert.id}`}
      data-unread={!alert.acknowledged}
    >
      <span
        aria-hidden
        className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-2 text-ink-2"
      >
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[12px] font-semibold uppercase tracking-wide text-ink-2">{label}</span>
          {!alert.acknowledged && <Chip kind="live">New</Chip>}
        </div>
        <p className={cx('mt-0.5 text-[13.5px] leading-snug text-ink', !alert.acknowledged && 'font-semibold')}>{alert.title}</p>
        <p className="mt-0.5 text-[13px] leading-snug text-ink-2">{alert.body}</p>
        <time dateTime={alert.at} title={formatFull(alert.at)} className="mt-1 block text-[12px] text-ink-3">
          {formatAgo(alert.at, now)} · {formatWhen(alert.at, now)}
        </time>
      </div>
    </li>
  );
}

/**
 * The bell in the header: a count of unread alerts that opens the recent ones. Alerts are created
 * by the monitoring computer, so they appear here whether or not a desktop notification is shown.
 */
export function AlertsPanel({
  payload,
  settings,
  now,
  onMarkAllRead,
  onOpenSettings,
  onOpened,
}: {
  payload: AlertsPayload | null;
  settings: AlertSettings | null;
  now: Date;
  onMarkAllRead: () => Promise<void>;
  onOpenSettings: () => void;
  /** Called each time the list is opened, so it can fetch the newest alerts. */
  onOpened?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const unread = payload?.unacknowledged ?? 0;
  // Newest first, whatever order they arrive in.
  const alerts = [...(payload?.alerts ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id - a.id);
  const levels = settings?.thresholds?.length ? settings.thresholds.join('% and ') + '%' : '80% and 95%';

  const markAll = async () => {
    setBusy(true);
    try {
      await onMarkAllRead();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) onOpened?.();
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={unread > 0 ? `Alerts, ${unread} unread` : 'Alerts'}
          data-testid="alerts-bell"
          className="relative inline-flex size-[40px] items-center justify-center rounded-[var(--radius-ctl)] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink sm:size-[36px] [@media(pointer:coarse)]:size-[40px]"
        >
          <Bell className="size-[18px]" aria-hidden />
          {unread > 0 && (
            <span
              data-testid="alerts-badge"
              aria-hidden
              className="absolute -right-0.5 -top-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-ink px-1 text-[11px] font-bold leading-none text-bg ring-2 ring-[var(--bg)]"
            >
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-label="Alerts"
          data-testid="alerts-panel"
          className="z-50 flex max-h-[min(560px,calc(100vh-96px))] w-[min(420px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border border-line-strong bg-surface-3 text-ink shadow-2xl focus:outline-none"
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div>
              <h2 className="text-[15px] font-semibold">Alerts</h2>
              <p className="text-[12.5px] text-ink-3">{unread > 0 ? `${unread} unread` : 'All caught up'}</p>
            </div>
            {unread > 0 && (
              <Button size="sm" variant="secondary" icon={<CheckCheck className="size-4" aria-hidden />} busy={busy} onClick={() => void markAll()}>
                Mark all read
              </Button>
            )}
          </div>

          {settings && !settings.enabled && (
            <div className="border-b border-line bg-surface-2 px-4 py-2.5 text-[13px] text-ink-2" role="status">
              Alerts are switched off, so new ones are not being created. Earlier ones are listed below.
            </div>
          )}

          {alerts.length === 0 ? (
            <div className="px-5 py-8 text-center" data-testid="alerts-empty">
              <span className="mx-auto inline-flex size-10 items-center justify-center rounded-full border border-line bg-surface-2 text-ink-3">
                <Bell className="size-5" aria-hidden />
              </span>
              <p className="mt-3 text-[15px] font-semibold">No alerts yet</p>
              <p className="mx-auto mt-1.5 max-w-[34ch] text-[13px] leading-relaxed text-ink-3">
                An alert shows up here when a limit passes {levels} used, when one is used up, and when one that was high resets. They
                are created on the computer running the monitor, so they appear even when this page is closed. The levels can be
                changed in Settings.
              </p>
              <Button
                size="sm"
                className="mt-4"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
              >
                Choose alert levels
              </Button>
            </div>
          ) : (
            <ul className="min-h-0 flex-1 divide-y divide-[var(--line)] overflow-y-auto" data-testid="alerts-list">
              {alerts.map((a) => (
                <AlertRow key={a.id} alert={a} now={now} />
              ))}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
