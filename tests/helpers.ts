import http from 'node:http';
import { mkdtempSync } from 'node:fs';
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

export const TEST_LOCAL_TOKEN = 'TEST-LOCAL-TOKEN-abcdefghijklmnop';
export const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

export function tempDir(prefix = 'abm-test-'): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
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

export async function startTestServer(opts: { adapters?: ProviderAdapter[]; scenario?: string; dataDirPrivate?: boolean } = {}): Promise<TestServer> {
  const dataDir = tempDir();
  // Port is unknown until listen; allow any localhost port via a permissive check below.
  const db = openDb(':memory:');
  const placeholder = loadConfig({ dataDir, port: 1, fixtureScenario: opts.scenario ?? 'mixed', disableProviderProcesses: true });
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
    get: (p: string) => rawRequest(s.url, 'GET', p, { headers: { cookie } }),
    post: (p: string, body: unknown = {}) => rawRequest(s.url, 'POST', p, { body, headers: h() }),
    put: (p: string, body: unknown = {}) => rawRequest(s.url, 'PUT', p, { body, headers: h() }),
    del: (p: string) => rawRequest(s.url, 'DELETE', p, { body: {}, headers: h() }),
  };
}
