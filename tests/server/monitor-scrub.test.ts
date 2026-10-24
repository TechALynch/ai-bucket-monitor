import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../server/config.ts';
import { openDb } from '../../server/db.ts';
import { log } from '../../server/lib/log.ts';
import { Monitor } from '../../server/monitor.ts';
import type { AdapterResult, ProviderAdapter } from '../../server/providers/types.ts';
import { getSettings, updateSettings } from '../../server/settings.ts';
import { tempDir } from '../helpers.ts';

// What a provider CLI might print on stderr: a bearer header, an API key and the account's e-mail.
const LEAKY = 'HTTP 401 Bearer fake.bearer-value-123 key sk-test-NOTAREALKEY0123456789 for someone@example.com';
const SECRETS = ['fake.bearer-value-123', 'sk-test-NOTAREALKEY0123456789', 'someone@example.com'];

function failingAdapter(fail: () => Promise<AdapterResult>): ProviderAdapter {
  return { id: 'openai', displayName: 'OpenAI', minIntervalMinutes: 2, staticLinks: [], refresh: fail };
}

function setup(adapter: ProviderAdapter) {
  const db = openDb(':memory:');
  const monitor = new Monitor(db, loadConfig({ dataDir: tempDir(), fixtureScenario: null, disableProviderProcesses: true }), [adapter]);
  updateSettings(db, { providers: { ...getSettings(db).providers, openai: { enabled: true } } });
  const stored = () => (db.prepare("SELECT snapshot FROM provider_state WHERE provider = 'openai'").get() as { snapshot: string } | undefined)?.snapshot ?? '';
  return { monitor, stored };
}

const expectScrubbed = (text: string) => {
  for (const s of SECRETS) expect(text).not.toContain(s);
};

describe('provider errors are scrubbed before they are logged, stored or shown', () => {
  afterEach(() => vi.restoreAllMocks());

  it('scrubs an error the adapter reports', async () => {
    const warned = vi.spyOn(log, 'warn');
    const { monitor, stored } = setup(
      failingAdapter(async () => ({
        connection: 'error',
        connectionDetail: LEAKY,
        plan: null,
        accountLabel: null,
        liveCapable: true,
        allowances: [],
        info: [],
        unsupported: [],
        links: [],
        error: LEAKY,
        sourceDetails: [],
      })),
    );
    await monitor.refresh('openai', true);
    const snap = monitor.snapshot('openai');
    expect(snap.error).toContain('Bearer [removed]');
    expect(snap.error).toContain('[email]');
    expectScrubbed(JSON.stringify(snap));
    expectScrubbed(stored());
    expect(warned).toHaveBeenCalled();
    expectScrubbed(warned.mock.calls.map((c) => String(c[0])).join('\n'));
  });

  it('scrubs the message of an adapter that throws', async () => {
    const warned = vi.spyOn(log, 'warn');
    const { monitor } = setup(
      failingAdapter(async () => {
        throw new Error(LEAKY);
      }),
    );
    await monitor.refresh('openai', true);
    expectScrubbed(JSON.stringify(monitor.snapshot('openai')));
    expectScrubbed(warned.mock.calls.map((c) => String(c[0])).join('\n'));
  });
});
