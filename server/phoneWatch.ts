import type { PhoneConnection } from '../shared/types.ts';
import { getAccess, invalidateTailscaleStatus, tailscaleStatus, verifyPhones, type TailscaleStatus } from './access.ts';
import { recordAppAlert, whenText } from './alerts.ts';
import { kvGet, kvSet, type Db } from './db.ts';
import { log } from './lib/log.ts';
import { getSettings } from './settings.ts';

// Phone access works only while the phone's Tailscale app is on (and Tailscale runs on this PC).
// While phone access is on, this checks every couple of minutes. Once a phone has been connected,
// a phone that stays off Tailscale for a few minutes raises one "Phone access" alert per
// disconnection (and a desktop notification, if those are on); a phone that only blinks off
// doesn't. The dashboard shows the last check, and Refresh on the laptop checks again at once.

const CHECK_MS = 2 * 60 * 1000;
/** No phone may reach the dashboard for this long before the alert is raised. */
export const PHONE_GRACE_MS = 5 * 60 * 1000;
const STATE_KEY = 'phoneWatch';

interface WatchState {
  /** A phone has been connected since phone access was turned on: only then is losing it news. */
  seenOnline: boolean;
  offlineSince: string | null;
  alerted: boolean;
}

const FRESH: WatchState = { seenOnline: false, offlineSince: null, alerted: false };

export interface PhoneWatchOptions {
  /** The dashboard's port (Tailscale's forward points at it). */
  port: number;
  /** Demo mode's simulated Tailscale, or null to ask the real one. */
  simulated: () => TailscaleStatus | null;
  /** Shows a desktop notification (only called when desktop notifications are on). */
  notify: (notice: { title: string; body: string }) => void;
}

export class PhoneWatch {
  private readonly db: Db;
  private readonly opts: PhoneWatchOptions;
  private timer: NodeJS.Timeout | null = null;
  private last: PhoneConnection | null = null;

  constructor(db: Db, opts: PhoneWatchOptions) {
    this.db = db;
    this.opts = opts;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check().catch((err) => log.warn(`phone access check failed: ${(err as Error).message}`)), CHECK_MS);
    this.timer.unref();
    void this.check().catch(() => {});
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Reads Tailscale's status and takes note of it. `fresh` (Check again, Refresh all): skip the
   * few-seconds cache and count only phones that answer a ping. The timed check pings too when it
   * would otherwise turn "no phone connected" back into "connected" on the device list's word, which
   * lags a few minutes behind a phone switching Tailscale off.
   */
  async check(fresh = false): Promise<PhoneConnection | null> {
    if (!getAccess(this.db).phone.enabled) return this.observe(null);
    const simulated = this.opts.simulated();
    if (simulated) return this.observe(simulated);
    if (fresh) invalidateTailscaleStatus();
    let status = await tailscaleStatus(this.opts.port);
    const believedOffline = Boolean(kvGet<WatchState>(this.db, STATE_KEY)?.offlineSince);
    if (fresh || (believedOffline && status.running && status.phonesOnline > 0)) status = await verifyPhones(status);
    return this.observe(status);
  }

  /** The last check, while phone access is on. */
  summary(): PhoneConnection | null {
    return getAccess(this.db).phone.enabled ? this.last : null;
  }

  /** Takes note of a Tailscale status (from a check, or from Settings reading it). */
  observe(status: TailscaleStatus | null, now = new Date()): PhoneConnection | null {
    if (!status || !getAccess(this.db).phone.enabled) {
      // Phone access is off: the next time it is turned on starts afresh.
      kvSet(this.db, STATE_KEY, null);
      this.last = null;
      return null;
    }
    let state = kvGet<WatchState>(this.db, STATE_KEY) ?? FRESH;
    const reachable = status.running && status.phonesOnline > 0;
    if (reachable) {
      state = { seenOnline: true, offlineSince: null, alerted: false };
    } else if (state.seenOnline) {
      state = { ...state, offlineSince: state.offlineSince ?? now.toISOString() };
      if (!state.alerted && now.getTime() - Date.parse(state.offlineSince!) >= PHONE_GRACE_MS) {
        state.alerted = true;
        this.raise(status, state.offlineSince!, now);
      }
    }
    kvSet(this.db, STATE_KEY, state);
    this.last = {
      checkedAt: now.toISOString(),
      tailscaleRunning: status.running,
      phoneJoined: status.peerOses.some((os) => /^(ios|android)$/i.test(os)),
      phonesOnline: status.phonesOnline,
      verified: Boolean(status.phonesVerified),
      offlineSince: reachable ? null : state.offlineSince,
    };
    return this.last;
  }

  private raise(status: TailscaleStatus, since: string, now: Date): void {
    const settings = getSettings(this.db).alerts;
    const at = whenText(since);
    const alert = status.running
      ? {
          title: 'Your phone is not connected to Tailscale',
          body: `Since ${at}, so the dashboard won't open on it. Open the Tailscale app on your phone and switch it on.`,
        }
      : {
          title: "Phone access is down: Tailscale isn't running on this PC",
          body: `Since ${at}. Open Tailscale on this PC and sign in, so your phone can reach the dashboard again.`,
        };
    try {
      if (!recordAppAlert(this.db, settings, { kind: 'phone', label: 'Phone access', ...alert }, now)) return;
      log.info(`phone access alert: ${alert.title}`);
      if (settings.desktop) this.opts.notify(alert);
    } catch (err) {
      log.warn(`phone access alert failed: ${(err as Error).message}`);
    }
  }
}
