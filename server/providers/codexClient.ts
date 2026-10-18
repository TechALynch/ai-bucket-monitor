import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { killTree, type ResolvedCommand } from '../lib/exec.ts';
import { APP_VERSION } from '../config.ts';

// Minimal client for the official Codex app-server protocol (JSON-RPC 2.0 over stdio,
// one JSON object per line, "jsonrpc" field omitted). Only read-only methods are used:
//   initialize → initialized → account/read → account/rateLimits/read
// Never call account/rateLimitResetCredit/consume or account/sendAddCreditsNudgeEmail,
// and never send supportsLunaReserve.

export interface CodexRateLimitWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

export interface CodexRateLimitSnapshot {
  limitId: string | null;
  limitName: string | null;
  normalModelSlug: string | null;
  primary: CodexRateLimitWindow | null;
  secondary: CodexRateLimitWindow | null;
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null;
  individualLimit: { limit: string; used: string; remainingPercent: number; resetsAt: number } | null;
  spendControlReached: boolean | null;
  planType: string | null;
  rateLimitReachedType: string | null;
}

export interface CodexRateLimitsResponse {
  ordinaryUsageAllowed: boolean | null;
  rateLimits: CodexRateLimitSnapshot;
  rateLimitsByLimitId: Record<string, CodexRateLimitSnapshot> | null;
  rateLimitResetCredits: {
    availableCount: number;
    credits: { id: string; title: string | null; expiresAt: number | null; status: string }[] | null;
  } | null;
}

export type CodexAccount =
  | { type: 'chatgpt'; email: string | null; planType: string }
  | { type: 'apiKey' }
  | { type: string };

export interface CodexReadResult {
  account: CodexAccount | null;
  requiresOpenaiAuth: boolean;
  rateLimits: CodexRateLimitsResponse | null;
  rateLimitsError: string | null;
}

export class CodexProtocolError extends Error {}

export function readCodexUsage(cmd: ResolvedCommand, opts: { timeoutMs?: number; resetCreditDetails?: boolean } = {}): Promise<CodexReadResult> {
  const timeoutMs = opts.timeoutMs ?? 25000;
  return new Promise((resolve, reject) => {
    // Like every other provider command, it starts in the home folder, never in the app folder
    // (Windows looks in the current folder first, and the app folder may be synced).
    const child = spawn(cmd.file, [...cmd.prefixArgs, 'app-server'], {
      cwd: homedir(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1' },
    });
    let settled = false;
    let buffer = '';
    let stderr = '';
    const result: CodexReadResult = { account: null, requiresOpenaiAuth: false, rateLimits: null, rateLimitsError: null };

    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.stdin!.end();
      } catch {
        /* already closed */
      }
      // app-server exits on stdin EOF; make sure the process tree is gone shortly after.
      setTimeout(() => killTree(child), 1500).unref();
      if (err) reject(err);
      else resolve(result);
    };

    const send = (msg: Record<string, unknown>) => {
      child.stdin!.write(JSON.stringify(msg) + '\n');
    };

    const timer = setTimeout(() => finish(new CodexProtocolError('Codex did not answer within ' + Math.round(timeoutMs / 1000) + ' seconds.')), timeoutMs);

    child.on('error', (err) => finish(new CodexProtocolError(`Could not start Codex: ${err.message}`)));
    child.on('exit', (code) => {
      if (!settled) {
        const tail = stderr.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300);
        finish(new CodexProtocolError(`Codex app-server exited early (code ${code ?? 'unknown'}). ${tail}`.trim()));
      }
    });
    child.stderr!.on('data', (d) => {
      if (stderr.length < 64 * 1024) stderr += d.toString();
    });
    child.stdout!.on('data', (chunk) => {
      buffer += chunk.toString();
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let msg: { id?: number | string; result?: unknown; error?: { message?: string }; method?: string };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return finish(new CodexProtocolError(`Codex initialize failed: ${msg.error.message ?? 'unknown error'}`));
          send({ method: 'initialized' });
          send({ method: 'account/read', id: 2, params: { refreshToken: false } });
        } else if (msg.id === 2) {
          if (msg.error) {
            return finish(new CodexProtocolError(`Codex account read failed: ${msg.error.message ?? 'unknown error'}`));
          }
          const r = msg.result as { account: CodexAccount | null; requiresOpenaiAuth: boolean };
          result.account = r?.account ?? null;
          result.requiresOpenaiAuth = Boolean(r?.requiresOpenaiAuth);
          if (result.account && result.account.type === 'chatgpt') {
            send({
              method: 'account/rateLimits/read',
              id: 3,
              params: { excludeResetCreditDetails: !opts.resetCreditDetails },
            });
          } else {
            finish(null);
          }
        } else if (msg.id === 3) {
          if (msg.error) result.rateLimitsError = msg.error.message ?? 'Codex could not read usage limits.';
          else result.rateLimits = msg.result as CodexRateLimitsResponse;
          finish(null);
        }
      }
    });

    send({
      method: 'initialize',
      id: 1,
      params: {
        clientInfo: { name: 'ai_bucket_monitor', title: 'AI Bucket Monitor', version: APP_VERSION },
        capabilities: { experimentalApi: false, requestAttestation: false },
      },
    });
  });
}
