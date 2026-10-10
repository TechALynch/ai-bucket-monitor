import { useCallback, useEffect, useState } from 'react';
import { Tooltip } from 'radix-ui';
import type { SessionInfo } from '../shared/types.ts';
import { api, ApiError, onUnauthorized, setCsrfToken } from './lib/api.ts';
import { LoginScreen, SetupScreen } from './pages/AuthScreen.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { AppMark } from './components/Header.tsx';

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
  | { kind: 'app'; passwordless: boolean; onThisPc: boolean };

export function App() {
  const [view, setView] = useState<View>({ kind: 'loading' });

  const check = useCallback(async () => {
    try {
      let s: SessionInfo = await api.session();
      if (!s.authenticated && s.passwordlessAvailable) {
        const token = takeLocalToken();
        if (token) {
          try {
            await api.signInLocal(token);
            s = await api.session();
          } catch {
            /* expired or already used: fall back to the sign-in screen */
          }
        }
      }
      setCsrfToken(s.csrfToken);
      setView(
        s.setupRequired
          ? { kind: 'setup' }
          : s.authenticated
            ? { kind: 'app', passwordless: Boolean(s.passwordless), onThisPc: Boolean(s.onThisPc) }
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

  useEffect(() => {
    document.title = view.kind === 'app' ? 'AI Bucket Monitor' : view.kind === 'setup' ? 'Set up · AI Bucket Monitor' : 'Sign in · AI Bucket Monitor';
  }, [view.kind]);

  return (
    <Tooltip.Provider delayDuration={250}>
      {view.kind === 'loading' && (
        <div className="flex min-h-screen items-center justify-center" aria-busy>
          <AppMark size={44} />
        </div>
      )}
      {view.kind === 'offline' && (
        <main className="flex min-h-screen items-center justify-center px-4">
          <div className="card max-w-md p-6 text-center">
            <h1 className="text-[18px] font-semibold text-ink">The dashboard server isn't responding</h1>
            <p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">
              {view.message} Start it again with "AI Bucket Monitor.cmd" in the app folder, then reload this page.
            </p>
            <button type="button" onClick={() => void check()} className="mt-4 text-[13.5px] font-medium text-ink underline underline-offset-4">
              Try again
            </button>
          </div>
        </main>
      )}
      {view.kind === 'setup' && <SetupScreen onDone={() => void check()} />}
      {view.kind === 'login' && <LoginScreen expired={view.expired} passwordlessAvailable={view.passwordlessAvailable} onDone={() => void check()} />}
      {view.kind === 'app' && (
        <Dashboard
          passwordless={view.passwordless}
          onThisPc={view.onThisPc}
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
