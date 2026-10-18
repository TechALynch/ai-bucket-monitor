import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import type { MiddlewareHandler } from 'hono';

// Timing for finding out why the server was slow to answer (ABM_DIAGNOSTICS=1; the browser tests
// turn it on). Off by default, and then nothing here runs. Lines tagged DIAG name one slow thing
// (a database call, a blocked event loop, a slow request); STATS lines sum up every 10 seconds.
// Only SQL text is logged, never the values bound to it, so no password or token can appear.

export const diagnosticsEnabled = process.env.ABM_DIAGNOSTICS === '1';

const SLOW_SQL_MS = 200;
const SLOW_REQUEST_MS = 2000;
const SLOW_HASH_MS = 1000;
const BLOCKED_LOOP_MS = 500;
const LOOP_TICK_MS = 100;
const STATS_MS = 10 * 1000;

/** What the server was doing when a database call ran: the request, or nothing (background work). */
const activity = new AsyncLocalStorage<string>();

const stamp = () => new Date().toISOString();
/** Until the port is bound nobody is waiting for an answer, so slow start-up work is only noted. */
let serving = false;
const report = (line: string) =>
  serving ? process.stderr.write(`${stamp()} DIAG  ${line}\n`) : process.stdout.write(`${stamp()} NOTE  while starting: ${line}\n`);
const during = () => activity.getStore() ?? 'background work';
const shortSql = (sql: string) => {
  const one = sql.replace(/\s+/g, ' ').trim();
  return one.length > 140 ? `${one.slice(0, 140)}…` : one;
};

/** Calls that only read (get, all), and calls that can write (run, exec): a commit waits for the disk. */
const totals = { read: { calls: 0, ms: 0 }, write: { calls: 0, ms: 0 } };
let slowestMs = 0;
let slowestSql = '';
let worstLoopMs = 0;

type Method = (this: unknown, ...args: unknown[]) => unknown;

function timed(fn: Method, kind: keyof typeof totals, sqlOf: (self: unknown, args: unknown[]) => string): Method {
  return function (this: unknown, ...args: unknown[]): unknown {
    const started = performance.now();
    try {
      return fn.apply(this, args);
    } finally {
      const ms = performance.now() - started;
      totals[kind].calls += 1;
      totals[kind].ms += ms;
      if (ms > slowestMs) {
        slowestMs = ms;
        slowestSql = shortSql(sqlOf(this, args));
      }
      if (ms >= SLOW_SQL_MS) report(`slow database call: ${Math.round(ms)} ms during ${during()}: ${shortSql(sqlOf(this, args))}`);
    }
  };
}

function instrumentSqlite(): void {
  const statement = StatementSync.prototype as unknown as Record<'run' | 'get' | 'all', Method>;
  const sqlOfStatement = (self: unknown) => (self as StatementSync).sourceSQL;
  statement.run = timed(statement.run, 'write', sqlOfStatement);
  statement.get = timed(statement.get, 'read', sqlOfStatement);
  statement.all = timed(statement.all, 'read', sqlOfStatement);
  const database = DatabaseSync.prototype as unknown as Record<'exec', Method>;
  database.exec = timed(database.exec, 'write', (_self, args) => String(args[0]));
}

let lastTick = 0;
let lastCpu = process.cpuUsage();
let lastFaults = 0;

/**
 * How late the event loop is since the last look; a timer that fires late means it was blocked.
 * The CPU time the process used meanwhile tells the two kinds of block apart: about as much CPU as
 * the block lasted means the server was busy working; much less means it was waiting (for the disk,
 * for memory paged out, or for the machine to give it a processor at all).
 */
function checkLoop(): void {
  const now = performance.now();
  const late = now - lastTick - LOOP_TICK_MS;
  const cpu = process.cpuUsage(lastCpu);
  const faults = process.resourceUsage().majorPageFault;
  if (late >= BLOCKED_LOOP_MS) {
    const cpuMs = Math.round((cpu.user + cpu.system) / 1000);
    report(`event loop was blocked for ${Math.round(late)} ms; the server used ${cpuMs} ms of CPU meanwhile and had ${faults - lastFaults} page faults`);
  }
  worstLoopMs = Math.max(worstLoopMs, late);
  lastTick = now;
  lastCpu = process.cpuUsage();
  lastFaults = faults;
}

function watchEventLoop(): void {
  lastTick = performance.now();
  lastCpu = process.cpuUsage();
  lastFaults = process.resourceUsage().majorPageFault;
  setInterval(checkLoop, LOOP_TICK_MS).unref();
  setInterval(() => {
    const { read, write } = totals;
    if (read.calls + write.calls > 0 || worstLoopMs >= BLOCKED_LOOP_MS) {
      const slowest = slowestSql ? `; slowest ${Math.round(slowestMs)} ms: ${slowestSql}` : '';
      process.stdout.write(
        `${stamp()} STATS database: ${read.calls} reads in ${Math.round(read.ms)} ms, ${write.calls} writes in ${Math.round(write.ms)} ms${slowest}; event loop late by up to ${Math.round(worstLoopMs)} ms\n`,
      );
    }
    for (const t of [read, write]) {
      t.calls = 0;
      t.ms = 0;
    }
    slowestMs = 0;
    slowestSql = '';
    worstLoopMs = 0;
  }, STATS_MS).unref();
}

/** Starts the timing. Call before the database is opened, so opening and migrating it are timed too. */
export function startDiagnostics(): void {
  if (!diagnosticsEnabled) return;
  instrumentSqlite();
  watchEventLoop();
  report(`diagnostics on (pid ${process.pid}, libuv thread pool ${process.env.UV_THREADPOOL_SIZE ?? 4})`);
}

/** The server is answering requests: from now on, slow work is reported (DIAG). */
export function noteServing(): void {
  if (!diagnosticsEnabled) return;
  // Start-up work since the last look (the folder permissions, opening the database) counts as start-up.
  checkLoop();
  worstLoopMs = 0;
  serving = true;
}

/** Hono middleware: names the request for the database timing, and reports requests that took long. */
export const timeRequests: MiddlewareHandler = async (c, next) => {
  const label = `${c.req.method} ${c.req.path}`;
  const started = performance.now();
  await activity.run(label, next);
  const ms = performance.now() - started;
  if (ms >= SLOW_REQUEST_MS) report(`slow request: ${label} took ${Math.round(ms)} ms (status ${c.res.status})`);
};

/** Reports a password hash (Argon2, run on libuv's thread pool) that took long. */
export function noteHashTime(ms: number): void {
  if (diagnosticsEnabled && ms >= SLOW_HASH_MS) report(`slow password hash: ${Math.round(ms)} ms during ${during()}`);
}
