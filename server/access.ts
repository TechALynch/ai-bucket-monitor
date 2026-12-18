import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { AppConfig } from './config.ts';
import { kvGet, kvSet, type Db } from './db.ts';
import { resolveCli, runCommand, type ResolvedCommand, type RunResult } from './lib/exec.ts';
import { log } from './lib/log.ts';

// Who may reach the dashboard, and how:
// - Always: this PC, at 127.0.0.1 / localhost.
// - Optionally: the owner's own devices over Tailscale. `tailscale serve` (the owner's
//   Tailscale) receives the phone's request over the encrypted tailnet and forwards it to
//   127.0.0.1, so the server itself never listens beyond this PC.
// - Optionally: devices on the home Wi-Fi, over HTTPS on a separate port with a certificate
//   made on this PC (server/wifi.ts). Off by default.
// - Optionally: no password, but only for requests made directly on this PC, and never while
//   phone or Wi-Fi access is on.

export interface PhoneAccess {
  enabled: boolean;
  /** The exact Host header phones use, e.g. `laptop.tailnet.ts.net` or `laptop.tailnet.ts.net:4829`. */
  host: string | null;
  scheme: 'https' | 'http' | null;
  url: string | null;
  enabledAt: string | null;
  /** Phone access was turned off but Tailscale did not confirm removing its forward: retry pending. */
  cleanupPending?: 'https' | 'http' | null;
}

export interface WifiAccess {
  enabled: boolean;
  /** HTTPS port the Wi-Fi listener uses. */
  port: number | null;
  /** Exact Host values accepted, e.g. `192.168.1.20:4843` (one per local network address). */
  hosts: string[];
  /** Address to open on the phone (the first host). */
  url: string | null;
  enabledAt: string | null;
  /** SHA-256 fingerprint of the certificate, to compare on the phone. */
  fingerprint: string | null;
}

export interface AccessSettings {
  passwordless: boolean;
  phone: PhoneAccess;
  wifi: WifiAccess;
  /** Other devices (phone, home Wi-Fi) may change settings and manual values. Off by default. */
  remoteEdits: boolean;
}

const KEY = 'access';
export const NO_PHONE: PhoneAccess = { enabled: false, host: null, scheme: null, url: null, enabledAt: null, cleanupPending: null };
export const NO_WIFI: WifiAccess = { enabled: false, port: null, hosts: [], url: null, enabledAt: null, fingerprint: null };

export function getAccess(db: Db): AccessSettings {
  const stored = kvGet<Partial<AccessSettings>>(db, KEY) ?? {};
  return {
    passwordless: stored.passwordless === true,
    phone: { ...NO_PHONE, ...(stored.phone ?? {}) },
    wifi: { ...NO_WIFI, ...(stored.wifi ?? {}) },
    remoteEdits: stored.remoteEdits === true,
  };
}

/** Other devices can reach the dashboard (Tailscale or home Wi-Fi). */
export const remoteAccessOn = (a: AccessSettings) => a.phone.enabled || a.wifi.enabled;

export function setAccess(db: Db, next: AccessSettings): void {
  // Invariant: no-password mode is never on while other devices can reach the dashboard.
  if (next.passwordless && remoteAccessOn(next)) throw new Error('No-password mode cannot be on while phone or Wi-Fi access is on.');
  kvSet(db, KEY, next);
}

/** The request came in through the Wi-Fi listener, on one of its addresses. */
export function isWifiRequest(c: Context, db: Db): boolean {
  const wifi = getAccess(db).wifi;
  return wifi.enabled && wifi.hosts.includes((c.req.header('host') ?? '').toLowerCase());
}

export function loopbackHosts(port: number): string[] {
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
}

/** Headers that only a proxy or relay adds. Any `x-forwarded-*` or `tailscale-*` header counts too. */
export const FORWARDING_HEADERS = ['forwarded', 'via', 'x-real-ip', 'true-client-ip', 'x-client-ip', 'cf-connecting-ip'];
const FORWARDING_PREFIXES = ['x-forwarded-', 'x-original-', 'tailscale-'];

/** True when a request was relayed by a proxy (such as `tailscale serve`) rather than sent directly. */
export function hasForwardingHeaders(c: Context): boolean {
  for (const name of c.req.raw.headers.keys()) {
    const h = name.toLowerCase();
    if (FORWARDING_HEADERS.includes(h) || FORWARDING_PREFIXES.some((p) => h.startsWith(p))) return true;
  }
  return false;
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * True only for a request made on this PC straight to the loopback address: loopback socket,
 * a loopback Host header, and no proxy/forwarding headers (a request relayed by
 * `tailscale serve` also arrives on loopback, but carries Tailscale and forwarding headers
 * and a tailnet Host).
 */
export function isDirectLocalRequest(c: Context, port: number): boolean {
  const host = (c.req.header('host') ?? '').toLowerCase();
  if (!loopbackHosts(port).includes(host)) return false;
  if (hasForwardingHeaders(c)) return false;
  let remote: string | undefined;
  try {
    remote = getConnInfo(c).remote.address;
  } catch {
    remote = undefined;
  }
  return isLoopbackAddress(remote);
}

/** Every Host header the server accepts right now (loopback, dev extras, and the phone host when on). */
export function allowedHosts(config: AppConfig, db: Db): Set<string> {
  const hosts = [...loopbackHosts(config.port), ...config.extraAllowedHosts];
  const { phone, wifi } = getAccess(db);
  if (phone.enabled && phone.host) hosts.push(phone.host);
  if (wifi.enabled) hosts.push(...wifi.hosts);
  return new Set(hosts.map((h) => h.toLowerCase()));
}

export function allowedOrigins(config: AppConfig, db: Db): Set<string> {
  const origins = [...loopbackHosts(config.port), ...config.extraAllowedHosts].map((h) => `http://${h.toLowerCase()}`);
  const { phone, wifi } = getAccess(db);
  if (phone.enabled && phone.host && phone.scheme) origins.push(`${phone.scheme}://${phone.host.toLowerCase()}`);
  if (wifi.enabled) origins.push(...wifi.hosts.map((h) => `https://${h.toLowerCase()}`));
  return new Set(origins);
}

// ---------- Tailscale ----------

export interface TailscaleStatus {
  installed: boolean;
  running: boolean;
  /** This PC's tailnet name, e.g. `laptop.tailnet.ts.net` (no trailing dot). */
  dnsName: string | null;
  /** Other devices in the tailnet, by OS (iOS / android shows a phone is set up). */
  peerOses: string[];
  /**
   * Phones (iOS / android) connected to the tailnet right now. A phone that joined once but has
   * Tailscale switched off counts in `peerOses` but not here, and can't open the dashboard.
   */
  phonesOnline: number;
  /**
   * `phonesOnline` counts the phones that answered a `tailscale ping` just now (verifyPhones), not
   * only those Tailscale's device list calls online: that list keeps a phone "online" for a few
   * minutes after its Tailscale app is switched off.
   */
  phonesVerified?: boolean;
  /** Tailscale Funnel (the public internet) is on for a handler that points at this dashboard. */
  funnel: boolean;
  /** Tailscale is running, but its Serve settings couldn't be read, so whether Funnel is on is unknown. */
  funnelUnknown: boolean;
  /** The Tailscale account this PC is signed in to (for example `me@example.com`). */
  account: string | null;
  /** HTTPS certificates are turned on for the tailnet (a one-time approval by its owner in Tailscale). */
  httpsEnabled: boolean;
  /**
   * Tailscale gave no answer that could be read (most often `tailscale status` ran out of time
   * while the PC was very busy). `running` is false then, but nothing may conclude from it that
   * Tailscale stopped: whether it runs is unknown.
   */
  unknown?: boolean;
  detail: string;
}

async function tailscaleCli(): Promise<ResolvedCommand | null> {
  // The tests set ABM_NO_REAL_TAILSCALE (vitest.config.ts, e2e/harness.ts): then only the fake
  // named in ABM_TAILSCALE_PATH may run, never this PC's own Tailscale. A test that timed out keeps
  // running after its cleanup has removed the fake's path; on a busy PC such leftovers once pointed
  // the developer's real phone link at test servers that had closed (HTTP 502 on the phone).
  if (process.env.ABM_NO_REAL_TAILSCALE === '1' && !process.env.ABM_TAILSCALE_PATH) return null;
  const fallbacks = [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')].filter((p) => existsSync(p));
  return resolveCli('tailscale', { envOverride: 'ABM_TAILSCALE_PATH', fallbacks });
}

interface ServeConfig {
  AllowFunnel?: Record<string, boolean>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Path?: string; Text?: string }> }>;
  TCP?: Record<string, { TCPForward?: string }>;
  Foreground?: Record<string, ServeConfig>;
  Services?: Record<string, ServeConfig>;
}

/**
 * Whether a `tailscale serve status --json` answer lets the public internet reach one of our
 * ports through Funnel. It fails closed: Funnel settings are read at the top level, in every
 * foreground session and in every service, HTTP handlers and raw TCP forwards both count, and a
 * Funnel entry whose target can't be found counts as exposure. Exported for tests.
 */
export function funnelExposesConfig(j: ServeConfig, ports: number[]): boolean {
  const configs: ServeConfig[] = [j, ...Object.values(j.Foreground ?? {}), ...Object.values(j.Services ?? {})];
  const ours = (target: unknown) =>
    typeof target === 'string' && ports.some((p) => new RegExp(`:${p}(/|$)`).test(target) || target === String(p));
  for (const cfg of configs) {
    const open = Object.entries(cfg?.AllowFunnel ?? {}).filter(([, on]) => on === true).map(([hostPort]) => hostPort);
    for (const hostPort of open) {
      if (ports.length === 0) return true;
      const handlers = Object.values(cfg.Web?.[hostPort]?.Handlers ?? {}).map((h) => h?.Proxy);
      const listenPort = hostPort.split(':').pop() ?? '';
      const tcp = cfg.TCP?.[listenPort]?.TCPForward;
      // Nothing we can recognise behind an open Funnel: assume the worst.
      if (handlers.length === 0 && typeof tcp !== 'string') return true;
      if (handlers.some(ours) || ours(tcp)) return true;
    }
  }
  return false;
}

/**
 * Whether Tailscale Funnel exposes this dashboard (its port or the Wi-Fi port) to the public
 * internet. The app never turns Funnel on, but another tool or the person might have; this lets
 * the UI say so loudly. An answer that can't be read (an error, a timeout, output that isn't JSON)
 * is reported as unknown, never as "not exposed". Exported for tests.
 */
export function funnelFromServeStatus(res: { code: number | null; stdout: string; timedOut: boolean }, ports: number[]): 'exposed' | 'clear' | 'unknown' {
  if (res.timedOut || res.code !== 0) return 'unknown';
  const text = res.stdout.trim();
  // Tailscale prints null (or {}) when there is no Serve configuration at all.
  if (text === 'null') return 'clear';
  try {
    const j = JSON.parse(text) as ServeConfig | null;
    if (j === null || typeof j !== 'object' || Array.isArray(j)) return 'unknown';
    return funnelExposesConfig(j, ports) ? 'exposed' : 'clear';
  } catch {
    return 'unknown';
  }
}

async function funnelExposes(cli: ResolvedCommand, ports: number[]): Promise<'exposed' | 'clear' | 'unknown'> {
  try {
    return funnelFromServeStatus(await runCommand(cli, ['serve', 'status', '--json'], 8000), ports);
  } catch {
    return 'unknown';
  }
}

// One `tailscale status` run serves every caller for a few seconds, so repeated requests (any
// signed-in device may open Settings) can't make the PC start Tailscale processes without limit.
const STATUS_TTL_MS = 10 * 1000;
let statusCache: { key: string; at: number; value: Promise<TailscaleStatus> } | null = null;

/** Forgets the cached Tailscale status (after phone access changes it, and in tests). */
export function invalidateTailscaleStatus(): void {
  statusCache = null;
}

export function tailscaleStatus(ourPort: number | null = null): Promise<TailscaleStatus> {
  const key = String(ourPort);
  if (statusCache && statusCache.key === key && Date.now() - statusCache.at < STATUS_TTL_MS) return statusCache.value;
  const value = readTailscaleStatus(ourPort);
  statusCache = { key, at: Date.now(), value };
  value.catch(() => {
    if (statusCache?.value === value) statusCache = null;
  });
  return value;
}

/** How long `tailscale status` may take. It answers in well under a second unless the PC is very busy. */
const STATUS_TIMEOUT_MS = 15000;

/**
 * What a `tailscale status --json` run that gave no readable answer means: nothing certain. Most
 * often it ran out of time because the PC was very busy (on 18 December 2026, during hours of
 * that, the app twice said Tailscale wasn't running although it ran throughout); or Tailscale's
 * service didn't take the call. Either way it is reported as unknown, never as "Tailscale isn't
 * running". Exported for tests.
 */
export function unansweredStatus(res: RunResult): TailscaleStatus {
  return {
    installed: true,
    running: false,
    unknown: true,
    dnsName: null,
    peerOses: [],
    phonesOnline: 0,
    funnel: false,
    funnelUnknown: false,
    account: null,
    httpsEnabled: false,
    detail: res.timedOut
      ? `Tailscale didn't answer within ${STATUS_TIMEOUT_MS / 1000} seconds. This PC may be very busy: check again in a minute.`
      : "Tailscale didn't report its status. Check again in a minute; if this lasts, open Tailscale on this PC and sign in.",
  };
}

// Since when status reads have gone unanswered: the log says once when that starts and once when it
// ends, so a busy night leaves a trace without a line every two minutes.
let unansweredSince: number | null = null;

function noteUnanswered(res: RunResult): void {
  if (unansweredSince !== null) return;
  unansweredSince = Date.now();
  const why = res.timedOut ? `no answer within ${STATUS_TIMEOUT_MS / 1000} s` : `exit code ${res.code ?? 'none'}: ${res.stderr.trim().split('\n')[0]?.slice(0, 200) || 'output not readable'}`;
  log.warn(`tailscale status gave no answer (${why}); phone access is not judged until it answers`);
}

function noteAnswered(): void {
  if (unansweredSince === null) return;
  log.info(`tailscale status answers again (after ${Math.max(1, Math.round((Date.now() - unansweredSince) / 60000))} min without)`);
  unansweredSince = null;
}

async function readTailscaleStatus(ourPort: number | null): Promise<TailscaleStatus> {
  const cli = await tailscaleCli();
  if (!cli) return { installed: false, running: false, dnsName: null, peerOses: [], phonesOnline: 0, funnel: false, funnelUnknown: false, account: null, httpsEnabled: false, detail: 'Tailscale is not installed on this PC.' };
  const res = await runCommand(cli, ['status', '--json'], STATUS_TIMEOUT_MS);
  try {
    const j = JSON.parse(res.stdout) as {
      BackendState?: string;
      CertDomains?: string[];
      CurrentTailnet?: { Name?: string };
      User?: Record<string, { LoginName?: string }>;
      Self?: { DNSName?: string; UserID?: number; CapMap?: Record<string, unknown> };
      Peer?: Record<string, { OS?: string; Online?: boolean; TailscaleIPs?: string[] }>;
    };
    if (typeof j.BackendState !== 'string') throw new Error('no BackendState');
    noteAnswered();
    const running = j.BackendState === 'Running';
    const onlinePhones = Object.values(j.Peer ?? {}).filter((p) => /^(ios|android)$/i.test(p.OS ?? '') && p.Online === true);
    phoneAddresses = onlinePhones.map((p) => p.TailscaleIPs?.[0]).filter((ip): ip is string => typeof ip === 'string' && /^[0-9a-f.:]+$/i.test(ip));
    // Tailscale lists the names it may issue HTTPS certificates for, and gives the node the `https`
    // capability, only once the tailnet owner has turned HTTPS certificates on.
    const httpsEnabled = (Array.isArray(j.CertDomains) && j.CertDomains.length > 0) || Boolean(j.Self?.CapMap && 'https' in j.Self.CapMap);
    const dnsName = j.Self?.DNSName ? j.Self.DNSName.replace(/\.$/, '').toLowerCase() : null;
    const peerOses = [...new Set(Object.values(j.Peer ?? {}).map((p) => p.OS ?? 'unknown'))];
    const phonesOnline = onlinePhones.length;
    const account = (j.Self?.UserID !== undefined ? j.User?.[String(j.Self.UserID)]?.LoginName : undefined) ?? j.CurrentTailnet?.Name ?? null;
    const ports = ourPort === null ? [] : [ourPort, Number(process.env.ABM_WIFI_PORT) || 4843];
    const funnelState = running ? await funnelExposes(cli, ports) : 'clear';
    return {
      installed: true,
      running,
      dnsName,
      peerOses,
      phonesOnline,
      funnel: funnelState === 'exposed',
      funnelUnknown: funnelState === 'unknown',
      account,
      httpsEnabled,
      detail: running ? 'Tailscale is running and signed in.' : `Tailscale is ${j.BackendState}. Open Tailscale and sign in.`,
    };
  } catch {
    noteUnanswered(res);
    return unansweredStatus(res);
  }
}

/** Tailscale addresses of the phones the last status read called online (for verifyPhones). */
let phoneAddresses: string[] = [];

/**
 * Asks each phone Tailscale lists as online to answer a `tailscale ping`, and counts only those
 * that do: Tailscale's device list keeps a phone "online" for a few minutes after its app is
 * switched off. Takes up to about 5 seconds. Use it right after a fresh `tailscaleStatus`.
 */
export async function verifyPhones(status: TailscaleStatus): Promise<TailscaleStatus> {
  if (!status.running || status.phonesOnline === 0) return { ...status, phonesVerified: true };
  const cli = await tailscaleCli();
  if (!cli) return status;
  const answers = await Promise.all(
    phoneAddresses.slice(0, 4).map((ip) =>
      runCommand(cli, ['ping', '-c', '1', '--timeout', '4s', '--until-direct=false', ip], 8000)
        .then((r) => r.code === 0 && /\bpong\b/i.test(r.stdout))
        .catch(() => false),
    ),
  );
  return { ...status, phonesOnline: answers.filter(Boolean).length, phonesVerified: true };
}

/** Only links on Tailscale's own sign-in and admin-console domains are ever shown to the user. */
function tailscaleLink(text: string): string | null {
  const m = text.match(/https:\/\/(?:login|console)\.tailscale\.com\/[A-Za-z0-9/_?=&.-]+/);
  return m ? m[0] : null;
}

/**
 * The account as the log shows it: enough to spot a mix-up between two accounts (first letter and
 * domain), without writing the whole login into a file that people paste into bug reports.
 */
export function maskAccount(account: string | null): string {
  if (!account) return 'unknown';
  const at = account.lastIndexOf('@');
  return at > 0 ? `${account[0]}…${account.slice(at)}` : `${account[0]}…`;
}

export type EnablePhoneResult =
  | { ok: true; phone: PhoneAccess }
  | { ok: false; error: string; enableUrl?: string | null };

// Turning phone access on or off and checking the phone link's forward all change Tailscale's
// Serve settings; one at a time, so a check can't put a forward back while it is being removed.
let serveQueue: Promise<unknown> = Promise.resolve();
function withServeLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = serveQueue.then(fn, fn);
  serveQueue = run.catch(() => undefined);
  return run;
}

/**
 * Asks the owner's Tailscale to forward its tailnet HTTPS (port 443) to this dashboard on
 * 127.0.0.1. Uses HTTP on the dashboard's port inside the tailnet if the tailnet has no HTTPS
 * certificates (traffic is still WireGuard-encrypted end to end).
 */
export function enablePhoneAccess(config: AppConfig): Promise<EnablePhoneResult> {
  return withServeLock(() => enablePhoneAccessNow(config));
}

async function enablePhoneAccessNow(config: AppConfig): Promise<EnablePhoneResult> {
  invalidateTailscaleStatus();
  const status = await tailscaleStatus(config.port);
  if (!status.installed) return { ok: false, error: 'Tailscale is not installed on this PC. Install it from tailscale.com/download and sign in.' };
  if (!status.running || !status.dnsName) return { ok: false, error: status.detail };
  if (status.funnel) {
    return {
      ok: false,
      error: 'Tailscale Funnel is on for this dashboard, which would put it on the public internet. Turn Funnel off first (run "tailscale funnel reset" in a terminal on this PC), then try again.',
    };
  }
  const cli = (await tailscaleCli())!;
  const target = `http://127.0.0.1:${config.port}`;

  const attempts: { scheme: 'https' | 'http'; args: string[]; host: string; url: string }[] = [
    { scheme: 'https', args: ['serve', '--bg', '--https=443', target], host: status.dnsName, url: `https://${status.dnsName}/` },
    {
      scheme: 'http',
      args: ['serve', '--bg', `--http=${config.port}`, target],
      host: `${status.dnsName}:${config.port}`,
      url: `http://${status.dnsName}:${config.port}/`,
    },
  ];
  let lastError = 'Tailscale could not share the dashboard.';
  for (const a of attempts) {
    // Tailscale waits for an interactive step when Serve is off for the tailnet; never hang on it.
    const res = await runCommand(cli, a.args, 15000);
    const output = `${res.stdout}\n${res.stderr}`;
    const link = tailscaleLink(output);
    // Success first: when the owner approves within the wait, Tailscale prints its approval request
    // and then applies the forward and exits normally. That forward is ours and must be recorded.
    if (res.code === 0 && !res.timedOut) {
      log.info(`phone access: Tailscale is now sharing the dashboard over ${a.scheme}`);
      const phone: PhoneAccess = { enabled: true, host: a.host, scheme: a.scheme, url: a.url, enabledAt: new Date().toISOString() };
      return { ok: true, phone };
    }
    if (/serve is not enabled/i.test(output) || (res.timedOut && link)) {
      log.warn(`phone access: Tailscale asked for a one-time approval for the account ${maskAccount(status.account)} (HTTPS certificates ${status.httpsEnabled ? 'are on' : 'are not on yet'}); ${link ? `approval link on ${new URL(link).host} shown on the dashboard` : 'no approval link'}`);
      return {
        ok: false,
        error: 'Tailscale Serve is turned off for your tailnet. Turn it on once with the link below (signed in to Tailscale), then try again.',
        enableUrl: link,
      };
    }
    lastError = (output.trim().split(/\r?\n/).filter(Boolean).pop() ?? lastError).slice(0, 300);
    log.warn(`phone access: tailscale ${a.args.slice(0, 2).join(' ')} (${a.scheme}) ended with code ${res.code}${res.timedOut ? ' (timed out)' : ''}: ${lastError}`);
    // Not a certificate problem (links don't count: they all start with https): don't try HTTP.
    if (a.scheme === 'https' && !/https|cert/i.test(output.replace(/https?:\/\/\S+/g, ''))) break;
  }
  return { ok: false, error: lastError };
}

/**
 * Removes only the forwarding this app added; other Serve settings are left alone. Returns a
 * warning when Tailscale could not confirm it (the caller keeps a retry pending).
 */
export function disablePhoneAccess(config: AppConfig, scheme: 'https' | 'http' | null): Promise<string | null> {
  return withServeLock(() => disablePhoneAccessNow(config, scheme));
}

async function disablePhoneAccessNow(config: AppConfig, scheme: 'https' | 'http' | null): Promise<string | null> {
  invalidateTailscaleStatus();
  if (!scheme) return null;
  const cli = await tailscaleCli();
  if (!cli) return 'Tailscale was not found, so its forward could not be removed. Open Tailscale and run "tailscale serve reset", or try again.';
  const flag = scheme === 'https' ? '--https=443' : `--http=${config.port}`;
  const res = await runCommand(cli, ['serve', flag, 'off'], 15000);
  if (res.code !== 0 && !/not found|no serve config|nothing/i.test(res.stdout + res.stderr)) {
    return (res.stderr || res.stdout).trim().slice(0, 300) || 'Tailscale did not confirm the change.';
  }
  return null;
}

// ---------- the phone link's forward ----------

/**
 * What Tailscale's Serve settings do with the phone link's address: send it to this dashboard, to
 * nothing, to something else (another program changed them), or onto the public internet (Funnel).
 */
export type PhoneForwardState =
  | { state: 'ours' }
  | { state: 'missing' }
  | { state: 'other'; target: string }
  | { state: 'funnel'; target: string | null };

/** The address Tailscale serves the phone link on: `name:443` for HTTPS, `name:port` for plain HTTP. */
export function phoneServeAddress(phone: PhoneAccess): string | null {
  if (!phone.host || !phone.scheme) return null;
  return (phone.scheme === 'https' ? `${phone.host}:443` : phone.host).toLowerCase();
}

/**
 * A Serve target on this PC (`http://127.0.0.1:3000`, `localhost:3000`, `3000`): the address to
 * try and the port. Null for anything else, such as another machine. Exported for tests.
 */
export function localTarget(target: string): { hosts: string[]; port: number } | null {
  const t = target.trim();
  const bare = /^(\d{1,5})$/.exec(t);
  const m = bare ?? /^(?:[a-z][a-z0-9+.-]*:\/\/)?(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})(?:\/.*)?$/i.exec(t);
  if (!m) return null;
  const port = Number(bare ? m[1] : m[2]);
  if (!(port > 0 && port < 65536)) return null;
  const host = bare ? '127.0.0.1' : m[1]!.toLowerCase();
  return { hosts: host === 'localhost' ? ['127.0.0.1', '::1'] : [host === '[::1]' ? '::1' : host], port };
}

/** A Serve target that is this dashboard: `http://127.0.0.1:<port>`, as phone access sets it, or the same written another way. */
export function isDashboardTarget(target: string, port: number): boolean {
  return localTarget(target)?.port === port && !/^https/i.test(target.trim());
}

/**
 * Reads what Tailscale's Serve settings (`tailscale serve status --json`) do with the phone link's
 * address. A handler there that is anything but this dashboard counts as another program's, in the
 * main settings or in a `tailscale serve` still running in a terminal, and so does a raw TCP
 * forward on that port. Exported for tests.
 */
export function phoneForwardFromServeConfig(j: ServeConfig | null, address: string, port: number): PhoneForwardState {
  const addr = address.toLowerCase();
  const listenPort = addr.split(':').pop() ?? '';
  const configs: ServeConfig[] = j ? [j, ...Object.values(j.Foreground ?? {})] : [];
  const targets: string[] = [];
  let funnel = false;
  for (const cfg of configs) {
    for (const [hostPort, web] of Object.entries(cfg?.Web ?? {})) {
      const root = web?.Handlers?.['/'];
      if (hostPort.toLowerCase() !== addr || !root) continue;
      // Files or a fixed text that Tailscale serves itself are another program's too.
      targets.push(typeof root.Proxy === 'string' ? root.Proxy : 'files or text that Tailscale serves itself');
    }
    for (const [hostPort, on] of Object.entries(cfg?.AllowFunnel ?? {})) if (on === true && hostPort.toLowerCase() === addr) funnel = true;
    const tcp = cfg?.TCP?.[listenPort]?.TCPForward;
    if (typeof tcp === 'string') targets.push(tcp);
  }
  const other = targets.find((t) => !isDashboardTarget(t, port));
  if (funnel) return { state: 'funnel', target: other ?? targets[0] ?? null };
  if (other !== undefined) return { state: 'other', target: other };
  return targets.length > 0 ? { state: 'ours' } : { state: 'missing' };
}

/** Connection errors that mean nothing takes connections there: refused, or an address this PC doesn't have. */
const NOTHING_THERE = new Set(['ECONNREFUSED', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH', 'EHOSTUNREACH']);

/**
 * Whether something on this PC takes connections on a target: it connects and closes at once,
 * sending nothing. Only a refused (or impossible) connection counts as nothing there; when it
 * can't be told in time (a busy PC), the answer is unknown, so a forward that may still be in use
 * is never taken over and nobody is told a program holds it.
 */
async function whoListens(target: { hosts: string[]; port: number }): Promise<'answers' | 'nothing' | 'unknown'> {
  const tryHost = (host: string) =>
    new Promise<'answers' | 'nothing' | 'unknown'>((resolve) => {
      const socket = net.connect({ host, port: target.port });
      const done = (answer: 'answers' | 'nothing' | 'unknown') => {
        socket.destroy();
        resolve(answer);
      };
      socket.setTimeout(8000, () => done('unknown'));
      socket.once('connect', () => done('answers'));
      socket.once('error', (err: NodeJS.ErrnoException) => done(NOTHING_THERE.has(err.code ?? '') ? 'nothing' : 'unknown'));
    });
  const answers = await Promise.all(target.hosts.map(tryHost));
  if (answers.includes('answers')) return 'answers';
  return answers.every((a) => a === 'nothing') ? 'nothing' : 'unknown';
}

export type PhoneForwardCheck =
  | { result: 'ours' }
  | { result: 'repaired'; was: string | null }
  | { result: 'other'; target: string }
  | { result: 'funnel'; target: string | null }
  | { result: 'renamed'; name: string }
  | { result: 'failed'; was: string | null; error: string }
  | { result: 'unknown' };

/**
 * While phone access is on, makes sure Tailscale still forwards the phone link to this dashboard.
 * When the forward is gone, or another program replaced it and nothing answers where it now points
 * (that program has stopped), it is put back the way turning phone access on set it. A forward to
 * something that answers is another program's and is left alone, and so is anything Funnel puts on
 * the internet: the caller tells the owner. When it can't be told in time whether anything answers,
 * nothing is changed and the result is unknown (the next check tries again). `wanted` is read
 * again once it is this check's turn, so a forward is never put back after phone access was turned
 * off meanwhile. With `repair` false, nothing is changed and a forward that would have been put
 * back is reported as failed.
 */
export function checkPhoneForward(
  port: number,
  dnsName: string | null,
  wanted: () => PhoneAccess | null,
  opts: { repair: boolean } = { repair: true },
): Promise<PhoneForwardCheck> {
  return withServeLock(async (): Promise<PhoneForwardCheck> => {
    const phone = wanted();
    const address = phone?.enabled ? phoneServeAddress(phone) : null;
    if (!phone || !address || !dnsName) return { result: 'unknown' };
    // Tailscale serves only this PC's current name: after a rename, the phone link itself is new.
    if ((phone.host ?? '').replace(/:\d+$/, '').toLowerCase() !== dnsName.toLowerCase()) return { result: 'renamed', name: dnsName };
    const cli = await tailscaleCli();
    if (!cli) return { result: 'unknown' };
    let serveConfig: ServeConfig | null;
    try {
      const res = await runCommand(cli, ['serve', 'status', '--json'], 15000);
      if (res.timedOut || res.code !== 0) return { result: 'unknown' };
      const text = res.stdout.trim();
      const parsed = text === '' || text === 'null' ? null : (JSON.parse(text) as unknown);
      if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) return { result: 'unknown' };
      serveConfig = parsed as ServeConfig | null;
    } catch {
      return { result: 'unknown' };
    }
    const found = phoneForwardFromServeConfig(serveConfig, address, port);
    if (found.state === 'ours') return { result: 'ours' };
    if (found.state === 'funnel') return { result: 'funnel', target: found.target };
    let was: string | null = null;
    if (found.state === 'other') {
      const target = localTarget(found.target);
      const there = target ? await whoListens(target) : 'answers';
      if (there === 'unknown') return { result: 'unknown' };
      if (there === 'answers') return { result: 'other', target: found.target };
      was = found.target;
    }
    const where = was ? `pointed at ${was}, where nothing answers` : 'was gone';
    if (!opts.repair) return { result: 'failed', was, error: 'It was put back several times in the last hour, and something on this PC keeps changing it.' };
    const dashboard = `http://127.0.0.1:${port}`;
    const args = phone.scheme === 'https' ? ['serve', '--bg', '--https=443', dashboard] : ['serve', '--bg', `--http=${port}`, dashboard];
    const res = await runCommand(cli, args, 30000);
    invalidateTailscaleStatus();
    if (res.code === 0 && !res.timedOut) {
      log.info(`phone access: Tailscale's forward for the phone link ${where}; it points at the dashboard again`);
      return { result: 'repaired', was };
    }
    const error = (`${res.stdout}\n${res.stderr}`.trim().split(/\r?\n/).filter(Boolean).pop() ?? '').slice(0, 300) || 'Tailscale did not confirm the change.';
    log.warn(`phone access: Tailscale's forward for the phone link ${where}, and putting it back failed (code ${res.code}${res.timedOut ? ', timed out' : ''}): ${error}`);
    return { result: 'failed', was, error };
  });
}
