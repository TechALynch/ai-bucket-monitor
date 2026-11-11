import { spawn } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { homedir, networkInterfaces } from 'node:os';
import path from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { ensureDir, type AppConfig } from './config.ts';
import { POWERSHELL, windowsPowerShellEnv } from './lib/exec.ts';
import { log } from './lib/log.ts';

// Home Wi-Fi access: an extra HTTPS listener on the local network, used only while the owner has
// turned it on. Requests through it are treated like phone requests (password always required,
// nothing that runs programs on the laptop). The certificate is made on this PC for its local
// addresses; phones show a warning the first time, and the owner can compare its fingerprint.

export const DEFAULT_WIFI_PORT = 4843;

const PRIVATE_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const VIRTUAL_ADAPTER = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|loopback|tailscale|zerotier|vpn/i;

/**
 * This PC's private addresses on its physical network adapters (Wi-Fi, Ethernet, USB). VPN clients,
 * Tailscale, Hyper-V, WSL and other virtual adapters are never physical, whatever their name, so the
 * listener doesn't open on them. `physical` is the set of physical adapter names Windows reported
 * (null when it couldn't say: then only the name check below applies).
 */
export function lanAddresses(physical: Set<string> | null = null, interfaces = networkInterfaces()): string[] {
  const found: string[] = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (VIRTUAL_ADAPTER.test(name)) continue;
    if (physical && !physical.has(name.toLowerCase())) continue;
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal && PRIVATE_V4.test(a.address)) found.push(a.address);
    }
  }
  return [...new Set(found)];
}

export interface WifiCertificate {
  pfx: Buffer;
  passphrase: string;
  fingerprint: string;
}

// Makes a self-signed server certificate with Windows' own tools (no extra software): created in
// the current user's store, exported with its key to a passphrase-protected PFX in the private
// data folder, then removed from the store together with its private key. Inputs arrive through
// environment variables.
const CERT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  $san = ($env:ABM_CERT_IPS -split ',' | ForEach-Object { "IPAddress=$_" }) -join '&'
  $ext = @("2.5.29.17={text}$san", '2.5.29.37={text}1.3.6.1.5.5.7.3.1', '2.5.29.19={text}CA=false')
  $cert = New-SelfSignedCertificate -Subject 'CN=AI Bucket Monitor (this PC)' -CertStoreLocation 'Cert:\CurrentUser\My' -KeyExportPolicy Exportable -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -NotAfter (Get-Date).AddYears(2) -TextExtension $ext
  $pw = ConvertTo-SecureString $env:ABM_CERT_PASS -AsPlainText -Force
  Export-PfxCertificate -Cert $cert -FilePath $env:ABM_CERT_PFX -Password $pw | Out-Null
  Export-Certificate -Cert $cert -FilePath $env:ABM_CERT_CER -Type CERT | Out-Null
  # -DeleteKey also removes the private key from the user's key store; the PFX holds the only copy.
  $path = "Cert:\CurrentUser\My\" + $cert.Thumbprint
  try { Remove-Item -LiteralPath $path -DeleteKey } catch { Remove-Item -LiteralPath $path -ErrorAction SilentlyContinue }
  'ok'
} catch {
  'error: ' + $_.Exception.Message
}
`;

// Windows PowerShell writes to a pipe in the console's code page, which has no letters for an
// adapter called "Беспроводная сеть" or "イーサネット". Its answer is read as UTF-8, so it is asked to write that.
const UTF8_OUTPUT = 'try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }\n';

/** Runs a Windows PowerShell script and returns the last line it printed. Exported for tests. */
export function runPowerShell(script: string, env: Record<string, string>): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(UTF8_OUTPUT + script, 'utf16le').toString('base64')], {
      cwd: homedir(),
      env: windowsPowerShellEnv(env),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => (out += d));
    const timer = setTimeout(() => child.kill(), 60000);
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out.trim().split(/\r?\n/).pop()?.trim() ?? '');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve(`error: ${err.message}`);
    });
  });
}

/** The names of this PC's physical network adapters, as Windows lists them; null if it couldn't say. */
export async function physicalAdapterNames(): Promise<Set<string> | null> {
  const line = await runPowerShell("try { 'names:' + ((Get-NetAdapter -Physical -ErrorAction Stop | ForEach-Object { $_.Name }) -join '|') } catch { 'error: ' + $_.Exception.Message }", {});
  if (!line.startsWith('names:')) {
    log.warn(`home Wi-Fi: Windows did not list its physical network adapters (${line.slice(0, 200) || 'no answer'}); using adapter names only`);
    return null;
  }
  return new Set(line.slice('names:'.length).split('|').map((n) => n.trim().toLowerCase()).filter(Boolean));
}

/** Returns a certificate covering exactly these addresses, making a new one if needed. */
export async function ensureCertificate(config: AppConfig, ips: string[]): Promise<WifiCertificate> {
  const dir = ensureDir(path.join(config.dataDir, 'wifi'));
  const files = { pfx: path.join(dir, 'server.pfx'), cer: path.join(dir, 'server.cer'), pass: path.join(dir, 'server.pass') };
  const covers = (cert: X509Certificate) => {
    const sans = (cert.subjectAltName ?? '').split(',').map((s) => s.trim().replace(/^IP Address:/, ''));
    const valid = new Date(cert.validTo).getTime() - Date.now() > 30 * 86400000;
    return valid && ips.length === sans.length && ips.every((ip) => sans.includes(ip));
  };
  if (existsSync(files.pfx) && existsSync(files.cer) && existsSync(files.pass)) {
    try {
      const cert = new X509Certificate(readFileSync(files.cer));
      if (covers(cert)) return { pfx: readFileSync(files.pfx), passphrase: readFileSync(files.pass, 'utf8').trim(), fingerprint: cert.fingerprint256 };
    } catch {
      /* unreadable: make a new one */
    }
  }
  if (process.platform !== 'win32') throw new Error('Home Wi-Fi access can make its certificate only on Windows.');
  const passphrase = randomBytes(24).toString('base64url');
  const result = await runPowerShell(CERT_SCRIPT, { ABM_CERT_IPS: ips.join(','), ABM_CERT_PASS: passphrase, ABM_CERT_PFX: files.pfx, ABM_CERT_CER: files.cer });
  if (result !== 'ok') throw new Error(`Could not make the Wi-Fi certificate: ${result.replace(/^error: /, '') || 'PowerShell failed'}`);
  writeFileSync(files.pass, passphrase);
  const cert = new X509Certificate(readFileSync(files.cer));
  return { pfx: readFileSync(files.pfx), passphrase, fingerprint: cert.fingerprint256 };
}

export type WifiStartResult = { ok: true; port: number; hosts: string[]; fingerprint: string } | { ok: false; error: string };

export interface WifiController {
  start(): Promise<WifiStartResult>;
  stop(): Promise<void>;
  running(): boolean;
}

/**
 * Runs the Wi-Fi HTTPS listener for the given request handler. It listens on each of this PC's
 * private addresses (never 0.0.0.0), so it is not reachable through Tailscale, VPN or virtual
 * adapters. Turning it off also ends connections that are in the middle of a request, and a start
 * that finishes after a newer start or stop closes what it opened instead of keeping it.
 */
type FetchHandler = (req: Request, env: unknown) => Response | Promise<Response>;

/**
 * A request on the Wi-Fi listener for `ip` must be addressed to that address. Otherwise a device
 * on the network could send this PC's or the phone's Host header and have its wrong passwords
 * counted against the phone's sign-in limit instead of the Wi-Fi one.
 */
export function guardWifiFetch(ip: string, port: number, getFetch: () => FetchHandler): FetchHandler {
  const expected = `${ip}:${port}`.toLowerCase();
  return (req, env) => ((req.headers.get('host') ?? '').toLowerCase() === expected ? getFetch()(req, env) : new Response('Forbidden host', { status: 403 }));
}

/** Time limits and a connection cap, so slow or idle devices on the network can't pile up connections. */
export function limitWifiServer(s: ServerType): void {
  const server = s as ServerType & { headersTimeout: number; requestTimeout: number; keepAliveTimeout: number; maxConnections: number; setTimeout(ms: number): unknown };
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.maxConnections = 64;
  // Ends a connection that sends and receives nothing for two minutes (a stalled download, too).
  server.setTimeout(120_000);
}

export function createWifiController(config: AppConfig, getFetch: () => FetchHandler): WifiController {
  let servers: ServerType[] = [];
  let generation = 0;
  const port = Number(process.env.ABM_WIFI_PORT) || DEFAULT_WIFI_PORT;

  const closeAll = (list: ServerType[]) =>
    Promise.all(
      list.map(
        (s) =>
          new Promise<void>((resolve) => {
            s.close(() => resolve());
            // close() keeps connections that are in the middle of a request; end those too.
            (s as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
            setTimeout(resolve, 2000).unref();
          }),
      ),
    ).then(() => undefined);

  const stop = () => {
    generation += 1;
    const list = servers;
    servers = [];
    return closeAll(list);
  };

  const listenOn = (ip: string, cert: WifiCertificate) =>
    new Promise<ServerType>((resolve, reject) => {
      const s = serve(
        {
          fetch: guardWifiFetch(ip, port, getFetch),
          createServer: createHttpsServer,
          serverOptions: { pfx: cert.pfx, passphrase: cert.passphrase, handshakeTimeout: 10_000 },
          hostname: ip,
          port,
        },
        () => resolve(s),
      );
      limitWifiServer(s);
      s.once('error', reject);
    });

  const turnedOff = { ok: false, error: 'Home Wi-Fi access was turned off while it was starting.' } as const;

  return {
    running: () => servers.length > 0,
    stop,
    async start() {
      const mine = ++generation;
      const ips = lanAddresses(await physicalAdapterNames());
      if (mine !== generation) return turnedOff;
      if (ips.length === 0) return { ok: false, error: "This laptop isn't connected to a home network (Wi-Fi or Ethernet) right now." };
      let cert: WifiCertificate;
      try {
        cert = await ensureCertificate(config, ips);
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
      if (mine !== generation) return turnedOff;
      await closeAll(servers.splice(0));
      const opened: ServerType[] = [];
      try {
        for (const ip of ips) opened.push(await listenOn(ip, cert));
      } catch (err) {
        await closeAll(opened);
        const e = err as NodeJS.ErrnoException;
        return { ok: false, error: e.code === 'EADDRINUSE' ? `Port ${port} is already in use on this laptop. Set ABM_WIFI_PORT to another port.` : e.message };
      }
      if (mine !== generation) {
        await closeAll(opened);
        return turnedOff;
      }
      servers = opened;
      log.info(`home Wi-Fi access listening on ${ips.map((ip) => `https://${ip}:${port}`).join(', ')}`);
      return { ok: true, port, hosts: ips.map((ip) => `${ip}:${port}`), fingerprint: cert.fingerprint };
    },
  };
}
