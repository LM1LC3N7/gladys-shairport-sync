// -----------------------------------------------------------------------------
// What Shairport Sync publishes below its `topic` (MQTT.md of the project,
// "parsed" messages and the cover), and strict parsers (pure functions).
//
// Only what is shown is subscribed to, topic by topic, never `#`: the address,
// the name, the model and the identifiers of the phone that plays
// (`client_ip`, `client_name`, `client_mac_address`...) are never asked for.
// -----------------------------------------------------------------------------

import { validateWidgetImage } from '@gladysassistant/integration-sdk';
import { AIRPLAY_VOLUME, LIMITS } from './constants.js';

/** The events, whose payload means nothing ("--", empty or a number). */
export const EVENTS = [
  'active_start',
  'active_end',
  'play_start',
  'play_end',
  'play_flush',
  'play_resume',
];
/** The texts of a track. */
export const TEXTS = ['title', 'artist', 'album'];
export const VOLUME = 'volume';
export const COVER = 'cover';
/** Every subtopic subscribed to. */
export const SUBTOPICS = [...EVENTS, ...TEXTS, VOLUME, COVER];
/** The subtopic of the commands (with `enable_remote` in Shairport Sync). */
export const REMOTE = 'remote';

/** What Shairport Sync sends instead of an empty payload (`empty_payload_substitute`). */
const NOTHING = '--';

const decoder = new TextDecoder('utf-8', { fatal: true });

/** The text of a payload, or undefined (too large, not UTF-8). */
export function payloadText(payload) {
  if (!payload || payload.length > LIMITS.textBytes) {
    return undefined;
  }
  try {
    return decoder.decode(payload);
  } catch {
    return undefined;
  }
}

/** A title, artist or album for Gladys: one line, 200 characters at most, '' when unknown. */
export function parseText(payload) {
  const text = payloadText(payload);
  if (text === undefined || text === NOTHING) {
    return '';
  }
  const line = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .trim();
  if (line.length <= LIMITS.textLength) {
    return line;
  }
  // Never half of a surrogate pair at the end.
  return line.slice(0, LIMITS.textLength).replace(/[\ud800-\udbff]$/, '');
}

/**
 * "airplay_volume,volume,lowest_volume,highest_volume", in dB. Only the first
 * is used, the one of the slider of the phone: 0 (full) to -30, linear on that
 * slider, or -144 for "muted". The others depend on the sound card.
 * @returns {{ volume: number, mute: false } | { mute: true } | undefined} a
 *   muted receiver says nothing of its level; undefined: not a volume.
 */
export function parseVolume(payload) {
  const first = payloadText(payload)?.split(',')[0].trim();
  if (first === undefined || !/^-?\d{1,3}(\.\d{1,10})?$/.test(first)) {
    return undefined;
  }
  const db = Number(first);
  if (db === AIRPLAY_VOLUME.muted) {
    return { mute: true };
  }
  const { min, max } = AIRPLAY_VOLUME;
  if (db < min || db > max) {
    return undefined;
  }
  return { volume: Math.round(((db - min) / (max - min)) * 100), mute: false };
}

/**
 * The cover, checked by the same rules as Gladys (PNG, JPEG or WebP, 300 KB,
 * 4096 x 4096): `{ image }`, null when the source has none, or `{ refused }`.
 */
export function parseCover(payload) {
  if (!payload || payload.length === 0 || (payload.length < 8 && payload.toString() === NOTHING)) {
    return null;
  }
  const image = payload.toString('base64');
  const [issue] = validateWidgetImage(image);
  return issue === undefined ? { image } : { refused: issue };
}
