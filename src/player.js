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
//     `play_resume` when the sound is back: nothing after 5 s is a pause;
//   - with AirPlay 2, a pause may say nothing but `active_end` after its
//     delay, and the music resumes with `active_start` alone, without the title
//     again: the track is kept until `play_end`.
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
    /** The last session known before the broker was lost: true, false or undefined. */
    this.sessionBefore = undefined;
    /** The last track known (kept over a loss): what `track_changed` is compared with. */
    this.announced = undefined;
    this.reset();
  }

  reset() {
    /** true: in progress; false: over; undefined: unknown. */
    this.session = undefined;
    /** Sound is going out (true), paused (false), unknown (undefined). */
    this.playing = undefined;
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
    this.sessionBefore = this.session ?? this.sessionBefore;
    for (const name of ['flush', 'metadata']) {
      this.cancel(name);
    }
    this.reset();
  }

  /** The playback state is known from a live message of this connection, recent enough. */
  get current() {
    return this.session !== undefined && this.playing !== undefined && !this.silent;
  }

  /** Said to be playing, but not heard for hours: a receiver unplugged says nothing. */
  get silent() {
    return (
      this.session === true &&
      this.playing === true &&
      this.monotonic() - this.heardAt >= TIMINGS.silentWhilePlaying
    );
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
        this.playing = true;
        break;
      case 'active_end':
        this.cancel('flush');
        this.session = false;
        this.sessionBefore = undefined;
        this.playing = false;
        this.event(TRIGGERS.ENDED);
        break;
      case 'play_end':
        this.cancel('flush');
        this.unknownSession();
        this.playing = false;
        // The stream is closed: its track is not the one of the next stream.
        this.forgetTrack();
        break;
      case 'play_flush':
        this.unknownSession();
        this.later('flush', TIMINGS.pauseAfterFlush, () => {
          this.playing = false;
          this.changed();
        });
        break;
      default:
        // play_start, play_resume: sound.
        this.cancel('flush');
        if (this.session === undefined && this.sessionBefore === false) {
          // Nothing was playing before the broker was lost: its start was missed.
          this.begin();
        }
        this.unknownSession();
        this.playing = true;
    }
  }

  /** A message of a session whose start was not heard: there is one, no event. */
  unknownSession() {
    this.session ??= true;
  }

  begin() {
    this.cancel('flush');
    this.session = true;
    this.sessionBefore = undefined;
    this.announced ??= NO_TRACK;
    this.event(TRIGGERS.STARTED);
    // Another track chosen while the music was paused.
    this.announce();
  }

  /** `track_changed`, once per track, never while nothing plays. */
  announce() {
    const track = this.track ?? NO_TRACK;
    if (this.session === false || track.title === '') {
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

  forgetTrack() {
    this.cancel('metadata');
    this.batch = undefined;
    this.track = undefined;
    this.cover = null;
    this.coverAt = undefined;
    this.announced = NO_TRACK;
  }

  /** The texts of a track come one by one: read together once they stop coming. */
  onText(name, text) {
    const now = this.monotonic();
    this.batch ??= { at: now, texts: {} };
    this.batch.texts[name] = text;
    const left = this.batch.at + TIMINGS.metadataMax - now;
    this.later('metadata', Math.max(0, Math.min(TIMINGS.metadataSettle, left)), () =>
      this.onBatch(),
    );
  }

  onBatch() {
    const { at, texts } = this.batch;
    this.batch = undefined;
    const before = this.track ?? NO_TRACK;
    // A title starts a new description: what does not come with it is unknown.
    this.track = { ...(texts.title === undefined ? before : NO_TRACK), ...texts };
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
