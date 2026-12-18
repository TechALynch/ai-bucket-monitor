import { phoneForwardProblem } from '../shared/phoneForward.ts';
import type { PhoneConnection, PhoneForward } from '../shared/types.ts';
import { checkPhoneForward, getAccess, invalidateTailscaleStatus, tailscaleStatus, verifyPhones, type PhoneForwardCheck, type TailscaleStatus } from './access.ts';
import { recordAppAlert, whenText } from './alerts.ts';
import { kvGet, kvSet, type Db } from './db.ts';
import { log } from './lib/log.ts';
import { getSettings } from './settings.ts';

// Phone access works only while the phone's Tailscale app is on (and Tailscale runs on this PC).
// While phone access is on, this checks every couple of minutes. Once a phone has been connected,
// a phone that stays off Tailscale for a few minutes raises one "Phone access" alert per
// disconnection (and a desktop notification, if those are on); a phone that only blinks off
// doesn't. The dashboard shows the last check, and Refresh on the laptop checks again at once.
//
// Each check also makes sure Tailscale still sends the phone link to the dashboard: another program
// on the PC can change Tailscale's Serve settings. A forward that is gone, or that points at a
// program that has stopped, is put back; anything else is left alone, with one alert per problem.
//
// A check that gets no answer from Tailscale (it ran out of time while the PC was very busy, say)
// tells nothing about the phone: it neither starts nor ends a disconnection. Only a long silence is
// news, and then the alert says just that.

const CHECK_MS = 2 * 60 * 1000;
/** No phone may reach the dashboard for this long before the alert is raised. */
export const PHONE_GRACE_MS = 5 * 60 * 1000;
/** More forward repairs than this in an hour: something keeps changing it, so stop and say so. */
export const MAX_REPAIRS_PER_HOUR = 3;
/** Tailscale may give no answer for this long (the PC very busy, say) before the owner is told. */
export const NO_ANSWER_GRACE_MS = 15 * 60 * 1000;
/** Checks without an answer further apart than this (the PC slept, say) start the count afresh. */
const NO_ANSWER_GAP_MS = 3 * CHECK_MS;
const STATE_KEY = 'phoneWatch';

interface WatchState {
  /** A phone has been connected since phone access was turned on: only then is losing it news. */
  seenOnline: boolean;
  offlineSince: string | null;
  alerted: boolean;
  /** The forward problem the owner was last told about: one alert per problem. */
  forwardAlerted?: string | null;
}

const FRESH: WatchState = { seenOnline: false, offlineSince: null, alerted: false, forwardAlerted: null };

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
  private forward: PhoneForward | null = null;
  /** When the forward was put back, in the last hour. */
  private repairs: number[] = [];
  /**
   * Checks in a row that Tailscale gave no answer to (TailscaleStatus.unknown): since when, the
   * latest, and whether the owner was told. Kept by this server only: after a restart, a silence
   * from before it is no news.
   */
  private noAnswer: { since: number; latest: number; alerted: boolean } | null = null;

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
    if (status.running) await this.checkForward(status.dnsName);
    const believedOffline = Boolean(kvGet<WatchState>(this.db, STATE_KEY)?.offlineSince);
    if (fresh || (believedOffline && status.running && status.phonesOnline > 0)) status = await verifyPhones(status);
    return this.observe(status);
  }

  /**
   * Makes sure Tailscale still sends the phone link to the dashboard (server/access.ts,
   * checkPhoneForward), and takes note of what it found.
   */
  async checkForward(dnsName: string | null, now = new Date()): Promise<void> {
    const hourAgo = now.getTime() - 60 * 60 * 1000;
    this.repairs = this.repairs.filter((t) => t > hourAgo);
    const result = await checkPhoneForward(
      this.opts.port,
      dnsName,
      () => {
        const phone = getAccess(this.db).phone;
        return phone.enabled ? phone : null;
      },
      { repair: this.repairs.length < MAX_REPAIRS_PER_HOUR },
    );
    if (result.result === 'repaired') this.repairs.push(now.getTime());
    this.noteForward(result, now);
  }

  /** Takes note of a forward check: the dashboard shows it, and a problem left alone raises one alert. */
  noteForward(result: PhoneForwardCheck, now = new Date()): void {
    // Couldn't tell (Tailscale didn't answer): keep what the last check found.
    if (result.result === 'unknown' || !getAccess(this.db).phone.enabled) return;
    const checkedAt = now.toISOString();
    const forward: PhoneForward =
      result.result === 'ours'
        ? { state: 'ok', checkedAt }
        : result.result === 'repaired'
          ? { state: 'repaired', checkedAt, target: result.was }
          : result.result === 'other'
            ? { state: 'other', checkedAt, target: result.target }
            : result.result === 'funnel'
              ? { state: 'funnel', checkedAt, target: result.target }
              : result.result === 'renamed'
                ? { state: 'renamed', checkedAt, target: result.name }
                : { state: 'failed', checkedAt, target: result.was, error: result.error };
    this.forward = forward;
    if (this.last) this.last = { ...this.last, forward };
    const state = kvGet<WatchState>(this.db, STATE_KEY) ?? FRESH;
    const problem = phoneForwardProblem(forward, { forAlert: true });
    if (!problem) {
      if (state.forwardAlerted) kvSet(this.db, STATE_KEY, { ...state, forwardAlerted: null });
      return;
    }
    const key = `${forward.state}:${forward.target ?? ''}`;
    if (state.forwardAlerted === key) return;
    kvSet(this.db, STATE_KEY, { ...state, forwardAlerted: key });
    this.raise(problem, now);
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
      this.forward = null;
      this.repairs = [];
      this.noAnswer = null;
      return null;
    }
    let state = kvGet<WatchState>(this.db, STATE_KEY) ?? FRESH;
    if (status.unknown) {
      // No answer from Tailscale says nothing about the phone: the dashboard keeps the last check
      // that could tell, and only a long silence raises an alert.
      const t = now.getTime();
      if (!this.noAnswer || t - this.noAnswer.latest > NO_ANSWER_GAP_MS) this.noAnswer = { since: t, latest: t, alerted: false };
      this.noAnswer.latest = t;
      if (state.seenOnline && !this.noAnswer.alerted && t - this.noAnswer.since >= NO_ANSWER_GRACE_MS) {
        this.noAnswer.alerted = true;
        this.raise(noAnswerAlert(new Date(this.noAnswer.since).toISOString()), now);
      }
      return this.last;
    }
    this.noAnswer = null;
    const reachable = status.running && status.phonesOnline > 0;
    if (reachable) {
      state = { ...state, seenOnline: true, offlineSince: null, alerted: false };
    } else if (state.seenOnline) {
      state = { ...state, offlineSince: state.offlineSince ?? now.toISOString() };
      if (!state.alerted && now.getTime() - Date.parse(state.offlineSince!) >= PHONE_GRACE_MS) {
        state.alerted = true;
        this.raise(offlineAlert(status, state.offlineSince!), now);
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
      forward: this.forward,
    };
    return this.last;
  }

  private raise(alert: { title: string; body: string }, now: Date): void {
    const settings = getSettings(this.db).alerts;
    try {
      if (!recordAppAlert(this.db, settings, { kind: 'phone', label: 'Phone access', ...alert }, now)) return;
      log.info(`phone access alert: ${alert.title}`);
      if (settings.desktop) this.opts.notify(alert);
    } catch (err) {
      log.warn(`phone access alert failed: ${(err as Error).message}`);
    }
  }
}

function noAnswerAlert(since: string): { title: string; body: string } {
  return {
    title: "Tailscale on this PC isn't answering",
    body: `Since ${whenText(since)}, so the app can't tell whether your phone can reach the dashboard. This happens while the PC is very busy. If it lasts, open Tailscale on this PC to check that it's connected, or restart the PC.`,
  };
}

/** Raised only from an answer Tailscale gave: `running` false then means it really isn't running. */
function offlineAlert(status: TailscaleStatus, since: string): { title: string; body: string } {
  const at = whenText(since);
  return status.running
    ? {
        title: 'Your phone is not connected to Tailscale',
        body: `Since ${at}, so the dashboard won't open on it. Open the Tailscale app on your phone and switch it on.`,
      }
    : {
        title: "Phone access is down: Tailscale isn't running on this PC",
        body: `Since ${at}. Open Tailscale on this PC and sign in, so your phone can reach the dashboard again.`,
      };
}
