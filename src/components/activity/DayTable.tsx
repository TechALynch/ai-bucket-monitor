import type { HeatRow } from './HeatMap.tsx';
import { fmtPercent, fmtPoints, formatDayShortYear, type Grid } from './model.ts';

/**
 * The same readings as the calendar, as a table. Only days with readings are listed; days that are
 * not listed had none. This is also what a screen reader can read straight through.
 */
export function DayTable({ rows, grid }: { rows: HeatRow[]; grid: Grid }) {
  return (
    <div className="grid gap-6" data-testid="day-table">
      {rows.map((row) => {
        const days = [...row.records.values()].filter((r) => r.day >= grid.start && r.day <= grid.end).sort((a, b) => b.day.localeCompare(a.day));
        return (
          <div key={row.provider}>
            <h4 className="t-label">
              {row.title} <span className="font-normal text-ink-3">· {row.subtitle}</span>
            </h4>
            {days.length === 0 ? (
              <p className="mt-2 text-[13px] text-ink-3">No days with readings.</p>
            ) : (
              <div
                className="mt-2 max-h-96 overflow-auto rounded-lg border border-line"
                tabIndex={0}
                role="region"
                aria-label={`${row.title} readings by day`}
              >
                <table className="w-full min-w-[34rem] text-left text-[13px]">
                  <caption className="sr-only">
                    {row.title} {row.subtitle}: readings by day, newest first. Days not listed had no readings.
                  </caption>
                  <thead className="sticky top-0 bg-surface-2 text-ink-3">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">
                        Day
                      </th>
                      {row.composite && (
                        <th scope="col" className="px-3 py-2 font-medium">
                          Busiest bucket
                        </th>
                      )}
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        Highest reading
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        Observed increase (at least)
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        Readings
                      </th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">
                        Resets
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {days.map((r) => (
                      <tr key={r.day} className="border-t border-line">
                        <th scope="row" className="whitespace-nowrap px-3 py-1.5 font-normal text-ink-2">
                          {formatDayShortYear(r.day)}
                        </th>
                        {row.composite && <td className="px-3 py-1.5 text-ink-2">{r.bucketLabel}</td>}
                        <td className="t-num px-3 py-1.5 text-right text-ink">{fmtPercent(r.peak)}</td>
                        <td className="t-num px-3 py-1.5 text-right text-ink">{r.gain > 0 ? fmtPoints(r.gain) : 'None seen'}</td>
                        <td className="t-num px-3 py-1.5 text-right text-ink-2">{r.samples}</td>
                        <td className="t-num px-3 py-1.5 text-right text-ink-2">{r.resets}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
