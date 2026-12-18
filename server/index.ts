import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp, removeSetupCodeFile } from './app.ts';
import { getAdmin, pruneSessions, randomToken } from './auth/store.ts';
import { dataPaths, ensureDir, loadConfig } from './config.ts';
import { checkpoint, dailyBackup, openDb } from './db.ts';
import { noteServing, startDiagnostics } from './lib/diagnostics.ts';
import { restrictToOwner } from './lib/exec.ts';
import { log } from './lib/log.ts';
import { dataFolderWarnings, privateCopies, probeContainerOnce } from './lib/packageContainer.ts';
import { Monitor } from './monitor.ts';
import { claudeAdapter } from './providers/claude.ts';
import { repairClaudeIntegration } from './providers/claudeBridge.ts';
import { repairSkill } from './providers/claudeSkill.ts';
import { seedDemoHistory } from './demo.ts';
import { fixtureAdapters } from './providers/fixtures.ts';
import { geminiAdapter } from './providers/gemini.ts';
import { grokAdapter } from './providers/grok.ts';
import { openaiAdapter } from './providers/openai.ts';
import { getAccess, NO_WIFI, setAccess } from './access.ts';
import { applyDemoDefaults } from './settings.ts';
import { createWifiController } from './wifi.ts';

startDiagnostics();
const config = loadConfig();
const paths = dataPaths(config.dataDir);
ensureDir(config.dataDir);
ensureDir(paths.runtimeDir);
ensureDir(paths.logsDir);

// Started from inside a packaged app (the Claude desktop app's Code tab), Windows redirects new folders
// in %LOCALAPPDATA% to that app's private copy, and programs inside it see private copies of this data
// folder: say so plainly, since it otherwise looks like a lost password or history.
for (const warning of dataFolderWarnings(config.dataDir, probeContainerOnce(), privateCopies(config.dataDir))) log.warn(warning);

// Loopback only. Phone access goes through the owner's Tailscale, never a wider bind.
if (!['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
  log.error(`Refusing to listen on ${config.host}: AI Bucket Monitor only listens on this PC (127.0.0.1). Use phone access in Settings instead.`);
  process.exit(1);
}

// The data folder holds the setup code and the sign-in tokens: make it readable only by this
// Windows account before anything secret is written. No-password mode depends on it.
const privacyProblem = restrictToOwner(config.dataDir);
if (privacyProblem) log.warn(`Could not make the data folder private to this Windows account (no-password mode stays unavailable): ${privacyProblem}`);

let db: ReturnType<typeof openDb>;
try {
  db = openDb(paths.db, (detail) => log.warn(`database: ${detail}`));
} catch (err) {
  failStartup((err as Error).message);
}
const backupDaily = () => {
  try {
    const file = dailyBackup(db, paths.backupsDir);
    if (file) log.info(`database backed up to ${file}`);
  } catch (err) {
    log.warn(`daily database backup failed: ${(err as Error).message}`);
  }
};
pruneSessions(db);
backupDaily();
setInterval(() => {
  pruneSessions(db);
  checkpoint(db);
}, 60 * 60 * 1000).unref();
setInterval(backupDaily, 6 * 60 * 60 * 1000).unref();

const adapters = config.fixtureScenario ? fixtureAdapters(config.fixtureScenario) : [claudeAdapter, openaiAdapter, geminiAdapter, grokAdapter];
if (config.fixtureScenario) applyDemoDefaults(db);
const monitor = new Monitor(db, config, adapters);

// Demo mode with ABM_DEMO_HISTORY=1: a believable stretch of history for trying the dashboard and for screenshots.
if (config.fixtureScenario === 'mixed' && process.env.ABM_DEMO_HISTORY === '1') {
  try {
    const current = (await Promise.all(adapters.map((a) => a.refresh({ config, db, manual: false, now: new Date() })))).flatMap((r) => r.allowances);
    log.info(`demo history seeded (${seedDemoHistory(db, current)} days of readings)`);
  } catch (err) {
    log.warn(`demo history could not be seeded: ${(err as Error).message}`);
  }
}

// First-run setup code: required to create the admin password, so only someone who can see the
// launcher window (or this PC's data folder) can complete setup. Reused across restarts.
let setupCode: string | null = null;
if (!getAdmin(db)) {
  try {
    setupCode = readFileSync(paths.setupCode, 'utf8').trim();
  } catch {
    setupCode = ''; // none saved yet: a new one is written below
  }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(setupCode)) {
    setupCode = randomToken(12);
    writeFileSync(paths.setupCode, setupCode + '\n', { mode: 0o600 });
  }
  log.info(`First-time setup: the dashboard opens with the setup code filled in. It is also in ${paths.setupCode}`);
} else {
  removeSetupCodeFile(config);
}

// Written once the port is bound (see the listen callback).
const shutdownToken = randomToken(24);
// No-password sign-in proof, rotated on every start; readable only by the owner's account.
const localToken = randomToken(24);

let server: ReturnType<typeof serve> | null = null;
let shuttingDown = false;

function cleanupRuntimeFiles() {
  for (const f of [paths.pidFile, paths.shutdownToken, paths.urlFile, paths.localToken]) {
    try {
      if (existsSync(f)) unlinkSync(f);
    } catch {
      /* ignore */
    }
  }
}

function shutdown(reason: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`stopping (${reason})`);
  monitor.stop();
  void wifi.stop();
  const finish = () => {
    try {
      checkpoint(db);
      db.close();
    } catch {
      /* ignore */
    }
    cleanupRuntimeFiles();
    process.exit(0);
  };
  if (server) {
    server.close(() => finish());
    setTimeout(finish, 3000).unref();
  } else {
    finish();
  }
}

// Home Wi-Fi listener (only runs while the owner has turned it on); serves the same app.
const wifi = createWifiController(config, () => app.fetch);

const app = createApp({
  db,
  config,
  monitor,
  getSetupCode: () => setupCode,
  clearSetupCode: () => {
    setupCode = null;
    removeSetupCodeFile(config);
  },
  shutdownToken,
  localToken,
  dataDirPrivate: !privacyProblem,
  wifi,
  // Demo mode and tests never run Tailscale on a timer.
  watchPhone: !config.fixtureScenario && !config.disableProviderProcesses,
  onShutdown: (by) => shutdown(by),
});

/**
 * Startup can't finish (the runtime files the launcher and scripts rely on can't be written):
 * record why in a file of its own, since console output may have nowhere to go, and exit, rather
 * than keep serving in a state nothing can verify or stop.
 */
function failStartup(why: string): never {
  const line = `${new Date().toISOString()} ERROR startup failed: ${why}\n`;
  try {
    appendFileSync(path.join(paths.logsDir, 'startup-error.log'), line);
  } catch {
    /* nowhere else to write */
  }
  log.error(`startup failed: ${why}`);
  process.exit(1);
}

/** Writes a runtime file, retrying briefly (antivirus or indexers can hold a file for a moment). */
function writeRuntimeFile(file: string, content: string, opts: { mode?: number } = {}): void {
  let last: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      writeFileSync(file, content, opts);
      return;
    } catch (err) {
      last = err;
      const until = Date.now() + 200;
      while (Date.now() < until) {
        /* brief wait before retrying */
      }
    }
  }
  failStartup(`could not write ${file}: ${(last as Error).message}`);
}

server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  const url = `http://${config.host === '::1' ? '[::1]' : config.host}:${info.port}`;
  writeRuntimeFile(paths.shutdownToken, shutdownToken, { mode: 0o600 });
  writeRuntimeFile(paths.localToken, localToken, { mode: 0o600 });
  // The address before the process number: whoever finds a new server.pid also finds its server.url
  // (servers sharing a data folder share these files; the tray tells them apart by the port).
  writeRuntimeFile(paths.urlFile, url);
  writeRuntimeFile(paths.pidFile, String(process.pid));
  log.info(`AI Bucket Monitor running at ${url}${config.fixtureScenario ? ` (DEMO DATA: ${config.fixtureScenario})` : ''}`);
  log.info(`data folder: ${config.dataDir}`);
  noteServing();
  monitor.start();
  // Wi-Fi access stays on across restarts; the laptop's address may have changed meanwhile.
  if (getAccess(db).wifi.enabled && !config.fixtureScenario) {
    void wifi.start().then((r) => {
      const access = getAccess(db);
      if (r.ok && !access.wifi.enabled) {
        // Turned off on the PC while the listener was starting: don't keep it.
        void wifi.stop();
      } else if (r.ok) {
        setAccess(db, { ...access, wifi: { ...access.wifi, port: r.port, hosts: r.hosts, url: `https://${r.hosts[0]}/`, fingerprint: r.fingerprint } });
      } else {
        setAccess(db, { ...access, wifi: NO_WIFI });
        log.warn(`home Wi-Fi access could not start and was turned off: ${r.error}`);
      }
    });
  }
  // If the app folder was moved, point this app's own Claude Code integration at it again.
  if (!config.fixtureScenario && !config.disableProviderProcesses && !config.isDev) {
    repairClaudeIntegration(config)
      .then((repairs) => repairs.forEach((r) => log.info(r)))
      .catch((err) => log.warn(`Claude integration check failed: ${(err as Error).message}`));
    try {
      const skillRepair = repairSkill(config);
      if (skillRepair) log.info(skillRepair);
    } catch (err) {
      log.warn(`/aiusage skill check failed: ${(err as Error).message}`);
    }
  }
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    log.error(`Port ${config.port} is already in use. Another copy may be running, or set ABM_PORT to a different port.`);
    process.exit(2);
  }
  log.error(`server error: ${err.message}`);
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => log.error(`uncaught: ${err.stack ?? err.message}`));
process.on('unhandledRejection', (err) => log.error(`unhandled rejection: ${String(err)}`));
