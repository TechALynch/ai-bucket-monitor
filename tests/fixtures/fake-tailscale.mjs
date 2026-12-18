#!/usr/bin/env node
// Fake `tailscale` for tests. FAKE_TS_MODE: ok | serve-disabled | no-https | stopped | funnel (serve status reports Funnel on) | status-broken (serve status fails) | approved-quickly | other-error | phone-offline (the phone joined but has Tailscale off) | phone-stale (the device list still calls the phone online, but it doesn't answer a ping) | no-answer (every command fails as when Tailscale's service doesn't take the call)
// FAKE_TS_SERVE_TARGET: what serve status says the phone link (laptop.tail1234.ts.net:443) forwards to; `none` for no Serve settings at all (default http://127.0.0.1:FAKE_TS_PORT, port 4829).
// FAKE_TS_NAME: this PC's tailnet name (default laptop.tail1234.ts.net).
// Each call is appended to FAKE_TS_LOG when set.
import { appendFileSync } from 'node:fs';

const mode = process.env.FAKE_TS_MODE || 'ok';
const args = process.argv.slice(2);
if (process.env.FAKE_TS_LOG) appendFileSync(process.env.FAKE_TS_LOG, JSON.stringify(args) + '\n');

if (mode === 'no-answer') {
  // What Tailscale 1.106 prints when its service runs but its pipe doesn't take the call.
  console.error('failed to connect to local tailscaled (which appears to be running as tailscaled.exe, pid 4242). Got error: Get "http://local-tailscaled.sock/localapi/v0/status": open \\\\.\\pipe\\ProtectedPrefix\\Administrators\\Tailscale\\tailscaled: All pipe instances are busy.');
  process.exit(1);
}

if (args[0] === 'status') {
  console.log(
    JSON.stringify({
      BackendState: mode === 'stopped' ? 'Stopped' : 'Running',
      // The names Tailscale may issue HTTPS certificates for appear only once HTTPS is turned on for the tailnet.
      CertDomains: mode === 'serve-disabled' || mode === 'no-https' ? [] : ['laptop.tail1234.ts.net'],
      CurrentTailnet: { Name: 'owner@example.com' },
      User: { 1: { LoginName: 'owner@example.com' } },
      Self: { DNSName: `${process.env.FAKE_TS_NAME || 'laptop.tail1234.ts.net'}.`, OS: 'windows', UserID: 1 },
      Peer: { a: { OS: 'iOS', Online: mode !== 'phone-offline', TailscaleIPs: ['100.64.0.9'] }, b: { OS: 'windows', Online: true, TailscaleIPs: ['100.64.0.10'] } },
    }),
  );
  process.exit(0);
}

if (args[0] === 'ping') {
  if (mode === 'phone-offline' || mode === 'phone-stale') {
    console.log('ping "phone" timed out');
    console.error('no reply');
    process.exit(1);
  }
  console.log(`pong from phone (${args[args.length - 1]}) via DERP(test) in 42ms`);
  process.exit(0);
}

if (args[0] === 'serve' && args[1] === 'status') {
  if (mode === 'status-broken') {
    console.error('error: could not read the serve config');
    process.exit(1);
  }
  if (process.env.FAKE_TS_SERVE_TARGET === 'none') {
    // Tailscale prints null when there are no Serve settings at all.
    console.log('null');
    process.exit(0);
  }
  const host = 'laptop.tail1234.ts.net:443';
  const target = process.env.FAKE_TS_SERVE_TARGET || `http://127.0.0.1:${process.env.FAKE_TS_PORT || 4829}`;
  const web = { [host]: { Handlers: { '/': { Proxy: target } } } };
  console.log(JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: web, AllowFunnel: mode === 'funnel' ? { [host]: true } : {} }));
  process.exit(0);
}

if (args[0] === 'serve') {
  if (args.includes('off')) process.exit(0);
  if (mode === 'approved-quickly') {
    // The owner approves within the wait: the CLI prints its request, then applies the forward.
    console.log('\nServe is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=TESTNODE\n');
    setTimeout(() => process.exit(0), 300);
  } else if (mode === 'other-error') {
    console.error('error: something else went wrong; details at https://login.tailscale.com/admin/machines');
    process.exit(1);
  } else if (mode === 'serve-disabled') {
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
