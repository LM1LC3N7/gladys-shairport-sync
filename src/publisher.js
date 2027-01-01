// -----------------------------------------------------------------------------
// What the receivers play, sent to Gladys within its 300 states per minute.
//
// Only "this receiver changed" is kept, never a queue of values: what leaves is
// the view of the receiver at that moment, so nothing old leaves late. The SDK
// (publishNowPlaying) sends the differences only, in one batch. At most one
// batch per second and per receiver (a volume being dragged), within
// LIMITS.statesPerMinute, on the monotonic clock.
// -----------------------------------------------------------------------------

import { LIMITS, TIMINGS } from './constants.js';

export class NowPlayingPublisher {
  /**
   * @param {object} deps
   * @param {(id: string) => object | undefined} deps.view what to send of a device now
   *   (undefined: nothing)
   * @param {(id: string, view: object) => Promise<{ count?: number }>} deps.send
   */
  constructor({ view, send, logger, monotonic, timers, budget = LIMITS.statesPerMinute }) {
    Object.assign(this, { view, send, logger, monotonic, timers, budget });
    this.dirty = new Set();
    /** device id -> monotonic time of its last batch */
    this.sentAt = new Map();
    /** { at, count } of the last minute */
    this.window = [];
    this.timer = undefined;
    this.running = false;
    this.stopped = false;
    /** After a failed send: no new try before (monotonic), the wait doubling. */
    this.retryAt = -Infinity;
    this.backoff = 0;
  }

  stop() {
    this.stopped = true;
    this.timers.clearTimeout(this.timer);
    this.timer = undefined;
  }

  clear() {
    this.dirty.clear();
  }

  forget(id) {
    this.dirty.delete(id);
    this.sentAt.delete(id);
  }

  /** Something of this device changed. */
  push(id) {
    this.dirty.add(id);
    this.schedule();
  }

  /** Gladys is back: the wait of a failure is over. */
  wake() {
    this.retryAt = -Infinity;
    this.backoff = 0;
    this.schedule();
  }

  /** The next time something may leave (monotonic), or undefined. */
  nextDue(now) {
    if (this.dirty.size === 0) {
      return undefined;
    }
    this.window = this.window.filter((entry) => now - entry.at < 60_000);
    let used = this.window.reduce((sum, entry) => sum + entry.count, 0);
    let due = Math.max(now, this.retryAt);
    for (const entry of this.window) {
      if (used < this.budget) {
        break;
      }
      used -= entry.count;
      due = Math.max(due, entry.at + 60_000);
    }
    const first = Math.min(
      ...[...this.dirty].map((id) => (this.sentAt.get(id) ?? -Infinity) + TIMINGS.publishInterval),
    );
    return Math.max(due, first);
  }

  schedule() {
    if (this.stopped || this.running) {
      return;
    }
    this.timers.clearTimeout(this.timer);
    const now = this.monotonic();
    const due = this.nextDue(now);
    this.timer =
      due === undefined
        ? undefined
        : this.timers.setTimeout(() => this.flush(), Math.max(0, Math.ceil(due - now)));
  }

  async flush() {
    this.timer = undefined;
    if (this.running || this.stopped) {
      return;
    }
    this.running = true;
    try {
      for (const id of [...this.dirty]) {
        const now = this.monotonic();
        const due = this.nextDue(now);
        if (this.stopped || due === undefined || due > now) {
          break;
        }
        if (now - (this.sentAt.get(id) ?? -Infinity) < TIMINGS.publishInterval) {
          continue;
        }
        this.dirty.delete(id);
        const view = this.view(id);
        if (view === undefined || Object.keys(view).length === 0) {
          continue;
        }
        this.sentAt.set(id, now);
        try {
          const result = await this.send(id, view);
          this.window.push({ at: now, count: result?.count ?? 0 });
          this.backoff = 0;
        } catch (err) {
          // Gladys may have taken some of them: counted.
          this.window.push({ at: now, count: Object.keys(view).length });
          this.dirty.add(id);
          this.backoff = Math.min(Math.max(this.backoff * 2, 5000), 30_000);
          this.retryAt = now + this.backoff;
          this.warn(err, now);
          break;
        }
      }
    } finally {
      this.running = false;
      this.schedule();
    }
  }

  /** At most one warning a minute while Gladys keeps failing. */
  warn(err, now) {
    if (this.warnedAt === undefined || now - this.warnedAt >= 60_000) {
      this.warnedAt = now;
      this.logger.warn(`Sending the states failed: ${err.message}`);
    }
  }
}
