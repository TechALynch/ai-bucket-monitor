import { useRef, useState, type FormEvent } from 'react';
import { BellRing, Plus, RotateCcw, X } from 'lucide-react';
import type { AlertSettings, AppSettings } from '../../../shared/types.ts';
import { ApiError } from '../../lib/api.ts';
import { settingsApi } from '../../lib/settingsApi.ts';
import { Button, Notice, cx } from '../ui.tsx';
import { Panel, PanelRow, ReadOnlyHint, SwitchRow } from './primitives.tsx';

export const DEFAULT_LEVELS = [80, 95];
export const MIN_LEVEL = 50;
export const MAX_LEVEL = 99;
export const MAX_LEVELS = 4;

export type LevelCheck = { ok: true; value: number } | { ok: false; message: string };

/** Checks one typed alert level against the rules (whole number, 50 to 99, no duplicates, at most 4). */
export function checkLevel(raw: string, levels: number[]): LevelCheck {
  const text = raw.trim().replace(/%$/, '').trim();
  if (text === '') return { ok: false, message: `Type a whole number from ${MIN_LEVEL} to ${MAX_LEVEL}.` };
  if (!/^\d{1,3}$/.test(text)) return { ok: false, message: `Use a whole number from ${MIN_LEVEL} to ${MAX_LEVEL}, like 85.` };
  const value = Number(text);
  if (value < MIN_LEVEL || value > MAX_LEVEL) return { ok: false, message: `Levels run from ${MIN_LEVEL}% to ${MAX_LEVEL}%.` };
  if (levels.includes(value)) return { ok: false, message: `${value}% is already one of your levels.` };
  if (levels.length >= MAX_LEVELS) return { ok: false, message: `You can have up to ${MAX_LEVELS} levels. Remove one first.` };
  return { ok: true, value };
}

const sameLevels = (a: number[], b: number[]) => a.length === b.length && a.every((n, i) => n === b[i]);

export function AlertsSection({
  settings,
  onSettingsChange,
  canEdit,
  onThisPc,
}: {
  settings: AppSettings | null;
  onSettingsChange: (s: AppSettings) => void;
  canEdit: boolean;
  onThisPc: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [levelInput, setLevelInput] = useState('');
  const [levelError, setLevelError] = useState<string | null>(null);
  const [test, setTest] = useState<{ text: string; shown: boolean } | null>(null);
  const [testing, setTesting] = useState(false);

  // Changes are shown at once and sent one after another. If one fails, the last confirmed
  // settings come back, so what is on screen is never something the server did not accept.
  const pending = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const confirmed = useRef<AppSettings | null>(settings);
  const latest = useRef<AppSettings | null>(settings);
  if (pending.current === 0) {
    confirmed.current = settings;
    latest.current = settings;
  }

  if (!settings) return <p className="text-[13px] text-ink-3">Loading…</p>;

  const alerts = settings.alerts;
  const editable = canEdit;
  const dependentsOff = !editable || !alerts.enabled;

  const apply = (patch: Partial<AlertSettings>) => {
    const base = latest.current;
    if (!base || !editable) return;
    setError(null);
    const optimistic: AppSettings = { ...base, alerts: { ...base.alerts, ...patch } };
    latest.current = optimistic;
    onSettingsChange(optimistic);
    pending.current += 1;
    chain.current = chain.current.then(async () => {
      try {
        const saved = await settingsApi.saveAlerts(patch);
        confirmed.current = saved;
        if (pending.current === 1) onSettingsChange(saved);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not save the alert settings.');
        latest.current = confirmed.current;
        if (confirmed.current) onSettingsChange(confirmed.current);
      } finally {
        pending.current -= 1;
      }
    });
  };

  const addLevel = (e: FormEvent) => {
    e.preventDefault();
    const result = checkLevel(levelInput, alerts.thresholds);
    if (!result.ok) return setLevelError(result.message);
    setLevelError(null);
    setLevelInput('');
    apply({ thresholds: [...alerts.thresholds, result.value].sort((a, b) => a - b) });
  };

  const removeLevel = (n: number) => {
    if (alerts.thresholds.length <= 1) return;
    setLevelError(null);
    apply({ thresholds: alerts.thresholds.filter((x) => x !== n) });
  };

  const sendTest = async () => {
    setTesting(true);
    setTest(null);
    setError(null);
    try {
      const r = await settingsApi.testAlert();
      setTest({ text: r.message, shown: r.shown });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the test notification.');
    } finally {
      setTesting(false);
    }
  };

  const atMax = alerts.thresholds.length >= MAX_LEVELS;
  const atMin = alerts.thresholds.length <= 1;

  return (
    <div className="grid gap-4" data-testid="alerts-settings">
      {!editable && <ReadOnlyHint />}
      {error && <Notice tone="error">{error}</Notice>}

      <Panel>
        <PanelRow>
          <SwitchRow
            label="Usage alerts"
            description={
              alerts.enabled
                ? 'On. You are told when a limit gets close, is used up, or comes back.'
                : 'Off. Nothing is raised while this is off.'
            }
            checked={alerts.enabled}
            onChange={(v) => apply({ enabled: v })}
            disabled={!editable}
            testId="alerts-enabled"
          />
        </PanelRow>

        <PanelRow>
          <fieldset disabled={dependentsOff} className="min-w-0 border-0 p-0">
            <legend className="text-[14px] font-medium text-ink">Alert me when a window reaches</legend>
            <p id="alert-levels-help" className="mt-0.5 text-[13px] leading-snug text-ink-3">
              Pick 1 to {MAX_LEVELS} levels between {MIN_LEVEL}% and {MAX_LEVEL}%. Each one fires once per window.
            </p>
            <ul aria-label="Alert levels" className="mt-3 flex flex-wrap gap-2" data-testid="alert-levels">
              {alerts.thresholds.map((n) => (
                <li
                  key={n}
                  className={cx(
                    'inline-flex h-[40px] items-center gap-1 rounded-full border border-line-strong bg-surface pl-3.5 pr-0 text-[14px] font-medium text-ink t-num',
                    dependentsOff && 'opacity-60',
                  )}
                >
                  <span>{n}%</span>
                  <button
                    type="button"
                    aria-label={`Remove the ${n}% level`}
                    disabled={dependentsOff || atMin}
                    title={atMin ? 'Keep at least one level' : undefined}
                    onClick={() => removeLevel(n)}
                    className="-my-px -mr-px inline-flex size-[40px] items-center justify-center rounded-full text-ink-3 hover:bg-surface-3 hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
            {atMin && !dependentsOff && <p className="mt-2 text-[12.5px] text-ink-3">Keep at least one level.</p>}

            {atMax ? (
              <p className="mt-3 text-[13px] text-ink-3">You have {MAX_LEVELS} levels, the most allowed. Remove one to add another.</p>
            ) : (
              <form onSubmit={addLevel} className="mt-3" noValidate>
                <label htmlFor="alert-level-input" className="text-[13px] font-medium text-ink-2">
                  Add a level (%)
                </label>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <input
                    id="alert-level-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="85"
                    value={levelInput}
                    aria-invalid={levelError ? true : undefined}
                    aria-describedby={levelError ? 'alert-level-error' : 'alert-levels-help'}
                    onChange={(e) => {
                      setLevelInput(e.target.value);
                      if (levelError) setLevelError(null);
                    }}
                    className="h-[40px] w-28 rounded-[var(--radius-ctl)] border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 focus:border-[var(--focus)] focus:outline-none aria-[invalid=true]:border-crit disabled:opacity-50"
                  />
                  <Button type="submit" variant="secondary" className="h-[40px]!" icon={<Plus className="size-4" aria-hidden />} disabled={dependentsOff}>
                    Add level
                  </Button>
                </div>
              </form>
            )}
            {levelError && (
              <p id="alert-level-error" role="alert" className="mt-2 text-[13px] text-crit">
                {levelError}
              </p>
            )}

            {!sameLevels(alerts.thresholds, DEFAULT_LEVELS) && (
              <div className="mt-3">
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RotateCcw className="size-3.5" aria-hidden />}
                  disabled={dependentsOff}
                  onClick={() => {
                    setLevelError(null);
                    apply({ thresholds: DEFAULT_LEVELS });
                  }}
                >
                  Use the usual levels (80% and 95%)
                </Button>
              </div>
            )}
          </fieldset>
        </PanelRow>

        <PanelRow>
          <SwitchRow
            label="When a limit is used up"
            description="One alert when a window reaches 100%, with when it comes back."
            checked={alerts.onLimit}
            onChange={(v) => apply({ onLimit: v })}
            disabled={dependentsOff}
            testId="alerts-on-limit"
          />
        </PanelRow>
        <PanelRow>
          <SwitchRow
            label="When a window resets"
            description="One alert when a window that was high starts fresh."
            checked={alerts.onReset}
            onChange={(v) => apply({ onReset: v })}
            disabled={dependentsOff}
            testId="alerts-on-reset"
          />
        </PanelRow>
        <PanelRow>
          <SwitchRow
            label="Show desktop notifications on this computer"
            description="Windows notifications on the computer that runs the monitor. Alerts always appear in the dashboard too."
            checked={alerts.desktop}
            onChange={(v) => apply({ desktop: v })}
            disabled={dependentsOff}
            testId="alerts-desktop"
          />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              icon={<BellRing className="size-3.5" aria-hidden />}
              busy={testing}
              disabled={!onThisPc || !editable}
              onClick={() => void sendTest()}
              data-testid="alerts-test"
            >
              Send a test notification
            </Button>
            {!onThisPc && <span className="text-[12.5px] text-ink-3">Test notifications can be sent only from the laptop itself.</span>}
          </div>
          {test && (
            <div className="mt-3" data-testid="alerts-test-result">
              <Notice tone={test.shown ? 'success' : 'info'}>{test.text}</Notice>
            </div>
          )}
        </PanelRow>
      </Panel>

      <div className="rounded-xl border border-line px-4 py-3.5">
        <h4 className="text-[14px] font-semibold text-ink">How alerts work</h4>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-ink-2">
          <li>They are checked on the computer running the monitor, so they work with the dashboard closed.</li>
          <li>Each level fires once per window. It can fire again after that window resets.</li>
          <li>A window that is already high when it is first seen is recorded quietly, so turning alerts on never starts with a burst.</li>
          <li>Only current readings reported by the provider raise alerts. Manual values and old readings never do.</li>
        </ul>
      </div>
    </div>
  );
}
