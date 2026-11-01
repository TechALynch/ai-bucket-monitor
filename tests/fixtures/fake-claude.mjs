#!/usr/bin/env node
// Fake `claude` for tests.
//   `auth status --json`        FAKE_CLAUDE_MODE: ok | signed_out | api_key
//   `-p --input-format stream-json ...` (the get_usage control request)
//                               FAKE_CLAUDE_USAGE: none (unsupported, default) | ok | saved (no model rows, as from
//                               Claude Code's saved copy) | unavailable | spent | assistant | late-result
//                               FAKE_CLAUDE_PLAN: the reply's subscription_type (default pro)
//   `plugin ...`                changes FAKE_CLAUDE_DIR's files the way Claude Code 2.1 does: `plugin uninstall`
//                               leaves an empty enabledPlugins, `plugin marketplace remove` an empty
//                               extraKnownMarketplaces, and both fail when there is nothing to remove.
//                               FAKE_CLAUDE_PLUGIN=fail exits with an error and no message, changing nothing
// Every stdin message's type/subtype, and whether CLAUDE_CODE_SIMPLE was set, are appended to
// FAKE_CLAUDE_LOG when that is set.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const mode = process.env.FAKE_CLAUDE_MODE || 'ok';
const argv = process.argv.slice(2);
const args = argv.join(' ');
const log = (o) => process.env.FAKE_CLAUDE_LOG && appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(o) + '\n');

if (args.startsWith('auth status')) {
  const base = { analyticsDisabled: true, email: 'tester@example.com', subscriptionType: 'max' };
  if (mode === 'signed_out') console.log(JSON.stringify({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }));
  else if (mode === 'api_key') console.log(JSON.stringify({ ...base, loggedIn: true, authMethod: 'api_key', subscriptionType: null }));
  else console.log(JSON.stringify({ ...base, loggedIn: true, authMethod: 'claude.ai' }));
  process.exit(0);
}

if (argv[0] === 'plugin') {
  if (process.env.FAKE_CLAUDE_PLUGIN === 'fail') process.exit(1);
  const file = (name) => path.join(process.env.FAKE_CLAUDE_DIR, name);
  const read = (name) => {
    try {
      return JSON.parse(readFileSync(file(name), 'utf8'));
    } catch {
      return {};
    }
  };
  const write = (name, value) => {
    mkdirSync(path.dirname(file(name)), { recursive: true });
    writeFileSync(file(name), JSON.stringify(value, null, 2));
  };
  const fail = (message) => {
    console.error(message);
    process.exit(1);
  };
  const settings = read('settings.json');
  const known = read('plugins/known_marketplaces.json');
  const installed = read('plugins/installed_plugins.json');
  const [, verb, a, b] = argv;
  if (verb === 'marketplace' && a === 'add') {
    const source = { source: 'directory', path: b };
    (settings.extraKnownMarketplaces ??= {})['ai-bucket-monitor'] = { source };
    known['ai-bucket-monitor'] = { source, installLocation: b };
  } else if (verb === 'marketplace' && a === 'remove') {
    if (!known[b]) fail(`Marketplace '${b}' not found`);
    delete known[b];
    delete settings.extraKnownMarketplaces[b];
  } else if (verb === 'install') {
    (settings.enabledPlugins ??= {})[a] = true;
    (installed.plugins ??= {})[a] = [{ scope: 'user' }];
  } else if (verb === 'uninstall') {
    if (!installed.plugins?.[a]) fail(`Plugin "${a}" not found in installed plugins`);
    delete installed.plugins[a];
    delete settings.enabledPlugins[a];
  }
  write('settings.json', settings);
  write('plugins/known_marketplaces.json', known);
  write('plugins/installed_plugins.json', installed);
  process.exit(0);
}

if (argv.includes('--input-format')) {
  const usage = process.env.FAKE_CLAUDE_USAGE || 'none';
  if (usage === 'none') {
    console.error('unsupported');
    process.exit(2);
  }
  log({ spawn: true, simpleEnv: process.env.CLAUDE_CODE_SIMPLE ?? null, args: argv });
  const at = (h) => new Date(Date.now() + h * 3600000).toISOString();
  const zero = { total_cost_usd: 0, total_api_duration_ms: 0, total_duration_ms: 400, total_lines_added: 0, total_lines_removed: 0, model_usage: {} };
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const reply = (id, response) => out({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
  let buf = '';
  process.stdin.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      log({ type: msg.type, subtype: msg.request?.subtype ?? null });
      if (msg.type !== 'control_request') continue;
      if (msg.request.subtype === 'initialize') reply(msg.request_id, { commands: [] });
      if (msg.request.subtype !== 'get_usage') continue;
      if (usage === 'assistant') out({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } });
      const plan = process.env.FAKE_CLAUDE_PLAN || 'pro';
      if (usage === 'unavailable') {
        reply(msg.request_id, { session: zero, subscription_type: null, rate_limits_available: false, rate_limits: null, behaviors: null });
      } else if (usage === 'spent') {
        reply(msg.request_id, {
          session: { ...zero, total_cost_usd: 0.02, total_api_duration_ms: 900, model_usage: { 'claude-test': { inputTokens: 10 } } },
          subscription_type: 'pro',
          rate_limits_available: true,
          rate_limits: { five_hour: { utilization: 1, resets_at: at(1) } },
          behaviors: null,
        });
      } else {
        const limits = {
          five_hour: { utilization: 22, resets_at: at(4) },
          seven_day: { utilization: 46, resets_at: at(25) },
          seven_day_opus: { utilization: 0, resets_at: null },
          seven_day_oauth_apps: { utilization: 3, resets_at: at(25) },
          seven_day_sonnet: { utilization: 30.5, resets_at: at(25) },
          cinder_cove: { utilization: 40, resets_at: at(200) },
          model_scoped: [{ display_name: 'Fable', utilization: 12, resets_at: at(25) }],
          extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1250, utilization: 25, currency: 'USD' },
        };
        if (usage === 'saved') delete limits.model_scoped;
        reply(msg.request_id, { session: zero, subscription_type: plan, rate_limits_available: true, rate_limits: limits, behaviors: null });
        if (usage === 'late-result') out({ type: 'result', subtype: 'success', total_cost_usd: 0.03 });
      }
    }
  });
  process.stdin.on('end', () => process.exit(0));
} else {
  console.error('unsupported');
  process.exit(2);
}
