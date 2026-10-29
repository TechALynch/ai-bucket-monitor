import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { encode } from 'uqr';
import { Check, Copy, Laptop, RefreshCw, ShieldAlert, Smartphone, TriangleAlert, Wifi } from 'lucide-react';
import type { AccessInfo } from '../../shared/types.ts';
import { api, ApiError, setCsrfToken } from '../lib/api.ts';
import { fieldValue } from '../lib/form.ts';
import { settingsApi } from '../lib/settingsApi.ts';
import { AccountSection } from './settings/AccountSection.tsx';
import { DevicesList } from './settings/DevicesList.tsx';
import { ExtLink, GroupLabel, ReadOnlyHint, StatePill, SwitchRow } from './settings/primitives.tsx';
import { Button, Field, Input, Notice, ProgressBar, cx } from './ui.tsx';

/** A QR code drawn as one SVG path in the text color, so it suits both themes. */
function QrCode({ value, size = 168 }: { value: string; size?: number }) {
  const d = useMemo(() => {
    const qr = encode(value, { border: 1 });
    let path = '';
    qr.data.forEach((row, y) =>
      row.forEach((on, x) => {
        if (on) path += `M${x},${y}h1v1h-1z`;
      }),
    );
    return { path, n: qr.size };
  }, [value]);
  return (
    <svg
      viewBox={`0 0 ${d.n} ${d.n}`}
      width={size}
      height={size}
      role="img"
      aria-label={`QR code for ${value}`}
      className="max-w-full rounded-lg bg-white p-1.5"
      shapeRendering="crispEdges"
    >
      <path d={d.path} fill="#111" />
    </svg>
  );
}

function ConfirmPassword({
  label,
  note,
  busy,
  onSubmit,
  onCancel,
}: {
  label: string;
  /** What happens next that the person should know before confirming. */
  note?: string;
  busy: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}) {
  const [pw, setPw] = useState('');
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    onSubmit(fieldValue(e.currentTarget, 'currentPassword', pw));
  };
  return (
    <form onSubmit={submit} className="mt-3 grid gap-3 rounded-xl border border-line bg-surface p-3">
      <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
      {note && <p className="text-[12.5px] leading-snug text-ink-2">{note}</p>}
      <Field label="Confirm with your password">
        {(p) => <Input {...p} name="currentPassword" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required autoFocus />}
      </Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" busy={busy}>
          {label}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

type Where = 'phone' | 'wifi' | 'passwordless' | 'remote';

/** Shown when Tailscale is running but whether Funnel is on couldn't be checked. */
export function FunnelUnknownNotice() {
  return (
    <div
      role="status"
      data-testid="funnel-unknown"
      className="flex gap-3 rounded-xl border border-[color-mix(in_oklab,var(--warn)_45%,transparent)] bg-[color-mix(in_oklab,var(--warn)_10%,transparent)] p-4"
    >
      <ShieldAlert className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
      <div className="min-w-0 text-[13.5px] leading-relaxed text-ink">
        <p className="font-semibold">Couldn't check whether Tailscale Funnel is on.</p>
        <p className="mt-1 text-ink-2">
          Funnel would put this dashboard on the public internet. To check, run{' '}
          <code className="rounded bg-surface-3 px-1.5 py-0.5 text-[12.5px]">tailscale serve status</code> in a terminal on this PC: it should not
          mention Funnel. The check runs again each time you open Settings.
        </p>
      </div>
    </div>
  );
}

/** Shown when Tailscale reports Funnel (public internet exposure) for this dashboard. */
export function FunnelWarning() {
  return (
    <div
      role="alert"
      data-testid="funnel-warning"
      className="flex gap-3 rounded-xl border-2 border-crit bg-[color-mix(in_oklab,var(--crit)_12%,transparent)] p-4"
    >
      <ShieldAlert className="mt-0.5 size-5 shrink-0 text-crit" aria-hidden />
      <div className="min-w-0 text-[13.5px] leading-relaxed text-ink">
        <p className="font-semibold">Tailscale Funnel is exposing this dashboard to the whole internet.</p>
        <p className="mt-1">
          Turn it off in Tailscale: <code className="rounded bg-surface-3 px-1.5 py-0.5 text-[12.5px]">tailscale funnel reset</code>
        </p>
        <p className="mt-1 text-ink-2">
          Run that in a terminal on this PC. The dashboard is meant for your own devices only, and this app does not change Tailscale for you.
        </p>
      </div>
    </div>
  );
}

/** Shown while the phone is asked to answer over Tailscale, instead of an old result. */
export function PhoneChecking({ className }: { className?: string }) {
  return (
    <div className={cx('space-y-2', className)} data-testid="phone-checking" role="status">
      <p className="text-ink-2">Checking your phone's connection: waiting for it to answer over Tailscale (up to a few seconds)…</p>
      <ProgressBar label="Checking your phone's connection" className="max-w-[320px]" />
    </div>
  );
}

/** Asks Tailscale again whether a phone is connected, and says when it last asked. */
function PhoneCheckButton({ check, onCheck }: { check: { busy: boolean; at: Date | null }; onCheck: () => void }) {
  return (
    <span className="mt-2 inline-flex flex-wrap items-center gap-2" data-testid="phone-check">
      <Button size="sm" busy={check.busy} icon={<RefreshCw className="size-3.5" aria-hidden />} onClick={onCheck}>
        Check again
      </Button>
      {check.at && !check.busy && (
        <span className="text-[12px] text-ink-3" aria-live="polite">
          Checked at {check.at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
        </span>
      )}
    </span>
  );
}

export function AccessSection({
  access,
  loadError,
  onReload,
  onThisPc,
  canEdit,
  onSessionChanged,
  now,
}: {
  access: AccessInfo | null;
  loadError: string | null;
  /** `fresh`: ask Tailscale again now (the "Check again" button). */
  onReload: (fresh?: boolean) => Promise<void>;
  onThisPc: boolean;
  canEdit: boolean;
  onSessionChanged: () => void;
  now: Date;
}) {
  const [confirm, setConfirm] = useState<'phone' | 'wifi' | 'passwordless' | 'remote' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Results show inside the card they belong to, so they are never scrolled out of sight.
  const [feedback, setFeedback] = useState<{ where: Where; tone: 'error' | 'success'; text: string; enableUrl?: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [devicesKey, setDevicesKey] = useState(0);
  // The password typed to turn phone access on, kept in this page's memory only while Tailscale is
  // waiting for the owner's one-time approval, so the dashboard can carry on by itself afterwards.
  const [pendingPassword, setPendingPassword] = useState<string | null>(null);
  const autoTried = useRef(false);
  // "Check again" for the phone's Tailscale connection: busy while asking the phone to answer (a few
  // seconds), then when it last asked. Nothing is shown as connected until the phone has answered.
  const [phoneCheck, setPhoneCheck] = useState<{ busy: boolean; at: Date | null }>({ busy: false, at: null });
  const checkPhone = async () => {
    setPhoneCheck((s) => ({ ...s, busy: true }));
    try {
      await onReload(true);
    } finally {
      setPhoneCheck({ busy: false, at: new Date() });
    }
  };

  // Everything here changes how this PC is exposed, so it needs the laptop itself.
  const laptop = onThisPc && canEdit;

  const run = async (where: Where, key: string, fn: () => Promise<{ csrfToken?: string } & Record<string, unknown>>, done: string) => {
    setBusy(key);
    setFeedback(null);
    try {
      const r = await fn();
      if (r.csrfToken) setCsrfToken(r.csrfToken);
      setConfirm(null);
      if (key === 'phone-on') setPendingPassword(null);
      let text = r.passwordlessTurnedOff ? `${done} No-password mode was turned off, because other devices can now reach the dashboard.` : done;
      if (typeof r.warning === 'string' && r.warning) text = `${done} Tailscale said: ${r.warning}`;
      setFeedback({ where, tone: 'success', text });
      await onReload();
      setDevicesKey((k) => k + 1);
      onSessionChanged();
    } catch (err) {
      if (err instanceof ApiError) {
        const enableUrl = typeof err.data.enableUrl === 'string' ? err.data.enableUrl : null;
        if (key === 'phone-on' && !enableUrl) setPendingPassword(null);
        setFeedback({ where, tone: 'error', text: err.message, enableUrl });
      } else setFeedback({ where, tone: 'error', text: 'Something went wrong.' });
    } finally {
      setBusy(null);
    }
  };

  // Tailscale wants its owner to approve sharing once. While that is pending, check every few seconds
  // and carry on by itself as soon as Tailscale says it is ready.
  const waitingForTailscale = laptop && !access?.phone.enabled && feedback?.where === 'phone' && Boolean(feedback.enableUrl) && pendingPassword !== null;
  const runLatest = useRef(run);
  runLatest.current = run;
  useEffect(() => {
    if (!waitingForTailscale) return;
    const id = window.setInterval(() => void onReload(), 4000);
    return () => window.clearInterval(id);
  }, [waitingForTailscale, onReload]);
  const tailscaleReady = Boolean(access?.tailscale.httpsEnabled);
  // One automatic try per change from "not ready" to "ready". It must not depend on the message being
  // shown (trying clears it), or a Tailscale that is still not ready would be asked again and again.
  // Re-armed only by a reading that really says "not ready" (running, HTTPS off), not by a status
  // that briefly couldn't be read.
  const tailscaleNotReady = Boolean(access?.tailscale.running && !access.tailscale.httpsEnabled);
  useEffect(() => {
    if (tailscaleNotReady) autoTried.current = false;
  }, [tailscaleNotReady]);
  // The typed password is forgotten as soon as that wait is over, however it ended.
  useEffect(() => {
    if (pendingPassword === null || busy === 'phone-on') return;
    if (access?.phone.enabled || feedback?.where !== 'phone' || !feedback.enableUrl) setPendingPassword(null);
  }, [pendingPassword, busy, feedback, access?.phone.enabled]);
  useEffect(() => {
    if (!waitingForTailscale || !tailscaleReady || autoTried.current || busy || pendingPassword === null) return;
    autoTried.current = true; // one automatic try per approval; after that the button is the person's
    void runLatest.current('phone', 'phone-on', () => api.setPhoneAccess(true, pendingPassword), 'Phone access is on.');
  }, [waitingForTailscale, tailscaleReady, busy, pendingPassword]);

  // On this PC, ask the phone to answer as soon as the Access screen shows phone access on, so the
  // screen never shows Tailscale's lagging device list as "connected". Once per opening.
  const phoneEnabled = Boolean(access?.phone.enabled);
  const phoneJoined = Boolean(access?.tailscale.peerOses.some((os) => /ios|android/i.test(os)));
  const autoPhoneCheck = useRef(false);
  const checkPhoneLatest = useRef(checkPhone);
  checkPhoneLatest.current = checkPhone;
  useEffect(() => {
    if (!onThisPc || !phoneEnabled || !phoneJoined || autoPhoneCheck.current) return;
    autoPhoneCheck.current = true;
    void checkPhoneLatest.current();
  }, [onThisPc, phoneEnabled, phoneJoined]);

  const feedbackFor = (where: Where) =>
    feedback?.where === where ? (
      <div className="mt-3">
        <Notice tone={feedback.tone}>
          {feedback.text}
          {feedback.enableUrl && (
            <span className="mt-2 block" data-testid="tailscale-approval">
              <ExtLink href={feedback.enableUrl}>Turn on Tailscale Serve for your tailnet</ExtLink>
              <span className="mt-2 block text-ink-2">
                {ts?.account ? (
                  <>
                    This PC uses the Tailscale account <strong className="text-ink">{ts.account}</strong>. Approve it signed in as that account: a
                    browser signed in to a different Tailscale account (a GitHub login, for example) changes nothing here.
                  </>
                ) : (
                  'Sign in to the Tailscale account that owns this tailnet and approve it.'
                )}{' '}
                If that page doesn't offer it, open{' '}
                <ExtLink href="https://login.tailscale.com/admin/dns">your Tailscale DNS settings</ExtLink> and turn on HTTPS
                certificates there (MagicDNS has to be on).
              </span>
              {waitingForTailscale && (
                <span className="mt-2 block text-ink-2" data-testid="tailscale-waiting">
                  Waiting for Tailscale. This page checks every few seconds and turns on phone access by itself once it is ready.
                  <Button className="ml-2" size="sm" variant="ghost" onClick={() => void onReload()}>
                    Check now
                  </Button>
                </span>
              )}
            </span>
          )}
        </Notice>
      </div>
    ) : null;

  if (!access) return <p className="text-[13px] text-ink-3">{loadError ?? 'Loading…'}</p>;

  const ts = access.tailscale;
  const phone = access.phone;
  const phoneOnTailnet = ts.peerOses.some((os) => /ios|android/i.test(os));
  // Waiting for the phone's answer: until it comes, show neither "connected" nor "not connected".
  const phoneChecking = phoneOnTailnet && (phoneCheck.busy || (onThisPc && !ts.phonesVerified && !phoneCheck.at));
  const remoteReachable = phone.enabled || access.wifi.enabled;

  const copy = async () => {
    if (!phone.url) return;
    try {
      await navigator.clipboard.writeText(phone.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div className="grid gap-4">
      {ts.funnel && <FunnelWarning />}
      {!ts.funnel && ts.funnelUnknown && <FunnelUnknownNotice />}
      {!laptop && <ReadOnlyHint />}

      <GroupLabel id="access-reach">Reaching the dashboard from other devices</GroupLabel>

      {/* Phone access */}
      <div className="rounded-xl border border-line bg-surface-2 p-4" data-testid="phone-access">
        <div className="flex items-center gap-2.5">
          <Smartphone className="size-4 text-ink-3" aria-hidden />
          <div className="text-[14px] font-semibold text-ink">Phone access</div>
          <span className="ml-auto">
            <StatePill on={phone.enabled} />
          </span>
        </div>
        {feedbackFor('phone')}
        <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
          Opens this dashboard on your own phone through Tailscale, a free private network for your devices. Nothing is opened
          to the internet or your Wi-Fi, traffic is encrypted, and a password is always required.
        </p>

        {phone.cleanupPending && !phone.enabled && (
          <div className="mt-3 rounded-lg border border-line-strong bg-surface p-3 text-[13px] text-ink-2" role="status">
            Phone access is off here, but Tailscale didn't confirm removing its forward. The dashboard already refuses phone
            requests.
            {laptop && (
              <div className="mt-2">
                <Button size="sm" busy={busy === 'phone-cleanup'} onClick={() => void run('phone', 'phone-cleanup', () => api.setPhoneAccess(false), 'Tailscale forward removed.')}>
                  Try removing it again
                </Button>
              </div>
            )}
          </div>
        )}

        {!ts.installed ? (
          <p className="mt-3 text-[13px] text-ink-2">
            Tailscale isn't installed on this PC. <ExtLink href="https://tailscale.com/download">Get Tailscale</ExtLink>, sign in,
            then come back here.
          </p>
        ) : !ts.running ? (
          <p className="mt-3 text-[13px] text-ink-2">{ts.detail}</p>
        ) : phone.enabled && phone.url ? (
          <div className="mt-4 grid gap-4 sm:grid-cols-[auto_1fr] sm:items-start">
            <QrCode value={phone.url} />
            <div className="min-w-0 space-y-3 text-[13px] text-ink-2">
              <div>
                <div className="text-[12px] text-ink-3">Address for your phone</div>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <code className="min-w-0 max-w-full break-all rounded bg-surface-3 px-2 py-1 text-[12.5px] text-ink">{phone.url}</code>
                  <Button size="sm" variant="ghost" onClick={() => void copy()} icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}>
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
              </div>
              <ol className="list-decimal space-y-1 pl-5 leading-relaxed">
                <li>
                  Install the Tailscale app on your phone and sign in with the same account as this laptop
                  {ts.account ? (
                    <>
                      {' '}
                      (<span className="text-ink">{ts.account}</span>)
                    </>
                  ) : null}
                  .
                </li>
                <li>
                  Switch Tailscale on in that app, so it says Connected. The address opens only while it is on.
                </li>
                <li>Scan the code or open the address in your phone's browser.</li>
                <li>Sign in with your dashboard password.</li>
              </ol>
              {!phoneOnTailnet ? (
                <p className="text-ink-3">No phone has joined your tailnet yet.</p>
              ) : phoneChecking ? (
                <PhoneChecking />
              ) : ts.phonesOnline === 0 ? (
                <div data-testid="phone-offline">
                  <Notice tone="warning">
                    <div className="flex gap-2.5">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                      <div className="min-w-0">
                        <p className="font-semibold">Your phone isn't connected to Tailscale</p>
                        <p className="mt-0.5 text-ink-2">
                          No phone is connected to Tailscale right now, so the address won't open on it. Open the Tailscale app on your
                          phone and switch it on.
                        </p>
                        <PhoneCheckButton check={phoneCheck} onCheck={() => void checkPhone()} />
                      </div>
                    </div>
                  </Notice>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="phone-online">
                  <span className="inline-flex items-center gap-1.5 text-ink-2">
                    <Check className="size-4 text-ok" aria-hidden />
                    {ts.phonesOnline === 1 ? 'A phone is' : `${ts.phonesOnline} phones are`} connected to Tailscale right now.
                  </span>
                  <PhoneCheckButton check={phoneCheck} onCheck={() => void checkPhone()} />
                </div>
              )}
              <p className="text-ink-3" data-testid="phone-keep-connected">
                To have Tailscale reconnect by itself: on an iPhone, turn on VPN On Demand in the Tailscale app (tap your profile
                picture). On Android, set Settings → Apps → Tailscale → Battery to Unrestricted, and turn on Always-on VPN for Tailscale
                if your phone offers it (Settings → Network &amp; internet → VPN). Only one VPN can be on at a time, so another VPN app
                switches Tailscale off.
              </p>
              {phone.scheme === 'http' && (
                <p className="text-ink-3">
                  Uses http inside your tailnet because HTTPS certificates are off for it; Tailscale still encrypts the
                  connection.
                </p>
              )}
              {laptop ? (
                <Button size="sm" variant="danger" busy={busy === 'phone-off'} onClick={() => void run('phone', 'phone-off', () => api.setPhoneAccess(false), 'Phone access is off.')}>
                  Turn off phone access
                </Button>
              ) : (
                <p className="text-ink-3">Phone access can be turned on or off only on the laptop itself.</p>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-3">
            <p className="text-[13px] text-ink-3">
              This laptop on your tailnet: <span className="text-ink-2">{ts.dnsName ?? 'unknown'}</span>
            </p>
            {ts.account && (
              <p className="mt-1 text-[13px] text-ink-3" data-testid="tailscale-account">
                Tailscale account on this PC: <span className="text-ink-2">{ts.account}</span>. Your phone's Tailscale app has to be signed in to the
                same account.
              </p>
            )}
            {!laptop ? (
              <p className="mt-3 text-[13px] text-ink-3">Phone access can be turned on or off only on the laptop itself.</p>
            ) : confirm === 'phone' ? (
              <ConfirmPassword
                label="Turn on phone access"
                busy={busy === 'phone-on'}
                onCancel={() => {
                  setConfirm(null);
                  setPendingPassword(null);
                }}
                onSubmit={(pw) => {
                  setPendingPassword(pw);
                  // Already ready: this press is the try, so nothing else follows by itself.
                  autoTried.current = tailscaleReady;
                  void run('phone', 'phone-on', () => api.setPhoneAccess(true, pw), 'Phone access is on.');
                }}
              />
            ) : (
              <Button className="mt-3" size="sm" variant="primary" onClick={() => setConfirm('phone')}>
                Turn on phone access
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Home Wi-Fi */}
      <div className="rounded-xl border border-line bg-surface-2 p-4" data-testid="wifi-access">
        <div className="flex items-center gap-2.5">
          <Wifi className="size-4 text-ink-3" aria-hidden />
          <div className="text-[14px] font-semibold text-ink">Home Wi-Fi</div>
          <span className="ml-auto">
            <StatePill on={access.wifi.enabled} />
          </span>
        </div>
        {feedbackFor('wifi')}
        <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
          Opens the dashboard on phones and tablets connected to the same Wi-Fi as this laptop, with no extra app. The connection is
          encrypted (HTTPS) and a password is always required. It works only on that network; for anywhere else, use phone access above.
        </p>
        {access.wifi.enabled && access.wifi.url ? (
          <div className="mt-4 grid gap-4 sm:grid-cols-[auto_1fr] sm:items-start">
            <QrCode value={access.wifi.url} />
            <div className="min-w-0 space-y-3 text-[13px] text-ink-2">
              <div>
                <div className="text-[12px] text-ink-3">Address on your Wi-Fi</div>
                <code className="mt-1 inline-block max-w-full break-all rounded bg-surface-3 px-2 py-1 text-[12.5px] text-ink">{access.wifi.url}</code>
              </div>
              <ol className="list-decimal space-y-1 pl-5 leading-relaxed">
                <li>Connect the phone to the same Wi-Fi, then scan the code or type the address.</li>
                <li>
                  The phone warns that the certificate isn't trusted, because this laptop made it itself. Open the certificate's details
                  on that warning and check that its SHA-256 fingerprint is exactly{' '}
                  <span className="break-all font-mono text-[12px] font-medium text-ink" data-testid="wifi-fingerprint">
                    {access.wifi.fingerprint ?? ''}
                  </span>
                  . Only then choose to continue (on Android: Advanced, then Proceed). If it's different, stop: something else is answering
                  at that address.
                </li>
                <li>Sign in with your dashboard password.</li>
              </ol>
              <p className="text-ink-3">
                If Windows asked whether to allow Node.js on networks, choose Private networks. If the phone can't connect, make sure this
                Wi-Fi is set as a private network in Windows settings.
              </p>
              {laptop ? (
                <Button size="sm" variant="danger" busy={busy === 'wifi-off'} onClick={() => void run('wifi', 'wifi-off', () => api.setWifiAccess(false), 'Home Wi-Fi access is off.')}>
                  Turn off Wi-Fi access
                </Button>
              ) : (
                <p className="text-ink-3">Wi-Fi access can be turned on or off only on the laptop itself.</p>
              )}
            </div>
          </div>
        ) : !laptop ? (
          <p className="mt-3 text-[13px] text-ink-3">Wi-Fi access can be turned on or off only on the laptop itself.</p>
        ) : confirm === 'wifi' ? (
          <ConfirmPassword
            label="Turn on Wi-Fi access"
            note="Windows will then ask whether Node.js JavaScript Runtime, the engine this app runs on, may use networks. Allow Private networks only, not Public."
            busy={busy === 'wifi-on'}
            onCancel={() => setConfirm(null)}
            onSubmit={(pw) => void run('wifi', 'wifi-on', () => api.setWifiAccess(true, pw), 'Home Wi-Fi access is on.')}
          />
        ) : (
          <Button className="mt-3" size="sm" onClick={() => setConfirm('wifi')}>
            Turn on Wi-Fi access
          </Button>
        )}
      </div>

      {/* No password on this PC */}
      <GroupLabel id="access-laptop">On this laptop</GroupLabel>
      <div className="rounded-xl border border-line bg-surface-2 p-4" data-testid="passwordless">
        <div className="flex items-center gap-2.5">
          <Laptop className="size-4 text-ink-3" aria-hidden />
          <div className="text-[14px] font-semibold text-ink">No password on this laptop</div>
          <span className="ml-auto">
            <StatePill on={access.passwordless} />
          </span>
        </div>
        {feedbackFor('passwordless')}
        <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
          When you open the dashboard from the AI Bucket Monitor icon (or launcher) on this laptop, it signs you in without a
          password. Other devices, and other Windows accounts on this laptop, always need the password. Only turn this on if
          you're the only person who uses your Windows account.
        </p>
        {phone.enabled || access.wifi.enabled ? (
          <p className="mt-3 text-[13px] text-ink-3">Not available while phone or Wi-Fi access is on. A password is required whenever other devices can reach the dashboard.</p>
        ) : access.passwordless ? (
          <Button
            className="mt-3"
            size="sm"
            busy={busy === 'pwless-off'}
            onClick={() => void run('passwordless', 'pwless-off', () => api.setPasswordless(false), 'The dashboard asks for a password again.')}
          >
            Require a password again
          </Button>
        ) : !laptop ? (
          <p className="mt-3 text-[13px] text-ink-3">This can only be turned on from the laptop itself.</p>
        ) : confirm === 'passwordless' ? (
          <ConfirmPassword
            label="Turn off the password here"
            busy={busy === 'pwless-on'}
            onCancel={() => setConfirm(null)}
            onSubmit={(pw) => void run('passwordless', 'pwless-on', () => api.setPasswordless(true, pw), 'From now on, opening the dashboard from the icon on this laptop skips the password.')}
          />
        ) : (
          <Button className="mt-3" size="sm" onClick={() => setConfirm('passwordless')}>
            Don't ask for a password on this laptop
          </Button>
        )}
      </div>

      {/* What other devices may do */}
      <GroupLabel id="access-policy">What other devices can do</GroupLabel>
      <div className="rounded-xl border border-line bg-surface-2 p-4" data-testid="remote-edits">
        <SwitchRow
          label="Other devices can change things"
          description="Off by default: phones and other devices can look at the dashboard but not change anything. When on, a signed-in device can change settings and manual values."
          checked={access.remoteEdits}
          disabled={!laptop || busy === 'remote-off' || busy === 'remote-on'}
          testId="toggle-remote-edits"
          onChange={(v) => {
            if (v) {
              setConfirm('remote');
            } else {
              setConfirm(null);
              void run('remote', 'remote-off', () => settingsApi.setRemoteEdits(false), 'Other devices are view-only again.');
            }
          }}
        />
        {feedbackFor('remote')}
        {confirm === 'remote' && !access.remoteEdits && laptop && (
          <ConfirmPassword
            label="Allow changes from other devices"
            busy={busy === 'remote-on'}
            onCancel={() => setConfirm(null)}
            onSubmit={(pw) => void run('remote', 'remote-on', () => settingsApi.setRemoteEdits(true, pw), 'Other devices can now change settings and manual values.')}
          />
        )}
        <p className="mt-3 text-[13px] leading-relaxed text-ink-3">
          Accounts, providers, access settings, signing devices out and deleting history always stay on this PC, whatever this is
          set to.
          {!remoteReachable && ' No other device can reach the dashboard right now: turn on phone or Wi-Fi access first.'}
          {!laptop && ' Only the laptop itself can change this.'}
        </p>
      </div>

      <GroupLabel id="access-devices">Devices</GroupLabel>
      <DevicesList laptop={laptop} now={now} refreshKey={devicesKey} onChanged={onSessionChanged} />

      <GroupLabel id="access-account">Account</GroupLabel>
      <AccountSection laptop={laptop} />
    </div>
  );
}
