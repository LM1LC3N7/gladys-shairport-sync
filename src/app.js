// -----------------------------------------------------------------------------
// The integration: one connection to the MQTT broker of the user, where each
// Shairport Sync (an AirPlay receiver) publishes what it plays; each topic of
// the configuration turned into a Gladys music player (src/device.js), its
// messages read by src/player.js, its states sent by src/publisher.js, the scene
// events by src/events.js. index.js only wires the SDK handlers
// (src/handlers.js).
//
// Freshness (Shairport Sync speaks only when something happens, and says
// nothing when it is turned off: it has no "offline" message):
//   - a retained message (`publish_retain`) has no known age: never used as a
//     value, nor as an event;
//   - before the first message of a connection, the playback is unknown: the
//     badge says so, nothing is sent. The status is "connected" all the same,
//     once the broker answers and the topics are subscribed to;
//   - the broker lost: badge "unreachable", no event, no "stopped". The start
//     missed meanwhile is caught up with at the next sound, if the receiver had
//     said before that its session was over. The same when the configuration
//     changes, for the topics kept on the same broker;
//   - "playing" or "paused" without any message for 3 h: no longer vouched for.
//
// Remote control (an option, off by default): one word published on
// <topic>/remote, never retained, never sent twice; the state shown comes
// from the receiver only.
//
// Failures:
//   - credentials refused by the broker: the client stops for good, marked in
//     /data; other credentials or "Test the connection" try again;
//   - broker unreachable: mqtt.js tries again every 10 s, then every minute;
//   - a CONNECT with credentials closed or left unanswered twice in a row: not
//     a clear refusal, tried again after 15 min, 1 h, 6 h then every 24 h;
//   - messages bounded before they are read (src/mqtt.js);
//   - the configuration or /data unreadable: tried again, without end;
//   - a reconnection to Gladys keeps the MQTT client and the stop, and only
//     re-sends the status, the Discovery and the badges.
// Neither a topic nor what is played is ever logged.
// Clocks: `now` (wall) is only for what /data keeps; `monotonic` paces
// everything else.
// -----------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import { DEVICE_TRANSPORTS, createLogger } from '@gladysassistant/integration-sdk';
import { connectionKey, credentialsKey, normalizeConfig } from './config.js';
import { LIMITS, TIMINGS, TRIGGERS } from './constants.js';
import { buildDevice, commandOf, deviceId, keepCreated } from './device.js';
import { SceneEvents } from './events.js';
import { BADGE, COMMAND, T, TEST, age } from './i18n.js';
import { refusedMark, sameMark } from './identity.js';
import { COVER, REMOTE, SUBTOPICS } from './messages.js';
import { connectBroker, errorReason, isProtocolRefusal, isRefusal } from './mqtt.js';
import { Player } from './player.js';
import { NowPlayingPublisher } from './publisher.js';
import { fileStore, normalizeMemory, serializeMemory, unansweredWait } from './store.js';

/** Failed connection attempts in a row before the slow pace. */
const RECONNECT_SLOW_AFTER = 3;
/** MQTT 5: the broker took the message, nobody is subscribed to its topic. */
const NO_SUBSCRIBER = 16;
/** MQTT 5 refusals start here. */
const REFUSED = 128;

/** The subscription was refused, for one topic at least. */
const isDenied = (err, granted) =>
  Boolean(err) || (Array.isArray(granted) && granted.some((g) => g?.qos >= REFUSED));

export class ShairportApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'shairport-sync' }),
    connect = connectBroker,
    now = Date.now,
    monotonic = () => performance.now(),
    timers = globalThis,
    store = fileStore(),
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.connect = connect;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.config = normalizeConfig();
    this.rawConfig = {};
    this.connKey = undefined;
    this.credKey = undefined;
    /** What /data holds (src/store.js), undefined until read AND its salt saved. */
    this.memory = undefined;
    this.dirty = false;
    /** The refused credentials, in memory only: exact, where /data has a two-byte mark. */
    this.refusedKey = undefined;
    this.markChecked = false;
    /** Monotonic time before which no connection is tried (unanswered ones). */
    this.pauseDue = 0;
    this.client = null;
    this.generation = 0;
    this.started = false;
    this.stopped = false;
    this.protocolVersion = 5;
    this.lastError = undefined;
    this.unanswered = 0;
    this.wasConnected = false;
    this.configTries = 0;
    /** device id -> { topic, player, noRemote } */
    this.receivers = new Map();
    /** topic of a message -> [receiver, subtopic] */
    this.routes = new Map();
    /** artwork key -> raw base64, the most recent last */
    this.covers = new Map();
    this.coversOff = false;
    /** The topics of this connection: true (subscribed to), false (refused), undefined (no answer yet). */
    this.subscribed = undefined;
    /** message id -> (reasonCode | undefined) => void: the commands the broker has not answered */
    this.commands = new Map();
    this.lastStatus = undefined;
    this.lastStatusArgs = undefined;
    this.publishedDevices = undefined;
    /** device id -> badge last published */
    this.badges = new Map();
    this.timersById = {};
    this.warned = new Set();
    this.lastTest = undefined;
  }

  // --- Memory (/data) ----------------------------------------------------------

  /** `promise`, or false after TIMINGS.storeTimeout: a slow disk never holds the rest. */
  async bounded(promise) {
    let timer;
    const answer = await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = this.timers.setTimeout(() => resolve(false), TIMINGS.storeTimeout);
      }),
    ]);
    this.timers.clearTimeout(timer);
    return answer;
  }

  /**
   * The state of /data, read once; a new salt is saved before it is used. False
   * when the read or that save fails or is slow: the caller tries again
   * later, nothing being connected (refused credentials would be sent again)
   * nor written over an unreadable file. One operation at a time: a slow one
   * still running is waited for again.
   */
  async loadMemory() {
    if (this.memory) {
      return true;
    }
    this.reading ??= this.readMemory().then(
      () => {
        this.reading = undefined;
        return true;
      },
      (err) => {
        this.reading = undefined;
        const code = err?.code ?? err?.message;
        this.warnOnce(`data:${code}`, `Reading or saving /data failed: ${code}`);
        return false;
      },
    );
    return (await this.bounded(this.reading)) || Boolean(this.memory);
  }

  async readMemory() {
    const { fresh, ...memory } = normalizeMemory(await this.store.load(), this.now());
    if (fresh) {
      await this.store.save(serializeMemory(memory));
    }
    this.memory = memory;
    const left = memory.pause.until - this.now();
    this.pauseDue = left > 0 ? this.monotonic() + left : 0;
  }

  /** Saved now if /data answers, else tried again every minute (`tick`). */
  async saveMemory() {
    this.dirty = true;
    this.saving ??= this.writeMemory().finally(() => {
      this.saving = undefined;
    });
    await this.bounded(this.saving);
  }

  async writeMemory() {
    while (this.dirty) {
      this.dirty = false;
      try {
        await this.store.save(serializeMemory(this.memory));
      } catch (err) {
        this.dirty = true;
        const code = err?.code ?? err?.message;
        this.warnOnce(`save:${code}`, `Saving the state in /data failed: ${code}`);
        return;
      }
    }
  }

  /** The stop and the pause are over: credentials accepted, or new ones. */
  async forgetFailures() {
    this.refusedKey = undefined;
    this.pauseDue = 0;
    if (this.memory && (this.memory.refused || this.memory.pause.failures > 0)) {
      this.memory.refused = null;
      this.memory.pause = { failures: 0, until: 0 };
      await this.saveMemory();
    }
  }

  // --- Timers ------------------------------------------------------------------

  later(name, delay, fn) {
    this.timers.clearTimeout(this.timersById[name]);
    const generation = this.generation;
    this.timersById[name] = this.timers.setTimeout(() => {
      this.timersById[name] = undefined;
      if (generation === this.generation && !this.stopped) {
        Promise.resolve()
          .then(fn)
          .catch((err) => this.logger.error(`${name} failed: ${err.message}`));
      }
    }, delay);
  }

  cancel(name) {
    this.timers.clearTimeout(this.timersById[name]);
    this.timersById[name] = undefined;
  }

  /** Every timer, but the retry of the configuration read unless `all` (the final stop). */
  clearTimers({ all = true } = {}) {
    const kept = all ? undefined : this.timersById.getConfig;
    for (const [name, id] of Object.entries(this.timersById)) {
      if (name !== 'getConfig' || all) {
        this.timers.clearTimeout(id);
      }
    }
    this.timersById = kept === undefined ? {} : { getConfig: kept };
  }

  // --- Lifecycle -----------------------------------------------------------------

  /**
   * Gladys (re)connected: the configuration read (tried again, spaced,
   * without end, while Gladys does not answer), then the status, the
   * Discovery and the badges again, the MQTT client kept when nothing changed.
   */
  async gladysConnected() {
    if (this.stopped) {
      return;
    }
    this.timers.clearTimeout(this.timersById.getConfig);
    let raw;
    try {
      raw = await this.gladys.getConfig();
    } catch (err) {
      if (this.stopped) {
        return;
      }
      const retry = TIMINGS.configRetry;
      const wait = retry[Math.min(this.configTries, retry.length - 1)];
      this.configTries += 1;
      this.logger.warn(`Reading the configuration failed: ${err.message}`);
      await this.setStatus(false, T.configUnread(age(wait)), { force: true, remember: false });
      if (this.stopped) {
        return;
      }
      // Its own timer, outside the generations: only the final stop cancels
      // it (clearTimers keeps it), a start() meanwhile never does.
      this.timers.clearTimeout(this.timersById.getConfig);
      this.timersById.getConfig = this.timers.setTimeout(() => {
        this.timersById.getConfig = undefined;
        this.gladysConnected().catch((e) => this.logger.error(`getConfig: ${e.message}`));
      }, wait);
      return;
    }
    if (this.stopped) {
      return;
    }
    this.configTries = 0;
    await this.gladys.getDevices?.().catch(() => undefined);
    const next = normalizeConfig(raw);
    if (!this.started || connectionKey(next) !== this.connKey) {
      await this.start(raw);
      return;
    }
    this.rawConfig = raw ?? {};
    this.config = next;
    this.publishedDevices = undefined;
    this.badges.clear();
    // The last status again (it was lost with Gladys), then what is known now.
    if (this.lastStatusArgs) {
      await this.setStatus(...this.lastStatusArgs, { force: true });
    }
    await this.updateStatus();
    await this.publishDevices();
    this.events.wake();
    this.publisher.wake();
    for (const id of this.receivers.keys()) {
      this.publisher.push(id);
    }
  }

  /** Saved by the user: options apply at once; a new broker, topic or credentials reconnect. */
  async configUpdated(raw) {
    const next = normalizeConfig(raw);
    if (!this.started || connectionKey(next) !== this.connKey) {
      await this.start(raw);
      return;
    }
    this.rawConfig = raw ?? {};
    this.config = next;
    await this.publishDevices();
  }

  async start(raw = {}) {
    if (this.stopped) {
      return;
    }
    this.stop({ final: false });
    const generation = this.generation;
    this.started = true;
    this.rawConfig = raw ?? {};
    this.config = normalizeConfig(raw);
    this.connKey = connectionKey(this.config);
    this.wasConnected = false;
    this.protocolVersion = 5;
    this.lastError = undefined;
    this.unanswered = 0;
    this.failedAttempts = 0;
    this.coversOff = false;
    this.followReceivers();
    this.publishedDevices = undefined;
    this.badges.clear();
    this.ticking = this.timers.setInterval(() => this.tick(), TIMINGS.tick);
    if (this.config.problem) {
      await this.setStatus(false, T.problem(this.config.problem));
      await this.updateBadges();
      return;
    }
    await this.publishDevices();
    const loaded = generation === this.generation && (await this.loadMemory());
    if (generation !== this.generation) {
      return;
    }
    if (!loaded) {
      this.later('memory', TIMINGS.storeRetry, () => this.start(this.rawConfig));
      await this.setStatus(false, T.dataUnreadable(age(TIMINGS.storeRetry)));
      return;
    }
    const credentials = credentialsKey(this.config);
    if (!this.markChecked) {
      // The first credentials since the start of the container: refused before it?
      this.markChecked = true;
      if (sameMark(this.memory.refused, refusedMark(this.memory.salt, credentials))) {
        this.refusedKey = credentials;
      }
    }
    if (this.credKey !== undefined && credentials !== this.credKey) {
      await this.forgetFailures();
      if (generation !== this.generation) {
        return;
      }
    }
    this.credKey = credentials;
    if (credentials === this.refusedKey) {
      await this.setStatus(false, T.stopped);
      return;
    }
    const wait = this.pauseDue - this.monotonic();
    if (wait > 0 && this.hasCredentials()) {
      this.later('pause', wait, () => this.connectNow());
      await this.setStatus(false, T.unanswered(age(wait)));
      return;
    }
    await this.connectNow();
  }

  /**
   * One player per topic, and what sends to Gladys. Nothing is known yet; a topic
   * already followed on this broker keeps its player, as after a loss of the
   * broker (the end of its last session, its last track).
   */
  followReceivers() {
    const { gladys, logger, monotonic, timers } = this;
    const sent = this.publisher?.window ?? [];
    this.publisher = new NowPlayingPublisher({
      view: (id) => (this.createdDevice(id) ? this.receivers.get(id)?.player.view() : undefined),
      send: (id, view) => this.sendView(id, view),
      logger,
      monotonic,
      timers,
    });
    // What was sent in the last minute still counts for Gladys.
    this.publisher.window = sent;
    // Kept: an event waiting for Gladys is still true.
    this.events ??= new SceneEvents({
      send: (key, data) => gladys.publishSceneEvent(key, data),
      logger,
      monotonic,
      timers,
    });
    const { brokerUrl } = this.config;
    const followed = brokerUrl === this.followedBroker ? this.receivers : new Map();
    this.followedBroker = brokerUrl;
    this.receivers = new Map();
    this.routes = new Map();
    for (const topic of this.config.topics) {
      const id = deviceId(gladys, topic);
      const player = followed.get(id)?.player ?? this.createPlayer(id, topic);
      player.lost();
      const receiver = { topic, player, noRemote: false };
      this.receivers.set(id, receiver);
      for (const name of SUBTOPICS) {
        this.routes.set(`${topic}/${name}`, [receiver, name]);
      }
    }
  }

  createPlayer(id, topic) {
    return new Player({
      monotonic: this.monotonic,
      later: (name, delay, fn) => this.later(`${name}:${id}`, delay, fn),
      cancel: (name) => this.cancel(`${name}:${id}`),
      changed: () => this.receiverChanged(id),
      event: (key, track) => this.sceneEvent(key, id, topic, track),
      coverRefused: (issue) =>
        this.warnOnce(`cover:${issue}`, `A cover can not be shown by Gladys: ${issue}`),
    });
  }

  /** Every minute: the receivers gone silent, and a save of /data that failed. */
  tick() {
    this.updateStatus().catch(() => {});
    this.updateBadges().catch(() => {});
    if (this.dirty) {
      this.saveMemory().catch(() => {});
    }
  }

  async connectNow() {
    const generation = this.generation;
    await this.setStatus(false, T.connecting);
    if (generation !== this.generation) {
      return;
    }
    // A CONNECT left without CONNACK, armed once the transport opened (only
    // then may the credentials have left), cleared by a CONNACK.
    const UNANSWERED = 'the broker closed the connection without answering';
    let pending;
    let opened = false;
    const hooks = {
      onAttempt: () => {
        pending = undefined;
        opened = false;
      },
      onOpen: () => {
        opened = true;
        pending = UNANSWERED;
      },
    };
    let client;
    try {
      client = this.connect(this.config, { protocolVersion: this.protocolVersion, ...hooks });
    } catch (err) {
      this.lastError = errorReason(err);
      await this.setStatus(false, T.unreachable(this.lastError));
      return;
    }
    this.client = client;
    const current = () => generation === this.generation && this.client === client;
    // The reconnection pace: 10 s, then 60 s after RECONNECT_SLOW_AFTER failed
    // attempts in a row (a wrong address, a broker down for the night).
    let fastPeriod = client.options?.reconnectPeriod;
    this.retryPeriod = fastPeriod ?? TIMINGS.reconnectPeriod;
    client.on('packetreceive', (packet) => {
      if (packet?.cmd === 'connack') {
        pending = undefined;
      } else if (packet?.cmd === 'puback') {
        this.commands.get(packet.messageId)?.(packet.reasonCode ?? 0);
      }
    });
    client.on('connect', () => {
      if (current()) {
        this.unanswered = 0;
        this.lastError = undefined;
        this.failedAttempts = 0;
        if (client.options && fastPeriod !== undefined) {
          client.options.reconnectPeriod = fastPeriod;
        }
        this.onConnect().catch((err) => this.logger.error(`After connection: ${err.message}`));
      }
    });
    client.on('message', (topic, payload, packet) => {
      if (current()) {
        try {
          this.onMessage(topic, payload, packet);
        } catch (err) {
          // One odd message never stops the others.
          this.warnOnce(`message:${err.message}`, `A message was ignored: ${err.message}`);
        }
      }
    });
    client.on('error', (err) => {
      if (!current()) {
        return;
      }
      let reason = errorReason(err);
      if (err?.message === 'connack timeout' && !opened) {
        reason = 'no answer from the broker at the network level';
      }
      this.lastError = reason;
      if (err?.code === 'PACKET_TOO_LARGE' && !this.coversOff) {
        // Only a cover can be that large. A broker that kept it would send it
        // again on every connection: no longer asked for.
        this.coversOff = true;
      }
      if (isRefusal(err)) {
        this.onRefused(reason).catch((e) => this.logger.error(`After a refusal: ${e.message}`));
        return;
      }
      if (isProtocolRefusal(err) && this.protocolVersion === 5) {
        this.onProtocolRefused().catch((e) => this.logger.error(`MQTT 3.1.1: ${e.message}`));
        return;
      }
      if (err?.message === 'connack timeout' && pending) {
        pending = 'no answer from the broker to the connection';
      }
      this.warnOnce(`broker:${reason}`, `MQTT broker: ${reason}`);
      this.setStatus(false, T.unreachable(reason, age(this.retryPeriod)));
    });
    client.on('close', () => {
      if (!current()) {
        return;
      }
      if (!this.wasConnected) {
        this.failedAttempts += 1;
        if (this.failedAttempts >= RECONNECT_SLOW_AFTER && client.options) {
          fastPeriod ??= client.options.reconnectPeriod;
          client.options.reconnectPeriod = TIMINGS.reconnectSlow;
          this.retryPeriod = TIMINGS.reconnectSlow;
        }
      }
      if (pending) {
        const reason = pending;
        pending = undefined;
        this.onUnanswered(reason).catch((e) => this.logger.error(`Unanswered: ${e.message}`));
        return;
      }
      if (this.wasConnected) {
        this.wasConnected = false;
        // What the receivers do is no longer known, which is not "stopped".
        this.settleCommands();
        for (const { player } of this.receivers.values()) {
          player.lost();
        }
        this.updateBadges();
        this.setStatus(
          false,
          this.lastError ? T.unreachable(this.lastError, age(this.retryPeriod)) : T.lost,
        );
      }
    });
  }

  /**
   * A CONNECT closed or left unanswered. With credentials, twice in a row:
   * maybe a refusal by a broker that does not say so (or a proxy in front of
   * a stopped one), so the next tries are spaced, and that is persisted.
   */
  async onUnanswered(reason) {
    this.lastError = reason;
    this.unanswered += 1;
    this.warnOnce(`broker:${reason}`, `MQTT broker: ${reason}`);
    if (!this.hasCredentials() || this.unanswered < 2) {
      await this.setStatus(false, T.unreachable(reason, age(this.retryPeriod)));
      return;
    }
    this.unanswered = 0;
    this.endClient();
    const failures = this.memory.pause.failures + 1;
    const wait = unansweredWait(failures);
    this.memory.pause = { failures, until: this.now() + wait };
    this.pauseDue = this.monotonic() + wait;
    this.later('pause', wait, () => this.connectNow());
    await Promise.all([this.setStatus(false, T.unanswered(age(wait))), this.saveMemory()]);
  }

  hasCredentials() {
    return Boolean(this.config.username || this.config.password);
  }

  /** The broker does not speak MQTT 5: 3.1.1, with the size guard of src/mqtt.js only. */
  async onProtocolRefused() {
    this.logger.warn('The MQTT broker does not support MQTT 5: using MQTT 3.1.1');
    this.endClient();
    this.protocolVersion = 4;
    await this.connectNow();
  }

  /** The broker refused the credentials: stopped, they are not sent again by themselves. */
  async onRefused(reason) {
    this.logger.warn(`MQTT broker refused the connection: ${reason}`);
    this.endClient();
    this.timers.clearTimeout(this.timersById.pause);
    this.refusedKey = this.credKey;
    this.pauseDue = 0;
    this.memory.refused = refusedMark(this.memory.salt, this.credKey);
    this.memory.pause = { failures: 0, until: 0 };
    await Promise.all([this.setStatus(false, T.refused(reason)), this.saveMemory()]);
  }

  endClient() {
    if (this.client) {
      this.settleCommands();
      this.client.removeAllListeners?.();
      this.client.on?.('error', () => {});
      this.client.end(true);
      this.client = null;
    }
  }

  /** `final`: the container stops (handleShutdown); otherwise a restart follows. */
  stop({ final = true } = {}) {
    this.generation += 1;
    this.clearTimers({ all: final });
    this.timers.clearInterval(this.ticking);
    this.publisher?.stop();
    this.endClient();
    if (final) {
      this.events?.stop();
      this.stopped = true;
    }
  }

  /** `remember: false`: a passing status, not the one sent again after a reconnection. */
  async setStatus(connected, message, { force = false, remember = true } = {}) {
    const key = JSON.stringify([connected, message ?? null]);
    if (!force && key === this.lastStatus) {
      return;
    }
    this.lastStatus = key;
    if (remember) {
      this.lastStatusArgs = [connected, message];
    }
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) => this.logger.warn(`setConnectionStatus failed: ${err.message}`));
  }

  warnOnce(key, message) {
    if (this.warned.size < 200 && !this.warned.has(key)) {
      this.warned.add(key);
      this.logger.warn(message);
    }
  }

  async onConnect() {
    const generation = this.generation;
    this.logger.info(
      `Connected to the MQTT broker ${this.config.brokerUrl} (MQTT ${this.protocolVersion === 5 ? '5' : '3.1.1'})`,
    );
    this.wasConnected = true;
    // A clean session: subscribe again.
    this.subscribed = undefined;
    const topics = [...this.routes]
      .filter(([, [, name]]) => name !== COVER || !this.coversOff)
      .map(([topic]) => topic);
    const { client } = this;
    client.subscribe(topics, { qos: 0 }, (err, granted) => {
      if (this.client !== client || !client.connected) {
        return;
      }
      this.subscribed = !isDenied(err, granted);
      if (!this.subscribed) {
        // Never its message: it may quote the topic.
        this.logger.warn('The broker refused a subscription');
      }
      this.updateStatus().catch(() => {});
    });
    await this.forgetFailures();
    if (generation === this.generation) {
      await this.updateBadges();
    }
  }

  /**
   * "Connected": the broker answers and the topics are subscribed to. What is not
   * known of the receivers is said by the text and by the badge of each device.
   */
  async updateStatus() {
    if (!this.client?.connected || this.subscribed === undefined) {
      return undefined;
    }
    if (!this.subscribed) {
      return this.setStatus(false, T.denied);
    }
    const total = this.receivers.size;
    const known = [...this.receivers.values()].filter((r) => r.player.current).length;
    const notes = { coversOff: this.coversOff };
    return this.setStatus(
      true,
      known > 0 ? T.connected(known, total, notes) : T.waiting(total, notes),
    );
  }

  // --- Messages --------------------------------------------------------------------

  onMessage(topic, payload, packet) {
    const route = this.routes.get(topic);
    if (!route || packet?.retain === true) {
      // Retained: published one day, nobody knows when.
      return;
    }
    const [receiver, name] = route;
    receiver.noRemote = false;
    receiver.player.message(name, payload);
  }

  receiverChanged(id) {
    this.publisher.push(id);
    this.updateStatus().catch(() => {});
    this.updateBadges().catch(() => {});
  }

  sceneEvent(key, id, topic, track) {
    if (!this.createdDevice(id)) {
      return;
    }
    this.events.push(key, id, {
      receiver: id,
      receiver_name: topic,
      ...(key === TRIGGERS.TRACK
        ? { title: track.title, artist: track.artist, album: track.album }
        : {}),
    });
  }

  /** The differences with what Gladys has, for the features its device has. */
  async sendView(id, { cover, ...view }) {
    const features = new Set(
      (this.createdDevice(id)?.features ?? []).map((f) => f.external_id?.split(':').at(-1)),
    );
    const values = Object.fromEntries(Object.entries(view).filter(([key]) => features.has(key)));
    if (cover !== undefined && features.has('artwork')) {
      values.artwork_url = cover === null ? null : this.keepCover(cover);
    }
    return this.gladys.publishNowPlaying(id, values);
  }

  /** The "address" of a cover (its digest), the image kept for Gladys to fetch. */
  keepCover(cover) {
    cover.url ??= `cover:${createHash('sha256').update(cover.image).digest('hex')}`;
    const key = this.gladys.artworkKey(cover.url);
    this.covers.delete(key);
    this.covers.set(key, cover.image);
    const most = LIMITS.covers * Math.max(1, this.receivers.size);
    for (const old of this.covers.keys()) {
      if (this.covers.size <= most) {
        break;
      }
      this.covers.delete(old);
    }
    return cover.url;
  }

  /** Gladys asks for the image of an `artwork` state. */
  async artwork(key) {
    const image = this.covers.get(key);
    if (image === undefined) {
      throw new Error('This cover is not kept any more: it comes back with the next track');
    }
    return image;
  }

  // --- Devices -----------------------------------------------------------------------

  /** The device as Gladys has it, or undefined when the user did not create it. */
  createdDevice(id) {
    return (this.gladys.devices ?? []).find((d) => d.external_id === id);
  }

  /** One device per topic of the configuration (Discovery), then the badges. */
  async publishDevices({ force = false } = {}) {
    const list = [...this.receivers].map(([id, { topic }]) =>
      keepCreated(buildDevice(this.gladys, topic, this.config), this.createdDevice(id)),
    );
    const json = JSON.stringify(list);
    if (force || json !== this.publishedDevices) {
      this.publishedDevices = json;
      await this.gladys.publishDiscoveredDevices(list).catch((err) => {
        this.publishedDevices = undefined;
        this.logger.warn(`Publishing the devices failed: ${err.message}`);
      });
    }
    await this.updateBadges();
  }

  /** The user created (or updated) a device: what it plays now, if that is known. */
  async deviceCreated(device) {
    this.badges.delete(device?.external_id);
    if (this.receivers.has(device?.external_id)) {
      this.publisher.push(device.external_id);
    }
    await this.updateBadges();
  }

  async deviceDeleted(device) {
    this.badges.delete(device?.external_id);
    this.publisher?.forget(device?.external_id);
    this.events?.forget(device?.external_id);
  }

  /** Gladys asks for the devices: the list now. */
  async scan() {
    await this.publishDevices({ force: true });
  }

  // --- Transport badge -------------------------------------------------------------------

  badgeOf(id) {
    const receiver = this.receivers.get(id);
    if (!receiver || !this.client?.connected) {
      return { transport: DEVICE_TRANSPORTS.UNREACHABLE };
    }
    const { player, noRemote } = receiver;
    let message;
    if (noRemote) {
      message = BADGE.noRemote;
    } else if (player.silent) {
      message = BADGE.silent;
    } else if (!player.current) {
      message = BADGE.unknown;
    }
    return {
      transport: DEVICE_TRANSPORTS.LOCAL,
      ...(message ? { degraded: true, message } : {}),
    };
  }

  /** The badges that changed, of the created devices (a receiver taken out included). */
  async updateBadges() {
    const prefix = this.gladys.externalId('');
    const entries = [];
    for (const { external_id: id } of this.gladys.devices ?? []) {
      if (typeof id !== 'string' || !id.startsWith(prefix)) {
        continue;
      }
      const badge = this.badgeOf(id);
      const json = JSON.stringify(badge);
      if (this.badges.get(id) !== json) {
        this.badges.set(id, json);
        entries.push({ external_id: id, ...badge });
      }
    }
    for (let i = 0; i < entries.length; i += 100) {
      const batch = entries.slice(i, i + 100);
      await this.gladys.publishTransports(batch).catch((err) => {
        // Tried again by the next change, or within a minute.
        for (const entry of batch) {
          this.badges.delete(entry.external_id);
        }
        this.warnOnce(`badges:${err.message}`, `Transport badges failed: ${err.message}`);
      });
    }
  }

  // --- Remote control -----------------------------------------------------------------------

  /**
   * A command of Gladys: one word on <topic>/remote. Sent once: what the
   * broker did not confirm is never sent again, and the state shown changes only
   * when the receiver says so.
   */
  async setValue(device, feature, value) {
    if (!this.config.remote) {
      throw new Error(COMMAND.off);
    }
    const receiver = this.receivers.get(device?.external_id);
    if (!receiver) {
      throw new Error(COMMAND.notFollowed);
    }
    const command = commandOf(feature?.external_id?.split(':').at(-1), value);
    if (command === undefined) {
      throw new Error(COMMAND.unknown);
    }
    if (!this.client?.connected || !this.wasConnected) {
      throw new Error(COMMAND.offline);
    }
    const reason = await this.sendCommand(`${receiver.topic}/${REMOTE}`, command);
    if (reason === undefined) {
      this.logger.warn(`Command "${command}" sent, without confirmation by the broker`);
      return;
    }
    const nobody = reason === NO_SUBSCRIBER;
    if (receiver.noRemote !== nobody) {
      receiver.noRemote = nobody;
      this.updateBadges().catch(() => {});
    }
    if (nobody) {
      throw new Error(COMMAND.nobody);
    }
    if (reason >= REFUSED) {
      throw new Error(COMMAND.refused);
    }
  }

  /**
   * Published with QoS 1, only for the answer of the broker: its reason code,
   * or undefined when it did not answer in time. The message is then taken
   * out of the client, which would send it again after a reconnection.
   */
  sendCommand(topic, command) {
    const { client } = this;
    const { promise, resolve } = Promise.withResolvers();
    client.publish(topic, command, { qos: 1, retain: false }, () => {});
    const id = client.getLastMessageId();
    let timer;
    const settle = (reason) => {
      if (this.commands.get(id) === settle) {
        this.commands.delete(id);
        this.timers.clearTimeout(timer);
        if (reason === undefined) {
          client.removeOutgoingMessage(id);
        }
        resolve(reason);
      }
    };
    this.commands.set(id, settle);
    timer = this.timers.setTimeout(() => settle(undefined), TIMINGS.commandTimeout);
    return promise;
  }

  /** The connection is over: the commands not answered yet never will be. */
  settleCommands() {
    for (const settle of [...this.commands.values()]) {
      settle(undefined);
    }
  }

  // --- The "Test the connection" button ---------------------------------------------------

  async testConnection() {
    // The cooldown first: a burst of clicks never reaches the broker either.
    const mono = this.monotonic();
    if (this.lastTest !== undefined && mono - this.lastTest < TIMINGS.testCooldown) {
      return TEST.tooSoon;
    }
    this.lastTest = mono;
    // The saved configuration as it is now (never an older copy).
    const raw = await this.gladys.getConfig().catch(() => this.rawConfig ?? {});
    const config = normalizeConfig(raw);
    if (config.problem) {
      return T.problem(config.problem);
    }
    const answer = await this.probe(config);
    if (answer.reached && (this.refusedKey !== undefined || this.memory?.pause.failures > 0)) {
      // The credentials work again: the integration reconnects.
      await this.forgetFailures();
      await this.start(raw);
    } else if (
      answer.refused &&
      this.memory &&
      !this.client?.connected &&
      credentialsKey(config) === this.credKey
    ) {
      // A clear refusal: the main connection does not send them once more.
      await this.onRefused(answer.refused);
    }
    return answer.text;
  }

  /** A second, short connection, which only listens: { text, reached, refused }. */
  probe(config) {
    const { promise, resolve } = Promise.withResolvers();
    let probe;
    let timer;
    let done = false;
    let protocolVersion = this.protocolVersion;
    /** receiver topics heard live, and those with retained messages */
    const live = new Set();
    const retained = new Set();
    const drop = () => {
      probe?.removeAllListeners?.();
      probe?.on?.('error', () => {});
      probe?.end(true);
    };
    const finish = (result) => {
      if (!done) {
        done = true;
        this.timers.clearTimeout(timer);
        drop();
        resolve(result);
      }
    };
    const total = config.topics.length;
    const listened = () => {
      let text = TEST.none;
      if (live.size > 0) {
        text = TEST.heard(live.size, total);
      } else if (retained.size > 0) {
        text = TEST.retained(retained.size, total);
      }
      finish({ text, reached: true });
    };
    // Every topic but the covers, which are large and prove nothing more.
    const routes = new Map(
      config.topics.flatMap((topic) =>
        SUBTOPICS.filter((name) => name !== COVER).map((name) => [`${topic}/${name}`, topic]),
      ),
    );
    const open = () => {
      try {
        probe = this.connect(config, { protocolVersion });
      } catch (err) {
        finish({ text: TEST.failed(errorReason(err)) });
        return;
      }
      probe.on('error', (err) => {
        if (isProtocolRefusal(err) && protocolVersion === 5) {
          protocolVersion = 4;
          drop();
          open();
          return;
        }
        const reason = errorReason(err);
        finish(
          isRefusal(err)
            ? { text: TEST.refused(reason), refused: reason }
            : { text: TEST.failed(reason) },
        );
      });
      // Closed without a word: answered now, the credentials are not sent a second time.
      probe.on('close', () => finish({ text: TEST.failed('the broker closed the connection') }));
      probe.on('message', (topic, _payload, packet) => {
        const receiver = routes.get(topic);
        if (receiver !== undefined) {
          (packet?.retain === true ? retained : live).add(receiver);
        }
        if (live.size === total) {
          listened();
        }
      });
      probe.on('connect', () => {
        this.timers.clearTimeout(timer);
        timer = this.timers.setTimeout(listened, TIMINGS.testListen);
        probe.subscribe([...routes.keys()], { qos: 0 }, (err, granted) => {
          if (probe.connected && isDenied(err, granted)) {
            finish({ text: TEST.denied, reached: true });
          }
        });
      });
    };
    timer = this.timers.setTimeout(
      () => finish({ text: TEST.failed('timeout') }),
      TIMINGS.connectTimeout + 1000,
    );
    open();
    return promise;
  }
}
