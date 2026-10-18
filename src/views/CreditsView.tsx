import { Scale } from 'lucide-react';
import type { DashboardPayload } from '../../shared/types.ts';
import { ProviderCredits } from '../components/credits/ProviderCredits.tsx';
import { creditAllowances } from '../components/credits/model.ts';

/**
 * Credits: every balance and spend amount the providers' own tools report, grouped by provider and
 * shown in its own unit. Amounts are never added together, and what cannot be read automatically
 * is listed with where to look.
 */
export function CreditsView({ data, now }: { data: DashboardPayload; now: Date }) {
  const total = data.providers.reduce((n, p) => n + creditAllowances(p).length, 0);

  return (
    <section aria-labelledby="credits-title" data-testid="credits-view">
      <h2 id="credits-title" className="t-title">
        Credits and spend
      </h2>
      <p className="t-body mt-1 max-w-3xl">
        Balances and spend reported by each provider's own tools, with where each number came from and how recent it is.
      </p>

      <div className="inset mt-4 flex items-start gap-3 px-4 py-3" data-testid="credits-units-note">
        <Scale className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
        <p className="t-body">
          <span className="font-medium text-ink">Amounts are never added together.</span> Dollars, credits and percentages are different units, and each provider counts
          them its own way, so every amount is shown on its own, in the unit its provider reports.
        </p>
      </div>

      {total === 0 && (
        <p className="t-body mt-4" data-testid="credits-none">
          No provider is reporting a credit or spend amount right now. What each one does not expose is listed below.
        </p>
      )}

      <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {data.providers.map((p, i) => (
          <ProviderCredits key={p.provider} p={p} now={now} demo={data.fixtureMode} index={i} />
        ))}
      </div>
    </section>
  );
}
