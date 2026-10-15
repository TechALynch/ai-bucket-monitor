// Local account recovery. Run from the app folder (or double-click "Reset Admin Password.cmd"):
//   npm run reset-password                  (menu in a window; sets a new password when piped)
//   npm run reset-password -- --unlock      (only clears a sign-in lockout)
//   npm run reset-password -- --no-password (no password on this PC; refused while phone access is on)
// Anyone who can run this already controls this PC's data folder, so no old password is needed.
// Setting a new password signs out every browser session.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { getAccess, setAccess } from '../access.ts';
import { hashPassword, validateNewPassword } from '../auth/password.ts';
import { ADMIN_USERNAME, getAdmin, resetThrottle, setAdminPassword } from '../auth/store.ts';
import { dataPaths, loadConfig } from '../config.ts';
import { openDbForTool } from '../db.ts';

function promptVisible(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    process.stdout.write(question + '\n');
    return nextPipedLine();
  }
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

let pipedBuffer = '';
let pipedEnded = false;
let pipedWaiter: (() => void) | null = null;

function nextPipedLine(): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.listenerCount('data')) {
    stdin.setEncoding('utf8');
    stdin.on('data', (d: string) => {
      pipedBuffer += d;
      pipedWaiter?.();
    });
    stdin.on('end', () => {
      pipedEnded = true;
      pipedWaiter?.();
    });
  }
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const i = pipedBuffer.indexOf('\n');
      if (i >= 0 || (pipedEnded && pipedBuffer)) {
        const end = i >= 0 ? i : pipedBuffer.length;
        const line = pipedBuffer.slice(0, end).replace(/\r$/, '');
        pipedBuffer = pipedBuffer.slice(end + 1);
        pipedWaiter = null;
        return resolve(line);
      }
      if (pipedEnded) {
        pipedWaiter = null;
        return reject(new Error('No more input.'));
      }
      pipedWaiter = attempt;
    };
    attempt();
  });
}

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    if (!stdin.isTTY) {
      // Piped input (automation/tests): lines can arrive together, so keep a shared buffer.
      process.stdout.write('\n');
      nextPipedLine().then(resolve, reject);
      return;
    }
    let value = '';
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(value);
        }
        if (c === '\u0003') {
          stdin.setRawMode(false);
          process.stdout.write('\n');
          return reject(new Error('Cancelled.'));
        }
        if (c === '\u0008' || c === '\u007f') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        if (c >= ' ') {
          value += c;
          process.stdout.write('*');
        }
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const config = loadConfig();
  const paths = dataPaths(config.dataDir);
  if (!existsSync(paths.db)) {
    console.log(`No database found at ${paths.db}.`);
    console.log('Start the app once with the launcher; first-time setup will ask you to create a password.');
    process.exit(1);
  }
  const db = openDbForTool(paths.db, paths.pidFile, path.join(paths.logsDir, 'server.log'));

  // Choose what to do: flags for scripts, a short menu when run in a window.
  let action: 'password' | 'nopassword' | 'unlock' = process.argv.includes('--unlock')
    ? 'unlock'
    : process.argv.includes('--no-password')
      ? 'nopassword'
      : 'password';
  if (process.stdin.isTTY && !process.argv.some((a) => ['--unlock', '--no-password', '--set'].includes(a))) {
    console.log('AI Bucket Monitor: account recovery');
    console.log('');
    console.log('  1) Set a new password');
    console.log('  2) Use no password on this PC (the desktop icon signs you in; other devices still need it)');
    console.log('  3) Only clear a sign-in lockout');
    console.log('');
    const choice = (await promptVisible('Choose 1, 2 or 3 [1]: ')).trim();
    action = choice === '2' ? 'nopassword' : choice === '3' ? 'unlock' : 'password';
  }

  if (action === 'unlock') {
    resetThrottle(db);
    console.log('Sign-in lockout cleared.');
    db.close();
    return;
  }

  if (action === 'nopassword') {
    const access = getAccess(db);
    if (!getAdmin(db)) {
      console.log('Create a password first (option 1); no-password mode can be turned on afterwards.');
      db.close();
      process.exit(1);
    }
    if (access.phone.enabled || access.phone.cleanupPending || access.wifi.enabled) {
      console.log('Phone or Wi-Fi access is on, and a password is always required while other devices can reach the dashboard.');
      console.log('Set a new password instead (option 1), or turn off phone and Wi-Fi access in Settings first.');
      db.close();
      process.exit(1);
    }
    setAccess(db, { ...access, passwordless: true });
    resetThrottle(db);
    console.log('Done. Opening the dashboard from the AI Bucket Monitor icon on this PC now skips the password.');
    console.log('Other devices can never use it without the password. Turn this off any time in Settings > Access.');
    db.close();
    return;
  }

  console.log('AI Bucket Monitor: reset the admin password');
  console.log(`Username: ${ADMIN_USERNAME}`);
  for (let attempt = 0; attempt < 3; attempt++) {
    const pw = await promptHidden('New password: ');
    const problem = validateNewPassword(pw);
    if (problem) {
      console.log(problem);
      continue;
    }
    const confirm = await promptHidden('Type it again: ');
    if (confirm !== pw) {
      console.log("The passwords don't match. Try again.");
      continue;
    }
    const created = !getAdmin(db);
    setAdminPassword(db, await hashPassword(pw));
    resetThrottle(db);
    console.log(created ? 'Admin account created.' : 'Password updated. All browsers have been signed out.');
    console.log('Sign in at the dashboard with username "admin" and your new password.');
    db.close();
    return;
  }
  console.log('No changes made.');
  db.close();
  process.exit(1);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
