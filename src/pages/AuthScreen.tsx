import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, Gauge, Lock, Monitor, Smartphone } from 'lucide-react';
import { AppMark } from '../components/Header.tsx';
import { Button, Field, Input, Notice } from '../components/ui.tsx';
import { api, ApiError, setCsrfToken } from '../lib/api.ts';
import { fieldValue } from '../lib/form.ts';

const REMEMBER_KEY = 'abm.remember';
function readRemember(): boolean {
  try {
    return localStorage.getItem(REMEMBER_KEY) === '1';
  } catch {
    return false;
  }
}
function saveRemember(value: boolean) {
  try {
    localStorage.setItem(REMEMBER_KEY, value ? '1' : '0');
  } catch {
    /* storage unavailable */
  }
}

function readSetupCodeFromHash(): string {
  const m = window.location.hash.match(/setup=([A-Za-z0-9_-]+)/);
  return m ? m[1]! : '';
}

function Highlights() {
  const items = [
    { Icon: Gauge, text: 'Shows how much of your Claude, ChatGPT (Codex), Gemini and Grok limits you have used, and when each one resets.' },
    { Icon: Monitor, text: 'Runs only on this PC. It reads what each provider’s own tools report and never sees your provider passwords.' },
    { Icon: Smartphone, text: 'Afterwards, each provider shows on the dashboard. If one needs a step, its card or a short checklist says what to do. Phone access is optional and off until you turn it on.' },
  ];
  return (
    <ul className="mb-6 grid gap-3" aria-label="What this app does">
      {items.map(({ Icon, text }) => (
        <li key={text} className="flex items-start gap-3 text-[13.5px] leading-snug text-ink-2">
          <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-2 text-ink-3">
            <Icon className="size-4" aria-hidden />
          </span>
          {text}
        </li>
      ))}
    </ul>
  );
}

function Shell({
  title,
  subtitle,
  children,
  intro,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  intro?: React.ReactNode;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-8 flex items-center gap-3">
          <AppMark size={40} />
          <div>
            <div className="t-wordmark text-[20px] leading-tight text-ink">AI Bucket Monitor</div>
            <div className="text-[13px] text-ink-3">Your AI subscriptions. One place.</div>
          </div>
        </div>
        <div className="card p-6 sm:p-7">
          <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-ink">{title}</h1>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-3">{subtitle}</p>
          <div className="mt-6">
            {intro}
            {children}
          </div>
        </div>
        <p className="mt-5 flex items-center justify-center gap-1.5 text-[12.5px] text-ink-3">
          <Lock className="size-3.5" aria-hidden />
          Runs only on this PC. Nothing is sent to any analytics service.
        </p>
      </div>
    </main>
  );
}

function PasswordInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input {...props} type={show ? 'text' : 'password'} className="pr-10" />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className="absolute right-1 top-1 inline-flex size-8 items-center justify-center rounded-md text-ink-3 hover:text-ink"
        aria-label={show ? 'Hide password' : 'Show password'}
        aria-pressed={show}
      >
        {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

export function SetupScreen({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState(readSetupCodeFromHash);
  const [codeFromLink] = useState(() => Boolean(readSetupCodeFromHash()));
  const showCodeField = !codeFromLink || !code;
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Remove the one-time code from the address bar right away, and accept a setup link
    // opened later in this same tab.
    const consume = () => {
      const fromHash = readSetupCodeFromHash();
      if (fromHash) setCode(fromHash);
      if (window.location.hash) history.replaceState(null, '', window.location.pathname);
    };
    consume();
    window.addEventListener('hashchange', consume);
    return () => window.removeEventListener('hashchange', consume);
  }, []);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const form = e.currentTarget;
    const pw = fieldValue(form, 'password', password);
    if (pw !== fieldValue(form, 'confirmPassword', confirm)) return setError("The passwords don't match.");
    setBusy(true);
    try {
      const r = await api.setup(fieldValue(form, 'setupCode', code).trim(), pw);
      setCsrfToken(r.csrfToken);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Setup failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell
      title="Create your admin password"
      subtitle='Welcome. This password protects your dashboard. You will sign in as "admin". It is kept on this PC only, scrambled so that it cannot be read back.'
      intro={<Highlights />}
    >
      <form onSubmit={submit} className="grid gap-4">
        <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
        {showCodeField && (
          <Field label="Setup code" hint="You do not need this when you open the page from the AI Bucket Monitor icon. Otherwise it is shown in the launcher window, and saved as setup-code.txt in %LOCALAPPDATA%\AIBucketMonitor.">
            {(p) => <Input {...p} name="setupCode" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" required spellCheck={false} />}
          </Field>
        )}
        <Field label="Password" hint="At least 10 characters. A short phrase works well.">
          {(p) => <PasswordInput {...p} name="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} autoFocus />}
        </Field>
        <Field label="Confirm password">
          {(p) => <PasswordInput {...p} name="confirmPassword" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />}
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        <Button type="submit" variant="primary" busy={busy} className="mt-1">
          Create password and continue
        </Button>
      </form>
    </Shell>
  );
}

export function LoginScreen({ onDone, expired, passwordlessAvailable }: { onDone: () => void; expired?: boolean; passwordlessAvailable?: boolean }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(() => readRemember());
  const [, force] = useState(0);

  useEffect(() => {
    if (!lockedUntil) return;
    const id = window.setInterval(() => {
      if (Date.now() >= lockedUntil) {
        setLockedUntil(null);
        setError(null);
      }
      force((n) => n + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [lockedUntil]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const form = e.currentTarget;
    setBusy(true);
    try {
      saveRemember(remember);
      const r = await api.login(fieldValue(form, 'username', username), fieldValue(form, 'password', password), remember);
      setCsrfToken(r.csrfToken);
      onDone();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429 && typeof err.data.retryAfterSeconds === 'number') {
          setLockedUntil(Date.now() + err.data.retryAfterSeconds * 1000);
        }
        const left = err.data.attemptsLeft;
        setError(typeof left === 'number' && left > 0 && left <= 3 ? `${err.message} ${left} attempt${left === 1 ? '' : 's'} left before a short lockout.` : err.message);
      } else {
        setError('Sign-in failed.');
      }
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  const secondsLeft = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000)) : 0;

  return (
    <Shell title="Sign in" subtitle="Enter the admin password you created for this dashboard.">
      <form onSubmit={submit} className="grid gap-4">
        {passwordlessAvailable ? (
          <Notice>
            No password is needed on this laptop: open the dashboard from the AI Bucket Monitor icon, or type /aiusage in Claude Code.
            {expired ? " This window's sign-in has ended." : ''}
          </Notice>
        ) : (
          expired && <Notice>Your session ended. Sign in again to continue.</Notice>
        )}
        <Field label="Username">
          {(p) => <Input {...p} name="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required spellCheck={false} />}
        </Field>
        <Field label="Password">
          {(p) => <PasswordInput {...p} name="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />}
        </Field>
        <label className="flex cursor-pointer items-center gap-2.5 text-[13.5px] text-ink-2">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="size-4 accent-[var(--ok)]"
          />
          Keep me signed in for 30 days
        </label>
        {error && <Notice tone="error">{lockedUntil ? `Too many attempts. Try again in ${secondsLeft} seconds.` : error}</Notice>}
        <Button type="submit" variant="primary" busy={busy} disabled={Boolean(lockedUntil)} className="mt-1">
          Sign in
        </Button>
        <details className="text-[13px] text-ink-3">
          <summary className="cursor-pointer select-none hover:text-ink-2">Forgot your password?</summary>
          <div className="mt-2 space-y-2 leading-relaxed">
            <p>
              On the laptop that runs the dashboard, choose <span className="font-medium text-ink-2">Reset admin password</span> in
              the Start menu (in a copy run from source, double-click{' '}
              <span className="font-medium text-ink-2">Reset Admin Password.cmd</span> in its folder). It offers three choices:
            </p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>set a new password (signs out every browser),</li>
              <li>use no password on that laptop (other devices still need one),</li>
              <li>clear a lockout after too many attempts.</li>
            </ol>
          </div>
        </details>
      </form>
    </Shell>
  );
}
