// Dev helper: completes first-time setup on a demo/test instance using its setup-code file
// and the test-only password from e2e/test-credentials.ts. Usage: node scripts/demo-setup.mjs <port> <dataDir>
import { readFileSync } from 'node:fs';
import path from 'node:path';
const [port, dataDir] = process.argv.slice(2);
const src = readFileSync(path.resolve('e2e/test-credentials.ts'), 'utf8');
const password = /TEST_ADMIN_PASSWORD = '([^']+)'/.exec(src)[1];
const code = readFileSync(path.join(dataDir, 'setup-code.txt'), 'utf8').trim();
const origin = `http://127.0.0.1:${port}`;
const res = await fetch(`${origin}/api/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: origin },
  body: JSON.stringify({ setupCode: code, password }),
});
console.log(res.status, (await res.text()).replace(/"csrfToken":"[^"]+"/, '"csrfToken":"…"'));
