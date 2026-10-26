import { useState } from 'react';
import { Collapsible } from 'radix-ui';
import { ChevronDown } from 'lucide-react';
import type { DashboardPayload, ProviderId, SourceDetail } from '../../../shared/types.ts';
import { connectionLabel, formatAgo, formatFull } from '../../lib/format.ts';
import { GeminiTermsNote } from '../GeminiTermsNote.tsx';
import { ProviderMark } from '../ProviderLogo.tsx';
import { Button } from '../ui.tsx';
import { DetailList } from './primitives.tsx';

export function ProvidersSection({
  data,
  sourceDetails,
  onProviderAction,
  onThisPc,
  canEdit,
  now,
}: {
  data: DashboardPayload | null;
  sourceDetails: SourceDetail[] | null;
  onProviderAction: (id: ProviderId, action: 'connect' | 'disconnect' | 'signIn' | 'refresh') => Promise<void>;
  onThisPc: boolean;
  canEdit: boolean;
  now: Date;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const laptop = onThisPc && canEdit;

  const act = async (id: ProviderId, action: 'connect' | 'disconnect' | 'signIn') => {
    setBusy(`${id}-${action}`);
    try {
      await onProviderAction(id, action);
    } finally {
      setBusy(null);
    }
  };

  if (!data) return <p className="text-[13px] text-ink-3">Loading…</p>;

  return (
    <div className="grid gap-4">
      {data.providers.map((p) => {
        const detail = sourceDetails?.find((s) => s.provider === p.provider);
        return (
          <div key={p.provider} id={`settings-provider-${p.provider}`} className="scroll-mt-4 rounded-xl border border-line bg-surface-2 p-4">
            <div className="flex items-center gap-3">
              <ProviderMark provider={p.provider} className="size-8 bg-surface" />
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-ink">{p.displayName}</div>
                <div className="text-[12.5px] text-ink-3">
                  {connectionLabel(p)}
                  {p.lastSuccessAt ? ` · last synced ${formatAgo(p.lastSuccessAt, now)}` : ''}
                </div>
              </div>
            </div>
            <p className="mt-3 text-[13px] leading-snug text-ink-2">{p.connectionDetail}</p>
            {p.provider === 'gemini' && p.connection === 'disabled' && <GeminiTermsNote className="mt-3" />}
            {!laptop ? (
              <p className="mt-3 text-[12.5px] text-ink-3">Connect, sign in and turn off providers on the laptop itself.</p>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                {p.connection === 'disabled' || p.connection === 'needs_setup' ? (
                  <Button size="sm" variant="primary" busy={busy === `${p.provider}-connect`} onClick={() => void act(p.provider, 'connect')}>
                    {p.provider === 'claude' ? 'Connect Claude Code' : 'Turn on monitoring'}
                  </Button>
                ) : (
                  <Button size="sm" busy={busy === `${p.provider}-connect`} onClick={() => void act(p.provider, 'connect')}>
                    Reconnect
                  </Button>
                )}
                {(p.provider === 'claude' || p.provider === 'openai' || p.provider === 'grok') && p.connection !== 'disabled' && (
                  <Button size="sm" busy={busy === `${p.provider}-signIn`} onClick={() => void act(p.provider, 'signIn')}>
                    Sign in again
                  </Button>
                )}
                {p.connection !== 'disabled' && (
                  <Button size="sm" variant="danger" busy={busy === `${p.provider}-disconnect`} onClick={() => void act(p.provider, 'disconnect')}>
                    Disconnect
                  </Button>
                )}
              </div>
            )}
            <Collapsible.Root className="mt-3">
              <Collapsible.Trigger className="group inline-flex min-h-8 items-center gap-1 text-[12.5px] font-medium text-ink-2 hover:text-ink">
                Data source details
                <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" aria-hidden />
              </Collapsible.Trigger>
              <Collapsible.Content className="mt-3 grid gap-3">
                <DetailList items={detail?.lines ?? []} />
                {p.allowances.length > 0 && (
                  <ul className="grid gap-1 text-[12.5px] text-ink-3">
                    {[...new Map(p.allowances.map((a) => [a.source.name, a.source])).values()].map((s) => (
                      <li key={s.name}>
                        <span className="text-ink-2">{s.name}:</span> {s.detail}
                      </li>
                    ))}
                  </ul>
                )}
                {p.lastSuccessAt && <p className="text-[12.5px] text-ink-3">Last successful sync {formatFull(p.lastSuccessAt)}</p>}
              </Collapsible.Content>
            </Collapsible.Root>
          </div>
        );
      })}
    </div>
  );
}
