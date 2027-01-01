// -----------------------------------------------------------------------------
// One receiver: its live messages turned into what it is playing. No network,
// no Gladys: `changed()` says the view changed, `event(key, track)` that
// something happened (a scene trigger, the track only for `track_changed`). Only LIVE messages come here.
//
// Shairport Sync says:
//   - `active_start` / `active_end`: a session begins, or is over (by default
//     10 s after the sound stopped, `active_state_timeout`);
//   - `play_start` / `play_end`: the sound stream opens, closes;
//   - `play_flush`: the buffer was emptied (skip, seek or pause), then
//     `play_resume` when the sound is back: nothing after 5 s is a pause.
//     `play_resume` always means sound, `play_start` does not (AirPlay 2 opens
//     the stream first, the session beginning again with the sound);
//   - with AirPlay 2, a pause may say nothing but `active_end` after its
//     delay, and the music resumes with `active_start` alone, without the title
//     again: the track is kept until `play_end`.
// Any of them may be lost (QoS 0, a receiver away from the broker for a while).
//
// Events: `active_start` and `active_end` are always true ones. A start that was
// missed is told at the next `play_resume`, only if the receiver had said that
// its session was over (`over`). `track_changed` waits for the sound: never
// while paused, nor while the playback is unknown. In doubt, no event.
//
// Unknown is not stopped: without the broker, or before the first message, the
// view is empty, so nothing is sent to Gladys and no event leaves.
// -----------------------------------------------------------------------------

import { MUSIC_PLAYBACK_STATE } from '@gladysassistant/integration-sdk';
import { TIMINGS, TRIGGERS } from './constants.js';
import { COVER, TEXTS, VOLUME, parseCover, parseText, parseVolume } from './messages.js';

const NO_TRACK = Object.freeze({ title: '', artist: '', album: '' });

export class Player {
  /**
   * @param {object} deps
   * @param {() => number} deps.monotonic
   * @param {(name: string, delay: number, fn: () => void) => void} deps.later one timer per name
   * @param {(name: string) => void} deps.cancel
   * @param {() => void} deps.changed
   * @param {(key: string, track?: object) => void} deps.event
   * @param {(issue: string) => void} [deps.coverRefused]
   */
  constructor({ monotonic, later, cancel, changed, event, coverRefused = () => {} }) {
    Object.assign(this, { monotonic, later, cancel, changed, event, coverRefused });
    /** The receiver said its session was over, no start told since (kept over a loss). */
    this.over = false;
    /** The last track known (kept over a loss): what `track_changed` is compared with. */
    this.announced = undefined;
    this.reset();
  }

  reset() {
    /** true: in progress; false: over; undefined: unknown. */
    this.session = undefined;
    /** Sound is going out (true), paused (false), unknown (undefined). */
    this.playing = undefined;
    /** `play_start` was heard, and no `play_end` since. */
    this.stream = false;
    /** The buffer was emptied, no sound since. */
    this.flushed = false;
    this.track = undefined;
    /** { image } | null (none) | undefined (unknown) */
    this.cover = undefined;
    this.volume = undefined;
    this.mute = undefined;
    /** Monotonic time of the last live message, of the last cover. */
    this.heardAt = undefined;
    this.coverAt = undefined;
    this.batch = undefined;
  }

  /** The broker is lost: what happens now is not known, and not "stopped". */
  lost() {
    for (const name of ['flush', 'metadata']) {
      this.cancel(name);
    }
    this.reset();
  }

  /** The playback state is known from a live message of this connection, recent enough. */
  get current() {
    return this.session !== undefined && this.playing !== undefined && !this.silent;
  }

  /** A session in progress, but not heard for hours: a receiver unplugged says nothing. */
  get silent() {
    return this.session === true && this.monotonic() - this.heardAt >= TIMINGS.silentSession;
  }

  /** What Gladys is told (the keys of publishNowPlaying); a missing key is unknown. */
  view() {
    const view = {};
    if (this.heardAt === undefined || this.silent) {
      return view;
    }
    if (this.volume !== undefined) {
      view.volume = this.volume;
    }
    if (this.mute !== undefined) {
      view.mute = this.mute;
    }
    if (this.session === false) {
      return { ...view, playback_state: MUSIC_PLAYBACK_STATE.IDLE, ...NO_TRACK, cover: null };
    }
    if (this.session === true && this.playing !== undefined) {
      view.playback_state = this.playing
        ? MUSIC_PLAYBACK_STATE.PLAYING
        : MUSIC_PLAYBACK_STATE.PAUSED;
    }
    // A track not known yet is shown as such, never the one of before.
    return { ...view, ...(this.track ?? NO_TRACK), cover: this.cover ?? null };
  }

  /** A live message: its subtopic and its payload. */
  message(name, payload) {
    this.heardAt = this.monotonic();
    if (TEXTS.includes(name)) {
      this.onText(name, parseText(payload));
      return;
    }
    if (name === VOLUME) {
      const level = parseVolume(payload);
      if (level) {
        // Muted: the level stays the last one known.
        this.volume = level.volume ?? this.volume;
        this.mute = level.mute;
      }
    } else if (name === COVER) {
      this.onCover(parseCover(payload));
    } else {
      this.onEvent(name);
    }
    this.changed();
  }

  onEvent(name) {
    switch (name) {
      case 'active_start':
        this.begin();
        this.sound();
        if (!this.batch) {
          // A track chosen during an AirPlay 2 pause, unless a new stream opens now.
          this.later('metadata', TIMINGS.metadataSettle, () => this.announce());
        }
        break;
      case 'active_end':
        this.noSound();
        this.session = false;
        this.over = true;
        this.event(TRIGGERS.ENDED);
        break;
      case 'play_end':
        this.noSound();
        this.stream = false;
        this.unknownSession();
        // The stream is closed: its track is not the one of the next stream.
        this.forgetTrack();
        this.announced = NO_TRACK;
        break;
      case 'play_flush':
        this.unknownSession();
        this.flushed = true;
        this.later('flush', TIMINGS.pauseAfterFlush, () => {
          this.playing = false;
          this.changed();
        });
        break;
      case 'play_resume':
        if (this.over) {
          // Sound after the end of the last session: a start was missed.
          this.begin();
        }
        this.unknownSession();
        this.sound();
        // Another track chosen while the music was paused. The texts of a newer one may
        // be coming: only the last one chosen is heard, and told.
        if (!this.batch) {
          this.later('metadata', TIMINGS.metadataSettle, () => this.announce());
        }
        break;
      default:
        // play_start
        if (this.stream) {
          // A stream in a stream: the receiver restarted, or the end was lost. The
          // track of before is not the one of this stream, the texts coming now are.
          this.forgetTrack({ batch: false });
        }
        this.stream = true;
        this.unknownSession();
        this.sound();
    }
  }

  /** A message of a session whose start was not heard: there is one, no event. */
  unknownSession() {
    this.session ??= true;
  }

  begin() {
    this.session = true;
    this.over = false;
    this.announced ??= NO_TRACK;
    this.event(TRIGGERS.STARTED);
  }

  sound() {
    this.cancel('flush');
    this.flushed = false;
    this.playing = true;
  }

  noSound() {
    this.cancel('flush');
    this.playing = false;
  }

  /** `track_changed`, once per track, only while it is heard, never before its session. */
  announce() {
    const track = this.track ?? NO_TRACK;
    if (this.over || !this.playing || this.flushed || track.title === '') {
      return;
    }
    const last = this.announced;
    this.announced = track;
    // The first track heard after a start of the integration may be an old one;
    // the same title whose artist was only completed is not another track.
    if (
      last !== undefined &&
      (track.title !== last.title ||
        (last.artist !== '' && track.artist !== '' && track.artist !== last.artist))
    ) {
      this.event(TRIGGERS.TRACK, track);
    }
  }

  /** `batch`: the texts still being received too. */
  forgetTrack({ batch = true } = {}) {
    if (batch) {
      this.cancel('metadata');
      this.batch = undefined;
    }
    this.track = undefined;
    this.cover = null;
    this.coverAt = undefined;
  }

  /**
   * The texts of a track come one by one: read together once they stop coming.
   * Without a title, it is waited for as long as allowed.
   */
  onText(name, text) {
    const now = this.monotonic();
    this.batch ??= { at: now, texts: {} };
    this.batch.texts[name] = text;
    const left = Math.max(0, this.batch.at + TIMINGS.metadataMax - now);
    const wait = this.batch.texts.title === undefined ? left : TIMINGS.metadataSettle;
    this.later('metadata', Math.min(wait, left), () => this.onBatch());
  }

  onBatch() {
    const { at, texts } = this.batch;
    this.batch = undefined;
    const before = this.track ?? NO_TRACK;
    // A title starts a new description: what does not come with it is unknown.
    // So does another artist or album: the title of that track was lost.
    const another =
      texts.title !== undefined ||
      ['artist', 'album'].some((key) => texts[key] && before[key] && texts[key] !== before[key]);
    this.track = { ...(another ? NO_TRACK : before), ...texts };
    const { title, artist, album } = this.track;
    if (title !== before.title || artist !== before.artist || album !== before.album) {
      const sameAlbum = album !== '' && album === before.album && artist === before.artist;
      const justReceived = this.coverAt !== undefined && this.coverAt >= at - TIMINGS.coverBefore;
      if (!sameAlbum && !justReceived) {
        this.cover = null;
      }
    }
    this.announce();
    this.changed();
  }

  onCover(cover) {
    this.coverAt = this.monotonic();
    if (cover?.refused) {
      this.coverRefused(cover.refused);
      this.cover = null;
      return;
    }
    this.cover = cover;
  }
}
