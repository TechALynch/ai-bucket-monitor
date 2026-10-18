import { argon2Sync } from 'node:crypto';
import { parentPort } from 'node:worker_threads';

// The worker thread that server/auth/password.ts runs Argon2id on, so a hash never holds up the
// server's event loop. Jobs arrive one at a time and are answered in order.

export interface Argon2Job {
  id: number;
  message: Uint8Array;
  nonce: Uint8Array;
  memory: number;
  passes: number;
  parallelism: number;
  tagLength: number;
}

export type Argon2Reply = { id: number; key: Uint8Array } | { id: number; error: Error };

parentPort?.on('message', ({ id, ...params }: Argon2Job) => {
  let reply: Argon2Reply;
  try {
    reply = { id, key: argon2Sync('argon2id', params) };
  } catch (err) {
    reply = { id, error: err as Error };
  }
  parentPort!.postMessage(reply);
});
