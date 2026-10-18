// Development: runs the API server (restarts on change) and the Vite dev server together.
//   npm run dev              → real providers, data in %LOCALAPPDATA%\AIBucketMonitor\dev
//   npm run dev:fixtures     → demo data, data in %LOCALAPPDATA%\AIBucketMonitor\demo
// Open http://127.0.0.1:5173
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = process.argv.includes('--fixtures');
const dataRoot = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'AIBucketMonitor') : path.join(homedir(), '.local', 'share', 'ai-bucket-monitor');
const env = {
  ...process.env,
  ABM_DEV: '1',
  // Demo mode shows a believable history (clearly labelled as demo data).
  ...(fixtures ? { ABM_DEMO_HISTORY: '1' } : {}),
  ABM_PORT: process.env.ABM_PORT || '4839',
  ABM_EXTRA_HOSTS: 'localhost:5173,127.0.0.1:5173',
  // Never inside the repository: the data folder holds tokens and settings backups.
  ...(fixtures ? { ABM_FIXTURES: process.env.ABM_FIXTURES || 'mixed' } : { ABM_DATA_DIR: process.env.ABM_DATA_DIR || path.join(dataRoot, 'dev') }),
};

const procs = [
  spawn(process.execPath, ['--watch-path=server', '--watch-path=shared', '--disable-warning=ExperimentalWarning', 'server/index.ts'], {
    cwd: root,
    env,
    stdio: 'inherit',
  }),
  spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')], { cwd: root, env, stdio: 'inherit' }),
];

const stop = () => {
  for (const p of procs) p.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => code && code !== 0 && stop());
