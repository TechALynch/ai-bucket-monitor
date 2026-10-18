// Calendar-day handling for history. Days are the monitoring computer's own local days, so a
// "day" in the activity calendar matches the person's day, wherever it is viewed from.

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = dayFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormatters.set(timeZone, f);
  }
  return f;
}

/** The monitoring computer's IANA time zone, or `ABM_TIMEZONE` when set to a valid zone. */
export function hostTimeZone(): string {
  const override = process.env.ABM_TIMEZONE?.trim();
  if (override) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: override });
      return override;
    } catch {
      /* invalid override: fall through to the system zone */
    }
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The local calendar day (YYYY-MM-DD) containing this instant. */
export function localDay(at: Date | string | number, timeZone: string): string {
  return dayFormatter(timeZone).format(new Date(at));
}

/** The day `n` calendar days before a YYYY-MM-DD day (n may be negative). Uses UTC arithmetic on the date only. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const t = Date.UTC(y, m - 1, d) + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
