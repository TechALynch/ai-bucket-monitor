#!/usr/bin/env node
// License inventory for the npm dependency tree of AI Bucket Monitor.
// Copyright (c) 2026 AJACE Holdings LLC. Released under the MIT License (see LICENSE).
//
// What it does
//   * Walks node_modules (including nested node_modules) and reads each package.json.
//   * Uses package-lock.json to tell production dependencies from development-only ones.
//   * Also lists lockfile entries that are not installed on this machine (for example optional
//     platform-specific binaries), using the license recorded in the lockfile.
//   * Marks which packages end up inside what is shipped. That is everything under
//     "dependencies" plus any package the shipped source imports (Vite bundles those into dist/
//     even when package.json lists them under devDependencies), and what those pull in.
//     The source scan is a heuristic that reads import specifiers and CSS @import rules.
//   * Flags every package whose license is missing or is not on the allow-list below.
//   * Prints a Markdown report to stdout. It never writes files and makes no network requests.
//
// Usage
//   node scripts/license-report.mjs                 full report (tables per scope)
//   node scripts/license-report.mjs --summary       counts, flagged packages and notices only
//   node scripts/license-report.mjs --check         same report, exit code 1 if anything is flagged
//   node scripts/license-report.mjs --notices       license texts of everything that ships
//   node scripts/license-report.mjs --root <dir>    inspect another project folder
//
// This is an engineering aid, not legal advice. See docs/LICENSING.md.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------------------------
// Policy: which SPDX identifiers are acceptable. Keep in sync with
// .github/workflows/dependency-review.yml (allow-licenses).
// ---------------------------------------------------------------------------------------------

/** Permissive licenses. Anything not here (and not in WITH_NOTE) is flagged. */
const ALLOWED = new Map([
  ['MIT', 'Keep the copyright and license notice.'],
  ['MIT-0', 'No conditions.'],
  ['ISC', 'Keep the copyright and license notice.'],
  ['BSD-2-Clause', 'Keep the copyright and license notice.'],
  ['BSD-3-Clause', 'Keep the copyright and license notice; do not use contributor names to endorse.'],
  ['Apache-2.0', 'Keep the license and NOTICE file contents; state significant changes.'],
  ['0BSD', 'No conditions.'],
  ['Unlicense', 'No conditions.'],
  ['CC0-1.0', 'No conditions.'],
  ['BlueOak-1.0.0', 'Keep the license notice.'],
  ['Python-2.0', 'Keep the copyright and license notice.'],
]);

/** Acceptable, but with an obligation or limit that deserves a human look. */
const WITH_NOTE = new Map([
  ['MPL-2.0', 'File-level copyleft: modified MPL-covered files must be published under MPL-2.0. Using it unmodified as a tool or library is fine.'],
  ['OFL-1.1', 'Font license: may be bundled and redistributed with software, keep the license text, the font may not be sold on its own, and modified versions may not use the reserved font name.'],
]);

const LEVEL_BAD = 0;
const LEVEL_NOTE = 1;
const LEVEL_OK = 2;

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { summary: false, check: false, notices: false, root: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--summary') opts.summary = true;
    else if (a === '--check') opts.check = true;
    else if (a === '--notices') opts.notices = true;
    else if (a === '--root') {
      opts.root = argv[i + 1];
      i += 1;
    } else if (a === '-h' || a === '--help') {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

// ---------------------------------------------------------------------------------------------
// SPDX expression evaluation (small, forgiving parser)
//   OR  -> best alternative wins
//   AND -> weakest operand wins
//   X WITH exception -> judged by X
// ---------------------------------------------------------------------------------------------

const allowedByLower = new Map([...ALLOWED.keys()].map((k) => [k.toLowerCase(), k]));
const noteByLower = new Map([...WITH_NOTE.keys()].map((k) => [k.toLowerCase(), k]));

function evaluateLicense(expression) {
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let pos = 0;
  const used = [];

  const peek = () => tokens[pos];
  const isWord = (t, word) => typeof t === 'string' && t.toUpperCase() === word;

  function parseOr() {
    let level = parseAnd();
    while (isWord(peek(), 'OR')) {
      pos += 1;
      level = Math.max(level, parseAnd());
    }
    return level;
  }
  function parseAnd() {
    let level = parseAtom();
    while (isWord(peek(), 'AND')) {
      pos += 1;
      level = Math.min(level, parseAtom());
    }
    return level;
  }
  function parseAtom() {
    const t = tokens[pos];
    if (t === undefined) throw new Error('unexpected end');
    if (t === '(') {
      pos += 1;
      const level = parseOr();
      if (tokens[pos] !== ')') throw new Error('missing )');
      pos += 1;
      return level;
    }
    if (t === ')' || isWord(t, 'AND') || isWord(t, 'OR') || isWord(t, 'WITH')) throw new Error(`unexpected ${t}`);
    pos += 1;
    if (isWord(peek(), 'WITH')) {
      pos += 2; // WITH <exception>
    }
    const id = t.replace(/\+$/, '').toLowerCase();
    if (allowedByLower.has(id) && !t.endsWith('+')) {
      used.push(allowedByLower.get(id));
      return LEVEL_OK;
    }
    if (noteByLower.has(id) && !t.endsWith('+')) {
      used.push(noteByLower.get(id));
      return LEVEL_NOTE;
    }
    used.push(t);
    return LEVEL_BAD;
  }

  try {
    const level = parseOr();
    if (pos !== tokens.length) return { level: LEVEL_BAD, used, reason: 'unparseable license expression' };
    return { level, used, reason: level === LEVEL_BAD ? 'not on the allow-list' : '' };
  } catch {
    return { level: LEVEL_BAD, used, reason: 'unparseable license expression' };
  }
}

// ---------------------------------------------------------------------------------------------
// Reading packages
// ---------------------------------------------------------------------------------------------

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Absolute directories of every package under a node_modules folder, nested ones included. */
function* walkNodeModules(nmDir) {
  let entries;
  try {
    entries = readdirSync(nmDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue; // .bin, .package-lock.json, caches
    if (!e.isDirectory()) continue; // symlinks are skipped on purpose (no loops, no workspaces here)
    const full = path.join(nmDir, e.name);
    if (e.name.startsWith('@')) {
      let scoped = [];
      try {
        scoped = readdirSync(full, { withFileTypes: true });
      } catch {
        /* unreadable scope folder */
      }
      for (const s of scoped) {
        if (s.isDirectory()) yield* packageAt(path.join(full, s.name));
      }
    } else {
      yield* packageAt(full);
    }
  }
}

function* packageAt(dir) {
  if (existsSync(path.join(dir, 'package.json'))) yield dir;
  yield* walkNodeModules(path.join(dir, 'node_modules'));
}

function licenseFromPackageJson(pj) {
  const l = pj.license;
  if (typeof l === 'string' && l.trim()) return l.trim();
  if (l && typeof l === 'object' && typeof l.type === 'string' && l.type.trim()) return l.type.trim();
  if (Array.isArray(pj.licenses) && pj.licenses.length) {
    const parts = pj.licenses
      .map((x) => (typeof x === 'string' ? x : x && x.type))
      .filter((x) => typeof x === 'string' && x.trim());
    if (parts.length) return `(${parts.join(' OR ')})`;
  }
  return null;
}

function licenseFilesIn(dir) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { license: [], notice: [] };
  }
  const license = names.filter((n) => /^(licen[cs]e|copying|unlicen[cs]e)([-._].*)?$/i.test(n));
  const notice = names.filter((n) => /^notice([-._].*)?$/i.test(n));
  return { license, notice };
}

function packageNameFromKey(key) {
  const idx = key.lastIndexOf('node_modules/');
  return idx === -1 ? key : key.slice(idx + 'node_modules/'.length);
}

function scopeFromLockEntry(entry) {
  if (!entry) return 'extraneous';
  if (entry.dev || entry.devOptional) return 'development';
  return 'production';
}

// ---------------------------------------------------------------------------------------------
// Which packages end up inside what is shipped?
// ---------------------------------------------------------------------------------------------

const SHIPPED_SOURCE_ENTRIES = ['src', 'server', 'shared', 'bridge', 'claude-plugin', 'index.html'];
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'tests', 'e2e', 'test-results', '.git']);

function* sourceFiles(entry) {
  let st;
  try {
    st = statSync(entry);
  } catch {
    return;
  }
  if (st.isFile()) {
    yield entry;
    return;
  }
  let children = [];
  try {
    children = readdirSync(entry, { withFileTypes: true });
  } catch {
    return;
  }
  for (const c of children) {
    if (c.isDirectory()) {
      if (!SKIPPED_DIRS.has(c.name)) yield* sourceFiles(path.join(entry, c.name));
    } else if (/\.(mjs|cjs|js|jsx|ts|tsx|css|html)$/.test(c.name) && !/\.(test|spec)\./.test(c.name)) {
      yield path.join(entry, c.name);
    }
  }
}

const SPECIFIER_PATTERNS = [
  /\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /@import\s+(?:url\()?\s*['"]([^'"]+)['"]/g,
];

function packageNameOf(specifier) {
  if (/^(\.|\/|node:|#)/.test(specifier)) return null;
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  return parts[0];
}

/** Lock key of the package that `name` resolves to when required from the package at `fromKey`. */
function resolveDependency(lockPackages, fromKey, name) {
  let base = fromKey;
  for (;;) {
    const candidate = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (lockPackages[candidate]) return candidate;
    if (!base) return null;
    const idx = base.lastIndexOf('/node_modules/');
    base = idx === -1 ? '' : base.slice(0, idx);
  }
}

function shippedLockKeys(root, lockPackages) {
  const names = new Set();
  const rootEntry = lockPackages[''] ?? {};
  for (const n of Object.keys({ ...(rootEntry.dependencies ?? {}), ...(rootEntry.optionalDependencies ?? {}) })) names.add(n);
  // package.json can be newer than the lockfile while a change is in progress, so read it too.
  try {
    const pj = readJson(path.join(root, 'package.json'));
    for (const n of Object.keys({ ...(pj.dependencies ?? {}), ...(pj.optionalDependencies ?? {}) })) names.add(n);
  } catch {
    /* no package.json: the lockfile alone decides */
  }
  const fromSource = new Set();
  for (const item of SHIPPED_SOURCE_ENTRIES) {
    for (const file of sourceFiles(path.join(root, item))) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const re of SPECIFIER_PATTERNS) {
        for (const m of text.matchAll(re)) {
          const n = packageNameOf(m[1]);
          if (n) fromSource.add(n);
        }
      }
    }
  }
  const queue = [];
  for (const n of [...names, ...fromSource]) {
    const key = resolveDependency(lockPackages, '', n);
    if (key) queue.push(key);
  }
  const seen = new Set();
  while (queue.length) {
    const key = queue.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    const e = lockPackages[key] ?? {};
    for (const n of Object.keys({ ...(e.dependencies ?? {}), ...(e.optionalDependencies ?? {}) })) {
      const depKey = resolveDependency(lockPackages, key, n);
      if (depKey && !seen.has(depKey)) queue.push(depKey);
    }
  }
  return seen;
}

// ---------------------------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------------------------

function buildInventory(root) {
  const lockFile = path.join(root, 'package-lock.json');
  if (!existsSync(lockFile)) throw new Error(`package-lock.json not found in ${root}`);
  const lock = readJson(lockFile);
  const lockPackages = lock.packages ?? {};
  const nmDir = path.join(root, 'node_modules');
  if (!existsSync(nmDir)) throw new Error(`node_modules not found in ${root}. Run npm ci first.`);

  const rows = new Map(); // lock key (or rel path for extraneous) -> row
  const shipped = shippedLockKeys(root, lockPackages);

  for (const dir of walkNodeModules(nmDir)) {
    const rel = path.relative(root, dir).split(path.sep).join('/');
    let pj;
    try {
      pj = readJson(path.join(dir, 'package.json'));
    } catch {
      rows.set(rel, {
        key: rel,
        name: packageNameFromKey(rel),
        version: '?',
        scope: scopeFromLockEntry(lockPackages[rel]),
        installed: true,
        license: null,
        dir,
        problem: 'package.json is unreadable',
      });
      continue;
    }
    const entry = lockPackages[rel];
    rows.set(rel, {
      key: rel,
      name: pj.name || packageNameFromKey(rel),
      version: pj.version || entry?.version || '?',
      scope: scopeFromLockEntry(entry),
      installed: true,
      optional: Boolean(entry?.optional),
      license: licenseFromPackageJson(pj) ?? entry?.license ?? null,
      licenseSource: licenseFromPackageJson(pj) ? 'package.json' : entry?.license ? 'package-lock.json' : null,
      dir,
    });
  }

  for (const [key, entry] of Object.entries(lockPackages)) {
    if (!key || entry.link) continue;
    if (rows.has(key)) continue;
    rows.set(key, {
      key,
      name: entry.name || packageNameFromKey(key),
      version: entry.version || '?',
      scope: scopeFromLockEntry(entry),
      installed: false,
      optional: Boolean(entry.optional),
      license: entry.license ?? null,
      licenseSource: entry.license ? 'package-lock.json' : null,
      dir: null,
    });
  }

  const list = [...rows.values()];
  for (const row of list) {
    row.shipped = shipped.has(row.key);
    const files = row.dir ? licenseFilesIn(row.dir) : { license: [], notice: [] };
    row.licenseFiles = files.license;
    row.noticeFiles = files.notice;
    if (row.license) {
      const ev = evaluateLicense(row.license);
      row.level = ev.level;
      row.reason = ev.reason;
      row.used = ev.used;
    } else {
      row.level = LEVEL_BAD;
      row.reason = row.problem ?? (row.licenseFiles.length ? 'no license field (a license file exists: read it)' : 'no license information');
      row.used = [];
    }
  }
  list.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  return { lockVersion: lock.lockfileVersion, rootName: lock.name ?? '', rows: list };
}

// ---------------------------------------------------------------------------------------------
// Markdown output
// ---------------------------------------------------------------------------------------------

const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function statusOf(row) {
  if (row.level === LEVEL_BAD) return 'FLAGGED';
  if (row.level === LEVEL_NOTE) return 'allowed, see note';
  return 'allowed';
}

function noteOf(row) {
  if (row.level === LEVEL_BAD) return row.reason;
  const notes = row.used.filter((id) => WITH_NOTE.has(id)).map((id) => WITH_NOTE.get(id));
  return notes.join(' ');
}

function table(rows) {
  const out = [];
  out.push('| Package | Version | License | Status | Ships | Installed | Notes |');
  out.push('|---|---|---|---|---|---|---|');
  for (const r of rows) {
    out.push(
      `| ${esc(r.name)} | ${esc(r.version)} | ${esc(r.license ?? '(none)')} | ${statusOf(r)} | ${r.shipped ? 'yes' : 'no'} | ${
        r.installed ? 'yes' : r.optional ? 'no (optional platform package)' : 'no'
      } | ${esc(noteOf(r))} |`,
    );
  }
  return out;
}

function countBy(rows, fn) {
  const m = new Map();
  for (const r of rows) {
    const k = fn(r);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function obligationFor(licenseExpr) {
  const ev = evaluateLicense(licenseExpr);
  const ids = ev.used;
  const parts = [];
  for (const id of ids) {
    if (ALLOWED.has(id)) parts.push(ALLOWED.get(id));
    else if (WITH_NOTE.has(id)) parts.push(WITH_NOTE.get(id));
    else parts.push('Not on the allow-list: review before shipping.');
  }
  return [...new Set(parts)].join(' ');
}

function renderReport(inv, opts) {
  const out = [];
  const prod = inv.rows.filter((r) => r.scope === 'production');
  const dev = inv.rows.filter((r) => r.scope === 'development');
  const extra = inv.rows.filter((r) => r.scope === 'extraneous');
  const flagged = inv.rows.filter((r) => r.level === LEVEL_BAD);

  out.push('# Dependency license report');
  out.push('');
  out.push(
    `Source: \`node_modules\` and \`package-lock.json\` (lockfileVersion ${inv.lockVersion}). Generated by \`scripts/license-report.mjs\`. This is an engineering inventory, not legal advice.`,
  );
  out.push('');
  out.push('## Summary');
  out.push('');
  out.push('| Scope | Packages | Installed here | Not installed here | Flagged |');
  out.push('|---|---|---|---|---|');
  for (const [label, set] of [
    ['production', prod],
    ['development only', dev],
    ['extraneous (installed, not in the lockfile)', extra],
  ]) {
    out.push(
      `| ${label} | ${set.length} | ${set.filter((r) => r.installed).length} | ${set.filter((r) => !r.installed).length} | ${
        set.filter((r) => r.level === LEVEL_BAD).length
      } |`,
    );
  }
  out.push('');
  out.push(`Allow-list: ${[...ALLOWED.keys(), ...WITH_NOTE.keys()].join(', ')}.`);
  out.push('');

  const shippedProd = prod.filter((r) => r.shipped);
  const shippedDev = dev.filter((r) => r.shipped);
  out.push('## What ships');
  out.push('');
  out.push(
    `Packages that end up inside the installed app (declared dependencies, plus anything the shipped source imports, plus what those pull in): ${shippedProd.length + shippedDev.length}. Of these, ${shippedProd.length} are production dependencies and ${shippedDev.length} are listed under devDependencies but are bundled into the dashboard or imported by the server. Their notices must travel with the installer.`,
  );
  out.push('');
  if (shippedDev.length) {
    out.push(...table(shippedDev));
    out.push('');
  }

  out.push('## Flagged (missing license, or not on the allow-list)');
  out.push('');
  if (flagged.length === 0) {
    out.push('None.');
  } else {
    out.push(...table(flagged));
  }
  out.push('');

  for (const [label, set] of [
    ['Production dependencies', prod],
    ['Development dependencies', dev],
  ]) {
    out.push(`## ${label}: licenses in use`);
    out.push('');
    out.push('| License | Packages | What it asks of a redistributor |');
    out.push('|---|---|---|');
    for (const [lic, n] of countBy(set, (r) => r.license ?? '(none)')) {
      out.push(`| ${esc(lic)} | ${n} | ${esc(lic === '(none)' ? 'Unknown: review.' : obligationFor(lic))} |`);
    }
    out.push('');
  }

  const withNotice = inv.rows.filter((r) => r.noticeFiles.length > 0);
  out.push('## Packages that ship a NOTICE file');
  out.push('');
  if (withNotice.length === 0) {
    out.push('None among the installed packages.');
  } else {
    out.push('| Package | Version | Scope | License | NOTICE file |');
    out.push('|---|---|---|---|---|');
    for (const r of withNotice) {
      out.push(`| ${esc(r.name)} | ${esc(r.version)} | ${r.scope} | ${esc(r.license ?? '(none)')} | ${esc(r.noticeFiles.join(', '))} |`);
    }
  }
  out.push('');

  if (!opts.summary) {
    out.push('## Production dependencies');
    out.push('');
    out.push(...table(prod));
    out.push('');
    out.push('## Development dependencies');
    out.push('');
    out.push(...table(dev));
    out.push('');
    if (extra.length) {
      out.push('## Extraneous packages');
      out.push('');
      out.push(...table(extra));
      out.push('');
    }
  }
  return out.join('\n');
}

function renderNotices(inv) {
  const out = [];
  // Everything that ships: production dependencies and bundled development packages.
  const prod = inv.rows.filter((r) => r.shipped && r.installed);
  out.push('# Third-party notices');
  out.push('');
  out.push(
    'AI Bucket Monitor includes the open-source software below. Each package is covered by its own license. The texts are reproduced from the packages as installed.',
  );
  out.push('');
  for (const r of prod) {
    out.push(`## ${r.name} ${r.version}`);
    out.push('');
    out.push(`License: ${r.license ?? '(not declared)'}`);
    out.push('');
    const files = [...r.licenseFiles, ...r.noticeFiles];
    if (files.length === 0) {
      out.push('(This package ships no license file; the license is declared in its package.json.)');
      out.push('');
      continue;
    }
    for (const f of files) {
      let text = '';
      try {
        text = readFileSync(path.join(r.dir, f), 'utf8').replace(/\r\n/g, '\n').trimEnd();
      } catch {
        text = '(unreadable)';
      }
      out.push(`### ${f}`);
      out.push('');
      out.push('~~~~text');
      out.push(text);
      out.push('~~~~');
      out.push('');
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(
      'Usage: node scripts/license-report.mjs [--summary] [--check] [--notices] [--root <dir>]\n',
    );
    return 0;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(opts.root ?? path.join(here, '..'));
  const inv = buildInventory(root);
  const text = opts.notices ? renderNotices(inv) : renderReport(inv, opts);
  process.stdout.write(`${text}\n`);
  if (opts.check && inv.rows.some((r) => r.level === LEVEL_BAD)) return 1;
  return 0;
}

try {
  process.exitCode = main();
} catch (err) {
  process.stderr.write(`license-report: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 2;
}
