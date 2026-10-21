import { describe, expect, it } from 'vitest';
import type { Allowance, ProviderSnapshot } from '../../shared/types.ts';
import { acknowledgeAlerts, evaluateAlerts, listAlerts } from '../../server/alerts.ts';
import { buildCsv, csvCell, parseExportOptions } from '../../server/export.ts';
import { activity, backfillDaily, rollupSample } from '../../server/history.ts';
import { openDb } from '../../server/db.ts';
import { addDays, localDay } from '../../server/lib/time.ts';
import { computePace } from '../../server/pace.ts';
import { recommend, recommendShown, SHOWN_ONLY } from '../../shared/recommend.ts';
import { weeklySummary } from '../../server/summary.ts';
import { DEFAULT_ALERTS } from '../../server/settings.ts';

const T0 = Date.parse('2026-10-15T18:00:00Z');
const iso = (offsetMin: number) => new Date(T0 + offsetMin * 60000).toISOString();

function allowance(over: Partial<Allowance> = {}): Allowance {
  return {
    id: 'claude.five_hour',
    provider: 'claude',
    label: '5-hour session',
    product: 'Claude',
    model: 'All models',
    unit: 'percent',
    usedPercent: 40,
    remainingPercent: 60,
    used: null,
    remaining: null,
    total: null,
    windowType: 'five_hour',
    windowMinutes: 300,
    resetsAt: iso(180),
    observedAt: iso(0),
    source: { name: 'test', kind: 'official-cli', detail: 'test' },
    verification: 'verified',
    status: 'ok',
    reason: null,
    ...over,
  };
}

function snapshot(provider: ProviderSnapshot['provider'], allowances: Allowance[], over: Partial<ProviderSnapshot> = {}): ProviderSnapshot {
  return {
    provider,
    displayName: provider,
    connection: 'connected',
    connectionDetail: '',
    plan: null,
    accountLabel: null,
    liveCapable: true,
    monitoringEnabled: true,
    allowances,
    info: [],
    unsupported: [],
    links: [],
    lastAttemptAt: null,
    lastSuccessAt: null,
    nextRefreshAt: null,
    error: null,
    refreshing: false,
    ...over,
  };
}

const addSample = (db: ReturnType<typeof openDb>, id: string, used: number, at: string, label = '5-hour session') =>
  db.prepare('INSERT INTO usage_samples (provider, allowance_id, label, used_percent, observed_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?)').run('claude', id, label, used, at, at);

describe('local days', () => {
  it('uses the monitoring computer’s calendar day, not UTC', () => {
    expect(localDay('2026-10-15T03:30:00Z', 'America/Los_Angeles')).toBe('2026-10-14');
    expect(localDay('2026-10-15T03:30:00Z', 'UTC')).toBe('2026-10-15');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('daily history', () => {
  it('keeps the highest reading, counts increases, and treats a big drop as a reset', () => {
    const db = openDb(':memory:');
    const base = { provider: 'claude', allowanceId: 'claude.five_hour', label: '5-hour session', windowType: 'five_hour' };
    rollupSample(db, { ...base, used: 10, observedAt: '2026-10-15T15:00:00Z', prevUsed: null }, 'UTC');
    rollupSample(db, { ...base, used: 35, observedAt: '2026-10-15T16:00:00Z', prevUsed: 10 }, 'UTC');
    rollupSample(db, { ...base, used: 36, observedAt: '2026-10-15T17:00:00Z', prevUsed: 35 }, 'UTC');
    rollupSample(db, { ...base, used: 4, observedAt: '2026-10-15T20:00:00Z', prevUsed: 36 }, 'UTC'); // reset, 4 used since
    const day = activity(db, 30, 'UTC', new Date('2026-10-15T21:00:00Z')).series[0]!.days[0]!;
    expect(day).toMatchObject({ day: '2026-10-15', peak: 36, samples: 4, resets: 1 });
    // 25 + 1, then the new window's 4: a lower bound of what was observed.
    expect(day.gain).toBe(30);
  });

  it('shows only observed days: a missing day is absent, never zero', () => {
    const db = openDb(':memory:');
    const base = { provider: 'claude', allowanceId: 'claude.seven_day', label: 'Weekly', windowType: 'weekly', prevUsed: null };
    rollupSample(db, { ...base, used: 5, observedAt: '2026-10-10T12:00:00Z' }, 'UTC');
    rollupSample(db, { ...base, used: 9, observedAt: '2026-10-13T12:00:00Z' }, 'UTC');
    const a = activity(db, 10, 'UTC', new Date('2026-10-15T12:00:00Z'));
    expect(a.series[0]!.days.map((d) => d.day)).toEqual(['2026-10-10', '2026-10-13']);
    expect(a.firstDay).toBe('2026-10-10');
    expect(a.from).toBe('2026-10-06');
    expect(a.to).toBe('2026-10-15');
  });

  it('builds the daily history from existing readings once, after an upgrade', () => {
    const db = openDb(':memory:');
    addSample(db, 'claude.five_hour', 10, '2026-10-14T10:00:00Z');
    addSample(db, 'claude.five_hour', 40, '2026-10-14T12:00:00Z');
    addSample(db, 'claude.five_hour', 5, '2026-10-15T01:00:00Z');
    expect(backfillDaily(db, 'UTC')).toBe(3);
    expect(backfillDaily(db, 'UTC')).toBe(0); // not again
    const s = activity(db, 7, 'UTC', new Date('2026-10-15T12:00:00Z')).series[0]!;
    expect(s.windowType).toBe('five_hour');
    expect(s.days.map((d) => [d.day, d.peak, d.resets])).toEqual([
      ['2026-10-14', 40, 0],
      ['2026-10-15', 5, 1],
    ]);
  });
});

describe('pace estimate', () => {
  it('projects when a window may fill, with confidence from how much it saw', () => {
    const db = openDb(':memory:');
    // 20 points in the last 60 minutes, 40% used now, resets in 180 minutes.
    for (const [m, v] of [[-60, 20], [-45, 25], [-30, 30], [-15, 35], [0, 40]] as const) addSample(db, 'claude.five_hour', v, iso(m));
    const p = computePace(db, allowance(), new Date(iso(1)))!;
    expect(p.state).toBe('may_reach');
    expect(p.ratePerHour).toBe(20);
    expect(new Date(p.projectedFullAt!).getTime()).toBe(T0 + 3 * 3600000);
    expect(p.projectedAtReset).toBeGreaterThanOrEqual(100);
    expect(p.confidence).toBe('medium');
  });

  it('is on track when the rate would not fill the window before its reset', () => {
    const db = openDb(':memory:');
    for (const [m, v] of [[-60, 38], [-40, 38.5], [-20, 39], [0, 40]] as const) addSample(db, 'claude.five_hour', v, iso(m));
    const p = computePace(db, allowance(), new Date(iso(1)))!;
    expect(p.state).toBe('on_track');
    expect(p.projectedAtReset!).toBeLessThan(100);
  });

  it('says nothing without enough readings, or for manual, stale or finished windows', () => {
    const db = openDb(':memory:');
    addSample(db, 'claude.five_hour', 40, iso(0));
    expect(computePace(db, allowance(), new Date(iso(1)))).toBeNull(); // one reading
    for (const [m, v] of [[-60, 20], [-30, 30]] as const) addSample(db, 'claude.five_hour', v, iso(m));
    expect(computePace(db, allowance({ verification: 'manual' }), new Date(iso(1)))).toBeNull();
    expect(computePace(db, allowance({ status: 'stale' }), new Date(iso(1)))).toBeNull();
    expect(computePace(db, allowance({ usedPercent: 100 }), new Date(iso(1)))).toBeNull();
    expect(computePace(db, allowance({ resetsAt: null }), new Date(iso(1)))).toBeNull();
  });

  it('ignores readings from before the last reset, and reports idle when nothing rose', () => {
    const db = openDb(':memory:');
    for (const [m, v] of [[-90, 90], [-70, 95], [-50, 5], [-30, 5.1], [0, 5.2]] as const) addSample(db, 'claude.five_hour', v, iso(m));
    const p = computePace(db, allowance({ usedPercent: 5.2 }), new Date(iso(1)))!;
    expect(p.state).toBe('idle');
    expect(p.projectedFullAt).toBeNull();
  });
});

describe('alerts', () => {
  const settings = { ...DEFAULT_ALERTS };
  const snap = (used: number, resetsAtMin = 180) => [snapshot('claude', [allowance({ usedPercent: used, resetsAt: iso(resetsAtMin) })])];

  it('records the first sighting silently, then alerts once per level and re-arms after a reset', () => {
    const db = openDb(':memory:');
    expect(evaluateAlerts(db, snap(85), settings)).toEqual([]); // already high when first seen: silent
    expect(evaluateAlerts(db, snap(88), settings)).toEqual([]); // still the same level
    const crossed = evaluateAlerts(db, snap(96), settings);
    expect(crossed.map((a) => [a.kind, a.level])).toEqual([['threshold', 95]]);
    expect(evaluateAlerts(db, snap(97), settings)).toEqual([]); // no repeat
    const limit = evaluateAlerts(db, snap(100), settings);
    expect(limit.map((a) => a.kind)).toEqual(['limit']);
    expect(evaluateAlerts(db, snap(100), settings)).toEqual([]);
    // Reset: a drop, and a new window. Announced once, and the levels re-arm.
    const reset = evaluateAlerts(db, snap(3, 480), settings);
    expect(reset.map((a) => a.kind)).toEqual(['reset']);
    expect(evaluateAlerts(db, snap(82, 480), settings).map((a) => a.level)).toEqual([80]);
    expect(listAlerts(db).alerts.map((a) => a.kind)).toEqual(['threshold', 'reset', 'limit', 'threshold']);
  });

  it('never alerts on stale, manual or credit values, and stays silent when switched off', () => {
    const db = openDb(':memory:');
    const stale = [snapshot('claude', [allowance({ usedPercent: 50, status: 'stale' })])];
    evaluateAlerts(db, stale, settings);
    const stale2 = [snapshot('claude', [allowance({ usedPercent: 99, status: 'stale' })])];
    expect(evaluateAlerts(db, stale2, settings)).toEqual([]);
    evaluateAlerts(db, snap(10), settings);
    expect(evaluateAlerts(db, snap(90), { ...settings, enabled: false })).toEqual([]);
    expect(listAlerts(db).alerts).toEqual([]);
    // State kept advancing while off, so turning alerts on doesn't replay the past.
    expect(evaluateAlerts(db, snap(91), settings)).toEqual([]);
  });

  it('lists recent alerts and acknowledges them', () => {
    const db = openDb(':memory:');
    evaluateAlerts(db, snap(10), settings);
    evaluateAlerts(db, snap(82), settings);
    evaluateAlerts(db, snap(96), settings);
    expect(listAlerts(db).unacknowledged).toBe(2);
    const first = listAlerts(db).alerts[0]!;
    expect(acknowledgeAlerts(db, [first.id])).toBe(1);
    expect(listAlerts(db).unacknowledged).toBe(1);
    expect(acknowledgeAlerts(db)).toBe(1);
    expect(listAlerts(db).unacknowledged).toBe(0);
  });
});

describe('provider recommendation', () => {
  const claude = snapshot('claude', [allowance({ usedPercent: 60 }), allowance({ id: 'claude.seven_day', label: 'Weekly', windowType: 'weekly', usedPercent: 20 })]);
  const openai = snapshot('openai', [allowance({ id: 'openai.codex.300', provider: 'openai', label: '5-hour window', usedPercent: 5, model: 'All Codex models' })]);
  const gemini = snapshot('gemini', [allowance({ id: 'gemini.gemini_5h', provider: 'gemini', label: '5-hour window', usedPercent: 30, model: 'Gemini Flash, Gemini Pro' })]);

  it('points at the provider with the most room in its tightest window, with reasons and caveats', () => {
    const r = recommend([claude, openai, gemini], new Date(iso(0)));
    expect(r.provider).toBe('openai');
    expect(r.title).toMatch(/OpenAI/);
    expect(r.reasons[0]).toMatch(/95% left/);
    expect(r.ranking.map((x) => x.provider)).toEqual(['openai', 'gemini', 'claude']);
    expect(r.ranking.find((x) => x.provider === 'claude')).toMatchObject({ headroomPercent: 40, bindingLabel: '5-hour session' });
    expect(r.caveats[0]).toMatch(/aren't interchangeable/);
  });

  it('does not pick a winner when providers are about equal, or when nothing is current', () => {
    const tie = recommend([claude, snapshot('openai', [allowance({ id: 'o', provider: 'openai', usedPercent: 59, model: 'All Codex models' })])]);
    expect(tie.provider).toBeNull();
    expect(tie.title).toMatch(/about the same/);
    const none = recommend([snapshot('claude', [], { connection: 'signed_out' })]);
    expect(none.provider).toBeNull();
    expect(none.title).toMatch(/Not enough current readings/);
  });

  it('treats stale readings as less reliable, and never recommends from manual values', () => {
    const stale = snapshot('openai', [allowance({ id: 'o', provider: 'openai', usedPercent: 1, status: 'stale', model: 'All Codex models' })]);
    const r = recommend([claude, stale]);
    expect(r.provider).toBe('claude');
    expect(r.caveats.join(' ')).toMatch(/older than expected/);
    const manual = snapshot('gemini', [allowance({ id: 'm', provider: 'gemini', usedPercent: 0, verification: 'manual' })]);
    expect(recommend([manual]).provider).toBeNull();
  });

  it('compares only the providers a dashboard shows, and says so after the comparability caveat', () => {
    // OpenAI has the most room overall; hidden, it is neither picked nor mentioned.
    const r = recommendShown([claude, gemini], new Date(iso(0)));
    expect(r.provider).toBe('gemini');
    expect(r.ranking.map((x) => x.provider)).toEqual(['gemini', 'claude']);
    expect([r.title, ...r.reasons].join(' ')).not.toMatch(/OpenAI/);
    expect(r.caveats[0]).toMatch(/aren't interchangeable/);
    expect(r.caveats[1]).toBe(SHOWN_ONLY);
  });
});

describe('weekly summary', () => {
  it('compares the last seven days with the seven before, and says which days had no readings', () => {
    const db = openDb(':memory:');
    const base = { provider: 'claude', allowanceId: 'claude.seven_day', label: 'Weekly', windowType: 'weekly' };
    rollupSample(db, { ...base, used: 30, observedAt: '2026-10-05T12:00:00Z', prevUsed: null }, 'UTC'); // previous period
    rollupSample(db, { ...base, used: 40, observedAt: '2026-10-07T12:00:00Z', prevUsed: 30 }, 'UTC');
    rollupSample(db, { ...base, used: 10, observedAt: '2026-10-12T12:00:00Z', prevUsed: 40 }, 'UTC'); // reset
    rollupSample(db, { ...base, used: 25, observedAt: '2026-10-14T12:00:00Z', prevUsed: 10 }, 'UTC');
    const w = weeklySummary(db, 'UTC', new Date('2026-10-15T08:00:00Z'));
    expect(w).toMatchObject({ from: '2026-10-09', to: '2026-10-15', previousFrom: '2026-10-02', previousTo: '2026-10-08', daysWithData: 2 });
    const b = w.providers[0]!.buckets[0]!;
    expect(b).toMatchObject({ peak: 25, previousPeak: 40, daysObserved: 2, previousDaysObserved: 2, resets: 1, previousResets: 0, busiestDay: '2026-10-14' });
    expect(w.notes.join(' ')).toMatch(/2 of the last 7 days/);
    expect(w.notes.join(' ')).toMatch(/not counted as zero/);
  });
});

describe('CSV export', () => {
  it('defuses cells a spreadsheet could read as formulas, and quotes properly', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(12.5)).toBe('12.5');
    // Spreadsheets that split at ';' (or tabs) see a new cell after each one: defused and quoted too.
    expect(csvCell('Gemini 4;=HYPERLINK("http://x")')).toBe(`"Gemini 4;'=HYPERLINK(""http://x"")"`);
    expect(csvCell('a\t+1')).toBe(`"a\t'+1"`);
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell(-3)).toBe('-3');
  });

  it('exports daily history by date range and provider, and readings, without any sensitive fields', () => {
    const db = openDb(':memory:');
    rollupSample(db, { provider: 'claude', allowanceId: 'claude.five_hour', label: '=evil', windowType: 'five_hour', used: 12, observedAt: '2026-10-10T10:00:00Z', prevUsed: null }, 'UTC');
    rollupSample(db, { provider: 'openai', allowanceId: 'openai.codex.300', label: '5-hour window', windowType: 'five_hour', used: 7, observedAt: '2026-10-11T10:00:00Z', prevUsed: null }, 'UTC');
    addSample(db, 'claude.five_hour', 12, '2026-10-10T10:00:00Z', '5-hour session');
    const all = buildCsv(db, { from: null, to: null, provider: null, granularity: 'daily' });
    expect(all.split('\r\n')[0]).toBe('day,provider,allowance_id,label,window,highest_percent_used,lowest_percent_used,observed_increase_percent,readings,resets');
    expect(all).toContain("'=evil");
    const filtered = buildCsv(db, { from: '2026-10-11', to: '2026-10-11', provider: 'openai', granularity: 'daily' });
    expect(filtered.trim().split('\r\n')).toHaveLength(2);
    const readings = buildCsv(db, { from: null, to: null, provider: 'claude', granularity: 'readings' });
    expect(readings.split('\r\n')[0]).toBe('observed_at,provider,allowance_id,label,percent_used');
    expect(readings.trim().split('\r\n')).toHaveLength(2);
    expect(`${all}${readings}`).not.toMatch(/token|password|secret|cookie|email/i);
  });

  it('rejects bad dates and unknown providers', () => {
    expect(parseExportOptions({ from: '10/10/2026' })).toMatch(/Start date/);
    expect(parseExportOptions({ to: 'tomorrow' })).toMatch(/End date/);
    expect(parseExportOptions({ provider: 'bing' })).toMatch(/provider/);
    expect(parseExportOptions({ from: '2026-10-12', to: '2026-10-10' })).toMatch(/after/);
    expect(parseExportOptions({ granularity: 'readings' })).toMatchObject({ granularity: 'readings' });
  });
});
