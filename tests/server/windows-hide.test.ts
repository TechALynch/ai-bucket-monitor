import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The app runs in the background, so on Windows every program it starts must stay out of sight: a
// console window that flashes up looks like malware. These checks read the source, so a new process
// start without the hide flag fails here rather than on someone's desktop. The one intended window is
// the provider sign-in terminal (openLoginTerminal), which the person asks for.

const root = path.resolve(import.meta.dirname, '..', '..');
const CHILD_PROCESS_CALLS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);

function sourceFiles(dir: string, ext: RegExp): string[] {
  return readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && ext.test(e.name))
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).replaceAll('\\', '/'));
}

/** The text between the parenthesis at `open` and its match, skipping string literals and comments. */
function balanced(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
    } else if (c === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i) + 1;
    } else if (c === '(' || c === '{' || c === '[') {
      depth++;
    } else if (c === ')' || c === '}' || c === ']') {
      if (--depth === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error(`unbalanced parenthesis at ${open}`);
}

const lineOf = (src: string, index: number) => src.slice(0, index).split('\n').length;

interface CallSite {
  where: string;
  fn: string;
  args: string;
  index: number;
  src: string;
}

/** Every call of a child_process function in a JS/TS file, by the names it imports them under. */
function childProcessCalls(file: string): CallSite[] {
  const src = readFileSync(path.join(root, file), 'utf8');
  const names = new Map<string, string>();
  for (const m of src.matchAll(/import\s+([^;]*?)\s+from\s+['"](?:node:)?child_process['"]/g)) {
    const clause = m[1]!.trim();
    const braces = /^(?:type\s+)?\{([^}]*)\}$/.exec(clause);
    // Named imports only, so every call below is visible to this check.
    if (!braces) throw new Error(`${file}: import child_process functions by name (found "import ${clause}")`);
    if (clause.startsWith('type')) continue;
    for (const part of braces[1]!.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (part.startsWith('type ')) continue;
      const [imported, local] = part.split(/\s+as\s+/);
      if (CHILD_PROCESS_CALLS.has(imported!)) names.set(local ?? imported!, imported!);
    }
  }
  if (/require\(\s*['"](?:node:)?child_process['"]\s*\)/.test(src)) throw new Error(`${file}: import child_process instead of requiring it`);
  const calls: CallSite[] = [];
  for (const [local, fn] of names) {
    for (const m of src.matchAll(new RegExp(`(?<![.\\w$])${local}\\s*\\(`, 'g'))) {
      const open = m.index + m[0].length - 1;
      calls.push({ where: `${file}:${lineOf(src, m.index)}`, fn, args: balanced(src, open), index: m.index, src });
    }
  }
  return calls;
}

/** A call's arguments plus the object literals of the `const` options it names (`opts`, `{ ...opts }`). */
function withOptionObjects(c: CallSite): string {
  let text = c.args;
  for (const id of new Set(c.args.replaceAll('...', ' ').match(/(?<![.\w$])[A-Za-z_$][\w$]*/g) ?? [])) {
    const def = new RegExp(`const ${id.replace(/\$/g, '\\$')}\\s*=\\s*\\{`).exec(c.src);
    if (def) text += balanced(c.src, def.index + def[0].length - 1);
  }
  return text;
}

/** The body of `function name(...) { ... }` in a file, as an index range. */
function functionRange(src: string, name: string): [number, number] {
  const at = src.search(new RegExp(`function ${name}\\s*\\(`));
  if (at < 0) throw new Error(`function ${name} not found`);
  const body = src.indexOf('{', src.indexOf(')', at));
  return [at, body + balanced(src, body).length];
}

describe('no console windows from background work', () => {
  const files = [...sourceFiles('server', /\.ts$/), ...sourceFiles('bridge', /\.m?js$/)];
  const calls = files.flatMap(childProcessCalls);

  it('finds the process starts it is meant to check', () => {
    // A guard against this check quietly matching nothing.
    expect(calls.length).toBeGreaterThanOrEqual(10);
    for (const f of ['server/lib/exec.ts', 'server/providers/claudeUsage.ts', 'server/providers/codexClient.ts', 'server/lib/toast.ts', 'bridge/claude-statusline.mjs']) {
      expect(calls.some((c) => c.where.startsWith(f + ':')), f).toBe(true);
    }
  });

  it('passes windowsHide: true to every child process in server/ and bridge/, except the sign-in terminal', () => {
    const execSrc = readFileSync(path.join(root, 'server/lib/exec.ts'), 'utf8');
    const [from, to] = functionRange(execSrc, 'openLoginTerminal');
    const missing = calls
      .filter((c) => !(c.where.startsWith('server/lib/exec.ts:') && c.index >= from && c.index < to))
      .filter((c) => !/\bwindowsHide:\s*true\b/.test(withOptionObjects(c)))
      .map((c) => `${c.where} ${c.fn}(...) has no windowsHide: true`);
    expect(missing).toEqual([]);
  });

  it('keeps the sign-in terminal as the one intended visible window', () => {
    const execSrc = readFileSync(path.join(root, 'server/lib/exec.ts'), 'utf8');
    const [from, to] = functionRange(execSrc, 'openLoginTerminal');
    expect(execSrc.slice(from, to)).toMatch(/windowsHide:\s*false/);
    const visible = calls.filter((c) => /\bwindowsHide:\s*false\b/.test(c.args)).map((c) => c.where);
    expect(visible).toHaveLength(1);
    expect(visible[0]).toMatch(/^server\/lib\/exec\.ts:/);
  });

  it('starts every launcher process without a console window', () => {
    const problems: string[] = [];
    for (const file of sourceFiles('desktop', /\.cs$/)) {
      const src = readFileSync(path.join(root, file), 'utf8');
      for (const m of src.matchAll(/Process\.Start\(/g)) {
        const where = `${file}:${lineOf(src, m.index)}`;
        const args = balanced(src, m.index + m[0].length - 1);
        if (/^\(new ProcessStartInfo\(Path\.Combine\([^)]*\), "explorer\.exe"\)/.test(args) && /UseShellExecute = true/.test(args)) continue; // opens a folder in Explorer
        const psi = /^\((\w+)\)$/.exec(args)?.[1];
        if (!psi) {
          problems.push(`${where} starts a process this check does not recognise`);
          continue;
        }
        const setup = src.slice(src.lastIndexOf(`ProcessStartInfo ${psi} = new ProcessStartInfo`, m.index), m.index);
        if (!setup.includes(`${psi}.UseShellExecute = false;`)) problems.push(`${where} does not set UseShellExecute = false`);
        // CREATE_NO_WINDOW: no console at all, so nothing for Windows Terminal to take over and show.
        if (!new RegExp(`${psi}\\.CreateNoWindow = (true|!visibleConsole);`).test(setup)) problems.push(`${where} does not set CreateNoWindow = true`);
      }
      // Calls of the launcher's own helpers (not their definitions, whose parameters are typed).
      const helperCalls = (name: string) =>
        [...src.matchAll(new RegExp(`(?<!\\w)${name}\\(`, 'g'))]
          .map((m) => ({ at: m.index, args: balanced(src, m.index + m[0].length - 1) }))
          .filter((c) => !/^\((string|bool|int) /.test(c.args));
      // A visible console only for the password reset, which the person asked for and types into.
      const powershell = helperCalls('StartPowerShell');
      if (file === 'desktop/AIBucketMonitor.cs') expect(powershell.length).toBeGreaterThanOrEqual(3);
      for (const c of powershell) {
        if (!/,\s*false\)$/.test(c.args) && !/^\(AppEnv\.ResetScript,/.test(c.args)) problems.push(`${file}:${lineOf(src, c.at)} opens a visible PowerShell console`);
      }
      // Explorer starts only this program itself (a window app, no console).
      for (const c of helperCalls('StartViaDesktop')) {
        if (!/^\(AppEnv\.ExePath,/.test(c.args)) problems.push(`${file}:${lineOf(src, c.at)} asks Explorer to start something other than this program`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('starts the server hidden from the PowerShell launcher', () => {
    const src = readFileSync(path.join(root, 'scripts/Start-AIBucketMonitor.ps1'), 'utf8');
    // The whole command, with its backtick-continued lines.
    const starts = [...src.matchAll(/Start-Process -FilePath \$env:ComSpec/g)].map((m) => {
      const lines = src.slice(m.index).split('\n');
      const end = lines.findIndex((l) => !l.trimEnd().endsWith('`'));
      return lines.slice(0, end + 1).join('\n');
    });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatch(/-WindowStyle Hidden/);
  });
});
