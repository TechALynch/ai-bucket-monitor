#!/usr/bin/env node
// Fake Antigravity CLI for tests. Replies follow the real agy 1.3.2 print-mode JSON shapes.
// FAKE_AGY_MODE: ok | turn (answers with a model turn, as a misrouted prompt would) | fail (error on stderr, exit 1) | abort-trace | signed-out
//   | silent (exit 1, no output) | json-error (an error reply on stdout showing 0 turns, exit 1) | credits-turn
//   | offline (the error agy 1.4 gave on a PC without internet, exit 1)
// Each invocation appends its arguments to FAKE_AGY_LOG when set, and AGY_CLI_DISABLE_AUTO_UPDATE to
// FAKE_AGY_ENV_LOG.
import { appendFileSync } from 'node:fs';

const mode = process.env.FAKE_AGY_MODE || 'ok';
const args = process.argv.slice(2);
if (process.env.FAKE_AGY_LOG) appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(args) + '\n');
if (process.env.FAKE_AGY_ENV_LOG) appendFileSync(process.env.FAKE_AGY_ENV_LOG, JSON.stringify(process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null) + '\n');
const cmd = args[args.indexOf('-p') + 1];

const local = { conversation_id: '', status: 'SUCCESS', duration_seconds: 0, num_turns: 0, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };

if (mode === 'fail') {
  console.error('network error');
  process.exit(1);
} else if (mode === 'abort-trace') {
  // A crash whose stack trace happens to contain words like 'signal' and 'OAuth'.
  console.error('Error: The operation was aborted\n    at AbortSignal.abort (node:internal/abort_controller:1)\n    at OAuthClient.refresh (agy.js:1)');
  process.exit(1);
} else if (mode === 'signed-out') {
  console.error('You are not signed in. Run agy to sign in with Google.');
  process.exit(1);
} else if (mode === 'silent') {
  process.exit(1);
} else if (mode === 'offline') {
  console.error(
    '/usage failed: retrieving quota summary: failed to retrieve user quota summary: failed to get load code assist response: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": dial tcp: lookup daily-cloudcode-pa.googleapis.com: no such host',
  );
  process.exit(1);
} else if (mode === 'json-error') {
  console.log(JSON.stringify({ ...local, status: 'ERROR', error: 'Could not reach the quota service (ETIMEDOUT)' }));
  process.exit(1);
} else if (mode === 'turn' || (mode === 'credits-turn' && cmd === '/credits')) {
  console.log(JSON.stringify({ ...local, conversation_id: 'abc', response: '', num_turns: 1, usage: { input_tokens: 2051, output_tokens: 248, total_tokens: 2299 } }));
} else if (cmd === '/usage') {
  console.log(
    JSON.stringify({
      ...local,
      response: 'Gemini Models\tWeekly Limit Remaining\t99%\t2026-10-16T20:29:06Z\n',
      command: {
        name: 'usage',
        data: {
          description: 'Within each group, models share a weekly limit and a 5-hour limit.',
          groups: [
            {
              name: 'Gemini Models',
              description: 'Models within this group: Gemini Flash, Gemini Pro',
              buckets: [
                { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.989953339099884, reset_time: '2026-10-16T20:29:06Z' },
                { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.25, reset_time: '2026-10-10T01:29:06Z' },
              ],
            },
            {
              name: 'Claude and GPT models',
              description: 'Models within this group: Claude Opus, Claude Sonnet, GPT-OSS',
              buckets: [
                { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1, reset_time: '2026-10-16T20:31:10Z' },
                { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '2026-10-10T01:31:10Z' },
              ],
            },
          ],
        },
      },
    }),
  );
} else if (cmd === '/credits') {
  console.log(JSON.stringify({ ...local, response: 'Remaining credits\t0\n', command: { name: 'credits', data: { remaining_credits: 0, upgrade_uri: 'https://antigravity.google/g1-upgrade' } } }));
} else {
  console.error('unsupported');
  process.exit(2);
}
