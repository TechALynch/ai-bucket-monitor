#!/usr/bin/env node
// Fake `codex` for tests: speaks the app-server JSON-RPC subset AI Bucket Monitor uses.
// Behaviour is chosen with FAKE_CODEX_MODE: ok | signed_out | api_key | limits_error | hang | crash
import { createInterface } from 'node:readline';

const mode = process.env.FAKE_CODEX_MODE || 'ok';
if (process.argv[2] !== 'app-server') {
  console.error('fake codex only supports app-server');
  process.exit(2);
}
if (mode === 'crash') {
  console.error('simulated crash');
  process.exit(3);
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const now = Math.floor(Date.now() / 1000);
const snapshot = {
  limitId: 'codex',
  limitName: null,
  normalModelSlug: null,
  primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: now + 3600 },
  secondary: { usedPercent: 17, windowDurationMins: 10080, resetsAt: now + 4 * 86400 },
  credits: { hasCredits: true, unlimited: false, balance: '125.5' },
  individualLimit: null,
  spendControlReached: false,
  planType: 'pro',
  rateLimitReachedType: null,
};

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (mode === 'hang') return;
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'windows', platformOs: 'windows' } });
  } else if (msg.method === 'account/read') {
    if (mode === 'signed_out') send({ id: msg.id, result: { account: null, requiresOpenaiAuth: true } });
    else if (mode === 'api_key') send({ id: msg.id, result: { account: { type: 'apiKey' }, requiresOpenaiAuth: true } });
    else send({ id: msg.id, result: { account: { type: 'chatgpt', email: 'tester@example.com', planType: 'pro' }, requiresOpenaiAuth: true } });
  } else if (msg.method === 'account/rateLimits/read') {
    if (msg.params && msg.params.supportsLunaReserve !== undefined) {
      send({ id: msg.id, error: { code: -1, message: 'test: supportsLunaReserve must never be sent' } });
      return;
    }
    if (mode === 'limits_error') {
      send({ id: msg.id, error: { code: -32000, message: 'usage endpoint unavailable' } });
      return;
    }
    send({
      id: msg.id,
      result: {
        ordinaryUsageAllowed: true,
        rateLimits: snapshot,
        rateLimitsByLimitId: {
          codex: snapshot,
          codex_other: { ...snapshot, limitId: 'codex_other', limitName: 'GPT-5.5 Spark', primary: null, secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: now + 5 * 86400 }, credits: null },
        },
        rateLimitResetCredits: { availableCount: 2, credits: null },
        accountId: 'acct_test',
        rateLimitUpsell: null,
      },
    });
  } else if (msg.method?.startsWith('account/rateLimitResetCredit') || msg.method === 'account/sendAddCreditsNudgeEmail') {
    send({ id: msg.id, error: { code: -1, message: 'test: forbidden method was called' } });
  }
});
rl.on('close', () => process.exit(0));
