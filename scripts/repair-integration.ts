// Re-points this app's Claude Code status line and plugin at the current app folder.
// The server does this automatically at startup; this runs it on demand.
//   node --disable-warning=ExperimentalWarning scripts/repair-integration.ts
import { loadConfig } from '../server/config.ts';
import { repairClaudeIntegration } from '../server/providers/claudeBridge.ts';

const repairs = await repairClaudeIntegration(loadConfig());
console.log(repairs.length ? repairs.map((r) => `- ${r}`).join('\n') : 'Nothing to repair.');
