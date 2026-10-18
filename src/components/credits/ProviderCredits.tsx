import { ExternalLink } from 'lucide-react';
import type { ProviderSnapshot } from '../../../shared/types.ts';
import { connectionLabel } from '../../lib/format.ts';
import { ProviderMark } from '../ProviderLogo.tsx';
import { cx } from '../ui.tsx';
import { CreditItem } from './CreditItem.tsx';
import { creditAllowances, creditInfoItems, untrackedCreditItems } from './model.ts';

function ExtLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-[32px] items-center gap-1 rounded-md text-[13px] font-medium text-ink-2 underline underline-offset-4 hover:text-ink"
    >
      {children}
      <ExternalLink className="size-3.5" aria-hidden />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

/** One provider's balances and spend, then what its tools cannot report. Units are never mixed. */
export function ProviderCredits({ p, now, demo, index }: { p: ProviderSnapshot; now: Date; demo: boolean; index: number }) {
  const items = creditAllowances(p);
  const untracked = untrackedCreditItems(p);
  const info = creditInfoItems(p);

  return (
    <section
      aria-labelledby={`credits-${p.provider}-title`}
      data-testid={`credits-${p.provider}`}
      data-count={items.length}
      className="card enter relative flex min-w-0 flex-col overflow-hidden"
      style={{ animationDelay: `${index * 70}ms` }}
    >
      <span aria-hidden className={cx('absolute left-5 top-0 h-[3px] w-14 rounded-b-full', `brand-rule-${p.provider}`)} />
      <header className="flex items-start gap-3 px-5 pt-5">
        <ProviderMark provider={p.provider} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h3 id={`credits-${p.provider}-title`} className="t-title">
              {p.displayName}
            </h3>
            {p.plan && <span className="rounded-md border border-line px-1.5 py-px text-[12px] font-medium text-ink-2">{p.plan}</span>}
          </div>
          <p className="mt-0.5 text-[13px] text-ink-2">{connectionLabel(p)}</p>
        </div>
      </header>

      <div className="flex flex-1 flex-col px-5 pb-4 pt-3">
        {items.length > 0 ? (
          <ul className="divide-y divide-[var(--line)]" aria-label={`${p.displayName} credits and spend`}>
            {items.map((a) => (
              <CreditItem key={a.id} a={a} now={now} demo={demo} />
            ))}
          </ul>
        ) : (
          <div className="inset p-4" data-testid={`credits-${p.provider}-empty`}>
            <p className="t-label">Not reported by this provider's tools.</p>
            <p className="t-meta mt-1">
              {p.displayName} has not given this dashboard any credit or spend amounts. {p.connection === 'connected' ? '' : p.connectionDetail}
            </p>
          </div>
        )}

        {info.length > 0 && (
          <dl className="mt-1 grid gap-2 border-t border-line pt-3.5">
            {info.map((i) => (
              <div key={i.label} className="flex items-baseline justify-between gap-3 text-[13px]">
                <dt className="text-ink-3">{i.label}</dt>
                <dd className="text-right text-ink-2">{i.value}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="mt-3 border-t border-line pt-3.5" data-testid={`credits-${p.provider}-untracked`}>
          <h4 className="t-label">Not tracked automatically</h4>
          {untracked.length > 0 ? (
            <ul className="mt-2 space-y-3">
              {untracked.map((u) => (
                <li key={u.label} className="text-[13px] leading-snug">
                  <div className="font-medium text-ink-2">{u.label}</div>
                  <div className="mt-0.5 text-ink-3">{u.why}</div>
                  {u.link && (
                    <div className="mt-1">
                      <ExtLink href={u.link.url}>{u.link.label}</ExtLink>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-1.5">
              <p className="t-meta">
                This dashboard has no other source for {p.displayName}'s credits or billing. Its own pages show your account's billing.
              </p>
              {p.links.slice(0, 2).length > 0 && (
                <div className="mt-1 flex flex-wrap gap-x-4">
                  {p.links.slice(0, 2).map((l) => (
                    <ExtLink key={l.url} href={l.url}>
                      {l.label}
                    </ExtLink>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
