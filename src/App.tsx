import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ServerOff } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import type { SessionInfo } from '../shared/types.ts';
import { api, ApiError, onUnauthorized, setCsrfToken } from './lib/api.ts';
import { LoginScreen, SetupScreen } from './pages/AuthScreen.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { AppMark } from './components/Header.tsx';
import { Button } from './components/ui.tsx';

// In no-password mode the launcher opens the dashboard with #local=<link>, a single-use sign-in
// link it got from the server with the token in the owner's data folder. It is kept only until
// this tab has used it.
const LOCAL_TOKEN_KEY = 'abm.localToken';
function takeLocalTokenFromUrl(): void {
  const m = window.location.hash.match(/local=([A-Za-z0-9_-]+)/);
  if (!m) return;
  try {
    sessionStorage.setItem(LOCAL_TOKEN_KEY, m[1]!);
  } catch {
    /* storage unavailable */
  }
  history.replaceState(null, '', window.location.pathname);
}
/** Returns the pending sign-in link once, and forgets it: links are single-use. */
function takeLocalToken(): string | null {
  try {
    const token = sessionStorage.getItem(LOCAL_TOKEN_KEY);
    sessionStorage.removeItem(LOCAL_TOKEN_KEY);
    return token;
  } catch {
    return null;
  }
}
takeLocalTokenFromUrl();

type View =
  | { kind: 'loading' }
  | { kind: 'offline'; message: string }
  | { kind: 'setup' }
  | { kind: 'login'; expired?: boolean; passwordlessAvailable?: boolean }
  | { kind: 'app'; passwordless: boolean; onThisPc: boolean; canEdit: boolean };

export function App() {
  const [view, setView] = useState<View>({ kind: 'loading' });

  const check = useCallback(async () => {
    try {
      let s: SessionInfo = await api.session();
      if (!s.authenticated && s.passwordlessAvailable) {
        const token = takeLocalToken();
        if (token) {
          try {
            const r = await api.signInLocal(token);
            setCsrfToken(r.csrfToken);
            s = await api.session();
          } catch {
            /* expired or already used: fall back to the sign-in screen */
          }
        }
      }
      setView(
        s.setupRequired
          ? { kind: 'setup' }
          : s.authenticated
            ? {
                kind: 'app',
                passwordless: Boolean(s.passwordless),
                onThisPc: Boolean(s.onThisPc),
                // Other devices are view-only unless the owner allowed changes; a server that says nothing allows them.
                canEdit: s.canEdit ?? true,
              }
            : { kind: 'login', passwordlessAvailable: Boolean(s.passwordlessAvailable) },
      );
      return s;
    } catch (err) {
      setView({ kind: 'offline', message: err instanceof ApiError ? err.message : 'Cannot reach the local server.' });
      return null;
    }
  }, []);

  useEffect(() => {
    void check();
    return onUnauthorized(() => {
      setCsrfToken(null);
      // A pending launcher link signs this PC straight back in; otherwise the sign-in screen
      // explains how to reopen the dashboard without a password.
      void check().then((s) => {
        if (s && !s.authenticated && !s.setupRequired) setView({ kind: 'login', expired: true, passwordlessAvailable: Boolean(s.passwordlessAvailable) });
      });
    });
  }, [check]);

  // Keep what this device is allowed to do current: the owner may turn changes from other devices
  // on or off while this page is open. Failures here are ignored (the dashboard reports its own).
  const inApp = view.kind === 'app';
  useEffect(() => {
    if (!inApp) return;
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const s = await api.session();
        if (!s.authenticated) {
          void check();
          return;
        }
        const canEdit = s.canEdit ?? true;
        setView((v) => (v.kind === 'app' && v.canEdit !== canEdit ? { ...v, canEdit } : v));
      } catch {
        /* offline for a moment: nothing to change */
      }
    };
    const id = window.setInterval(() => void refresh(), 60_000);
    const onVisible = () => void refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [inApp, check]);

  // Inside the app the dashboard names the active view in the title itself.
  useEffect(() => {
    if (view.kind === 'app') return;
    document.title =
      view.kind === 'setup'
        ? 'Set up · AI Bucket Monitor'
        : view.kind === 'login'
          ? 'Sign in · AI Bucket Monitor'
          : 'AI Bucket Monitor';
  }, [view.kind]);

  return (
    <Tooltip.Provider delayDuration={250}>
      {view.kind === 'loading' && (
        <div className="flex min-h-screen items-center justify-center" aria-busy role="status">
          <AppMark size={44} />
          <span className="sr-only">Loading the dashboard</span>
        </div>
      )}
      {view.kind === 'offline' && (
        <main className="flex min-h-screen items-center justify-center px-4">
          <div className="card max-w-md p-6 text-center" role="alert">
            <span className="mx-auto inline-flex size-11 items-center justify-center rounded-full border border-line bg-surface-2 text-ink-3">
              <ServerOff className="size-5" aria-hidden />
            </span>
            <h1 className="t-title mt-4">The dashboard server isn&apos;t responding</h1>
            <p className="t-body mt-2">
              {view.message} Start it again with &quot;AI Bucket Monitor.cmd&quot; in the app folder, then try again.
            </p>
            <Button className="mt-5" variant="primary" icon={<RefreshCw className="size-4" aria-hidden />} onClick={() => void check()}>
              Try again
            </Button>
          </div>
        </main>
      )}
      {view.kind === 'setup' && <SetupScreen onDone={() => void check()} />}
      {view.kind === 'login' && <LoginScreen expired={view.expired} passwordlessAvailable={view.passwordlessAvailable} onDone={() => void check()} />}
      {view.kind === 'app' && (
        <Dashboard
          passwordless={view.passwordless}
          onThisPc={view.onThisPc}
          canEdit={view.canEdit}
          onSessionChanged={() => void check()}
          onLogout={() => {
            setCsrfToken(null);
            void check();
          }}
        />
      )}
    </Tooltip.Provider>
  );
}
