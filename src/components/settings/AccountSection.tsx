import { useState, type FormEvent } from 'react';
import { api, ApiError, setCsrfToken } from '../../lib/api.ts';
import { Button, Field, Input, Notice } from '../ui.tsx';

function PasswordForm() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (next !== confirm) return setError("The new passwords don't match.");
    setBusy(true);
    try {
      const r = await api.changePassword(current, next);
      setCsrfToken(r.csrfToken);
      setCurrent('');
      setNext('');
      setConfirm('');
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="grid gap-3" aria-label="Change password">
      <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
      <Field label="Current password">
        {(p) => <Input {...p} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />}
      </Field>
      <Field label="New password" hint="At least 10 characters. A short phrase works well.">
        {(p) => <Input {...p} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} />}
      </Field>
      <Field label="Confirm new password">
        {(p) => <Input {...p} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />}
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="success">Password changed. Other browsers have been signed out.</Notice>}
      <div>
        <Button type="submit" variant="primary" busy={busy}>
          Change password
        </Button>
      </div>
    </form>
  );
}

/** The dashboard password. Changing it signs every other browser out. */
export function AccountSection({ laptop }: { laptop: boolean }) {
  return (
    <div className="rounded-xl border border-line bg-surface-2 p-4" data-testid="account">
      <h4 className="text-[14px] font-semibold text-ink">Dashboard password</h4>
      <p className="mt-1 text-[13px] leading-relaxed text-ink-3">
        Username is "admin". Forgot it? On this laptop, choose "Reset admin password" in the Start menu (or, in a copy run
        from source, double-click "Reset Admin Password.cmd" in its folder).
      </p>
      <div className="mt-4">
        {laptop ? <PasswordForm /> : <p className="text-[13px] text-ink-3">The password can be changed only on the laptop itself.</p>}
      </div>
    </div>
  );
}
