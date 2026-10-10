import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { encode } from 'uqr';
import { Check, Copy, ExternalLink, Laptop, Smartphone, Wifi } from 'lucide-react';
import type { AccessInfo } from '../../shared/types.ts';
import { api, ApiError, setCsrfToken } from '../lib/api.ts';
import { Button, Field, Input, Notice, cx } from './ui.tsx';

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
      className="rounded-lg bg-white p-1.5"
      shapeRendering="crispEdges"
    >
      <path d={d.path} fill="#111" />
    </svg>
  );
}

function ExtLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-ink underline-offset-4 hover:underline">
      {children}
      <ExternalLink className="size-3.5" aria-hidden />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

function ConfirmPassword({
  label,
  busy,
  onSubmit,
  onCancel,
}: {
  label: string;
  busy: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}) {
  const [pw, setPw] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(pw);
  };
  return (
    <form onSubmit={submit} className="mt-3 grid gap-3 rounded-xl border border-line bg-surface p-3">
      <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
      <Field label="Confirm with your password">
        {(p) => <Input {...p} type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required autoFocus />}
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

export function AccessSection({ onThisPc, onSessionChanged }: { onThisPc: boolean; onSessionChanged: () => void }) {
  const [access, setAccessState] = useState<AccessInfo | null>(null);
  const [confirm, setConfirm] = useState<'phone' | 'wifi' | 'passwordless' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; enableUrl?: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setAccessState(await api.access());
    } catch (err) {
      setError({ text: err instanceof ApiError ? err.message : 'Could not read access settings.' });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<{ csrfToken?: string } & Record<string, unknown>>, done: string) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const r = await fn();
      if (r.csrfToken) setCsrfToken(r.csrfToken);
      setConfirm(null);
      setNotice(r.passwordlessTurnedOff ? `${done} No-password mode was turned off, because other devices can now reach the dashboard.` : done);
      if (typeof r.warning === 'string' && r.warning) setNotice(`${done} Tailscale said: ${r.warning}`);
      await load();
      onSessionChanged();
    } catch (err) {
      if (err instanceof ApiError) {
        const enableUrl = typeof err.data.enableUrl === 'string' ? err.data.enableUrl : null;
        setError({ text: err.message, enableUrl });
      } else setError({ text: 'Something went wrong.' });
    } finally {
      setBusy(null);
    }
  };

  if (!access) return <p className="text-[13px] text-ink-3">{error ? error.text : 'Loading…'}</p>;

  const ts = access.tailscale;
  const phone = access.phone;
  const phoneOnTailnet = ts.peerOses.some((os) => /ios|android/i.test(os));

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
      {error && (
        <Notice tone="error">
          {error.text}
          {error.enableUrl && (
            <span className="mt-2 block">
              <ExtLink href={error.enableUrl}>Turn on Tailscale Serve for your tailnet</ExtLink>
            </span>
          )}
        </Notice>
      )}
      {notice && <Notice tone="success">{notice}</Notice>}

      {/* Phone access */}
      <div className="rounded-xl border border-line bg-surface-2 p-4" data-testid="phone-access">
        <div className="flex items-center gap-2.5">
          <Smartphone className="size-4 text-ink-3" aria-hidden />
          <div className="text-[14px] font-semibold text-ink">Phone access</div>
          <span
            className={cx(
              'ml-auto rounded-full border border-line px-2 py-px text-[12px] font-medium',
              phone.enabled ? 'text-ink' : 'text-ink-3',
            )}
          >
            {phone.enabled ? 'On' : 'Off'}
          </span>
        </div>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
          Opens this dashboard on your own phone through Tailscale, a free private network for your devices. Nothing is opened
          to the internet or your Wi-Fi, traffic is encrypted, and a password is always required.
        </p>

        {phone.cleanupPending && !phone.enabled && (
          <div className="mt-3 rounded-lg border border-line-strong bg-surface p-3 text-[13px] text-ink-2" role="status">
            Phone access is off here, but Tailscale didn't confirm removing its forward. The dashboard already refuses phone
            requests.
            {onThisPc && (
              <div className="mt-2">
                <Button size="sm" busy={busy === 'phone-cleanup'} onClick={() => void run('phone-cleanup', () => api.setPhoneAccess(false), 'Tailscale forward removed.')}>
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
                <div className="mt-1 flex items-center gap-2">
                  <code className="min-w-0 truncate rounded bg-surface-3 px-2 py-1 text-[12.5px] text-ink">{phone.url}</code>
                  <Button size="sm" variant="ghost" onClick={() => void copy()} icon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}>
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
              </div>
              <ol className="list-decimal space-y-1 pl-5 leading-relaxed">
                <li>Install the Tailscale app on your phone and sign in with the same account as this laptop.</li>
                <li>Scan the code or open the address in your phone's browser.</li>
                <li>Sign in with your dashboard password.</li>
              </ol>
              {!phoneOnTailnet && <p className="text-ink-3">No phone has joined your tailnet yet.</p>}
              {phone.scheme === 'http' && (
                <p className="text-ink-3">
                  Uses http inside your tailnet because HTTPS certificates are off for it; Tailscale still encrypts the
                  connection.
                </p>
              )}
              {onThisPc ? (
                <Button size="sm" variant="danger" busy={busy === 'phone-off'} onClick={() => void run('phone-off', () => api.setPhoneAccess(false), 'Phone access is off.')}>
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
            {!onThisPc ? (
              <p className="mt-3 text-[13px] text-ink-3">Phone access can be turned on or off only on the laptop itself.</p>
            ) : confirm === 'phone' ? (
              <ConfirmPassword
                label="Turn on phone access"
                busy={busy === 'phone-on'}
                onCancel={() => setConfirm(null)}
                onSubmit={(pw) => void run('phone-on', () => api.setPhoneAccess(true, pw), 'Phone access is on.')}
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
          <span className={cx('ml-auto rounded-full border border-line px-2 py-px text-[12px] font-medium', access.wifi.enabled ? 'text-ink' : 'text-ink-3')}>
            {access.wifi.enabled ? 'On' : 'Off'}
          </span>
        </div>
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
                <code className="mt-1 inline-block rounded bg-surface-3 px-2 py-1 text-[12.5px] text-ink">{access.wifi.url}</code>
              </div>
              <ol className="list-decimal space-y-1 pl-5 leading-relaxed">
                <li>Connect the phone to the same Wi-Fi, then scan the code or type the address.</li>
                <li>
                  The phone warns that the certificate isn't trusted, because this laptop made it itself. Check that the certificate's
                  SHA-256 fingerprint starts with <span className="font-medium text-ink">{(access.wifi.fingerprint ?? '').slice(0, 23)}</span>, then
                  choose to continue (on Android: Advanced, then Proceed).
                </li>
                <li>Sign in with your dashboard password.</li>
              </ol>
              <p className="text-ink-3">
                If Windows asked whether to allow Node.js on networks, choose Private networks. If the phone can't connect, make sure this
                Wi-Fi is set as a private network in Windows settings.
              </p>
              {onThisPc ? (
                <Button size="sm" variant="danger" busy={busy === 'wifi-off'} onClick={() => void run('wifi-off', () => api.setWifiAccess(false), 'Home Wi-Fi access is off.')}>
                  Turn off Wi-Fi access
                </Button>
              ) : (
                <p className="text-ink-3">Wi-Fi access can be turned on or off only on the laptop itself.</p>
              )}
            </div>
          </div>
        ) : !onThisPc ? (
          <p className="mt-3 text-[13px] text-ink-3">Wi-Fi access can be turned on or off only on the laptop itself.</p>
        ) : confirm === 'wifi' ? (
          <ConfirmPassword
            label="Turn on Wi-Fi access"
            busy={busy === 'wifi-on'}
            onCancel={() => setConfirm(null)}
            onSubmit={(pw) => void run('wifi-on', () => api.setWifiAccess(true, pw), 'Home Wi-Fi access is on.')}
          />
        ) : (
          <Button className="mt-3" size="sm" onClick={() => setConfirm('wifi')}>
            Turn on Wi-Fi access
          </Button>
        )}
      </div>

      {/* No password on this PC */}
      <div className="rounded-xl border border-line bg-surface-2 p-4" data-testid="passwordless">
        <div className="flex items-center gap-2.5">
          <Laptop className="size-4 text-ink-3" aria-hidden />
          <div className="text-[14px] font-semibold text-ink">No password on this laptop</div>
          <span className={cx('ml-auto rounded-full border border-line px-2 py-px text-[12px] font-medium', access.passwordless ? 'text-ink' : 'text-ink-3')}>
            {access.passwordless ? 'On' : 'Off'}
          </span>
        </div>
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
            onClick={() => void run('pwless-off', () => api.setPasswordless(false), 'The dashboard asks for a password again.')}
          >
            Require a password again
          </Button>
        ) : !onThisPc ? (
          <p className="mt-3 text-[13px] text-ink-3">This can only be turned on from the laptop itself.</p>
        ) : confirm === 'passwordless' ? (
          <ConfirmPassword
            label="Turn off the password here"
            busy={busy === 'pwless-on'}
            onCancel={() => setConfirm(null)}
            onSubmit={(pw) => void run('pwless-on', () => api.setPasswordless(true, pw), 'From now on, opening the dashboard from the icon on this laptop skips the password.')}
          />
        ) : (
          <Button className="mt-3" size="sm" onClick={() => setConfirm('passwordless')}>
            Don't ask for a password on this laptop
          </Button>
        )}
      </div>
    </div>
  );
}
