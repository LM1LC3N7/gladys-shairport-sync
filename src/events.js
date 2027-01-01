// -----------------------------------------------------------------------------
// The scene events, sent in order. One is done only once Gladys took it: a
// refusal of the moment (Gladys restarting, 429) is tried again for a minute,
// then given up, a "music started" of several minutes ago being false. A start
// still waiting when the music ends is dropped: it never leaves after the end.
// -----------------------------------------------------------------------------

import { LIMITS, TIMINGS, TRIGGERS } from './constants.js';

/** Gladys will never take this one (400, 404...), unlike a 408, a 429 or a 5xx. */
const isFinal = (err) =>
  Number.isInteger(err?.status) &&
  err.status >= 400 &&
  err.status < 500 &&
  ![401, 403, 408, 429].includes(err.status);

export class SceneEvents {
  /** @param {(key: string, data: object) => Promise<unknown>} deps.send */
  constructor({ send, logger, monotonic, timers }) {
    Object.assign(this, { send, logger, monotonic, timers });
    /** { key, device, data, at, tries, sending, outdated } */
    this.queue = [];
    this.running = false;
    this.stopped = false;
    this.timer = undefined;
  }

  stop() {
    this.stopped = true;
    this.queue = [];
    this.timers.clearTimeout(this.timer);
  }

  /** The events of a device are no longer wanted (deleted). */
  forget(device) {
    this.queue = this.queue.filter((e) => e.device !== device);
  }

  push(key, device, data) {
    if (this.stopped) {
      return;
    }
    if (key === TRIGGERS.ENDED) {
      for (const e of this.queue.filter((other) => other.device === device)) {
        e.outdated = true;
      }
      // The one being sent is dropped if Gladys does not take it this time.
      this.queue = this.queue.filter((e) => !e.outdated || e.sending);
    }
    if (this.queue.length >= LIMITS.events) {
      this.logger.warn('Too many scene events are waiting for Gladys: one was dropped');
      return;
    }
    this.queue.push({ key, device, data, at: this.monotonic(), tries: 0 });
    this.run();
  }

  /** Gladys is back: no need to wait for the next try. */
  wake() {
    this.run();
  }

  async run() {
    if (this.running || this.stopped) {
      return;
    }
    this.running = true;
    this.timers.clearTimeout(this.timer);
    try {
      while (this.queue.length > 0 && !this.stopped) {
        const [event] = this.queue;
        if (this.monotonic() - event.at >= TIMINGS.eventMaxAge) {
          this.queue.shift();
          this.logger.warn(`Scene event ${event.key} given up: Gladys did not take it in time`);
          continue;
        }
        event.sending = true;
        try {
          await this.send(event.key, event.data);
          this.remove(event);
        } catch (err) {
          event.sending = false;
          if (event.outdated) {
            this.remove(event);
            continue;
          }
          if (isFinal(err)) {
            this.remove(event);
            this.logger.warn(`Scene event ${event.key} refused by Gladys: ${err.message}`);
            continue;
          }
          const wait = TIMINGS.eventRetry[Math.min(event.tries, TIMINGS.eventRetry.length - 1)];
          event.tries += 1;
          if (!this.stopped) {
            this.timer = this.timers.setTimeout(() => this.run(), wait);
          }
          return;
        }
      }
    } finally {
      this.running = false;
    }
  }

  remove(event) {
    this.queue = this.queue.filter((e) => e !== event);
  }
}
