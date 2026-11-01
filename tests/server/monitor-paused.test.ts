import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../server/config.ts';
import { openDb } from '../../server/db.ts';
import { Monitor } from '../../server/monitor.ts';
import type { AdapterResult, ProviderAdapter } from '../../server/providers/types.ts';
import { getSettings, updateSettings } from '../../server/settings.ts';
import { tempDir } from '../helpers.ts';

const CHECKING: AdapterResult = {
  connection: 'checking',
  connectionDetail: 'Checking the tool.',
  plan: null,
  accountLabel: null,
  liveCapable: true,
  allowances: [],
  info: [],
  unsupported: [],
  links: [],
  error: null,
  sourceDetails: [],
};

function setup() {
  const adapter: ProviderAdapter = { id: 'openai', displayName: 'OpenAI', minIntervalMinutes: 2, staticLinks: [], refresh: async () => CHECKING };
  const db = openDb(':memory:');
  const monitor = new Monitor(db, loadConfig({ dataDir: tempDir(), fixtureScenario: null, disableProviderProcesses: true }), [adapter]);
  updateSettings(db, { providers: { ...getSettings(db).providers, openai: { enabled: true } } });
  return { db, monitor };
}

describe('while monitoring is paused', () => {
  it('no card says a check is under way', async () => {
    const { db, monitor } = setup();
    await monitor.refresh('openai', true);
    expect(monitor.snapshot('openai')).toMatchObject({ connection: 'checking', connectionDetail: 'Checking the tool.' });

    updateSettings(db, { monitoringEnabled: false });
    expect(monitor.snapshot('openai')).toMatchObject({ connection: 'waiting', connectionDetail: expect.stringContaining('paused') });

    updateSettings(db, { monitoringEnabled: true });
    expect(monitor.snapshot('openai').connection).toBe('checking');
  });

  it('nor does one with no reading yet', () => {
    const { db, monitor } = setup();
    expect(monitor.snapshot('openai').connection).toBe('checking');
    updateSettings(db, { monitoringEnabled: false });
    expect(monitor.snapshot('openai').connection).toBe('waiting');
  });
});
