import { spawn } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { homedir, networkInterfaces } from 'node:os';
import path from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { ensureDir, type AppConfig } from './config.ts';
import { POWERSHELL } from './lib/exec.ts';
import { log } from './lib/log.ts';

// Home Wi-Fi access: an extra HTTPS listener on the local network, used only while the owner has
// turned it on. Requests through it are treated like phone requests (password always required,
// nothing that runs programs on the laptop). The certificate is made on this PC for its local
// addresses; phones show a warning the first time, and the owner can compare its fingerprint.

export const DEFAULT_WIFI_PORT = 4843;

const PRIVATE_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const VIRTUAL_ADAPTER = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|loopback|tailscale|zerotier|vpn/i;

/** This PC's addresses on local networks (home Wi-Fi or Ethernet), skipping virtual adapters and VPNs. */
export function lanAddresses(): string[] {
  const found: string[] = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    if (VIRTUAL_ADAPTER.test(name)) continue;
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
// data folder, then removed from the store. Inputs arrive through environment variables.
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
  Remove-Item -LiteralPath ("Cert:\CurrentUser\My\" + $cert.Thumbprint)
  'ok'
} catch {
  'error: ' + $_.Exception.Message
}
`;

function runPowerShell(script: string, env: Record<string, string>): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      cwd: homedir(),
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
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

/** Runs the Wi-Fi HTTPS listener for the given request handler. */
export function createWifiController(config: AppConfig, getFetch: () => (req: Request, env: unknown) => Response | Promise<Response>): WifiController {
  let server: ServerType | null = null;
  const port = Number(process.env.ABM_WIFI_PORT) || DEFAULT_WIFI_PORT;

  const stop = () =>
    new Promise<void>((resolve) => {
      if (!server) return resolve();
      const s = server;
      server = null;
      s.close(() => resolve());
      setTimeout(resolve, 2000).unref();
    });

  return {
    running: () => server !== null,
    stop,
    async start() {
      const ips = lanAddresses();
      if (ips.length === 0) return { ok: false, error: "This laptop isn't connected to a home network (Wi-Fi or Ethernet) right now." };
      let cert: WifiCertificate;
      try {
        cert = await ensureCertificate(config, ips);
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
      await stop();
      return new Promise<WifiStartResult>((resolve) => {
        const s = serve(
          {
            fetch: (req, env) => getFetch()(req, env),
            createServer: createHttpsServer,
            serverOptions: { pfx: cert.pfx, passphrase: cert.passphrase },
            hostname: '0.0.0.0',
            port,
          },
          () => {
            server = s;
            log.info(`home Wi-Fi access listening on ${ips.map((ip) => `https://${ip}:${port}`).join(', ')}`);
            resolve({ ok: true, port, hosts: ips.map((ip) => `${ip}:${port}`), fingerprint: cert.fingerprint });
          },
        );
        s.once('error', (err: NodeJS.ErrnoException) => {
          resolve({
            ok: false,
            error: err.code === 'EADDRINUSE' ? `Port ${port} is already in use on this laptop. Set ABM_WIFI_PORT to another port.` : err.message,
          });
        });
      });
    },
  };
}
