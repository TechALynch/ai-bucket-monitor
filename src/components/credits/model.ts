import type { Allowance, InfoItem, ProviderSnapshot, WindowType } from '../../../shared/types.ts';
import { formatAmount, formatPercent } from '../../lib/format.ts';

// What counts as a credit or spend item, and how each is written out. Every amount stays in its own
// unit and its own provider: nothing here adds or converts anything.

/** Balances and spend: windows of kind "balance", amounts in dollars or credits, and the known credit ids. */
export function isCreditLike(a: Allowance): boolean {
  return a.windowType === 'balance' || a.unit === 'usd' || a.unit === 'credits' || /(\.extra_usage|\.cinder_cove|credits)$/.test(a.id);
}

export function creditAllowances(p: ProviderSnapshot): Allowance[] {
  return p.allowances.filter(isCreditLike);
}

const CREDIT_WORDS = /credit|billing|balance|spend|purchase|payment|invoice|top-?up|overage|usage-based/i;

/** Things the provider's tools cannot report about credits or billing, with where to look instead. */
export function untrackedCreditItems(p: ProviderSnapshot): ProviderSnapshot['unsupported'] {
  return p.unsupported.filter((u) => CREDIT_WORDS.test(u.label) || CREDIT_WORDS.test(u.why));
}

/** Extra facts the provider reported that are about credits (for example "Billed from usage credits"). */
export function creditInfoItems(p: ProviderSnapshot): InfoItem[] {
  return p.info.filter((i) => /credit/i.test(i.label) || /credit/i.test(i.value));
}

const PERIOD: Partial<Record<WindowType, string>> = {
  monthly: ' this month',
  weekly: ' this week',
  daily: ' today',
  five_hour: ' in this 5-hour window',
};

export type CreditKind = 'spend' | 'balance' | 'share' | 'unknown';

export interface CreditFigures {
  kind: CreditKind;
  /** The big number: "$12.50", "820", "34%" or an em dash. */
  figure: string;
  /** What the big number is: "used this month", "credits left". */
  caption: string;
  /** One sentence with the whole amount: "$12.50 of $50.00 used this month". */
  summary: string;
  /** Share of the total used (0 to 100). Only set when a total, or a share of the limit, is known. */
  bar: number | null;
}

const clamp = (n: number) => Math.min(100, Math.max(0, n));
const round1 = (n: number) => Math.round(n * 10) / 10;
const plain = (n: number) => formatAmount(n, 'count');

function usedShare(used: number | null, total: number | null, remaining: number | null): number | null {
  if (total === null || total <= 0) return null;
  if (used !== null) return clamp(round1((used / total) * 100));
  if (remaining !== null) return clamp(round1(((total - remaining) / total) * 100));
  return null;
}

export function describeCredit(a: Allowance): CreditFigures {
  const unknown: CreditFigures = { kind: 'unknown', figure: '—', caption: 'not reported', summary: 'No amount was reported.', bar: null };
  // An expired, unavailable or unsupported reading has no value to show: never a zero in its place.
  if (a.status === 'expired' || a.status === 'unavailable' || a.status === 'unsupported') return unknown;

  const period = PERIOD[a.windowType] ?? '';
  const { used, total, remaining } = a;
  const bar = usedShare(used, total, remaining);

  if (a.unit === 'usd') {
    if (used !== null) {
      return {
        kind: 'spend',
        figure: formatAmount(used, 'usd'),
        caption: `used${period}`,
        summary: total !== null ? `${formatAmount(used, 'usd')} of ${formatAmount(total, 'usd')} used${period}` : `${formatAmount(used, 'usd')} used${period}`,
        bar,
      };
    }
    if (remaining !== null) {
      return {
        kind: 'balance',
        figure: formatAmount(remaining, 'usd'),
        caption: `left${period}`,
        summary: total !== null ? `${formatAmount(remaining, 'usd')} of ${formatAmount(total, 'usd')} left${period}` : `${formatAmount(remaining, 'usd')} left${period}`,
        bar,
      };
    }
  } else if (a.unit === 'credits') {
    if (remaining !== null) {
      return {
        kind: 'balance',
        figure: plain(remaining),
        caption: remaining === 1 ? 'credit left' : 'credits left',
        summary: total !== null ? `${plain(remaining)} of ${plain(total)} credits left${period}` : `${plain(remaining)} ${remaining === 1 ? 'credit' : 'credits'} left`,
        bar,
      };
    }
    if (used !== null) {
      return {
        kind: 'spend',
        figure: plain(used),
        caption: used === 1 ? 'credit used' : 'credits used',
        summary: total !== null ? `${plain(used)} of ${plain(total)} credits used${period}` : `${plain(used)} ${used === 1 ? 'credit' : 'credits'} used${period}`,
        bar,
      };
    }
  } else if (a.unit !== 'percent') {
    // Requests, messages and the like: show the amount with its own unit word.
    if (remaining !== null) {
      return {
        kind: 'balance',
        figure: plain(remaining),
        caption: `${a.unit} left`,
        summary: total !== null ? `${plain(remaining)} of ${plain(total)} ${a.unit} left${period}` : `${plain(remaining)} ${a.unit} left${period}`,
        bar,
      };
    }
    if (used !== null) {
      return {
        kind: 'spend',
        figure: plain(used),
        caption: `${a.unit} used`,
        summary: total !== null ? `${plain(used)} of ${plain(total)} ${a.unit} used${period}` : `${plain(used)} ${a.unit} used${period}`,
        bar,
      };
    }
  }

  // A share of the limit, as the provider reported it (and the fallback when no amount was given).
  if (a.usedPercent !== null) {
    return {
      kind: 'share',
      figure: formatPercent(a.usedPercent),
      caption: `used${period}`,
      summary: `${formatPercent(a.usedPercent)} of the limit used${period}`,
      bar: clamp(a.usedPercent),
    };
  }
  return unknown;
}

/** "Expires" for a one-time credit, otherwise "Resets". */
export function resetWord(a: Allowance): string {
  return /\.cinder_cove$/.test(a.id) ? 'Expires' : 'Resets';
}
