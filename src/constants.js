// -----------------------------------------------------------------------------
// Keys shared with the manifest (frozen: users store them in their scenes and
// configuration) and the tuning of the integration.
// -----------------------------------------------------------------------------

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** Manifest `actions` keys. */
export const ACTIONS = {
  TEST: 'test_connection',
};

/** Manifest `scene_triggers` keys. */
export const TRIGGERS = {
  STARTED: 'playback_started',
  ENDED: 'playback_ended',
  TRACK: 'track_changed',
};

/** The `type` part of the external ids: ext:<selector>:receiver:<id> (forever). */
export const DEVICE_TYPE = 'receiver';

export const LIMITS = {
  /** Gladys accepts 300 states per minute: a margin for the other paths. */
  statesPerMinute: 250,
  /** The largest MQTT packet accepted from the broker (a cover; the rest is tiny). */
  packetBytes: 2 * 1024 * 1024,
  /** A text payload read (title, volume...): a larger one is taken as unknown. */
  textBytes: 4096,
  /** Gladys keeps 200 characters of a title, artist or album. */
  textLength: 200,
  /** The covers kept in memory, per receiver, for Gladys to fetch. */
  covers: 4,
  /** Receivers followed at once. */
  receivers: 10,
  /** The length of one topic typed in the configuration. */
  topic: 200,
  /** Scene events waiting for Gladys at once. */
  events: 50,
};

/** The volume AirPlay sends: 0 dB (full) down to -30 dB, and -144 for "muted". */
export const AIRPLAY_VOLUME = { min: -30, max: 0, muted: -144 };

export const TIMINGS = {
  /** Broker connection timeout. */
  connectTimeout: 10 * SECOND,
  /** Delay between two reconnection attempts to an unreachable broker. */
  reconnectPeriod: 10 * SECOND,
  /** ...and this often after a few failed attempts in a row. */
  reconnectSlow: MINUTE,
  /** The states of a receiver are sent at most this often (a volume being dragged). */
  publishInterval: SECOND,
  /** Title, artist and album come in separate messages: read together after this silence... */
  metadataSettle: 500,
  /** ...and this long after the first one at most. */
  metadataMax: 2 * SECOND,
  /** A cover received this long before the first text of a track belongs to that track. */
  coverBefore: 2 * SECOND,
  /**
   * The sound buffer was emptied (`play_flush`): a skip or a seek refills it
   * within 2 to 3 s (`play_resume`), a pause does not.
   */
  pauseAfterFlush: 5 * SECOND,
  /** Said to be playing or paused, but no message at all for this long: no longer vouched for. */
  silentSession: 3 * HOUR,
  /** The silent receivers are looked for (and a failed save tried again) this often. */
  tick: MINUTE,
  /** A command without the answer of the broker after this long: sent, not confirmed. */
  commandTimeout: 3500,
  /** A scene event Gladys did not take is tried again at this pace (the last one repeats)... */
  eventRetry: [2 * SECOND, 5 * SECOND, 10 * SECOND],
  /** ...and given up after this long: a later "music started" would be false. */
  eventMaxAge: MINUTE,
  /** /data may take this long to answer; past it, tried again after `storeRetry`. */
  storeTimeout: 5 * SECOND,
  storeRetry: 10 * SECOND,
  /** How long the connection test listens. */
  testListen: 10 * SECOND,
  /** Two connection tests at least this far apart. */
  testCooldown: 10 * SECOND,
  /**
   * A broker closing (or leaving unanswered) the connection twice in a row
   * once it received the credentials, without refusing them: the next tries
   * (the last one repeats). A clear refusal has no next try at all.
   */
  unansweredRetry: [15 * MINUTE, HOUR, 6 * HOUR, 24 * HOUR],
  /** The configuration could not be read from Gladys: next tries (the last one repeats). */
  configRetry: [5 * SECOND, 15 * SECOND, MINUTE, 5 * MINUTE],
};
