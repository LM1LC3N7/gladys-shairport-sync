// -----------------------------------------------------------------------------
// A receiver as a Gladys music player (pure). The feature keys are the ones
// of publishNowPlaying, frozen: ext:<selector>:receiver:<id>:<key>.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  MUSIC_PLAYBACK_STATE,
} from '@gladysassistant/integration-sdk';
import { DEVICE_TYPE } from './constants.js';
import { DEVICE_NAME, FEATURE_NAMES } from './i18n.js';
import { receiverId } from './identity.js';

const { MUSIC } = DEVICE_FEATURE_TYPES;

/** What is shown, whatever the options. */
export const SHOWN = [
  MUSIC.PLAYBACK_STATE,
  MUSIC.TITLE,
  MUSIC.ARTIST,
  MUSIC.ALBUM,
  MUSIC.ARTWORK,
  MUSIC.VOLUME,
  MUSIC.MUTE,
];
/** The buttons of the remote control option. */
export const BUTTONS = [MUSIC.PLAY, MUSIC.PAUSE, MUSIC.PREVIOUS, MUSIC.NEXT];

const MAX = {
  [MUSIC.PLAYBACK_STATE]: MUSIC_PLAYBACK_STATE.IDLE,
  [MUSIC.VOLUME]: 100,
  [MUSIC.TITLE]: 0,
  [MUSIC.ARTIST]: 0,
  [MUSIC.ALBUM]: 0,
  [MUSIC.ARTWORK]: 0,
};

/**
 * The command of Shairport Sync (MQTT.md, `remote`) a write of Gladys means,
 * or undefined: nothing else is ever sent.
 */
export function commandOf(key, value) {
  if (key === MUSIC.PLAYBACK_STATE) {
    return {
      [MUSIC_PLAYBACK_STATE.PLAYING]: 'play',
      [MUSIC_PLAYBACK_STATE.PAUSED]: 'pause',
      [MUSIC_PLAYBACK_STATE.IDLE]: 'stop',
    }[value];
  }
  return {
    [MUSIC.PLAY]: 'play',
    [MUSIC.PAUSE]: 'pause',
    [MUSIC.PREVIOUS]: 'previtem',
    [MUSIC.NEXT]: 'nextitem',
  }[key];
}

export const deviceId = (gladys, topic) =>
  gladys.externalIds(DEVICE_TYPE, receiverId(topic)).device;

export function buildDevice(gladys, topic, { remote, language }) {
  const ids = gladys.externalIds(DEVICE_TYPE, receiverId(topic));
  const names = FEATURE_NAMES[language];
  const feature = (type, commandable) => ({
    name: names[type],
    external_id: ids.feature(type),
    category: DEVICE_FEATURE_CATEGORIES.MUSIC,
    type,
    min: 0,
    max: MAX[type] ?? 1,
    read_only: !commandable,
    // Only what the receiver says is shown, never what was asked.
    has_feedback: commandable && type === MUSIC.PLAYBACK_STATE,
    keep_history: false,
  });
  return {
    name: `${DEVICE_NAME} (${topic})`.slice(0, 100),
    external_id: ids.device,
    features: [
      ...SHOWN.map((type) => feature(type, remote && type === MUSIC.PLAYBACK_STATE)),
      ...(remote ? BUTTONS.map((type) => feature(type, true)) : []),
    ],
  };
}

const COPIED = [
  'name',
  'external_id',
  'category',
  'type',
  'unit',
  'min',
  'max',
  'read_only',
  'has_feedback',
  'keep_history',
];

/** A created device never loses a feature (the option turned off): its buttons stay, refused. */
export function keepCreated(device, created) {
  const ids = new Set(device.features.map((f) => f.external_id));
  const kept = (created?.features ?? [])
    .filter((f) => typeof f.external_id === 'string' && !ids.has(f.external_id))
    .map((f) =>
      Object.fromEntries(
        COPIED.filter((key) => f[key] !== undefined && f[key] !== null).map((key) => [key, f[key]]),
      ),
    );
  return kept.length === 0 ? device : { ...device, features: [...device.features, ...kept] };
}
