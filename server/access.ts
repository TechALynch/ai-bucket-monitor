import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.ts';
import { kvGet, kvSet, type Db } from './db.ts';
import { resolveCli, runCommand, type ResolvedCommand } from './lib/exec.ts';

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
  detail: string;
}

async function tailscaleCli(): Promise<ResolvedCommand | null> {
  const fallbacks = [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')].filter((p) => existsSync(p));
  return resolveCli('tailscale', { envOverride: 'ABM_TAILSCALE_PATH', fallbacks });
}

export async function tailscaleStatus(): Promise<TailscaleStatus> {
  const cli = await tailscaleCli();
  if (!cli) return { installed: false, running: false, dnsName: null, peerOses: [], detail: 'Tailscale is not installed on this PC.' };
  const res = await runCommand(cli, ['status', '--json'], 15000);
  try {
    const j = JSON.parse(res.stdout) as { BackendState?: string; Self?: { DNSName?: string }; Peer?: Record<string, { OS?: string }> };
    const running = j.BackendState === 'Running';
    const dnsName = j.Self?.DNSName ? j.Self.DNSName.replace(/\.$/, '').toLowerCase() : null;
    const peerOses = [...new Set(Object.values(j.Peer ?? {}).map((p) => p.OS ?? 'unknown'))];
    return {
      installed: true,
      running,
      dnsName,
      peerOses,
      detail: running ? 'Tailscale is running and signed in.' : `Tailscale is ${j.BackendState ?? 'not running'}. Open Tailscale and sign in.`,
    };
  } catch {
    return { installed: true, running: false, dnsName: null, peerOses: [], detail: 'Tailscale did not report its status. Open Tailscale and sign in.' };
  }
}

/** Only links on Tailscale's own sign-in domain are ever shown to the user. */
function tailscaleLink(text: string): string | null {
  const m = text.match(/https:\/\/login\.tailscale\.com\/[A-Za-z0-9/_?=&.-]+/);
  return m ? m[0] : null;
}

export type EnablePhoneResult =
  | { ok: true; phone: PhoneAccess }
  | { ok: false; error: string; enableUrl?: string | null };

/**
 * Asks the owner's Tailscale to forward its tailnet HTTPS (port 443) to this dashboard on
 * 127.0.0.1. Uses HTTP on the dashboard's port inside the tailnet if the tailnet has no HTTPS
 * certificates (traffic is still WireGuard-encrypted end to end).
 */
export async function enablePhoneAccess(config: AppConfig): Promise<EnablePhoneResult> {
  const status = await tailscaleStatus();
  if (!status.installed) return { ok: false, error: 'Tailscale is not installed on this PC. Install it from tailscale.com/download and sign in.' };
  if (!status.running || !status.dnsName) return { ok: false, error: status.detail };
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
    if (/serve is not enabled/i.test(output) || (res.timedOut && link)) {
      return {
        ok: false,
        error: 'Tailscale Serve is turned off for your tailnet. Turn it on once with the link below (signed in to Tailscale), then try again.',
        enableUrl: link,
      };
    }
    if (res.code === 0 && !res.timedOut) {
      const phone: PhoneAccess = { enabled: true, host: a.host, scheme: a.scheme, url: a.url, enabledAt: new Date().toISOString() };
      return { ok: true, phone };
    }
    lastError = (output.trim().split(/\r?\n/).filter(Boolean).pop() ?? lastError).slice(0, 300);
    if (a.scheme === 'https' && !/https|cert/i.test(output)) break; // not a certificate problem: don't try HTTP
  }
  return { ok: false, error: lastError };
}

/**
 * Removes only the forwarding this app added; other Serve settings are left alone. Returns a
 * warning when Tailscale could not confirm it (the caller keeps a retry pending).
 */
export async function disablePhoneAccess(config: AppConfig, scheme: 'https' | 'http' | null): Promise<string | null> {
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
