import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { createApp } from '../server/app.ts';
import { loadConfig, type AppConfig } from '../server/config.ts';
import { openDb, type Db } from '../server/db.ts';
import { Monitor } from '../server/monitor.ts';
import { fixtureAdapters } from '../server/providers/fixtures.ts';
import type { ProviderAdapter } from '../server/providers/types.ts';
import { applyDemoDefaults } from '../server/settings.ts';

export const TEST_LOCAL_TOKEN = 'TEST-LOCAL-TOKEN-abcdefghijklmnop';
export const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

// Every folder a test makes is removed after its test file (tests/setup.ts), so runs don't pile up in TEMP.
const made: string[] = [];

export function removeTempDirs(): void {
  for (const dir of made.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* still in use: Windows removes nothing that is open */
    }
  }
}

export function tempDir(prefix = 'abm-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/**
 * A minimal built dashboard in a temporary folder, for tests of the static file server that must not
 * depend on whether `npm run build` has run (CI runs the unit tests before the build).
 */
export function builtDist(): string {
  const dist = path.join(tempDir('abm-dist-'), 'dist');
  mkdirSync(path.join(dist, 'assets'), { recursive: true });
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>built</title>');
  writeFileSync(path.join(dist, 'assets', 'app.js'), 'console.log(1)');
  return dist;
}

export interface TestServer {
  url: string;
  port: number;
  db: Db;
  config: AppConfig;
  monitor: Monitor;
  setupCode: string;
  shutdownToken: string;
  shutdownCalls: number;
  close: () => Promise<void>;
}

/**
 * `demo: false` makes the app behave as a real installation (no demo banner, desktop notifications
 * enabled) while still reading the fixture adapters. Tests using it must not let the app start a
 * real program.
 */
export async function startTestServer(opts: { adapters?: ProviderAdapter[]; scenario?: string; dataDirPrivate?: boolean; demo?: boolean; exportTimeoutMs?: number; distDir?: string } = {}): Promise<TestServer> {
  const dataDir = tempDir();
  // Port is unknown until listen; allow any localhost port via a permissive check below.
  const db = openDb(':memory:');
  const demo = opts.demo ?? true;
  // As the real server does in demo mode (server/index.ts).
  if (demo) applyDemoDefaults(db);
  const placeholder = loadConfig({ dataDir, port: 1, fixtureScenario: demo ? (opts.scenario ?? 'mixed') : null, disableProviderProcesses: demo, ...(opts.distDir ? { distDir: opts.distDir } : {}) });
  const monitor = new Monitor(db, placeholder, opts.adapters ?? fixtureAdapters(opts.scenario ?? 'mixed'));
  let setupCode: string | null = 'TEST-SETUP-CODE-123456';
  const state = { shutdownCalls: 0 };

  return new Promise((resolve) => {
    let app: ReturnType<typeof createApp> | null = null;
    const server = serve({ fetch: (req: Request, env: unknown) => app!.fetch(req, env as never), hostname: '127.0.0.1', port: 0 }, (info: AddressInfo) => {
      const config = { ...placeholder, port: info.port };
      app = createApp({
        db,
        config,
        monitor,
        getSetupCode: () => setupCode,
        clearSetupCode: () => {
          setupCode = null;
        },
        shutdownToken: 'TEST-SHUTDOWN-TOKEN',
        localToken: TEST_LOCAL_TOKEN,
        dataDirPrivate: opts.dataDirPrivate ?? true,
        exportTimeoutMs: opts.exportTimeoutMs,
        onShutdown: () => {
          state.shutdownCalls += 1;
        },
      });
      const url = `http://127.0.0.1:${info.port}`;
      resolve({
        url,
        port: info.port,
        db,
        config,
        monitor,
        setupCode: 'TEST-SETUP-CODE-123456',
        shutdownToken: 'TEST-SHUTDOWN-TOKEN',
        get shutdownCalls() {
          return state.shutdownCalls;
        },
        close: () =>
          new Promise<void>((r) => {
            monitor.stop();
            server.close(() => r());
          }),
      });
    });
  });
}

export interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: () => any;
}

/** Low-level HTTP request with full control over Host/Origin/Cookie headers. */
export function rawRequest(
  base: string,
  method: string,
  pathname: string,
  opts: { body?: unknown; headers?: Record<string, string>; rawBody?: string } = {},
): Promise<RawResponse> {
  const u = new URL(pathname, base);
  const body = opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined);
  const headers: Record<string, string> = {
    host: u.host,
    ...(body !== undefined && opts.rawBody === undefined ? { 'content-type': 'application/json' } : {}),
    ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}),
    ...(opts.headers ?? {}),
  };
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers, agent: false }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data, json: () => JSON.parse(data) }),
      );
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export function cookieFrom(res: RawResponse): string {
  const set = res.headers['set-cookie'] ?? [];
  const c = set.find((s) => s.startsWith('abm_session='));
  if (!c) throw new Error('no session cookie set');
  return c.split(';')[0]!;
}

/** Runs setup and returns an authenticated client. */
export async function setupAndLogin(s: TestServer, password = 'correct horse battery') {
  const res = await rawRequest(s.url, 'POST', '/api/setup', { body: { setupCode: s.setupCode, password } });
  if (res.status !== 200) throw new Error(`setup failed: ${res.status} ${res.body}`);
  return clientFrom(s, cookieFrom(res), res.json().csrfToken as string);
}

export function clientFrom(s: TestServer, cookie: string, csrf: string) {
  const h = (extra: Record<string, string> = {}) => ({ cookie, 'x-csrf-token': csrf, ...extra });
  return {
    cookie,
    csrf,
    // Reads carry the token too: the server treats it as a second credential next to the cookie.
    get: (p: string) => rawRequest(s.url, 'GET', p, { headers: h() }),
    post: (p: string, body: unknown = {}) => rawRequest(s.url, 'POST', p, { body, headers: h() }),
    put: (p: string, body: unknown = {}) => rawRequest(s.url, 'PUT', p, { body, headers: h() }),
    del: (p: string) => rawRequest(s.url, 'DELETE', p, { body: {}, headers: h() }),
  };
}
