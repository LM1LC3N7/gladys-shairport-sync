// The app against the SDK's fake Gladys, a fake broker and a virtual clock.

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ShairportApp } from '../../src/app.js';
import { buildDevice, deviceId } from '../../src/device.js';
import { registerHandlers } from '../../src/handlers.js';
import { memoryStore } from '../../src/store.js';
import { testClock, settle } from './clock.js';
import { fakeConnector } from './fakeMqtt.js';

export { settle };

export const SELECTOR = 'test-integration';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const PASSWORD = 'S3cr3t-Pa55word!';
export const CONFIG = { broker_url: '192.168.1.20', username: 'gladys', password: PASSWORD };
export const SALT = '00112233445566778899aabbccddeeff';
export const TOPIC = 'shairport';
/** A store that already has the salt of the tests (and `more`). */
export const saltedStore = (more = {}, options) => memoryStore({ salt: SALT, ...more }, options);

const ids = createFakeGladys({ selector: SELECTOR });
export const DEVICE = (topic = TOPIC) => deviceId(ids, topic);
export const F = (key, topic = TOPIC) => `${DEVICE(topic)}:${key}`;

/** A device as Gladys keeps it once created. */
export const createdDevice = ({ topic = TOPIC, remote = false, language = 'fr' } = {}) =>
  buildDevice(ids, topic, { remote, language });

/** A PNG header of these dimensions, padded to `size` bytes: enough for the checks of Gladys. */
export function png({ width = 300, height = 300, size = 100, fill = 1 } = {}) {
  const bytes = Buffer.alloc(size, fill);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).copy(bytes);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(
        `${level} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}`,
      );
  return {
    lines,
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    child() {
      return this;
    },
  };
}

export async function setup({
  config = CONFIG,
  devices = [createdDevice({ remote: config.enable_remote === true })],
  store = saltedStore(),
  clock = testClock({ start: Date.parse('2026-03-01T12:00:00Z') }),
  open = true,
  getConfig,
  wait = true,
} = {}) {
  const logger = memoryLogger();
  const gladys = createFakeGladys({ selector: SELECTOR, config, devices, logger });
  if (getConfig) {
    const original = gladys.getConfig.bind(gladys);
    gladys.getConfig = () => getConfig(original);
  }
  /** The scene events Gladys took: [key, data]. */
  const events = [];
  const sendEvent = gladys.publishSceneEvent.bind(gladys);
  gladys.publishSceneEvent = async (key, data) => {
    const result = await sendEvent(key, data);
    events.push([key, data]);
    return result;
  };
  const mqtt = fakeConnector();
  const app = new ShairportApp({
    gladys,
    logger,
    connect: mqtt.connect,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
  });
  registerHandlers(gladys, app, logger);
  // `wait: false`: /data does not answer, only the virtual clock frees the start.
  const connected = gladys.connect();
  if (wait) {
    await connected;
  }
  await settle();
  if (open && mqtt.last) {
    mqtt.last.open();
    await settle();
  }
  /** Live messages of a receiver, in order: [subtopic, payload] or a subtopic. */
  const say = async (...messages) => {
    for (const message of messages) {
      const [name, payload = '--'] = [].concat(message);
      mqtt.last.deliver(`${TOPIC}/${name}`, payload);
    }
    await settle();
  };
  const advance = async (ms) => {
    await clock.advance(ms);
    await settle();
  };
  return { gladys, app, mqtt, clock, store, logger, events, say, advance };
}

/** A track as Shairport Sync gives it: three messages, title last. */
export const track = (title, artist = 'Artist', album = 'Album') => [
  ['album', album],
  ['artist', artist],
  ['title', title],
];

/** A promise bounded in real time: a test fails, it never hangs. */
export function within(promise, ms = 5000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The states Gladys received for a feature, in order. */
export const statesOf = (gladys, key, topic) =>
  gladys.fake.states
    .filter((s) => s.device_feature_external_id === F(key, topic))
    .map((s) => s.text ?? s.state);

export const lastOf = (gladys, key, topic) => statesOf(gladys, key, topic).at(-1);

/** The last badge Gladys received for the receiver. */
export const badge = (gladys, topic) =>
  gladys.fake.transports.filter((t) => t.device_external_id === DEVICE(topic)).at(-1);

/** The last status message (English). */
export const statusText = (gladys) => gladys.fake.connectionStatus?.message?.en ?? '';
