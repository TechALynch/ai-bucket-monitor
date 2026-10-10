// Installs, updates or removes the /aiusage Claude Code skill for this Windows account.
//   npm run install-skill               install or update
//   npm run install-skill -- --remove   remove it
import { loadConfig } from '../config.ts';
import { getSkillState, installSkill, uninstallSkill } from '../providers/claudeSkill.ts';

const config = loadConfig({ fixtureScenario: null });

if (process.argv.includes('--remove')) {
  const removed = uninstallSkill(config);
  console.log(removed ? 'The /aiusage skill was removed.' : `No AI Bucket Monitor skill to remove at ${getSkillState(config).file}.`);
  process.exit(0);
}

try {
  const r = installSkill(config);
  const verb = r.action === 'installed' ? 'Installed' : r.action === 'updated' ? 'Updated' : 'Already up to date:';
  console.log(`${verb} ${r.file}`);
  console.log('');
  console.log('In Claude Code (desktop app, terminal, or a session you control from your phone), type:');
  console.log('  /aiusage          open the dashboard on this laptop and show your usage');
  console.log('  /aiusage phone    the link (and a QR code) for your phone, plus your usage');
  console.log('  /aiusage status   just your usage, right in the chat');
  console.log('  /aiusage start    /  /aiusage stop');
  console.log('');
  console.log("If /aiusage doesn't show up in a Claude Code session that was already open, start a new one.");
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
