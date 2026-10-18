import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import type { ActivityPayload, ProviderId, WeeklySummary } from '../../shared/types.ts';
import { ActivityControls, type ProviderFilter } from '../components/activity/Controls.tsx';
import { DayDetail } from '../components/activity/DayDetail.tsx';
import { DayTable } from '../components/activity/DayTable.tsx';
import { ExportControls } from '../components/activity/ExportControls.tsx';
import { HeatLegend, HeatMapStack, type HeatRow, type Selection } from '../components/activity/HeatMap.tsx';
import { ActivityStats } from '../components/activity/Stats.tsx';
import { WeeklySummaryCard } from '../components/activity/WeeklySummaryCard.tsx';
import {
  LEGEND_LABELS,
  PROVIDER_NAME,
  PROVIDER_ORDER,
  addDays,
  breakdownFor,
  buildGrid,
  cellState,
  dayDiff,
  formatDayMediumYear,
  rangeStats,
  recordsFor,
  sortSeries,
  weekStartFromLocale,
  type Metric,
} from '../components/activity/model.ts';
import { Button } from '../components/ui.tsx';
import { fetchActivity, fetchWeeklySummary, InsightsApiError } from '../lib/insightsApi.ts';
import { formatAgo } from '../lib/format.ts';

const REFRESH_MS = 5 * 60_000;
const WEEKS = 53;

function useInsights() {
  const [activity, setActivity] = useState<ActivityPayload | null>(null);
  const [weekly, setWeekly] = useState<WeeklySummary | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [weeklyError, setWeeklyError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    const [a, w] = await Promise.allSettled([fetchActivity(undefined, ctl.signal), fetchWeeklySummary(ctl.signal)]);
    if (ctl.signal.aborted) return;
    const message = (r: PromiseRejectedResult) => (r.reason instanceof InsightsApiError ? r.reason.message : 'Something went wrong while loading this.');
    if (a.status === 'fulfilled') {
      setActivity(a.value);
      setActivityError(null);
    } else setActivityError(message(a));
    if (w.status === 'fulfilled') {
      setWeekly(w.value);
      setWeeklyError(null);
    } else setWeeklyError(message(w));
    if (a.status === 'fulfilled' || w.status === 'fulfilled') setFetchedAt(new Date());
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH_MS);
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      controller.current?.abort();
    };
  }, [load]);

  return { activity, weekly, activityError, weeklyError, fetchedAt, loading, reload: load };
}

function Skeleton() {
  return (
    <div className="card mt-6 flex flex-col gap-4 p-5" aria-hidden data-testid="activity-loading">
      <div className="skeleton h-5 w-48" />
      <div className="skeleton h-9 w-80 max-w-full" />
      <div className="skeleton h-40 w-full" />
    </div>
  );
}

/**
 * Activity: when each limit was used over the last twelve months, a week-over-week summary, and a
 * CSV export. Everything here is read-only, so it behaves the same on a view-only device.
 */
export function ActivityView({ now }: { now: Date; canEdit?: boolean }) {
  const { activity, weekly, activityError, weeklyError, fetchedAt, loading, reload } = useInsights();
  const [provider, setProvider] = useState<ProviderFilter>('all');
  const [bucket, setBucket] = useState('busiest');
  const [metric, setMetric] = useState<Metric>('peak');
  const [asTable, setAsTable] = useState(false);
  const [selected, setSelected] = useState<Selection | null>(null);
  const weekStart = useMemo(() => weekStartFromLocale(), []);

  const seriesByProvider = useMemo(() => {
    const m = new Map<ProviderId, ActivityPayload['series']>();
    for (const p of PROVIDER_ORDER) m.set(p, sortSeries((activity?.series ?? []).filter((s) => s.provider === p)));
    return m;
  }, [activity]);

  const grid = useMemo(() => (activity ? buildGrid(activity.to, weekStart, WEEKS) : null), [activity, weekStart]);

  const rows: HeatRow[] = useMemo(() => {
    if (!activity) return [];
    const shown = provider === 'all' ? PROVIDER_ORDER : [provider];
    return shown.map((p) => {
      const all = seriesByProvider.get(p) ?? [];
      const one = provider !== 'all' && bucket !== 'busiest' ? all.find((s) => s.allowanceId === bucket) : undefined;
      const chosen = one ? [one] : all;
      return {
        provider: p,
        title: PROVIDER_NAME[p],
        subtitle: one ? one.label : all.length > 1 ? 'Busiest bucket' : all.length === 1 ? all[0]!.label : 'No readings yet',
        records: recordsFor(chosen, metric),
        empty: all.length === 0,
        composite: !one && all.length > 1,
      };
    });
  }, [activity, provider, bucket, metric, seriesByProvider]);

  // Choosing another provider or bucket drops a selection that is no longer on the map.
  const effectiveSelected = selected && rows.some((r) => r.provider === selected.provider) ? selected : null;
  const move = (delta: -1 | 1) => {
    if (!effectiveSelected || !grid) return;
    const next = addDays(effectiveSelected.day, delta);
    if (next < grid.start || next > grid.end) return;
    setSelected({ provider: effectiveSelected.provider, day: next });
  };

  if (loading) {
    return (
      <section aria-labelledby="activity-title" aria-busy>
        <ViewHeading />
        <Skeleton />
      </section>
    );
  }

  if (!activity && activityError) {
    return (
      <section aria-labelledby="activity-title">
        <ViewHeading />
        <div role="alert" className="card mt-6 flex flex-col items-start gap-3 p-5" data-testid="activity-error">
          <p className="text-[14px] text-ink">Activity could not be loaded. {activityError}</p>
          <Button onClick={() => void reload()}>Try again</Button>
        </div>
      </section>
    );
  }

  const noHistory = !activity || activity.firstDay === null || activity.series.length === 0;

  return (
    <section aria-labelledby="activity-title" data-testid="activity-view">
      <ViewHeading
        note={
          fetchedAt ? (
            <>
              Updated {formatAgo(fetchedAt.toISOString(), now)}.{activity ? ` Days are calendar days in ${activity.timezone}, the time zone of the PC running the monitor.` : ''}
            </>
          ) : null
        }
      />
      {activityError && (
        <p role="status" className="inset t-body mt-4 px-3 py-2">
          Showing the last data loaded. The latest refresh failed: {activityError}
        </p>
      )}

      <div className="mt-6 grid grid-cols-1 gap-6">
        {/* ---------- calendar ---------- */}
        {noHistory || !activity || !grid ? (
          <section aria-labelledby="calendar-title" className="card p-5" data-testid="activity-empty">
            <h3 id="calendar-title" className="t-section">
              Usage calendar
            </h3>
            <div className="mt-3 flex items-start gap-3 rounded-xl border border-dashed border-line-strong px-4 py-4">
              <CalendarDays className="mt-0.5 size-5 shrink-0 text-ink-3" aria-hidden />
              <div className="t-body">
                <p className="font-medium text-ink">No history has been recorded yet.</p>
                <p className="mt-1">
                  A reading is saved each time a provider reports its usage while AI Bucket Monitor is running on this PC. Leave it running and a square will appear here for
                  each day with readings. Days before this one stay empty, because nothing was recorded then.
                </p>
              </div>
            </div>
          </section>
        ) : (
          <CalendarCard
            activity={activity}
            grid={grid}
            rows={rows}
            provider={provider}
            onProvider={(p) => {
              setProvider(p);
              setBucket('busiest');
            }}
            bucket={bucket}
            onBucket={setBucket}
            seriesByProvider={seriesByProvider}
            metric={metric}
            onMetric={setMetric}
            asTable={asTable}
            onAsTable={setAsTable}
            selected={effectiveSelected}
            onSelect={setSelected}
            onMove={move}
          />
        )}

        {/* ---------- weekly summary ---------- */}
        <section aria-labelledby="weekly-title" className="card p-5" data-testid="weekly-section">
          <h3 id="weekly-title" className="t-section">
            Weekly summary
          </h3>
          {weekly ? (
            <div className="mt-1.5">
              <WeeklySummaryCard data={weekly} />
            </div>
          ) : weeklyError ? (
            <div role="alert" className="mt-3 flex flex-col items-start gap-3">
              <p className="t-body">The weekly summary could not be loaded. {weeklyError}</p>
              <Button size="sm" onClick={() => void reload()}>
                Try again
              </Button>
            </div>
          ) : null}
        </section>

        {/* ---------- export ---------- */}
        <section aria-labelledby="export-title" className="card p-5" data-testid="export-section">
          <h3 id="export-title" className="t-section">
            Export
          </h3>
          <p className="t-meta mt-0.5">Save the recorded history as a spreadsheet file.</p>
          <div className="mt-4">
            <ExportControls today={activity?.to ?? weekly?.to ?? new Date().toISOString().slice(0, 10)} retentionDays={activity?.retentionDays ?? 400} />
          </div>
        </section>
      </div>
    </section>
  );
}

function ViewHeading({ note }: { note?: React.ReactNode }) {
  return (
    <div>
      <h2 id="activity-title" className="t-title">
        Activity
      </h2>
      <p className="t-body mt-1 max-w-3xl">
        When each limit was used over the last twelve months, built from the readings this PC recorded. Percentages are shares of each limit, not tokens, messages or money.
      </p>
      {note && <p className="t-meta mt-1">{note}</p>}
    </div>
  );
}

function CalendarCard({
  activity,
  grid,
  rows,
  provider,
  onProvider,
  bucket,
  onBucket,
  seriesByProvider,
  metric,
  onMetric,
  asTable,
  onAsTable,
  selected,
  onSelect,
  onMove,
}: {
  activity: ActivityPayload;
  grid: ReturnType<typeof buildGrid>;
  rows: HeatRow[];
  provider: ProviderFilter;
  onProvider: (p: ProviderFilter) => void;
  bucket: string;
  onBucket: (b: string) => void;
  seriesByProvider: Map<ProviderId, ActivityPayload['series']>;
  metric: Metric;
  onMetric: (m: Metric) => void;
  asTable: boolean;
  onAsTable: (v: boolean) => void;
  selected: Selection | null;
  onSelect: (s: Selection) => void;
  onMove: (delta: -1 | 1) => void;
}) {
  const buckets = provider === 'all' ? [] : (seriesByProvider.get(provider) ?? []).map((s) => ({ id: s.allowanceId, label: s.label }));
  const bucketValid = provider === 'all' || bucket === 'busiest' || buckets.some((b) => b.id === bucket);

  // Summary figures: the one provider shown, or every provider's busiest bucket for "All providers".
  const statsRecords = useMemo(() => {
    if (provider !== 'all') return rows[0]?.records ?? new Map();
    return recordsFor(activity.series, metric);
  }, [provider, rows, activity.series, metric]);
  const stats = useMemo(() => rangeStats(statsRecords, metric, grid.start, grid.end, activity.firstDay), [statsRecords, metric, grid.start, grid.end, activity.firstDay]);
  const scope =
    provider === 'all'
      ? 'all providers'
      : `${PROVIDER_NAME[provider]}, ${bucket === 'busiest' || !bucketValid ? 'busiest bucket' : (buckets.find((b) => b.id === bucket)?.label ?? 'busiest bucket')}`;

  const selRow = selected ? rows.find((r) => r.provider === selected.provider) : undefined;
  const selRec = selected && selRow ? selRow.records.get(selected.day) : undefined;
  const selState = selected ? cellState(selected.day, selRec, activity.firstDay) : 'unobserved';
  const selSeries = selected
    ? (seriesByProvider.get(selected.provider) ?? []).filter((s) => provider === 'all' || bucket === 'busiest' || !bucketValid || s.allowanceId === bucket)
    : [];

  const youngInstall = activity.firstDay !== null && dayDiff(activity.firstDay, activity.to) < 28;

  return (
    <section aria-labelledby="calendar-title" className="card min-w-0 p-5" data-testid="calendar-card">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 id="calendar-title" className="t-section">
            Usage calendar
          </h3>
          <p className="t-meta mt-0.5">
            {formatDayMediumYear(grid.start)} to {formatDayMediumYear(grid.end)}. One square per day.
          </p>
        </div>
      </div>

      <div className="mt-4">
        <ActivityControls
          provider={provider}
          onProvider={onProvider}
          bucket={bucketValid ? bucket : 'busiest'}
          onBucket={onBucket}
          buckets={buckets}
          metric={metric}
          onMetric={onMetric}
          asTable={asTable}
          onAsTable={onAsTable}
        />
      </div>

      <div className="mt-6">
        {asTable ? (
          <DayTable rows={rows} grid={grid} />
        ) : (
          <>
            <HeatMapStack rows={rows} grid={grid} metric={metric} firstDay={activity.firstDay} selected={selected} onSelect={onSelect} />
            <HeatLegend metric={metric} labels={LEGEND_LABELS[metric]} />
          </>
        )}
      </div>

      {youngInstall && activity.firstDay && (
        <p className="inset t-body mt-4 px-3 py-2" data-testid="young-install-note">
          History starts here: the first readings were recorded on {formatDayMediumYear(activity.firstDay)}. Earlier days are empty because nothing was recorded, not because nothing happened.
        </p>
      )}

      {!asTable && (
        <DayDetail
          day={selected?.day ?? null}
          providerName={selected ? PROVIDER_NAME[selected.provider] : ''}
          state={selState}
          record={selRec}
          breakdown={breakdownFor(selSeries, selected?.day ?? '')}
          composite={Boolean(selRow?.composite)}
          firstDay={activity.firstDay}
          today={activity.to}
          canPrev={Boolean(selected && addDays(selected.day, -1) >= grid.start)}
          canNext={Boolean(selected && addDays(selected.day, 1) <= grid.end)}
          onMove={onMove}
        />
      )}

      <ActivityStats stats={stats} metric={metric} firstDay={activity.firstDay} scope={scope} />
    </section>
  );
}
