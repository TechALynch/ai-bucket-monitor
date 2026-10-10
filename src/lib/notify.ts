import type { AppSettings, DashboardPayload } from '../../shared/types.ts';

// Optional browser notifications (off by default). Each alert fires once per allowance window:
// the key includes the reset time, so a new window can alert again.
const KEY = 'abm.notified';

function load(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

function save(set: Set<string>) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...set].slice(-200)));
  } catch {
    /* storage unavailable */
  }
}

const NAMES = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini' } as const;

export function checkAlerts(prev: DashboardPayload | null, next: DashboardPayload, settings: AppSettings | null) {
  if (!settings?.notificationsEnabled || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (next.fixtureMode) return;
  const sent = load();
  const prevById = new Map(prev?.providers.flatMap((p) => p.allowances.map((a) => [a.id, a] as const)) ?? []);
  for (const a of next.providers.flatMap((p) => p.allowances)) {
    if (a.verification !== 'verified' || a.usedPercent === null || a.status !== 'ok') continue;
    const name = `${NAMES[a.provider]} ${a.label}`;
    const windowKey = `${a.id}|${a.resetsAt ?? ''}`;
    if (a.usedPercent >= settings.notifyThresholdPercent && !sent.has(`hi|${windowKey}`)) {
      sent.add(`hi|${windowKey}`);
      new Notification(`${name} is at ${Math.round(a.usedPercent)}%`, {
        body: a.resetsAt ? `Resets ${new Date(a.resetsAt).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' })} ET.` : 'Reset time unknown.',
        tag: `abm-${a.id}`,
      });
    }
    const before = prevById.get(a.id);
    if (
      before &&
      before.usedPercent !== null &&
      before.usedPercent >= settings.notifyThresholdPercent &&
      a.usedPercent < before.usedPercent - 20 &&
      before.resetsAt !== a.resetsAt &&
      !sent.has(`reset|${windowKey}`)
    ) {
      sent.add(`reset|${windowKey}`);
      new Notification(`${name} has reset`, { body: `Now at ${Math.round(a.usedPercent)}% used.`, tag: `abm-${a.id}` });
    }
  }
  save(sent);
}
