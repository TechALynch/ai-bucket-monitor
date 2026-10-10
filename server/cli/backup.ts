// Creates a consistent copy of the local database (safe while the server is running).
//   npm run backup
import { existsSync } from 'node:fs';
import path from 'node:path';
import { dataPaths, ensureDir, loadConfig } from '../config.ts';
import { openDb } from '../db.ts';

const config = loadConfig();
const paths = dataPaths(config.dataDir);
if (!existsSync(paths.db)) {
  console.log(`No database found at ${paths.db}. Nothing to back up.`);
  process.exit(1);
}
const dir = ensureDir(paths.backupsDir);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dest = path.join(dir, `monitor-${stamp}.db`);
const db = openDb(paths.db);
db.prepare('VACUUM INTO ?').run(dest);
db.close();
console.log(`Backup written to ${dest}`);
console.log(`To restore: stop the app, then replace ${paths.db} with the backup file.`);
