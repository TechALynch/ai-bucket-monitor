#!/usr/bin/env node
// Fake `tailscale` for tests. FAKE_TS_MODE: ok | serve-disabled | no-https | stopped
// Each call is appended to FAKE_TS_LOG when set.
import { appendFileSync } from 'node:fs';

const mode = process.env.FAKE_TS_MODE || 'ok';
const args = process.argv.slice(2);
if (process.env.FAKE_TS_LOG) appendFileSync(process.env.FAKE_TS_LOG, JSON.stringify(args) + '\n');

if (args[0] === 'status') {
  console.log(
    JSON.stringify({
      BackendState: mode === 'stopped' ? 'Stopped' : 'Running',
      Self: { DNSName: 'laptop.tail1234.ts.net.', OS: 'windows' },
      Peer: { a: { OS: 'iOS' } },
    }),
  );
  process.exit(0);
}

if (args[0] === 'serve') {
  if (args.includes('off')) process.exit(0);
  if (mode === 'serve-disabled') {
    console.log('\nServe is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=TESTNODE\n');
    // The real CLI waits here for the owner to enable Serve.
    setTimeout(() => process.exit(0), 60000);
  } else if (mode === 'no-https' && args.some((a) => a.startsWith('--https'))) {
    console.error('error: HTTPS certificates are not enabled for this tailnet');
    process.exit(1);
  } else {
    console.log('Available within your tailnet');
    process.exit(0);
  }
} else {
  process.exit(2);
}
