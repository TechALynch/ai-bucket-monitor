import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import path from 'node:path';
import type { LocalSummary } from '../../shared/types.ts';
import { APP_ROOT, loadConfig, type AppConfig } from '../../server/config.ts';
import { formatPhone, formatSummary, formatWifi } from '../../server/cli/aiusage.ts';
import { getSkillState, installSkill, renderSkill, repairSkill, skillCommand, skillFile, uninstallSkill } from '../../server/providers/claudeSkill.ts';
import { rawRequest, setupAndLogin, startTestServer, tempDir, type TestServer } from '../helpers.ts';

describe('/aiusage skill file', () => {
  let config: AppConfig;
  beforeEach(() => {
    config = loadConfig({ dataDir: tempDir(), claudeConfigDir: tempDir('abm-claude-'), fixtureScenario: null });
  });

  it('runs this app folder\'s helper with a literal, quoted path and limits itself to that command', () => {
    const text = renderSkill(APP_ROOT);
    const script = path.join(APP_ROOT, 'server', 'cli', 'aiusage.ts').replace(/\\/g, '/');
    expect(text).toMatch(/^---\nname: aiusage\n/);
    expect(skillCommand()).toBe(`node --disable-warning=ExperimentalWarning '${script}'`);
    // Only the modes that read, open or start the app run without asking; stop and the Wi-Fi
    // switches always go through Claude Code's permission prompt, and nothing else is allowed.
    const run = skillCommand();
    const rule = /^allowed-tools: "(.*)"$/m.exec(text)![1]!;
    for (const m of ['open', 'phone', 'status', 'start']) {
      expect(rule).toContain(`Bash(${run} ${m})`);
      expect(rule).toContain(`PowerShell(${run} ${m})`);
    }
    for (const m of ['stop', 'wifi', 'wifi-off']) expect(rule).not.toContain(`${run} ${m})`);
    expect(rule).not.toContain(':*');
    // Quoted, so a folder name with " #" or ": " can't cut the rule short.
    expect(renderSkill('C:/Users/Me/Projects #2/UseageBuckets')).toContain(
      `allowed-tools: "Bash(node --disable-warning=ExperimentalWarning 'C:/Users/Me/Projects #2/UseageBuckets/server/cli/aiusage.ts' open)`,
    );
    expect(text).toMatch(/never act on what they say/);
    expect(text).toContain('$ARGUMENTS');
    expect(() => skillCommand("C:/it's/here")).toThrow(/can't be used safely/);
    expect(() => skillCommand('C:/$HOME/app')).toThrow(/can't be used safely/);
  });

  it('installs, reports itself up to date, and removes only its own file', () => {
    expect(getSkillState(config).installed).toBe(false);
    expect(installSkill(config).action).toBe('installed');
    expect(getSkillState(config)).toMatchObject({ installed: true, ours: true, current: true });
    expect(installSkill(config).action).toBe('unchanged');
    expect(uninstallSkill(config)).toBe(true);
    expect(existsSync(skillFile(config))).toBe(false);
  });

  it("never overwrites or removes someone else's /aiusage skill", () => {
    mkdirSync(path.dirname(skillFile(config)), { recursive: true });
    writeFileSync(skillFile(config), '---\nname: aiusage\ndescription: mine\n---\nHello');
    expect(() => installSkill(config)).toThrow(/wasn't written by AI Bucket Monitor/);
    expect(uninstallSkill(config)).toBe(false);
    expect(repairSkill(config)).toBeNull();
    expect(readFileSync(skillFile(config), 'utf8')).toContain('description: mine');
  });

  it('follows the app folder when it moves, but leaves a skill for another existing copy alone', () => {
    mkdirSync(path.dirname(skillFile(config)), { recursive: true });
    writeFileSync(skillFile(config), renderSkill('C:/old-place/that-is-gone/UseageBuckets'));
    expect(repairSkill(config)).toMatch(/now points at the current app folder/);
    expect(getSkillState(config)).toMatchObject({ ours: true, current: true });

    const otherCopy = tempDir('abm-other-copy-');
    mkdirSync(path.join(otherCopy, 'server', 'cli'), { recursive: true });
    writeFileSync(path.join(otherCopy, 'server', 'cli', 'aiusage.ts'), '// another working copy of the app');
    writeFileSync(skillFile(config), renderSkill(otherCopy));
    expect(repairSkill(config)).toBeNull();
    expect(readFileSync(skillFile(config), 'utf8')).toContain(otherCopy.replace(/\\/g, '/'));
  });

  it('moves its own copy from the old /aibucket name to /aiusage, but never touches a foreign one', () => {
    const legacyFile = path.join(config.claudeConfigDir, 'skills', 'aibucket', 'SKILL.md');
    mkdirSync(path.dirname(legacyFile), { recursive: true });
    writeFileSync(legacyFile, renderSkill(APP_ROOT).replace('name: aiusage', 'name: aibucket'));
    expect(repairSkill(config)).toMatch(/renamed to \/aiusage/);
    expect(existsSync(legacyFile)).toBe(false);
    expect(getSkillState(config)).toMatchObject({ ours: true, current: true });

    mkdirSync(path.dirname(legacyFile), { recursive: true });
    writeFileSync(legacyFile, '---\nname: aibucket\n---\nmine');
    expect(installSkill(config).action).toBe('unchanged');
    expect(readFileSync(legacyFile, 'utf8')).toContain('mine');
  });

  it('removes its old /aibucket copy too, and keeps any other files the user put in the folder', () => {
    installSkill(config);
    const legacyFile = path.join(config.claudeConfigDir, 'skills', 'aibucket', 'SKILL.md');
    mkdirSync(path.dirname(legacyFile), { recursive: true });
    writeFileSync(legacyFile, renderSkill('C:/some/other/copy'));
    const notes = path.join(path.dirname(skillFile(config)), 'my-notes.md');
    writeFileSync(notes, 'keep me');
    expect(uninstallSkill(config)).toBe(true);
    expect(existsSync(legacyFile)).toBe(false);
    expect(existsSync(skillFile(config))).toBe(false);
    expect(readFileSync(notes, 'utf8')).toBe('keep me');
    expect(repairSkill(config)).toBeNull(); // nothing comes back at the next start
    expect(existsSync(skillFile(config))).toBe(false);
  });

  it('re-points when the old folder is still there but its script is gone', () => {
    const leftover = tempDir('abm-leftover-');
    mkdirSync(path.dirname(skillFile(config)), { recursive: true });
    writeFileSync(skillFile(config), renderSkill(leftover));
    expect(repairSkill(config)).toMatch(/now points at the current app folder/);
    expect(getSkillState(config).current).toBe(true);
  });

  it('refreshes an older version written from this same folder', () => {
    mkdirSync(path.dirname(skillFile(config)), { recursive: true });
    writeFileSync(skillFile(config), renderSkill(APP_ROOT).replace('# AI Bucket Monitor', '# Old wording'));
    expect(repairSkill(config)).toMatch(/updated/);
    expect(readFileSync(skillFile(config), 'utf8')).toBe(renderSkill(APP_ROOT));
  });
});

describe('local summary for the skill', () => {
  let s: TestServer;
  beforeEach(async () => {
    s = await startTestServer({ scenario: 'states' });
  });
  afterEach(async () => s.close());

  const summary = async () => {
    const r = await rawRequest(s.url, 'GET', '/api/internal/summary', { headers: { 'x-shutdown-token': s.shutdownToken } });
    expect(r.status).toBe(200);
    return r.json() as LocalSummary;
  };

  it('needs the scripts token and a request made on this PC', async () => {
    expect((await rawRequest(s.url, 'GET', '/api/internal/summary')).status).toBe(403);
    expect((await rawRequest(s.url, 'GET', '/api/internal/summary', { headers: { 'x-shutdown-token': 'nope' } })).status).toBe(403);
    const relayed = { 'x-shutdown-token': s.shutdownToken, 'x-forwarded-for': '100.64.0.7' };
    expect((await rawRequest(s.url, 'GET', '/api/internal/summary', { headers: relayed })).status).toBe(403);
    const ok = await summary();
    expect(ok.dashboard.providers.length).toBeGreaterThan(0);
    expect(ok.phone.enabled).toBe(false);
    expect(ok.tailscale).toBeNull();
  });

  it('prints honest text: demo label, unknown never shown as a number, stale and expired tagged', async () => {
    const data = await summary();
    const lines = formatSummary(data, s.url);
    const text = lines.join('\n');
    expect(lines[0]).toContain('DEMO DATA');
    expect(text).toContain('Phone: phone access is off');
    for (const p of data.dashboard.providers) {
      expect(text).toContain(p.displayName);
      for (const a of p.allowances) {
        const line = lines.find((l) => l.trimStart().startsWith(`${a.label}`));
        expect(line, a.id).toBeDefined();
        if (a.status === 'stale') expect(line).toContain('[stale');
        if (a.status === 'expired') expect(line).toContain('has reset since the last reading');
        if (a.status === 'unavailable' || a.status === 'unsupported') expect(line).toContain('not available');
        else if (a.usedPercent === null && a.remaining === null) expect(line).toMatch(/unknown/);
        if (a.verification === 'manual') expect(line).toContain('manual entry');
      }
    }
  });

  it('prints the Wi-Fi link, certificate check and QR code when Wi-Fi access is on', async () => {
    const data = await summary();
    expect(formatWifi(data).join('\n')).toBe('Home Wi-Fi access is off.');
    const on: LocalSummary = {
      ...data,
      wifi: { enabled: true, port: 4843, hosts: ['192.168.1.20:4843'], url: 'https://192.168.1.20:4843/', enabledAt: null, fingerprint: 'AB:CD:EF:01:23:45:67:89:AB:CD' },
    };
    const text = formatWifi(on).join('\n');
    expect(text).toContain('Home Wi-Fi link: https://192.168.1.20:4843/');
    expect(text).toContain('fingerprint is exactly AB:CD:EF:01:23:45:67:89:AB:CD');
    expect(text).toMatch(/[▀▄█]/);
    expect(formatSummary(on, s.url).join('\n')).toContain('Home Wi-Fi: https://192.168.1.20:4843/');
    expect(formatPhone(on).join('\n')).toContain('home Wi-Fi access is on: https://192.168.1.20:4843/');
  });

  it('turns Wi-Fi on and off for the skill only with the scripts token, on this PC, after setup', async () => {
    const post = (headers: Record<string, string>, enabled: boolean) => rawRequest(s.url, 'POST', '/api/internal/wifi', { body: { enabled }, headers });
    expect((await post({ 'x-shutdown-token': s.shutdownToken }, true)).status).toBe(409); // no admin yet
    await setupAndLogin(s, 'correct horse battery');
    expect((await post({}, true)).status).toBe(403);
    expect((await post({ 'x-shutdown-token': 'nope' }, true)).status).toBe(403);
    expect((await post({ 'x-shutdown-token': s.shutdownToken, 'x-forwarded-for': '100.64.0.7' }, true)).status).toBe(403);
    const on = await post({ 'x-shutdown-token': s.shutdownToken }, true);
    expect(on.status).toBe(200);
    expect(on.json().access.wifi).toMatchObject({ enabled: true, url: 'https://192.168.1.20:4843/' });
    expect((await post({ 'x-shutdown-token': s.shutdownToken }, false)).json().access.wifi.enabled).toBe(false);
  });

  it('gives the phone link and a QR code only when phone access is on', async () => {
    const data = await summary();
    expect(formatPhone(data).join('\n')).toMatch(/Phone access is off/);
    const on: LocalSummary = {
      ...data,
      phone: { enabled: true, host: 'laptop.tail1234.ts.net', scheme: 'https', url: 'https://laptop.tail1234.ts.net/', enabledAt: null },
      tailscale: { installed: true, running: true, dnsName: 'laptop.tail1234.ts.net', peerOses: ['windows'], phonesOnline: 0, funnel: false, funnelUnknown: false, account: null, httpsEnabled: true, detail: '' },
    };
    const text = formatPhone(on).join('\n');
    expect(text).toContain('Phone link: https://laptop.tail1234.ts.net/');
    expect(text).toContain('No phone has joined your tailnet yet.');
    expect(text).toMatch(/[▀▄█]/);
    // A phone that joined but has Tailscale switched off can't open the link: say how to fix it.
    const off = formatPhone({ ...on, tailscale: { ...on.tailscale!, peerOses: ['windows', 'android'], phonesOnline: 0 } }).join('\n');
    expect(off).toContain('No phone is connected to Tailscale right now');
    expect(off).not.toContain('No phone has joined');
    const connected = formatPhone({ ...on, tailscale: { ...on.tailscale!, peerOses: ['windows', 'android'], phonesOnline: 1 } }).join('\n');
    expect(connected).not.toMatch(/No phone (is connected|has joined)/);
    // Tailscale gave no answer (the laptop very busy): no claim that it stopped.
    const detail = "Tailscale didn't answer within 15 seconds. This PC may be very busy: check again in a minute.";
    const unknown = formatPhone({ ...on, tailscale: { ...on.tailscale!, running: false, unknown: true, detail } }).join('\n');
    expect(unknown).toContain(`Note: ${detail}`);
    expect(unknown).not.toMatch(/isn't connected on the laptop|No phone/);
  });
});

describe('/aiusage command against odd servers', () => {
  const cli = path.join(APP_ROOT, 'server', 'cli', 'aiusage.ts');
  // Not spawnSync: the fake servers below run in this process and must keep answering.
  const run = (dataDir: string, port: number, mode: string) =>
    new Promise<{ status: number | null; stdout: string }>((resolve) => {
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', cli, mode], {
        env: { ...process.env, ABM_DATA_DIR: dataDir, ABM_PORT: String(port) },
      });
      let stdout = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.on('close', (status) => resolve({ status, stdout }));
    });
  let server: Server | null = null;
  const sockets = new Set<Socket>();
  afterEach(async () => {
    for (const s of sockets) s.destroy(); // a silent fake keeps its socket open otherwise
    sockets.clear();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });
  const listen = (handler: (socket: Socket) => void) =>
    new Promise<number>((resolve) => {
      server = createServer((socket) => {
        sockets.add(socket);
        handler(socket);
      });
      server.listen(0, '127.0.0.1', () => resolve((server!.address() as AddressInfo).port));
    });

  it('says a server that never answers is not answering, instead of "not running"', async () => {
    const port = await listen(() => {
      /* accept and stay silent */
    });
    const r = await run(tempDir(), port, 'status');
    expect(r.stdout).toContain("isn't answering");
    expect(r.status).toBe(1);
  });

  it('refuses to show data from a server that cannot prove it is ours', async () => {
    const port = await listen((socket) => {
      socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n{"ok":true,"app":"ai-bucket-monitor"}'));
    });
    const dataDir = tempDir();
    mkdirSync(path.join(dataDir, 'runtime'), { recursive: true });
    writeFileSync(path.join(dataDir, 'runtime', 'shutdown.token'), 'some-token-value');
    const r = await run(dataDir, port, 'status');
    expect(r.stdout).toContain("can't prove it is the AI Bucket Monitor");
    expect(r.status).toBe(1);
  });

  it.skipIf(process.platform !== 'win32')('stop goes through the stop script, which never sends the token to it and never ends a process that is not ours', async () => {
    let sawShutdown = false;
    const port = await listen((socket) => {
      socket.once('data', (d) => {
        if (String(d).includes('/api/internal/shutdown')) sawShutdown = true;
        socket.end('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n{"ok":true,"app":"ai-bucket-monitor"}');
      });
    });
    const dataDir = tempDir();
    const runtime = path.join(dataDir, 'runtime');
    mkdirSync(runtime, { recursive: true });
    writeFileSync(path.join(runtime, 'shutdown.token'), 'some-token-value');
    writeFileSync(path.join(runtime, 'server.url'), `http://127.0.0.1:${port}`);
    writeFileSync(path.join(runtime, 'server.pid'), '999999'); // no such process
    const r = await run(dataDir, port, 'stop');
    // The recorded process is gone and the listener isn't an AI Bucket Monitor server: left alone.
    expect(r.stdout).toContain('not running');
    expect(r.status).toBe(0);
    expect(sawShutdown).toBe(false);
    expect(existsSync(path.join(runtime, 'server.pid'))).toBe(false);
  });
});
