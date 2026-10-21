// Developer smoke test: runs each real adapter once against this PC and prints a summary
// (no account identifiers). Reads the real data folder; writes nothing but Gemini diagnostics.
//   node --disable-warning=ExperimentalWarning scripts/adapter-smoke.ts
import { loadConfig } from '../server/config.ts';
import { openDb } from '../server/db.ts';
import { claudeAdapter } from '../server/providers/claude.ts';
import { openaiAdapter } from '../server/providers/openai.ts';
import { geminiAdapter } from '../server/providers/gemini.ts';
import { grokAdapter } from '../server/providers/grok.ts';

const config = loadConfig();
const db = openDb(':memory:');
for (const a of [claudeAdapter, openaiAdapter, geminiAdapter, grokAdapter]) {
  const t = Date.now();
  const r = await a.refresh({ config, db, manual: true, now: new Date() });
  console.log(`\n== ${a.displayName} (${Date.now() - t} ms): ${r.connection}`);
  console.log(`   ${r.connectionDetail}`);
  console.log(`   plan=${r.plan ?? '-'} error=${r.error ?? '-'}`);
  for (const al of r.allowances) {
    console.log(`   • ${al.label}${al.model ? ` [${al.model}]` : ''}: used=${al.usedPercent ?? '-'}% remaining=${al.remaining ?? '-'} resets=${al.resetsAt ?? '-'} source=${al.source.name}`);
  }
  for (const i of r.info) console.log(`   i ${i.label}: ${i.value}`);
}
