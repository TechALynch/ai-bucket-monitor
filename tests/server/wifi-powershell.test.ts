import { describe, expect, it } from 'vitest';
import { runPowerShell } from '../../server/wifi.ts';

// What Windows calls a network adapter depends on its language, and on what the owner renamed it to.
const NAMES = ['Wi-Fi', 'Беспроводная сеть', 'イーサネット', '以太网', 'Ethernet 2'];

describe.runIf(process.platform === 'win32')('text read back from Windows PowerShell', () => {
  it('keeps letters the console code page does not have', async () => {
    const script = `'names:' + (@(${NAMES.map((n) => `'${n}'`).join(', ')}) -join '|')`;
    expect(await runPowerShell(script, {})).toBe(`names:${NAMES.join('|')}`);
  }, 30_000);
});
