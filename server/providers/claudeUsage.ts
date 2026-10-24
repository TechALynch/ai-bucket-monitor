import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { killTree, type ResolvedCommand } from '../lib/exec.ts';

// Claude Code's own structured /usage data, through its headless control protocol (the stream-json
// input is documented; the `get_usage` request is not, so this is Experimental):
// `claude -p --input-format stream-json` answers a `get_usage` control request with the plan's
// rate-limit windows from the claude.ai usage endpoint. Only control requests are ever sent
// (initialize, get_usage) and never a user message, so no model turn can start. The reply also
// carries the session's own cost and model usage, which must be zero; anything else pauses checks.

export interface ClaudeUsageWindow {
  utilization: number | null;
  resets_at: string | null;
}

export interface ClaudeUsageReply {
  session: { total_cost_usd: number; total_api_duration_ms: number; model_usage: Record<string, unknown> };
  subscription_type: string | null;
  rate_limits_available: boolean;
  rate_limits: {
    five_hour?: ClaudeUsageWindow | null;
    seven_day?: ClaudeUsageWindow | null;
    seven_day_oauth_apps?: ClaudeUsageWindow | null;
    seven_day_opus?: ClaudeUsageWindow | null;
    seven_day_sonnet?: ClaudeUsageWindow | null;
    /** A one-time "Claude Code and Cowork credit": utilization of the credit, resets_at = when it expires. */
    cinder_cove?: ClaudeUsageWindow | null;
    model_scoped?: { display_name: string; utilization: number | null; resets_at: string | null }[];
    extra_usage?: { is_enabled: boolean; monthly_limit: number | null; used_credits: number | null; utilization: number | null; currency?: string | null } | null;
  } | null;
}

export type ClaudeUsageResult =
  | { ok: true; reply: ClaudeUsageReply }
  /** `spent` is set when the CLI showed any sign of a model turn; checks must pause. */
  | { ok: false; error: string; spent?: string };

/**
 * The environment for Claude Code child processes: without the variables a Claude desktop
 * session sets for its own children (CLAUDE_CODE_SIMPLE, a proxy ANTHROPIC_BASE_URL, ...), so the
 * CLI reports its own sign-in, whoever started this server. CLAUDE_CONFIG_DIR is kept.
 */
export function claudeChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1' };
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(claude|anthropic)/i.test(k) && k.toUpperCase() !== 'CLAUDE_CONFIG_DIR') continue;
    env[k] = v;
  }
  return env;
}

export const GET_USAGE_ARGS = [
  '-p',
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  '--verbose',
  '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  '--no-session-persistence',
  '--disable-slash-commands',
  '--tools', '',
  // The user's own hooks and plugins' hooks don't run for these checks (they could do work, or spend
  // usage, outside what the check can see).
  '--settings', '{"disableAllHooks":true}',
];

/** Signs of a model turn in a get_usage reply (it must report a zero-cost, empty session). */
export function spentInSession(reply: ClaudeUsageReply): string | null {
  const s = reply.session;
  if (!s) return null;
  const models = s.model_usage && typeof s.model_usage === 'object' ? Object.keys(s.model_usage) : [];
  if ((typeof s.total_cost_usd === 'number' && s.total_cost_usd > 0) || models.length > 0 || (s.total_api_duration_ms ?? 0) > 0) {
    return `session reported $${s.total_cost_usd ?? 0} and ${models.length} model(s)`;
  }
  return null;
}

export function readClaudeUsage(cmd: ResolvedCommand, opts: { cwd?: string; timeoutMs?: number } = {}): Promise<ClaudeUsageResult> {
  const timeoutMs = opts.timeoutMs ?? 30000;
  return new Promise((resolve) => {
    const child = spawn(cmd.file, [...cmd.prefixArgs, ...GET_USAGE_ARGS], {
      cwd: opts.cwd ?? homedir(),
      env: claudeChildEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let settled = false;
    let buffer = '';
    let stderr = '';
    let reply: ClaudeUsageReply | null = null;
    let failure: string | null = null;
    // Any model output at any point, even after the usage reply, counts: the check must pause.
    let spent: string | null = null;

    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (spent) return resolve({ ok: false, error: 'Claude Code started a model turn.', spent });
      if (reply) {
        const inSession = spentInSession(reply);
        return resolve(inSession ? { ok: false, error: 'Claude Code reported model usage in the check.', spent: inSession } : { ok: true, reply });
      }
      resolve({ ok: false, error: failure ?? (stderr.trim().split(/\r?\n/).pop() || 'Claude Code exited without reporting usage.') });
    };
    const closeInput = () => {
      try {
        child.stdin.end();
      } catch {
        /* already closed */
      }
    };
    // Wait for Claude Code to exit on its own after its input closes, reading everything it prints.
    const timer = setTimeout(() => {
      if (!reply && !spent) failure = 'Claude Code took too long to report usage.';
      killTree(child);
      settle();
    }, timeoutMs);

    const onLine = (line: string) => {
      let msg: { type?: string; response?: { subtype?: string; request_id?: string; response?: unknown; error?: string } };
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.type === 'assistant' || msg.type === 'result') {
        spent = spent ?? `unexpected ${msg.type} message`;
        closeInput();
        return;
      }
      if (msg.type !== 'control_response' || msg.response?.request_id !== 'abm-usage') return;
      if (msg.response.subtype !== 'success' || !msg.response.response) {
        failure = `Claude Code could not report usage${msg.response.error ? `: ${msg.response.error}` : '.'}`;
      } else {
        reply = msg.response.response as ClaudeUsageReply;
      }
      closeInput();
    };
    child.stdout.on('data', (d: Buffer) => {
      buffer += d.toString();
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) onLine(line);
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    child.on('error', (err) => {
      failure = `Could not run Claude Code: ${err.message}`;
      settle();
    });
    child.on('close', () => {
      if (buffer.trim()) onLine(buffer.trim());
      settle();
    });

    const send = (o: unknown) => child.stdin.write(`${JSON.stringify(o)}\n`);
    send({ type: 'control_request', request_id: 'abm-init', request: { subtype: 'initialize' } });
    send({ type: 'control_request', request_id: 'abm-usage', request: { subtype: 'get_usage', skip_behaviors: true } });
  });
}
