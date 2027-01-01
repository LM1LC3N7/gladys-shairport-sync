// The life of the integration: configuration, broker, /data, commands, button.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUBTOPICS } from '../src/messages.js';
import {
  CONFIG,
  DEVICE,
  F,
  HOUR,
  MINUTE,
  PASSWORD,
  SECOND,
  badge,
  createdDevice,
  lastOf,
  png,
  saltedStore,
  settle,
  setup,
  statesOf,
  statusText,
  track,
  within,
} from './helpers/app.js';

const REMOTE = { ...CONFIG, enable_remote: true };
const feature = (key) =>
  createdDevice({ remote: true }).features.find((f) => f.external_id === F(key));

test('the topics subscribed to, one by one; nothing is published', async () => {
  const { gladys, mqtt, say, advance } = await setup();
  assert.deepEqual(
    mqtt.last.subscriptions.sort(),
    SUBTOPICS.map((name) => `shairport/${name}`).sort(),
  );
  await say('active_start', ...track('One'), 'play_end', 'active_end');
  await advance(HOUR);
  await gladys.fake.scanRequest();
  assert.deepEqual(mqtt.last.published, []);
});

test('Discovery: one device per topic, before any music; a removed one is unreachable', async () => {
  const { gladys } = await setup({ config: { ...CONFIG, topics: 'a,b' } });
  assert.deepEqual(
    gladys.fake.discoveredDevices.map((d) => d.external_id),
    [DEVICE('a'), DEVICE('b')],
  );
  assert.equal(gladys.fake.discoveredDevices[0].name, 'Shairport Sync (a)');
  assert.equal(badge(gladys).transport, 'unreachable', 'created, out of the configuration');
});

// --- The remote control ------------------------------------------------------------

test('commands: refused without the option, even for a device that has the buttons', async () => {
  const { gladys, mqtt } = await setup({ devices: [createdDevice({ remote: true })] });
  const ack = await gladys.fake.setValue(createdDevice({ remote: true }), feature('next'), 1);
  assert.equal(ack.success, false);
  assert.match(ack.error, /turned off/);
  assert.equal(mqtt.last.published.length, 0);
  assert.equal(gladys.fake.discoveredDevices[0].features.length, 11, 'no feature lost');
});

test('commands: one word, not retained, and the state waits for the receiver', async () => {
  const { gladys, mqtt, say, advance } = await setup({ config: REMOTE });
  await say('active_start');
  await advance(2 * SECOND);
  const device = createdDevice({ remote: true });
  for (const [key, value] of [
    ['playback_state', 0],
    ['playback_state', 2],
    ['playback_state', 1],
    ['next', 1],
    ['previous', 1],
  ]) {
    assert.equal((await gladys.fake.setValue(device, feature(key), value)).success, true);
  }
  assert.deepEqual(
    mqtt.last.published.map((p) => p.payload),
    ['pause', 'stop', 'play', 'nextitem', 'previtem'],
  );
  for (const sent of mqtt.last.published) {
    assert.deepEqual([sent.topic, sent.qos, sent.retain], ['shairport/remote', 1, false]);
  }
  await advance(5 * SECOND);
  assert.deepEqual(statesOf(gladys, 'playback_state'), [1], 'what was asked is not shown');
  const bad = await gladys.fake.setValue(device, feature('playback_state'), 3);
  assert.equal(bad.success, false);
  const volume = await gladys.fake.setValue(device, feature('volume'), 10);
  assert.equal(volume.success, false);
  assert.equal(mqtt.last.published.length, 5);
});

test('commands: nobody listening is said, on the badge too, until the receiver speaks', async () => {
  const { gladys, mqtt, say, advance } = await setup({ config: REMOTE });
  await say('active_start');
  const device = createdDevice({ remote: true });
  mqtt.last.autoAck = 16;
  const ack = await gladys.fake.setValue(device, feature('next'), 1);
  assert.match(ack.error, /No Shairport Sync listens/);
  await settle();
  assert.match(badge(gladys).message.en, /reached nobody/);
  await say('play_resume');
  await advance(SECOND);
  assert.equal(badge(gladys).degraded, undefined);
  mqtt.last.autoAck = 135;
  assert.match((await gladys.fake.setValue(device, feature('next'), 1)).error, /refused/);
});

test('commands: without an answer, done within 3.5 s and never sent again', async () => {
  const { gladys, mqtt, logger, clock } = await setup({ config: REMOTE });
  const device = createdDevice({ remote: true });
  mqtt.last.autoAck = undefined;
  let ack;
  gladys.fake.setValue(device, feature('next'), 1).then((a) => (ack = a));
  await settle();
  assert.equal(mqtt.last.outgoing.size, 1);
  await clock.advance(3600);
  await settle();
  assert.equal(ack?.success, true);
  assert.equal(mqtt.last.outgoing.size, 0, 'the client will not send it again');
  assert.ok(logger.lines.some((l) => /without confirmation/.test(l)));
  // The same when the connection is lost meanwhile.
  ack = undefined;
  gladys.fake.setValue(device, feature('next'), 1).then((a) => (ack = a));
  await settle();
  mqtt.last.close();
  await settle();
  assert.equal(ack?.success, true);
  assert.equal(mqtt.last.outgoing.size, 0);
  const offline = await gladys.fake.setValue(device, feature('next'), 1);
  assert.match(offline.error, /nothing was sent/);
  assert.equal(mqtt.last.published.length, 2);
});

test('commands: several at once each get their own answer', async () => {
  const { gladys, mqtt } = await setup({ config: REMOTE });
  const device = createdDevice({ remote: true });
  mqtt.last.autoAck = undefined;
  const acks = [1, 2].map(() => gladys.fake.setValue(device, feature('next'), 1));
  await settle();
  mqtt.last.ack(16, 2);
  mqtt.last.ack(0, 1);
  const [first, second] = await within(Promise.all(acks));
  assert.equal(first.success, true);
  assert.equal(second.success, false);
});

test('a receiver taken out of the configuration gets no command', async () => {
  const { gladys, mqtt } = await setup({
    config: { ...REMOTE, topics: 'other' },
    devices: [createdDevice({ remote: true })],
  });
  const ack = await gladys.fake.setValue(createdDevice({ remote: true }), feature('next'), 1);
  assert.match(ack.error, /not in the configuration/);
  assert.equal(mqtt.last.published.length, 0);
});

// --- Configuration and Gladys --------------------------------------------------------

test('an option changed keeps the connection; a topic changed opens a new one', async () => {
  const { gladys, mqtt, say, advance } = await setup();
  await say('active_start');
  await gladys.fake.configUpdated(REMOTE);
  assert.equal(mqtt.clients.length, 1);
  assert.equal(gladys.fake.discoveredDevices[0].features.length, 11);
  assert.equal(gladys.fake.connectionStatus.connected, true);
  await gladys.fake.configUpdated({ ...REMOTE, topics: 'kitchen' });
  assert.equal(mqtt.clients.length, 2);
  assert.ok(mqtt.clients[0].ended);
  mqtt.last.open();
  await settle();
  assert.ok(mqtt.last.subscriptions.every((t) => t.startsWith('kitchen/')));
  await advance(SECOND);
  assert.equal(badge(gladys).transport, 'unreachable');
});

test('Gladys back: status, Discovery, badges and the values of now again; same client', async () => {
  const { gladys, mqtt, say, advance, events } = await setup();
  await say('active_start', ...track('One'));
  await advance(3 * SECOND);
  await gladys.disconnect();
  await say('play_flush');
  await advance(10 * SECOND);
  const calls = [];
  for (const name of ['setConnectionStatus', 'publishDiscoveredDevices']) {
    const original = gladys[name].bind(gladys);
    gladys[name] = (...args) => {
      calls.push(name);
      return original(...args);
    };
  }
  const badges = gladys.fake.transports.length;
  await gladys.connect();
  await advance(3 * SECOND);
  assert.equal(mqtt.clients.length, 1);
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.ok(calls.includes('setConnectionStatus') && calls.includes('publishDiscoveredDevices'));
  assert.ok(gladys.fake.transports.length > badges);
  assert.equal(lastOf(gladys, 'playback_state'), 0);
  assert.deepEqual(
    events.map(([key]) => key),
    ['playback_started', 'track_changed'],
  );
});

test('the configuration unreadable: said, tried again without end, then read', async () => {
  // The first read is the one of the SDK itself, which would close without it.
  let calls = 0;
  const { gladys, mqtt, advance } = await setup({
    getConfig: async (original) => {
      calls += 1;
      if (calls > 1 && calls <= 4) throw new Error('500');
      return original();
    },
  });
  assert.match(statusText(gladys), /could not be read from Gladys/);
  assert.equal(mqtt.clients.length, 0);
  await advance(5 * SECOND + 15 * SECOND + MINUTE + SECOND);
  assert.equal(mqtt.clients.length, 1);
});

test('a configuration to correct: said, nothing is contacted', async () => {
  for (const [config, text] of [
    [{}, /Type the address/],
    [{ broker_url: 'a', topics: '#' }, /topic is not valid/],
    [{ broker_url: 'a', password: 'x' }, /without a user name/],
  ]) {
    const { gladys, mqtt } = await setup({ config });
    assert.match(statusText(gladys), text);
    assert.equal(mqtt.clients.length, 0);
    assert.equal(badge(gladys).transport, 'unreachable');
  }
});

// --- The broker ------------------------------------------------------------------------

test('refused credentials: stopped, also after a restart; others are tried', async () => {
  const store = saltedStore();
  const first = await setup({ store, open: false });
  first.mqtt.last.refuse();
  await first.advance(24 * HOUR);
  assert.equal(first.mqtt.clients.length, 1);
  assert.match(statusText(first.gladys), /refused the connection/);
  first.app.stop();
  const second = await setup({ store, open: false });
  assert.equal(second.mqtt.clients.length, 0);
  assert.match(statusText(second.gladys), /Stopped/);
  await second.gladys.fake.configUpdated({ ...CONFIG, password: 'another one' });
  assert.equal(second.mqtt.clients.length, 1);
  second.mqtt.last.open();
  await settle();
  assert.equal(store.data.refused, null);
  for (const secret of [PASSWORD, 'another one']) {
    for (const { gladys, logger } of [first, second]) {
      assert.ok(!logger.lines.join('\n').includes(secret));
      assert.ok(!JSON.stringify(gladys.fake.connectionStatus).includes(secret));
    }
    assert.ok(!JSON.stringify(store.data).includes(secret));
  }
});

test('closed twice without an answer: spaced tries, kept after a restart', async () => {
  const store = saltedStore();
  const a = await setup({ store, open: false });
  for (let i = 0; i < 2; i += 1) {
    a.mqtt.last.options.onAttempt();
    a.mqtt.last.options.onOpen();
    a.mqtt.last.close();
    await settle();
  }
  assert.match(statusText(a.gladys), /closed the connection twice/);
  assert.ok(a.mqtt.last.ended);
  const early = await setup({ store, clock: a.clock, open: false });
  assert.equal(early.mqtt.clients.length, 0, 'a restart does not shorten the pause');
  early.app.stop();
  await a.advance(14 * MINUTE);
  assert.equal(a.mqtt.clients.length, 1);
  await a.advance(2 * MINUTE);
  assert.equal(a.mqtt.clients.length, 2);
  a.app.stop();
  const b = await setup({ store, clock: a.clock, open: false });
  assert.equal(b.mqtt.clients.length, 1, 'the pause is over');
});

test('a broker without MQTT 5 is used in 3.1.1', async () => {
  const { mqtt } = await setup({ open: false });
  mqtt.last.refuse(1);
  await settle();
  assert.equal(mqtt.clients.length, 2);
  assert.equal(mqtt.last.options.protocolVersion, 4);
});

test('a cover too large for the connection: the covers only are given up, and said', async () => {
  const { gladys, mqtt, say } = await setup();
  const error = Object.assign(new Error('a message over 2 MB'), { code: 'PACKET_TOO_LARGE' });
  mqtt.last.emit('error', error);
  mqtt.last.close();
  mqtt.last.subscriptions = [];
  mqtt.last.open();
  await settle();
  assert.equal(mqtt.last.subscriptions.length, SUBTOPICS.length - 1);
  assert.ok(!mqtt.last.subscriptions.includes('shairport/cover'));
  await say('active_start');
  assert.match(statusText(gladys), /covers are no longer read/);
});

test('a refused subscription is said', async () => {
  const { gladys, mqtt } = await setup({ open: false });
  mqtt.last.subscribeError = Object.assign(new Error('shairport/title'), { code: 135 });
  mqtt.last.open();
  await settle();
  assert.match(statusText(gladys), /check the rights/);
});

test('connected once the topics are subscribed to, not before; rights given later are seen', async () => {
  const { gladys, mqtt } = await setup({ open: false });
  mqtt.last.subscribeError = new Error('not allowed');
  mqtt.last.open();
  await settle();
  assert.equal(gladys.fake.connectionStatus.connected, false);
  mqtt.last.close();
  await settle();
  mqtt.last.subscribeError = undefined;
  mqtt.last.holdSubscribe = true;
  mqtt.last.open();
  await settle();
  const { connected } = gladys.fake.connectionStatus;
  assert.equal(connected, false, 'the broker has not answered yet');
  assert.match(statusText(gladys), /lost: reconnecting/, 'nor is it said refused again');
  mqtt.last.releaseSubscribe();
  await settle();
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.match(statusText(gladys), /not known now \(orange dot on the device\)/);
  assert.equal(badge(gladys).degraded, true);
});

test('a broker lost after it was subscribed to: not connected before the next subscription', async () => {
  const { gladys, mqtt, advance } = await setup();
  assert.equal(gladys.fake.connectionStatus.connected, true);
  mqtt.last.close();
  mqtt.last.holdSubscribe = true;
  mqtt.last.open();
  await advance(2 * MINUTE);
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.doesNotMatch(statusText(gladys), /check the rights/, 'not refused either');
});

test('one odd message never stops the others; neither topic nor title is logged', async () => {
  const { gladys, mqtt, app, logger, say, advance } = await setup();
  const [receiver] = app.receivers.values();
  const original = receiver.player.onCover;
  receiver.player.onCover = () => {
    throw new Error('odd');
  };
  await say(['cover', png()]);
  receiver.player.onCover = original;
  mqtt.last.deliver('shairport/unknown', 'x');
  await say('active_start', ...track('Secret song'));
  await advance(3 * SECOND);
  assert.equal(lastOf(gladys, 'title'), 'Secret song');
  assert.ok(!/Secret song|shairport\//.test(logger.lines.join('\n')));
});

// --- /data -------------------------------------------------------------------------------

test('/data unreadable: said, tried again, never written over', async () => {
  const store = saltedStore();
  const load = store.load.bind(store);
  store.load = async () => {
    throw Object.assign(new Error('EIO'), { code: 'EIO' });
  };
  const { gladys, mqtt, advance } = await setup({ store });
  assert.match(statusText(gladys), /\/data could not be read/);
  assert.equal(mqtt.clients.length, 0);
  assert.equal(store.saves, 0);
  store.load = load;
  await advance(11 * SECOND);
  assert.equal(mqtt.clients.length, 1);
});

test('/data that never answers: the start goes on, and a stop does not wait', async () => {
  const store = saltedStore();
  store.load = () => new Promise(() => {});
  const { gladys, app, clock } = await setup({ store, wait: false });
  await clock.advance(6 * SECOND);
  await settle();
  assert.match(statusText(gladys), /\/data could not be read/);
  app.stop();
  assert.equal(clock.pending, 0, 'no timer left');
});

test('after the stop: no timer, no message, no event', async () => {
  const { gladys, app, mqtt, clock, events, say } = await setup();
  await say('active_start', ...track('One'), 'play_flush');
  const { last } = mqtt;
  app.stop();
  assert.ok(last.ended);
  assert.equal(clock.pending, 0);
  const count = gladys.fake.states.length;
  last.deliver('shairport/active_end', '--');
  await clock.advance(HOUR);
  assert.equal(gladys.fake.states.length, count);
  assert.equal(events.length, 1);
});

// --- The button -----------------------------------------------------------------------------

async function press({ gladys, mqtt, clock }, during = () => {}) {
  const answer = gladys.fake.action('test_connection');
  await settle();
  await during(mqtt.last);
  await clock.advance(12 * SECOND);
  const ack = await within(answer);
  return ack.data?.message?.en ?? JSON.stringify(ack);
}

test('test: live, retained only, nothing, refused; it listens and never publishes', async () => {
  const env = await setup();
  const texts = [];
  for (const during of [
    (c) => (c.open(), c.deliver('shairport/play_start', '--')),
    (c) => (c.open(), c.deliver('shairport/title', 'x', { retain: true })),
    (c) => c.open(),
    (c) => c.close(),
  ]) {
    texts.push(await press(env, during));
    assert.ok(env.mqtt.last.ended);
    assert.equal(env.mqtt.last.published.length, 0);
    assert.ok(!env.mqtt.last.subscriptions.includes('shairport/cover'));
    await env.advance(MINUTE);
  }
  assert.match(texts[0], /1 receiver\(s\) out of 1 spoke/);
  assert.match(texts[1], /at an unknown date/);
  assert.match(texts[2], /Nothing from Shairport Sync in 10 s/);
  assert.match(texts[3], /unreachable/);
  assert.equal(env.mqtt.clients[0].ended, false, 'the main connection is left alone');
});

test('test: two clicks in a row, one connection', async () => {
  const env = await setup();
  const first = env.gladys.fake.action('test_connection');
  await settle();
  const clients = env.mqtt.clients.length;
  assert.match(JSON.stringify(await env.gladys.fake.action('test_connection')), /Wait a few/);
  assert.equal(env.mqtt.clients.length, clients);
  await env.clock.advance(12 * SECOND);
  await within(first);
});

test('test: credentials that work again restart the integration', async () => {
  const env = await setup({ open: false });
  env.mqtt.last.refuse();
  await settle();
  await press(env, (c) => (c.open(), c.deliver('shairport/play_start', '--')));
  await settle();
  assert.equal(env.mqtt.clients.length, 3);
  assert.equal(env.mqtt.last.ended, false);
  assert.equal(env.store.data.refused, null);
});
