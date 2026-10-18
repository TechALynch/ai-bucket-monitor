import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { hostTimeZone } from './lib/time.ts';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readPackageVersion(): string {
  try {
    const v = (JSON.parse(readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && /^\d+\.\d+\.\d+/.test(v) ? v : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const APP_VERSION = readPackageVersion();
/** The monitoring computer's own time zone (ABM_TIMEZONE overrides it). Used for calendar days and server-side dates. */
export const DISPLAY_TIMEZONE = hostTimeZone();

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  distDir: string;
  /** Extra host:port values accepted in the Host header (dev server proxy). */
  extraAllowedHosts: string[];
  fixtureScenario: string | null;
  claudeConfigDir: string;
  isDev: boolean;
  /** Disable spawning provider CLIs (tests). */
  disableProviderProcesses: boolean;
}

/**
 * Default data folder: %LOCALAPPDATA%\AIBucketMonitor on Windows. It is deliberately outside the
 * app folder, which may sit inside a OneDrive/Google Drive-synced Documents folder: sync tools can
 * corrupt a live SQLite database and would upload local-only data.
 */
export function defaultDataRoot(): string {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, 'AIBucketMonitor');
  return path.join(homedir(), '.local', 'share', 'ai-bucket-monitor');
}

function parsePort(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const env = process.env;
  const argFixtures = process.argv.find((a) => a.startsWith('--fixtures'));
  const fixtureScenario =
    env.ABM_FIXTURES && env.ABM_FIXTURES !== '0'
      ? env.ABM_FIXTURES === '1'
        ? 'mixed'
        : env.ABM_FIXTURES
      : argFixtures
        ? argFixtures.split('=')[1] || 'mixed'
        : null;

  const host = env.ABM_HOST || '127.0.0.1';
  const config: AppConfig = {
    host,
    port: parsePort(env.ABM_PORT, 4829),
    // Demo (fixture) mode always uses its own database so demo data never mixes with real data,
    // including when ABM_DATA_DIR points at a custom folder.
    dataDir: path.resolve(env.ABM_DATA_DIR || defaultDataRoot(), ...(fixtureScenario ? ['demo'] : [])),
    // The built dashboard. ABM_DIST_DIR lets a build in another folder be served (development and tests).
    distDir: env.ABM_DIST_DIR ? path.resolve(env.ABM_DIST_DIR) : path.join(APP_ROOT, 'dist'),
    // Extra Host values are for the local dev server only; anything that isn't loopback is ignored.
    extraAllowedHosts: (env.ABM_EXTRA_HOSTS || '')
      .split(',')
      .map((s) => s.trim())
      .filter((h) => /^(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/i.test(h)),
    fixtureScenario,
    claudeConfigDir: path.resolve(env.ABM_CLAUDE_CONFIG_DIR || env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude')),
    isDev: env.ABM_DEV === '1',
    disableProviderProcesses: env.ABM_NO_PROVIDER_PROCESSES === '1',
    ...overrides,
  };
  return config;
}

export function ensureDir(dir: string): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export function dataPaths(dataDir: string) {
  return {
    db: path.join(dataDir, 'monitor.db'),
    runtimeDir: path.join(dataDir, 'runtime'),
    pidFile: path.join(dataDir, 'runtime', 'server.pid'),
    shutdownToken: path.join(dataDir, 'runtime', 'shutdown.token'),
    localToken: path.join(dataDir, 'runtime', 'local.token'),
    urlFile: path.join(dataDir, 'runtime', 'server.url'),
    setupCode: path.join(dataDir, 'setup-code.txt'),
    claudeDir: path.join(dataDir, 'claude'),
    claudeRateLimits: path.join(dataDir, 'claude', 'rate-limits.json'),
    claudeLastRun: path.join(dataDir, 'claude', 'statusline-last-run.json'),
    claudeChain: path.join(dataDir, 'claude', 'previous-statusline.json'),
    backupsDir: path.join(dataDir, 'backups'),
    logsDir: path.join(dataDir, 'logs'),
  };
}
