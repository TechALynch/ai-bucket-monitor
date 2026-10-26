import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { openDb } from '../../server/db.ts';
import { applyDemoDefaults, getSettings, updateSettings } from '../../server/settings.ts';
import { tempDir } from '../helpers.ts';

/** A database file as an earlier version left it: every migration but the newest one. */
function olderDatabase(setUp: (raw: DatabaseSync) => void): string {
  const file = path.join(tempDir(), 'monitor.db');
  openDb(file).close();
  const raw = new DatabaseSync(file);
  const version = (raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  raw.exec(`PRAGMA user_version = ${version - 1}`);
  setUp(raw);
  raw.close();
  return file;
}

const admin = (raw: DatabaseSync) =>
  raw.prepare("INSERT INTO admin (id, username, password_hash, created_at, password_changed_at) VALUES (1, 'admin', 'x', '2026-10-01', '2026-10-01')").run();

describe('Gemini is off until the person turns it on', () => {
  it('starts off on a new install, and on once turned on', () => {
    const db = openDb(':memory:');
    expect(getSettings(db).providers).toMatchObject({ claude: { enabled: true }, openai: { enabled: true }, gemini: { enabled: false }, grok: { enabled: false } });
    updateSettings(db, { providers: { ...getSettings(db).providers, gemini: { enabled: true } } });
    expect(getSettings(db).providers.gemini.enabled).toBe(true);
  });

  it('stays on for a database that was already in use, and off where the person had turned it off', () => {
    // Set up, never saved any setting: Gemini was on by default then, so it stays on.
    const neverSaved = openDb(olderDatabase(admin));
    expect(getSettings(neverSaved).providers.gemini.enabled).toBe(true);
    neverSaved.close();
    // Saved settings without a Gemini entry: stays on.
    const saved = openDb(
      olderDatabase((raw) => {
        admin(raw);
        raw.prepare("INSERT INTO kv (key, value) VALUES ('settings', ?)").run(JSON.stringify({ theme: 'light' }));
      }),
    );
    expect(getSettings(saved).providers.gemini.enabled).toBe(true);
    expect(getSettings(saved).theme).toBe('light');
    saved.close();
    // Turned off before: stays off.
    const turnedOff = openDb(
      olderDatabase((raw) => {
        admin(raw);
        raw.prepare("INSERT INTO kv (key, value) VALUES ('settings', ?)").run(JSON.stringify({ providers: { gemini: { enabled: false } } }));
      }),
    );
    expect(getSettings(turnedOff).providers.gemini.enabled).toBe(false);
    turnedOff.close();
    // A database created but never set up (no admin, no readings) is treated as new.
    const fresh = openDb(olderDatabase(() => {}));
    expect(getSettings(fresh).providers.gemini.enabled).toBe(false);
    fresh.close();
  });

  it('is on in demo mode, which shows a set-up install', () => {
    const db = openDb(':memory:');
    applyDemoDefaults(db);
    expect(getSettings(db).providers.gemini.enabled).toBe(true);
    // Never over settings the demo database already has.
    updateSettings(db, { providers: { ...getSettings(db).providers, gemini: { enabled: false } } });
    applyDemoDefaults(db);
    expect(getSettings(db).providers.gemini.enabled).toBe(false);
  });
});
