// The engine behind the /aiusage Claude Code skill: opens the dashboard on this laptop, gives the
// link for your phone, or prints the current usage, straight from the running server.
//   node --disable-warning=ExperimentalWarning server/cli/aiusage.ts [open|phone|status|start|stop|wifi|wifi-off]
//
// It talks only to the server on this PC, and only after the server proves it is the one this
// Windows account started (the same challenge the launcher uses).
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { renderUnicodeCompact } from 'uqr';
import type { Allowance, LocalSummary, ProviderSnapshot } from '../../shared/types.ts';
import { connectionLabel, formatAgo, formatAmount, formatDuration, formatPercent, formatWhen } from '../../src/lib/format.ts';
import { APP_ROOT, dataPaths, defaultDataRoot } from '../config.ts';
import { POWERSHELL, windowsPowerShellEnv } from '../lib/exec.ts';
import { stripControl } from '../settings.ts';

export const MODES = ['open', 'phone', 'status', 'start', 'stop', 'wifi', 'wifi-off'] as const;
export type Mode = (typeof MODES)[number];

const isWindows = process.platform === 'win32';
const paths = dataPaths(path.resolve(process.env.ABM_DATA_DIR || defaultDataRoot()));
const LOOPBACK_URL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/;

const out = (line = '') => process.stdout.write(line + '\n');

function readTrimmed(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

function serverUrl(): string {
  const written = readTrimmed(paths.urlFile);
  if (LOOPBACK_URL.test(written)) return written;
  return `http://127.0.0.1:${Number(process.env.ABM_PORT) || 4829}`;
}

/**
 * One-shot GET with no keep-alive (fetch would leave pooled sockets closing at exit, which can
 * crash Node on Windows). Resolves null when nothing is listening, and status 0 on a timeout.
 */
function getJson(url: string, headers: Record<string, string>, timeoutMs: number): Promise<{ status: number; body: unknown } | null> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers, agent: false, timeout: timeoutMs }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => (text += d));
      res.on('end', () => {
        let body: unknown = null;
        try {
          body = JSON.parse(text);
        } catch {
          body = null;
        }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (err: NodeJS.ErrnoException) =>
      err.message === 'timed out' ? resolve({ status: 0, body: null }) : err.code === 'ECONNREFUSED' ? resolve(null) : reject(err),
    );
  });
}

type ServerState =
  | { kind: 'ours'; url: string; token: string }
  | { kind: 'down'; url: string }
  | { kind: 'other'; url: string }
  /** Something accepted the connection but didn't answer in time. */
  | { kind: 'unresponsive'; url: string };

/** Is the dashboard running, and is it really ours? */
async function probe(): Promise<ServerState> {
  const url = serverUrl();
  const challenge = randomBytes(32).toString('hex');
  const res = await getJson(`${url}/api/health?challenge=${challenge}`, {}, 3000).catch(() => null);
  if (!res) return { kind: 'down', url };
  if (res.status === 0) return { kind: 'unresponsive', url };
  const body = (res.body ?? {}) as { app?: string; proof?: string };
  const token = readTrimmed(paths.shutdownToken);
  if (body.app !== 'ai-bucket-monitor' || !token) return { kind: 'other', url };
  const port = new URL(url).port || '80';
  const expected = createHmac('sha256', token).update(`abm-health:${port}:${challenge}`).digest('hex');
  return body.proof === expected ? { kind: 'ours', url, token } : { kind: 'other', url };
}

/** One-shot JSON POST to the local server (no keep-alive, like getJson). */
function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }, agent: false, timeout: timeoutMs },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (text += d));
        res.on('end', () => {
          let parsed: unknown = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('the dashboard took too long to answer')));
    req.on('error', reject);
    req.end(data);
  });
}

async function fetchSummary(state: { url: string; token: string }, tailscale = false): Promise<LocalSummary> {
  const res = await getJson(`${state.url}/api/internal/summary${tailscale ? '?tailscale=1' : ''}`, { 'x-shutdown-token': state.token }, 15000);
  if (!res) throw new Error('the dashboard stopped answering');
  if (res.status !== 200 || !res.body) throw new Error(`the dashboard answered ${res.status}`);
  return res.body as LocalSummary;
}

function runScript(script: string, args: string[], timeoutMs: number): { ok: boolean; output: string } {
  const r = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(APP_ROOT, 'scripts', script), ...args], {
    cwd: APP_ROOT,
    env: windowsPowerShellEnv(),
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
  });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.replace(/\r/g, '');
  return { ok: !r.error && r.status === 0, output: r.error ? `${output}\n${r.error.message}` : output };
}

const lastLines = (text: string, n = 6) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^-+$/.test(l) && l !== 'AI Bucket Monitor' && !/^Press Enter/i.test(l))
    .slice(-n)
    .join('\n');

/** Browser and Chrome profile the desktop icon uses, so /aiusage opens the dashboard the same way. */
function iconBrowser(): { browser: 'chrome' | 'default'; profile: string } {
  const script = [
    `$l = Join-Path ([Environment]::GetFolderPath('Desktop')) 'AI Bucket Monitor.lnk'`,
    `if (Test-Path -LiteralPath $l) { (New-Object -ComObject WScript.Shell).CreateShortcut($l).Arguments }`,
  ].join('\n');
  const r = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    env: windowsPowerShellEnv(),
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  const args = (r.stdout ?? '').trim();
  if (!args) return { browser: 'chrome', profile: '' };
  const profile = /\schrome\s+"([^"]*)"/.exec(args)?.[1] ?? '';
  return { browser: /\schrome\b/.test(args) ? 'chrome' : 'default', profile };
}

/** The launcher's -Port, so it works with the same server this command found. */
const portArgs = (url: string) => ['-Port', new URL(url).port || '4829'];

function startServer(url: string): { ok: boolean; output: string } {
  // First run may install dependencies and build the dashboard, so allow a few minutes.
  return runScript('Start-AIBucketMonitor.ps1', [...portArgs(url), '-NoBrowser', '-NoPause'], 5 * 60 * 1000);
}

// ---------- text summary ----------

function valueText(a: Allowance): string {
  if (a.status === 'unavailable' || a.status === 'unsupported') return `not available${a.reason ? ` (${a.reason})` : ''}`;
  const isBalance = a.windowType === 'balance' || (a.usedPercent === null && a.remaining !== null);
  if (isBalance) {
    if (a.remaining === null) return 'balance unknown';
    return `${formatAmount(a.remaining, a.unit)} left${a.total !== null ? ` of ${formatAmount(a.total, a.unit)}` : ''}`;
  }
  if (a.usedPercent === null) return 'usage unknown';
  const left =
    a.remainingPercent === null
      ? ''
      : a.unit === 'percent' || a.remaining === null
        ? `, ${formatPercent(a.remainingPercent)} left`
        : `, ${formatAmount(a.remaining, a.unit)} left of ${formatAmount(a.total, a.unit)}`;
  return `${formatPercent(a.usedPercent)} used${left}`;
}

function resetText(a: Allowance, now: Date): string {
  if (!a.resetsAt) return '';
  const ms = new Date(a.resetsAt).getTime() - now.getTime();
  if (a.status === 'expired' || ms <= 0) return ` · reset ${formatWhen(a.resetsAt, now)}`;
  const exhausted = a.usedPercent !== null && a.usedPercent >= 100;
  return ` · ${exhausted ? 'available again' : 'resets'} ${formatWhen(a.resetsAt, now)} (in ${formatDuration(ms)})`;
}

function tags(a: Allowance, fixtureMode: boolean): string {
  const t: string[] = [];
  if (a.status === 'stale') t.push('stale');
  if (a.status === 'expired') t.push('this window has reset since the last reading; waiting for a fresh one');
  if (a.verification === 'manual') t.push('manual entry');
  if (a.verification === 'fixture' && !fixtureMode) t.push('demo');
  return t.length ? ` [${t.join('; ')}]` : '';
}

export function formatProvider(p: ProviderSnapshot, now: Date, fixtureMode: boolean): string[] {
  // Everything printed here may come from a provider tool or from a value someone typed, and it
  // lands in a terminal or in Claude Code: control characters are never passed through.
  const lines = [stripControl(`${p.displayName}${p.plan ? ` (${p.plan})` : ''}: ${connectionLabel(p)}`)];
  if (p.connection === 'disabled') return lines;
  if (p.allowances.length === 0) {
    lines.push(`  ${stripControl(p.connectionDetail)}`);
    return lines;
  }
  for (const a of p.allowances) {
    const model = a.model && a.model !== a.label && a.model !== 'All models' ? ` (${a.model})` : '';
    const asOf = a.observedAt ? ` · as of ${formatAgo(a.observedAt, now)}` : '';
    lines.push(stripControl(`  ${a.label}${model}: ${valueText(a)}${resetText(a, now)}${asOf}${tags(a, fixtureMode)}`));
  }
  if (p.error) lines.push(stripControl(`  Latest refresh failed (${p.error}); showing the last known reading.`));
  return lines;
}

export function formatSummary(s: LocalSummary, url: string, now = new Date(), opts: { phoneLine?: boolean } = {}): string[] {
  const d = s.dashboard;
  const lines = [`AI Bucket Monitor is running at ${url}${d.fixtureMode ? ' — DEMO DATA: test fixtures, not your accounts' : ''}`];
  if (s.setupRequired) lines.push('First-time setup is not finished: open the dashboard on the laptop to create your password.');
  if (!d.monitoring.enabled) lines.push('Automatic checks are paused (Settings → Monitoring).');
  if (opts.phoneLine !== false) {
    lines.push(s.phone.enabled && s.phone.url ? `Phone: ${s.phone.url}` : 'Phone: phone access is off (turn it on from the laptop: Settings → Access).');
    if (s.wifi?.enabled && s.wifi.url) lines.push(`Home Wi-Fi: ${s.wifi.url}`);
  }
  lines.push('');
  for (const p of d.providers) lines.push(...formatProvider(p, now, d.fixtureMode));
  return lines;
}

export function formatWifi(s: LocalSummary): string[] {
  if (!s.wifi?.enabled || !s.wifi.url) return ['Home Wi-Fi access is off.'];
  return [
    `Home Wi-Fi link: ${s.wifi.url}`,
    'On a phone connected to the same Wi-Fi as this laptop:',
    '  1. Open the link (or scan the code below).',
    `  2. The phone warns that the certificate isn't trusted, because this laptop made it. Continue only if the certificate's SHA-256 fingerprint is exactly ${s.wifi.fingerprint ?? '(unknown)'} (Android: Advanced → Proceed; iPhone: Show Details → visit this website). If it is different, stop.`,
    '  3. Sign in with your dashboard password. Optional: Add to Home Screen for an app icon.',
    'If the phone still can\'t connect, the Wi-Fi may keep devices apart (common on guest or building networks), or Windows may be blocking Node.js on this network.',
    'Turn it off with /aiusage wifi-off, or in Settings → Access.',
    '',
    renderUnicodeCompact(s.wifi.url, { border: 1 }),
  ];
}

export function formatPhone(s: LocalSummary): string[] {
  const ts = s.tailscale;
  if (s.wifi?.enabled && s.wifi.url && !s.phone.enabled) {
    return [`Phone access (Tailscale) is off, but home Wi-Fi access is on: ${s.wifi.url} (on the same Wi-Fi as this laptop).`, '', renderUnicodeCompact(s.wifi.url, { border: 1 })];
  }
  if (!s.phone.enabled || !s.phone.url) {
    const lines = ['Phone access is off, so there is no phone link yet.'];
    if (ts && !ts.installed) lines.push('Tailscale is not installed on the laptop. Install it from https://tailscale.com/download and sign in.');
    lines.push('To turn it on: on the laptop, open the dashboard → Settings → Access → Turn on phone access. Then install the Tailscale app on your phone and sign in with the same account.');
    return lines;
  }
  const lines = [`Phone link: ${s.phone.url}`, 'Open it on a phone that has the Tailscale app connected to the same account, then sign in with your dashboard password.'];
  if (ts && !ts.running) lines.push(`Warning: Tailscale isn't connected on the laptop right now (${ts.detail}), so the link won't open until it is.`);
  if (ts && ts.running && !ts.peerOses.some((os) => /ios|android/i.test(os))) lines.push('No phone has joined your tailnet yet.');
  lines.push('', 'Or scan this from the phone:', renderUnicodeCompact(s.phone.url, { border: 1 }));
  return lines;
}

// ---------- modes ----------

async function main(mode: Mode): Promise<number> {
  let state = await probe();
  const other = () => {
    out(
      `Something else is answering at ${state.url}, and it can't prove it is the AI Bucket Monitor this Windows account started. If an older version of AI Bucket Monitor is running, run /aiusage stop (or "Stop AI Bucket Monitor.cmd") and try again. Otherwise close that program, or restart the PC.`,
    );
    return 1;
  };

  if (mode === 'stop') {
    // The stop script handles every case safely: it sends the token only to a server that proves
    // itself, and otherwise ends the node process this account's server recorded, if any.
    if (state.kind === 'down' && !existsSync(paths.pidFile)) {
      out("AI Bucket Monitor isn't running.");
      return 0;
    }
    const r = runScript('Stop-AIBucketMonitor.ps1', ['-NoPause'], 60000);
    out(lastLines(r.output) || (r.ok ? 'AI Bucket Monitor stopped.' : 'Could not stop AI Bucket Monitor.'));
    return r.ok ? 0 : 1;
  }

  if (state.kind === 'other') return other();
  if (state.kind === 'unresponsive') {
    out(`AI Bucket Monitor is running at ${state.url} but isn't answering. Use /aiusage stop, then /aiusage to start it again.`);
    return 1;
  }

  if (mode === 'status' && state.kind === 'down') {
    out("AI Bucket Monitor isn't running on this laptop. Use /aiusage to start it and open the dashboard, or /aiusage start to start it without opening anything.");
    return 0;
  }

  if (!isWindows && state.kind === 'down') {
    out('AI Bucket Monitor is not running. Start it with `npm start` in the app folder.');
    return 1;
  }

  let opened = '';
  if (mode === 'open' && isWindows) {
    // The launcher starts the server if needed, checks it, and opens the browser the icon uses,
    // with a single-use sign-in link when no-password mode is on.
    const { browser, profile } = iconBrowser();
    const r = runScript('Start-AIBucketMonitor.ps1', [...portArgs(state.url), '-Browser', browser, ...(profile ? ['-ChromeProfile', profile] : []), '-NoPause'], 5 * 60 * 1000);
    if (!r.ok) {
      out(`The dashboard could not be opened:\n${lastLines(r.output)}`);
      return 1;
    }
    opened = `Opened the dashboard in ${browser === 'chrome' ? 'Chrome' : 'your browser'} on this laptop.`;
  } else if (state.kind === 'down') {
    const r = startServer(state.url);
    if (!r.ok) {
      out(`AI Bucket Monitor could not be started:\n${lastLines(r.output)}`);
      return 1;
    }
  }

  if (mode === 'wifi' || mode === 'wifi-off') {
    state = await probe();
    if (state.kind !== 'ours') {
      out('AI Bucket Monitor did not start. Check logs\\server.log in its data folder.');
      return 1;
    }
    const r = await postJson(`${state.url}/api/internal/wifi`, { 'x-shutdown-token': state.token }, { enabled: mode === 'wifi' }, 90000);
    if (r.status !== 200) {
      out(`Home Wi-Fi access could not be turned ${mode === 'wifi' ? 'on' : 'off'}: ${(r.body as { error?: string } | null)?.error ?? `the dashboard answered ${r.status}`}`);
      return 1;
    }
    const summary = await fetchSummary(state);
    if (mode === 'wifi-off') {
      out('Home Wi-Fi access is off. Other devices were signed out and the Wi-Fi port is closed.');
      return 0;
    }
    if ((r.body as { passwordlessTurnedOff?: boolean }).passwordlessTurnedOff) out('No-password mode was turned off, because other devices can now reach the dashboard.');
    for (const l of formatWifi(summary)) out(l);
    return 0;
  }

  if (mode === 'start') {
    state = await probe();
    out(state.kind === 'ours' ? `AI Bucket Monitor is running at ${state.url}.` : 'AI Bucket Monitor did not start. Check logs\\server.log in its data folder.');
    return state.kind === 'ours' ? 0 : 1;
  }

  state = await probe();
  if (state.kind === 'other') return other();
  if (state.kind !== 'ours') {
    out('AI Bucket Monitor did not start. Check logs\\server.log in its data folder.');
    return 1;
  }
  const summary = await fetchSummary(state, mode === 'phone');
  if (opened) out(opened);
  if (mode === 'phone') {
    for (const l of formatPhone(summary)) out(l);
    out('');
  }
  for (const l of formatSummary(summary, state.url, new Date(), { phoneLine: mode !== 'phone' })) out(l);
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const arg = (process.argv[2] ?? 'open').trim().toLowerCase();
  const mode = (MODES as readonly string[]).includes(arg) ? (arg as Mode) : null;
  if (!mode) {
    out(`Unknown option "${arg}". Use one of: ${MODES.join(', ')}.`);
    process.exitCode = 2;
  } else {
    // Let the process end on its own (no process.exit) once output is flushed.
    main(mode)
      .then((code) => {
        process.exitCode = code;
      })
      .catch((err: unknown) => {
        out(`AI Bucket Monitor: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
      });
  }
}
