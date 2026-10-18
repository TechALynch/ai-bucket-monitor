// Creates a consistent copy of the local database (safe while the server is running).
//   npm run backup
import { existsSync } from 'node:fs';
import path from 'node:path';
import { dataPaths, ensureDir, loadConfig } from '../config.ts';
import { openDbForTool, scrubBackup } from '../db.ts';

const config = loadConfig();
const paths = dataPaths(config.dataDir);
if (!existsSync(paths.db)) {
  console.log(`No database found at ${paths.db}. Nothing to back up.`);
  process.exit(1);
}
// Opened first, so a database that must not be opened from here (see openDb) leaves nothing behind.
let db: ReturnType<typeof openDbForTool>;
try {
  db = openDbForTool(paths.db, paths.pidFile, path.join(paths.logsDir, 'server.log'));
} catch (err) {
  console.error(`Backup not made: ${(err as Error).message}`);
  process.exit(1);
}
const dir = ensureDir(paths.backupsDir);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dest = path.join(dir, `monitor-${stamp}.db`);
db.prepare('VACUUM INTO ?').run(dest);
db.close();
scrubBackup(dest);
console.log(`Backup written to ${dest}`);
console.log(`To restore: stop the app, replace ${paths.db} with the backup file, and delete monitor.db-wal and monitor.db-shm if they exist.`);
console.log('Every device will need to sign in again, and the password will be the one that was set when this backup was made.');
