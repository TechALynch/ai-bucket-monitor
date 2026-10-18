import type { Metric, RangeStats } from './model.ts';
import { fmtPercent, fmtPoints, formatDayMediumYear, formatDayShort } from './model.ts';

function Stat({ label, value, note, testId }: { label: string; value: React.ReactNode; note?: React.ReactNode; testId: string }) {
  return (
    <div className="inset min-w-0 px-4 py-3" data-testid={testId}>
      <dt className="t-meta">{label}</dt>
      <dd className="mt-1">
        <div className="t-title">{value}</div>
        {note && <p className="t-meta mt-1">{note}</p>}
      </dd>
    </div>
  );
}

/** Four plain figures for what the map above shows. They only count days that have readings. */
export function ActivityStats({ stats, metric, firstDay, scope }: { stats: RangeStats; metric: Metric; firstDay: string | null; scope: string }) {
  const { busiest, longestRun } = stats;
  return (
    <section aria-label="Activity summary" className="mt-6" data-testid="activity-stats">
      <h4 className="t-meta font-medium !text-ink-2">Summary for {scope}</h4>
      <dl className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          testId="stat-observed"
          label="Days with readings"
          value={
            <>
              <span className="t-num">{stats.observedDays}</span>
              <span className="text-[13.5px] font-normal text-ink-3"> of {stats.totalDays} days</span>
            </>
          }
          note="Counted from the first day recorded. The other days had no readings, which is not the same as no use."
        />
        <Stat
          testId="stat-first-day"
          label="First day recorded"
          value={firstDay ? formatDayMediumYear(firstDay) : 'None yet'}
          note={firstDay ? 'History starts here. Nothing earlier was recorded.' : 'Readings are saved while the app runs.'}
        />
        <Stat
          testId="stat-busiest"
          label={metric === 'peak' ? 'Busiest day (highest reading)' : 'Busiest day (observed increase)'}
          value={
            busiest ? (
              <>
                {formatDayShort(busiest.day)}
              </>
            ) : (
              'None seen'
            )
          }
          note={
            busiest
              ? metric === 'peak'
                ? `${fmtPercent(busiest.value)} used at its highest.`
                : `Use rose by at least ${fmtPoints(busiest.value)}.`
              : 'No day with use above zero has been recorded yet.'
          }
        />
        <Stat
          testId="stat-run"
          label="Longest run with readings"
          value={
            longestRun ? (
              <>
                <span className="t-num">{longestRun.length}</span> day{longestRun.length === 1 ? '' : 's'} in a row
              </>
            ) : (
              'None yet'
            )
          }
          note={longestRun && longestRun.length > 1 ? `${formatDayMediumYear(longestRun.from)} to ${formatDayMediumYear(longestRun.to)}` : undefined}
        />
      </dl>
    </section>
  );
}
