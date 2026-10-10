#!/usr/bin/env node
// Fake `claude` for tests: only `auth status --json`. FAKE_CLAUDE_MODE: ok | signed_out | api_key
const mode = process.env.FAKE_CLAUDE_MODE || 'ok';
const args = process.argv.slice(2).join(' ');
if (args.startsWith('auth status')) {
  const base = { analyticsDisabled: true, email: 'tester@example.com', subscriptionType: 'max' };
  if (mode === 'signed_out') console.log(JSON.stringify({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }));
  else if (mode === 'api_key') console.log(JSON.stringify({ ...base, loggedIn: true, authMethod: 'api_key', subscriptionType: null }));
  else console.log(JSON.stringify({ ...base, loggedIn: true, authMethod: 'claude.ai' }));
  process.exit(0);
}
console.error('unsupported');
process.exit(2);
