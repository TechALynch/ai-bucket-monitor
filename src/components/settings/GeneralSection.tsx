import { useState } from 'react';
import { ToggleGroup } from 'radix-ui';
import { Monitor as MonitorIcon, Moon, Sun } from 'lucide-react';
import type { AppSettings, ThemePreference } from '../../../shared/types.ts';
import { api, ApiError } from '../../lib/api.ts';
import { Field, Notice } from '../ui.tsx';
import { Panel, PanelRow, PanelTitle, ReadOnlyHint, SwitchRow, selectClass } from './primitives.tsx';

const INTERVALS = [2, 5, 10, 15, 30, 60];

const THEMES = [
  ['dark', 'Dark', Moon],
  ['light', 'Light', Sun],
  ['system', 'System', MonitorIcon],
] as const;

export function GeneralSection({
  settings,
  onSettingsChange,
  canEdit,
}: {
  settings: AppSettings | null;
  onSettingsChange: (s: AppSettings) => void;
  canEdit: boolean;
}) {
  const [error, setError] = useState<string | null>(null);

  if (!settings) return <p className="text-[13px] text-ink-3">Loading…</p>;

  const save = async (patch: Partial<AppSettings>) => {
    setError(null);
    try {
      onSettingsChange(await api.saveSettings(patch));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save settings.');
    }
  };

  return (
    <div className="grid gap-4">
      {!canEdit && <ReadOnlyHint />}
      {error && <Notice tone="error">{error}</Notice>}

      <Panel>
        <PanelRow>
          <PanelTitle title="Monitoring" description="Read-only checks. Nothing here sends messages or uses your AI allowances." />
        </PanelRow>
        <PanelRow>
          <SwitchRow
            label="Automatic refresh"
            description={settings.monitoringEnabled ? 'Running. Turn off to stop all background checks.' : 'Stopped. Only manual refreshes run.'}
            checked={settings.monitoringEnabled}
            onChange={(v) => void save({ monitoringEnabled: v })}
            disabled={!canEdit}
            testId="toggle-monitoring"
          />
        </PanelRow>
        <PanelRow>
          <Field
            label="Refresh interval"
            hint="Applies to Codex checks (Antigravity at most every 10 minutes, Grok at most every 5). Claude has its own pace: its saved reading is picked up every minute and its live check runs about every 5 minutes. None of these checks uses your limits."
          >
            {(p) => (
              <select
                {...p}
                value={settings.refreshIntervalMinutes}
                disabled={!canEdit}
                onChange={(e) => void save({ refreshIntervalMinutes: Number(e.target.value) })}
                className={`${selectClass} max-w-60`}
              >
                {INTERVALS.map((m) => (
                  <option key={m} value={m}>
                    Every {m} minutes
                  </option>
                ))}
              </select>
            )}
          </Field>
        </PanelRow>
      </Panel>

      <Panel>
        <PanelRow>
          <PanelTitle title="Appearance" description="The colour theme of the dashboard." />
          <ToggleGroup.Root
            type="single"
            value={settings.theme}
            disabled={!canEdit}
            onValueChange={(v) => v && void save({ theme: v as ThemePreference })}
            aria-label="Theme"
            className="mt-3 inline-flex w-fit rounded-[var(--radius-ctl)] border border-line bg-surface p-0.5"
          >
            {THEMES.map(([value, label, Icon]) => (
              <ToggleGroup.Item
                key={value}
                value={value}
                className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] text-ink-3 hover:text-ink data-[state=on]:bg-surface-3 data-[state=on]:text-ink disabled:opacity-50"
              >
                <Icon className="size-4" aria-hidden />
                {label}
              </ToggleGroup.Item>
            ))}
          </ToggleGroup.Root>
        </PanelRow>
      </Panel>
    </div>
  );
}
