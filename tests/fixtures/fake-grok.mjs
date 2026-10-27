#!/usr/bin/env node
// Fake `grok` for tests: speaks the Agent Client Protocol subset AI Bucket Monitor uses
// (`grok agent stdio`: initialize, then the x.ai/billing extension request).
// Behaviour is chosen with FAKE_GROK_MODE:
//   ok | legacy | zero | missing-fields | no-config | unknown-shape | not-unified | signed-out | api-key | expired
//   | rate-limited | network | old-version | plain-only | bad-reply | hang | crash
// Every method received is appended to FAKE_GROK_LOG (one per line) when it is set.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const mode = process.env.FAKE_GROK_MODE || 'ok';
if (process.argv[2] !== 'agent' || process.argv[3] !== 'stdio') {
  console.error('fake grok only supports `agent stdio`');
  process.exit(2);
}
if (mode === 'crash') {
  console.error('simulated crash');
  process.exit(3);
}

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const log = (method) => {
  if (process.env.FAKE_GROK_LOG) appendFileSync(process.env.FAKE_GROK_LOG, `${method}\n`);
};
const day = 86400 * 1000;
const iso = (ms) => new Date(Date.now() + ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

// Shapes follow xai-org/grok-build crates/codegen/xai-grok-shell/src/extensions/billing.rs.
const replies = {
  ok: {
    config: {
      creditUsagePercent: 42.5,
      currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: iso(-3 * day), end: iso(4 * day) },
      onDemandCap: { val: 5000 },
      onDemandUsed: { val: 300 },
      prepaidBalance: { val: 1250 },
      isUnifiedBillingUser: true,
      productUsage: [{ product: 'PRODUCT_GROK_BUILD', usagePercent: 61.2 }],
      history: [{ period: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: iso(-10 * day), end: iso(-3 * day) }, onDemandUsed: { val: 120 } }],
    },
    onDemandEnabled: true,
    subscriptionTier: 'SuperGrok Heavy',
  },
  legacy: {
    config: {
      monthlyLimit: { val: 2000 },
      used: { val: 1234 },
      onDemandCap: { val: 500 },
      billingPeriodStart: iso(-20 * day),
      billingPeriodEnd: iso(10 * day),
      history: [],
    },
  },
  // proto3 JSON leaves out zero values: 0% used and a $0 balance arrive like this.
  zero: {
    config: { currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', start: iso(-1 * day), end: iso(6 * day) }, prepaidBalance: {}, isUnifiedBillingUser: true },
    subscriptionTier: 'SuperGrok',
  },
  'missing-fields': { config: { creditUsagePercent: 12 } },
  'no-config': { config: null, subscriptionTier: 'Free' },
  'unknown-shape': { config: { usageV2: { pct: 50 } } },
  'not-unified': {
    config: { creditUsagePercent: 80, currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY', end: iso(9 * day) }, isUnifiedBillingUser: false },
    subscriptionTier: 'SuperGrok',
  },
};

// `expired` carries a made-up token (payload {"sub":"test"}, dummy signature): the tests check that tokens are
// removed from error text before it is logged, stored or shown. It opens nothing; listed in .gitleaksignore.
const errors = {
  'signed-out': { code: -32000, message: 'Authentication required', data: 'Authentication required to fetch billing data' },
  'api-key': { code: -32000, message: 'Authentication required', data: 'Billing data requires auth with grok.com. Run `grok login` to authenticate.' },
  expired: { code: -32603, message: 'Internal error', data: 'Billing service error: HTTP 401 Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJl' },
  'rate-limited': { code: -32603, message: 'Internal error', data: 'Billing service error: HTTP 429' },
  network: { code: -32603, message: 'Internal error', data: 'Failed to fetch billing data: error sending request for url (https://cli-chat-proxy.grok.com/v1/billing?format=credits)' },
};

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  log(msg.method ?? `reply:${msg.id}`);
  if (mode === 'hang') return;
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] } });
    // A notification the client must ignore.
    send({ method: 'x.ai/notification', params: { note: 'ready' } });
    return;
  }
  const billing = msg.method === '_x.ai/billing' || msg.method === 'x.ai/billing';
  if (!billing) {
    if (msg.id !== undefined && msg.method) send({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (mode === 'old-version' || (mode === 'plain-only' && msg.method === '_x.ai/billing')) {
    send({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (mode === 'bad-reply') {
    send({ id: msg.id, result: 'not an object' });
    return;
  }
  if (errors[mode]) {
    send({ id: msg.id, error: errors[mode] });
    return;
  }
  send({ id: msg.id, result: replies[mode] ?? replies.ok });
});
rl.on('close', () => process.exit(0));
