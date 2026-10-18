// Creates (or updates) the issue labels this project uses, with the GitHub CLI.
//
//   node scripts/setup-github-labels.mjs            show what would be done
//   node scripts/setup-github-labels.mjs --apply    create or update the labels
//
// Needs `gh` signed in with access to the repository. It only creates or updates the labels below;
// it never deletes a label. The repository comes from package.json's "repository" field.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
const m = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url ?? '');
if (!m) {
  console.error('package.json has no GitHub "repository" field.');
  process.exit(1);
}
const repo = `${m[1]}/${m[2]}`;

// The workflow is: needs-triage → (needs-reproduction) → confirmed → in-progress → fixed in a release.
const LABELS = [
  ['bug', 'd73a4a', "Something isn't working"],
  ['enhancement', 'a2eeef', 'New feature or improvement'],
  ['documentation', '0075ca', 'README, docs or in-app text'],
  ['needs-triage', 'fbca04', 'New: not looked at yet'],
  ['needs-reproduction', 'f9d0c4', 'Could not reproduce yet; more detail needed'],
  ['confirmed', '0e8a16', 'Reproduced by a maintainer'],
  ['in-progress', '1d76db', 'Someone is working on it'],
  ['duplicate', 'cfd3d7', 'Already reported in another issue'],
  ['priority-high', 'b60205', 'Fix before the next release'],
  ['good first issue', '7057ff', 'A good place to start contributing'],
  ['provider-request', 'c5def5', 'Support for another AI service or tool'],
  ['security', 'ee0701', 'General security question or hardening idea (never vulnerability details)'],
  ['question', 'd876e3', 'A question rather than a problem'],
  ['wontfix', 'ffffff', 'Will not be changed, with the reason in the issue'],
];

const apply = process.argv.includes('--apply');
console.log(`${apply ? 'Updating' : 'Would update'} ${LABELS.length} labels on ${repo}${apply ? '' : ' (run with --apply to do it)'}:`);
let failed = 0;
for (const [name, color, description] of LABELS) {
  const args = ['label', 'create', name, '--color', color, '--description', description, '--force', '--repo', repo];
  if (!apply) {
    console.log(`  ${name.padEnd(20)} #${color}  ${description}`);
    continue;
  }
  const r = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true });
  if (r.status === 0) console.log(`  ok   ${name}`);
  else {
    failed += 1;
    console.log(`  FAIL ${name}: ${(r.stderr || r.stdout || r.error?.message || '').trim()}`);
  }
}
process.exit(failed ? 1 : 0);
