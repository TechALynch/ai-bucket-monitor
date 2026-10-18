import { randomBytes, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import { noteHashTime } from '../lib/diagnostics.ts';
import type { Argon2Job, Argon2Reply } from './argon2-worker.ts';

// Argon2id via Node's built-in implementation (Node >= 24.7). Parameters follow
// RFC 9106 §4 "second recommended option": 64 MiB, 3 passes. Stored as a PHC string.
const PARAMS = { memory: 65536, passes: 3, parallelism: 1, tagLength: 32 } as const;

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;

// The hash runs on a worker thread. Node before 24.16 runs a whole derivation on the calling thread
// inside the async crypto.argon2() before queuing the real one (nodejs/node#62863), which held up
// every request for a few hundred ms. One worker is enough: password checks already wait their turn
// (withAuthLock in app.ts). It is started on first use and does not keep the process alive when idle.
interface Argon2Thread {
  worker: Worker;
  jobs: Map<number, { resolve: (key: Buffer) => void; reject: (err: Error) => void }>;
}
let thread: Argon2Thread | null = null;
let nextJobId = 0;

function startThread(): Argon2Thread {
  const worker = new Worker(new URL('./argon2-worker.ts', import.meta.url), { name: 'argon2' });
  const t: Argon2Thread = { worker, jobs: new Map() };
  worker.on('message', (reply: Argon2Reply) => {
    const job = t.jobs.get(reply.id);
    if (!job) return;
    t.jobs.delete(reply.id);
    if (t.jobs.size === 0) worker.unref();
    if ('error' in reply) job.reject(reply.error);
    else job.resolve(Buffer.from(reply.key.buffer, reply.key.byteOffset, reply.key.byteLength));
  });
  const fail = (err: Error) => {
    if (thread === t) thread = null;
    for (const job of t.jobs.values()) job.reject(err);
    t.jobs.clear();
  };
  worker.on('error', fail);
  worker.on('exit', (code) => fail(new Error(`The password hashing thread stopped (exit code ${code}).`)));
  worker.unref();
  return t;
}

function derive(
  password: string,
  salt: Buffer,
  p: { memory: number; passes: number; parallelism: number; tagLength: number },
): Promise<Buffer> {
  const started = performance.now();
  thread ??= startThread();
  const t = thread;
  const id = nextJobId++;
  const job: Argon2Job = {
    id,
    message: Buffer.from(password.normalize('NFKC'), 'utf8'),
    nonce: salt,
    memory: p.memory,
    passes: p.passes,
    parallelism: p.parallelism,
    tagLength: p.tagLength,
  };
  return new Promise<Buffer>((resolve, reject) => {
    t.jobs.set(id, { resolve, reject });
    t.worker.ref(); // a pending hash keeps the process alive (the reset-password CLI awaits one)
    t.worker.postMessage(job);
  }).finally(() => noteHashTime(performance.now() - started));
}

const b64 = (buf: Buffer) => buf.toString('base64').replace(/=+$/, '');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, PARAMS);
  return `$argon2id$v=19$m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}$${b64(salt)}$${b64(key)}`;
}

export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  const parts = phc.split('$');
  // ['', 'argon2id', 'v=19', 'm=..,t=..,p=..', salt, hash]
  if (parts.length !== 6 || parts[1] !== 'argon2id' || parts[2] !== 'v=19') return false;
  const params = Object.fromEntries(
    parts[3]!.split(',').map((kv) => {
      const [k, v] = kv.split('=');
      return [k, Number(v)];
    }),
  ) as Record<string, number>;
  const salt = Buffer.from(parts[4]!, 'base64');
  const expected = Buffer.from(parts[5]!, 'base64');
  if (!params.m || !params.t || !params.p || expected.length < 16) return false;
  const actual = await derive(password, salt, {
    memory: params.m,
    passes: params.t,
    parallelism: params.p,
    tagLength: expected.length,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Returns an error message, or null when the password is acceptable. */
export function validateNewPassword(password: unknown, username = 'admin'): string | null {
  if (typeof password !== 'string') return 'Enter a password.';
  if (password.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (password.length > PASSWORD_MAX_LENGTH) return `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  if (password.trim().toLowerCase() === username.toLowerCase()) return 'The password cannot be the username.';
  if (/^(.)\1+$/.test(password)) return 'Avoid a single repeated character.';
  return null;
}
