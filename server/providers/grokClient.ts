import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { killTree, type ResolvedCommand } from '../lib/exec.ts';

// Minimal client for the official Grok Build CLI's agent mode: `grok agent stdio` speaks the Agent
// Client Protocol (JSON-RPC 2.0 over stdio, one JSON object per line). Only two requests are ever
// sent: `initialize`, then the CLI's own `x.ai/billing` extension method, which its /usage screen
// uses. That method reads the subscription's credit usage from xAI with the CLI's own sign-in.
// `session/new`, `session/prompt` and `authenticate` are never sent, so no model turn can start.
// The method is in xAI's open-source CLI (xai-org/grok-build, extensions/billing.rs) but not in
// xAI's user documentation.

export interface GrokCent {
  val?: number;
}

export interface GrokUsagePeriod {
  type?: string;
  start?: string;
  end?: string;
}

export interface GrokBillingConfig {
  creditUsagePercent?: number;
  currentPeriod?: GrokUsagePeriod;
  /** Deprecated by xAI, still sent by older backends. */
  monthlyLimit?: GrokCent;
  used?: GrokCent;
  billingPeriodStart?: string;
  billingPeriodEnd?: string;
  onDemandCap?: GrokCent;
  onDemandUsed?: GrokCent;
  prepaidBalance?: GrokCent;
  isUnifiedBillingUser?: boolean;
  history?: unknown[];
}

export interface GrokBillingResponse {
  config?: GrokBillingConfig | null;
  onDemandEnabled?: boolean | null;
  subscriptionTier?: string | null;
}

export type GrokReadResult =
  | { ok: true; billing: GrokBillingResponse }
  | { ok: false; kind: GrokFailureKind; error: string };

export type GrokFailureKind = 'signed_out' | 'api_key' | 'expired' | 'rate_limited' | 'unsupported_version' | 'unreachable' | 'format';

/** ACP error codes the CLI uses (agent-client-protocol). */
const AUTH_REQUIRED = -32000;
const METHOD_NOT_FOUND = -32601;

/**
 * Removes anything shaped like a credential from text that came from the CLI before it is
 * stored, shown or logged: bearer tokens, JWTs, xAI API keys, and long opaque strings.
 */
export function scrubSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [removed]')
    .replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, '[token removed]')
    .replace(/\bxai-[A-Za-z0-9_-]{8,}/g, '[key removed]')
    .replace(/[A-Za-z0-9_-]{40,}/g, '[removed]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');
}

/** Sorts a failed `x.ai/billing` answer into what the card should say. */
export function classifyGrokError(code: number | undefined, data: string): { kind: GrokFailureKind; error: string } {
  const text = scrubSecrets(data).slice(0, 300);
  if (code === METHOD_NOT_FOUND) return { kind: 'unsupported_version', error: text || 'Method not found.' };
  // The CLI refuses API-key sign-ins for billing ("Billing data requires auth with grok.com").
  if (/requires auth with grok\.com/i.test(text)) return { kind: 'api_key', error: text };
  if (code === AUTH_REQUIRED) return { kind: 'signed_out', error: text || 'Authentication required.' };
  if (/\b429\b|rate.?limit|too many requests/i.test(text)) return { kind: 'rate_limited', error: text };
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|expired|invalid.{0,12}token/i.test(text)) return { kind: 'expired', error: text };
  if (/failed to parse billing data/i.test(text)) return { kind: 'format', error: text };
  return { kind: 'unreachable', error: text || 'Unknown error.' };
}

/**
 * The environment for Grok CLI checks. An xAI API key in this server's environment would make the
 * CLI use it instead of the user's `grok login` sign-in, and API billing is not subscription usage,
 * so it is left out. Telemetry is off for these checks.
 */
export function grokChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(xai_api_key|grok_deployment_key)$/i.test(k)) continue;
    env[k] = v;
  }
  env.NO_COLOR = '1';
  env.GROK_TELEMETRY_ENABLED = '0';
  return env;
}

/** The requests sent, in order. Tests check that nothing else is ever sent. */
export const BILLING_METHODS = ['_x.ai/billing', 'x.ai/billing'] as const;

export function readGrokBilling(cmd: ResolvedCommand, opts: { timeoutMs?: number; cwd?: string } = {}): Promise<GrokReadResult> {
  const timeoutMs = opts.timeoutMs ?? 25000;
  return new Promise((resolve) => {
    const child = spawn(cmd.file, [...cmd.prefixArgs, 'agent', 'stdio'], {
      cwd: opts.cwd ?? homedir(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: grokChildEnv(),
    });
    let settled = false;
    let buffer = '';
    let stderr = '';
    let methodIndex = 0;

    const finish = (r: GrokReadResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.stdin!.end();
      } catch {
        /* already closed */
      }
      setTimeout(() => killTree(child), 1500).unref();
      resolve(r);
    };
    const fail = (kind: GrokFailureKind, error: string) => finish({ ok: false, kind, error: scrubSecrets(error) });

    const send = (msg: Record<string, unknown>) => {
      try {
        child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
      } catch {
        /* the exit handler reports it */
      }
    };
    const askBilling = () => send({ id: 2 + methodIndex, method: BILLING_METHODS[methodIndex], params: {} });

    const timer = setTimeout(() => fail('unreachable', `Grok did not answer within ${Math.round(timeoutMs / 1000)} seconds.`), timeoutMs);

    child.on('error', (err) => fail('unreachable', `Could not start Grok: ${err.message}`));
    child.on('exit', (code) => {
      if (!settled) {
        const tail = stderr.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300);
        fail('unreachable', `grok agent exited early (code ${code ?? 'unknown'}). ${tail}`.trim());
      }
    });
    child.stderr!.on('data', (d) => {
      if (stderr.length < 64 * 1024) stderr += d.toString();
    });
    child.stdout!.on('data', (chunk) => {
      buffer += chunk.toString();
      if (buffer.length > 4 * 1024 * 1024) return fail('format', 'Grok sent an unexpectedly large reply.');
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let msg: { id?: number | string; result?: unknown; error?: { code?: number; message?: string; data?: unknown }; method?: string };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        // Requests from the agent to us (permission prompts, file reads) are refused: this client offers no capabilities.
        if (msg.method !== undefined && msg.id !== undefined) {
          send({ id: msg.id, error: { code: METHOD_NOT_FOUND, message: 'Not supported by AI Bucket Monitor.' } });
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return fail('unreachable', `Grok initialize failed: ${msg.error.message ?? 'unknown error'}`);
          askBilling();
        } else if (msg.id === 2 + methodIndex) {
          if (msg.error) {
            const data = typeof msg.error.data === 'string' ? msg.error.data : msg.error.message ?? '';
            // ACP sends extension methods with a leading underscore; older builds may expect it without.
            if (msg.error.code === METHOD_NOT_FOUND && methodIndex + 1 < BILLING_METHODS.length) {
              methodIndex++;
              askBilling();
              continue;
            }
            const c = classifyGrokError(msg.error.code, data);
            return fail(c.kind, c.error);
          }
          const result = msg.result;
          if (!result || typeof result !== 'object' || Array.isArray(result)) return fail('format', 'Grok returned an empty usage reply.');
          return finish({ ok: true, billing: result as GrokBillingResponse });
        }
      }
    });

    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      },
    });
  });
}
