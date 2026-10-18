import { useCallback, useEffect, useState } from 'react';
import { Laptop, LogOut, Smartphone } from 'lucide-react';
import type { DeviceSession } from '../../../shared/types.ts';
import { api, ApiError } from '../../lib/api.ts';
import { formatAgo, formatWhen } from '../../lib/format.ts';
import { settingsApi } from '../../lib/settingsApi.ts';
import { Button, Notice } from '../ui.tsx';
import { Panel, PanelTitle } from './primitives.tsx';

const describe = (s: DeviceSession) => (s.remote ? 'Phone or Wi-Fi' : 'This PC');

export function DevicesList({
  laptop,
  now,
  refreshKey,
  onChanged,
}: {
  /** This device is the laptop and may sign other devices out. */
  laptop: boolean;
  now: Date;
  /** Changes when something elsewhere in Access changed which devices can be signed in. */
  refreshKey: unknown;
  onChanged: () => void;
}) {
  const [sessions, setSessions] = useState<DeviceSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const rows = await settingsApi.sessions();
      setSessions(rows);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not read the list of devices.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const revoke = async (id: string) => {
    setBusy(id);
    setError(null);
    setNotice(null);
    try {
      await settingsApi.revokeSession(id);
      setConfirming(null);
      setNotice('That device is signed out. It will need the password to come back.');
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign that device out.');
    } finally {
      setBusy(null);
    }
  };

  const signOutOthers = async () => {
    setBusy('others');
    setError(null);
    setNotice(null);
    try {
      await api.signOutOthers();
      setConfirming(null);
      setNotice('Other devices are signed out.');
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign the other devices out.');
    } finally {
      setBusy(null);
    }
  };

  const rows = [...(sessions ?? [])].sort(
    (a, b) => Number(b.current) - Number(a.current) || new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime(),
  );
  const others = rows.filter((s) => !s.current);

  return (
    <Panel testId="devices">
      <div className="p-4">
        <PanelTitle
          title="Signed-in devices"
          description="Every browser that is signed in to this dashboard right now. A device you sign out has to enter the password again."
        />
        {laptop && others.length > 0 && confirming !== 'others' && (
          <div className="mt-3">
            <Button size="sm" onClick={() => setConfirming('others')}>
              Sign out other devices
            </Button>
          </div>
        )}
        {confirming === 'others' && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-3">
            <span className="text-[13px] text-ink-2">Sign out all {others.length} other {others.length === 1 ? 'device' : 'devices'}?</span>
            <Button size="sm" variant="danger" busy={busy === 'others'} onClick={() => void signOutOthers()}>
              Sign out other devices
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
          </div>
        )}
        {error && (
          <div className="mt-3">
            <Notice tone="error">{error}</Notice>
          </div>
        )}
        {notice && (
          <div className="mt-3">
            <Notice tone="success">{notice}</Notice>
          </div>
        )}
      </div>

      {sessions === null ? (
        <p className="border-t border-line px-4 py-3.5 text-[13px] text-ink-3">{error ? '' : 'Loading…'}</p>
      ) : rows.length === 0 ? (
        <p className="border-t border-line px-4 py-3.5 text-[13px] text-ink-3">No devices are signed in.</p>
      ) : (
        <ul className="m-0 list-none p-0" aria-label="Signed-in devices">
          {rows.map((s) => {
            const Icon = s.remote ? Smartphone : Laptop;
            return (
              <li key={s.id} className="border-t border-line px-4 py-3.5" data-testid={s.current ? 'device-current' : 'device'}>
                <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                  <Icon className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-[14px] font-medium text-ink">{describe(s)}</span>
                      <span className="rounded-full border border-line px-2 py-px text-[12px] font-medium text-ink-2">
                        {s.kind === 'local' ? 'No password (this PC)' : 'Password'}
                      </span>
                      {s.current && (
                        <span className="rounded-full border border-line-strong bg-surface-3 px-2 py-px text-[12px] font-medium text-ink">
                          This device
                        </span>
                      )}
                    </div>
                    <p className="mt-1 flex flex-wrap gap-x-2 text-[12.5px] leading-relaxed text-ink-3">
                      <span className="whitespace-nowrap">Last active {formatAgo(s.lastSeenAt, now)}.</span>
                      <span className="whitespace-nowrap">Signed in {formatWhen(s.createdAt, now)}.</span>
                      <span className="whitespace-nowrap">Expires {formatWhen(s.expiresAt, now)}.</span>
                    </p>
                  </div>
                  {!s.current &&
                    laptop &&
                    (confirming === s.id ? (
                      <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-3 sm:w-auto">
                        <span className="text-[13px] text-ink-2">Sign out this device?</span>
                        <Button size="sm" variant="danger" busy={busy === s.id} onClick={() => void revoke(s.id)}>
                          Sign out device
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        icon={<LogOut className="size-3.5" aria-hidden />}
                        aria-label={`Sign out ${describe(s)}, last active ${formatAgo(s.lastSeenAt, now)}`}
                        onClick={() => setConfirming(s.id)}
                      >
                        Sign out
                      </Button>
                    ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!laptop && (
        <p className="border-t border-line px-4 py-3 text-[12.5px] text-ink-3">Signing a device out can be done only on the laptop itself.</p>
      )}
    </Panel>
  );
}
