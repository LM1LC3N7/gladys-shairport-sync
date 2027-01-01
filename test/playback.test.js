// What a receiver says -> what Gladys shows and the scene events. The order and
// the shape of the messages are the ones of a real Shairport Sync 5.9.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GladysApiError } from '@gladysassistant/integration-sdk';
import { LIMITS } from '../src/constants.js';
import {
  CONFIG,
  DEVICE,
  F,
  HOUR,
  MINUTE,
  SECOND,
  badge,
  createdDevice,
  lastOf,
  png,
  setup,
  statesOf,
  statusText,
  track,
} from './helpers/app.js';

const PLAYING = 1;
const PAUSED = 0;
const IDLE = 2;
const START = ['active_start', 'play_start', ['volume', '-15.00,-28.89,-96.30,0.00']];
const keys = (events) => events.map(([key]) => key);

test('a session from its start to its end', async () => {
  const { gladys, events, say, advance } = await setup();
  const cover = png();
  await say(...START, ...track('One', 'Someone', 'First'), ['cover', cover]);
  await advance(2 * SECOND);
  const now = (key) => lastOf(gladys, key);
  assert.deepEqual(['playback_state', 'title', 'artist', 'album', 'volume', 'mute'].map(now), [
    PLAYING,
    'One',
    'Someone',
    'First',
    50,
    0,
  ]);
  const image = await gladys.fake.musicGetArtwork(now('artwork'));
  assert.equal(image.data.image, cover.toString('base64'));
  assert.match(statusText(gladys), /known for 1 receiver\(s\) out of 1/);
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.equal(badge(gladys).transport, 'local');
  assert.equal(badge(gladys).degraded, undefined);

  await say('play_end');
  await advance(2 * SECOND);
  assert.equal(now('playback_state'), PAUSED, 'the session is not over yet');
  await say('active_end');
  await advance(2 * SECOND);
  assert.deepEqual(['playback_state', 'title', 'artist', 'album', 'artwork'].map(now), [
    IDLE,
    '',
    '',
    '',
    '',
  ]);
  assert.equal(now('volume'), 50, 'the level is still the one of the slider');
  assert.deepEqual(events, [
    ['playback_started', { receiver: DEVICE(), receiver_name: 'shairport' }],
    [
      'track_changed',
      {
        receiver: DEVICE(),
        receiver_name: 'shairport',
        title: 'One',
        artist: 'Someone',
        album: 'First',
      },
    ],
    ['playback_ended', { receiver: DEVICE(), receiver_name: 'shairport' }],
  ]);
});

test('a skip is not a pause; a flush without a resume is one after 5 s', async () => {
  const { gladys, say, advance } = await setup();
  await say(...START);
  await advance(SECOND);
  await say(['play_flush', '123456']);
  await advance(3 * SECOND);
  await say('play_resume');
  await advance(10 * SECOND);
  assert.deepEqual(statesOf(gladys, 'playback_state'), [PLAYING]);
  await say(['play_flush', '123456']);
  await advance(4 * SECOND);
  assert.equal(lastOf(gladys, 'playback_state'), PLAYING);
  await advance(2 * SECOND);
  assert.equal(lastOf(gladys, 'playback_state'), PAUSED);
  await say('play_resume');
  await advance(SECOND);
  assert.equal(lastOf(gladys, 'playback_state'), PLAYING);
});

test('AirPlay 2: a long pause ends the session; the music resumes with its title', async () => {
  const { gladys, events, say, advance } = await setup();
  await say(...START, ...track('One'), ['cover', png()]);
  await advance(3 * SECOND);
  await say('active_end');
  await advance(SECOND);
  assert.equal(lastOf(gladys, 'playback_state'), IDLE);
  assert.equal(lastOf(gladys, 'title'), '');
  await say('active_start');
  await advance(SECOND);
  assert.equal(lastOf(gladys, 'playback_state'), PLAYING);
  assert.equal(lastOf(gladys, 'title'), 'One');
  assert.notEqual(lastOf(gladys, 'artwork'), '');
  // Another track chosen while paused: shown and told only once it plays.
  await say('active_end', ...track('Two'));
  await advance(3 * SECOND);
  assert.equal(lastOf(gladys, 'title'), '');
  assert.equal(keys(events).filter((k) => k === 'track_changed').length, 1);
  await say('active_start');
  await advance(SECOND);
  assert.equal(lastOf(gladys, 'title'), 'Two');
  assert.deepEqual(keys(events).slice(-2), ['playback_started', 'track_changed']);
});

test('a new stream never shows the track of the one before', async () => {
  const { gladys, say, advance } = await setup();
  await say(...START, ...track('One'), ['cover', png()]);
  await advance(3 * SECOND);
  await say('play_end', 'play_start');
  await advance(2 * SECOND);
  assert.equal(lastOf(gladys, 'title'), '');
  assert.equal(lastOf(gladys, 'artwork'), '');
});

test('the texts are read together: one event per track, none for a repeat', async () => {
  const { gladys, events, say, advance } = await setup();
  await say(...START);
  await advance(SECOND);
  for (const message of track('One', 'A', 'X')) {
    await say(message);
    await advance(200);
  }
  await advance(3 * SECOND);
  assert.deepEqual(statesOf(gladys, 'title'), ['', 'One']);
  await say(...track('One', 'A', 'X'));
  await advance(3 * SECOND);
  assert.equal(keys(events).filter((k) => k === 'track_changed').length, 1);
  // A title alone: the artist of the track before is not its artist.
  await say(['title', 'Two']);
  await advance(3 * SECOND);
  assert.equal(lastOf(gladys, 'artist'), '');
  // Its artist, late: completed, not another track.
  await say(['artist', 'B']);
  await advance(3 * SECOND);
  assert.equal(lastOf(gladys, 'artist'), 'B');
  assert.equal(keys(events).filter((k) => k === 'track_changed').length, 2);
});

test('texts that never stop coming are read after 2 s', async () => {
  const { gladys, say, advance } = await setup();
  await say(...START);
  await advance(SECOND);
  for (let i = 0; i < 12; i += 1) {
    await say(['title', `t${i}`]);
    await advance(300);
  }
  assert.ok(statesOf(gladys, 'title').length >= 2, 'a title was sent meanwhile');
});

test('the cover: kept on the same album, cleared for another one, refused when too large', async () => {
  const { gladys, logger, say, advance } = await setup();
  await say(...START, ...track('One', 'A', 'X'), ['cover', png({ fill: 1 })]);
  await advance(5 * SECOND);
  const first = lastOf(gladys, 'artwork');
  await say(...track('Two', 'A', 'X'));
  await advance(5 * SECOND);
  assert.equal(lastOf(gladys, 'artwork'), first, 'same album');
  await say(...track('Three', 'A', 'Y'));
  await advance(5 * SECOND);
  assert.equal(lastOf(gladys, 'artwork'), '', 'another album without a cover');
  // The cover first, the texts next: it is the one of this track.
  await say(['cover', png({ fill: 2 })]);
  await advance(SECOND);
  await say(...track('Four', 'A', 'Z'));
  await advance(5 * SECOND);
  const fourth = lastOf(gladys, 'artwork');
  assert.ok(fourth !== '' && fourth !== first);
  await say(['cover', png({ size: 400 * 1024 })]);
  await advance(5 * SECOND);
  assert.equal(lastOf(gladys, 'artwork'), '');
  assert.ok(logger.lines.some((l) => /cover can not be shown/.test(l)));
});

test('the covers kept in memory are bounded; one gone is an error, not an image', async () => {
  const { gladys, app, say, advance } = await setup();
  await say(...START);
  const seen = [];
  for (let i = 1; i <= LIMITS.covers + 1; i += 1) {
    await say(['cover', png({ fill: i })]);
    await advance(2 * SECOND);
    seen.push(lastOf(gladys, 'artwork'));
  }
  assert.equal(app.covers.size, LIMITS.covers);
  assert.equal((await gladys.fake.musicGetArtwork(seen[0])).success, false);
  assert.equal((await gladys.fake.musicGetArtwork(seen.at(-1))).success, true);
});

test('muted keeps its level; an unreadable volume changes nothing', async () => {
  const { gladys, say, advance } = await setup();
  await say(...START);
  await advance(2 * SECOND);
  await say(['volume', '-144.00,0.00,0.00,0.00']);
  await advance(2 * SECOND);
  assert.deepEqual(statesOf(gladys, 'volume'), [50]);
  assert.equal(lastOf(gladys, 'mute'), 1);
  await say(['volume', '--'], ['volume', 'garbage,1']);
  await advance(2 * SECOND);
  assert.deepEqual(statesOf(gladys, 'volume'), [50]);
  await say(['volume', '0.00,0.00,-96.30,0.00']);
  await advance(2 * SECOND);
  assert.equal(lastOf(gladys, 'volume'), 100);
  assert.equal(lastOf(gladys, 'mute'), 0);
});

// --- Unknown is not stopped ------------------------------------------------------

test('a retained message is never a value nor an event', async () => {
  const { gladys, events, mqtt, advance } = await setup();
  for (const name of ['active_start', 'play_start', 'active_end', 'title', 'volume', 'cover']) {
    mqtt.last.deliver(`shairport/${name}`, name === 'volume' ? '-15,0,0,0' : 'x', { retain: true });
  }
  await advance(5 * SECOND);
  assert.equal(gladys.fake.states.length, 0);
  assert.equal(events.length, 0);
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(statusText(gladys), /Nothing known yet/);
  assert.equal(badge(gladys).degraded, true);
  assert.match(badge(gladys).message.en, /may be old/);
});

test('the broker lost: unreachable, nothing "stopped", no event; nothing old sent again', async () => {
  const { gladys, mqtt, events, logger, say, advance } = await setup();
  await say(...START);
  await advance(SECOND);
  await say(...track('One'), ['play_flush', '1']);
  // Title and flush are still waiting for their delay when the broker goes.
  mqtt.last.close();
  await advance(MINUTE);
  assert.deepEqual(keys(events), ['playback_started']);
  assert.deepEqual(statesOf(gladys, 'playback_state'), [PLAYING]);
  assert.equal(badge(gladys).transport, 'unreachable');
  assert.ok(!logger.lines.some((l) => /failed/.test(l)), logger.lines.join('\n'));
  const count = gladys.fake.states.length;
  mqtt.last.open();
  await advance(MINUTE);
  assert.equal(gladys.fake.states.length, count, 'nothing known: nothing sent');
  assert.equal(badge(gladys).degraded, true);
  assert.equal(gladys.fake.connectionStatus.connected, false);
  // A volume alone does not say that it plays.
  await say(['volume', '-3.00,0,0,0']);
  await advance(2 * SECOND);
  assert.equal(lastOf(gladys, 'volume'), 90);
  assert.equal(badge(gladys).degraded, true);
  await say('play_resume');
  await advance(2 * SECOND);
  assert.equal(badge(gladys).degraded, undefined);
  assert.deepEqual(keys(events), ['playback_started'], 'the same session: no second start');
});

test('the start missed while the broker was lost is told at the next sound, once', async () => {
  const { mqtt, events, say, advance } = await setup();
  await say('active_start', 'active_end');
  mqtt.last.close();
  await advance(5 * MINUTE);
  mqtt.last.open();
  await advance(SECOND);
  await say('play_resume');
  await say('play_flush', 'play_resume');
  await advance(10 * SECOND);
  assert.deepEqual(keys(events), ['playback_started', 'playback_ended', 'playback_started']);
});

test('started in the middle of a session: shown, no false start nor track change', async () => {
  const { gladys, events, say, advance } = await setup();
  await say(...track('One'));
  await advance(3 * SECOND);
  assert.equal(lastOf(gladys, 'title'), 'One');
  assert.equal(lastOf(gladys, 'playback_state'), undefined, 'not known yet');
  await say('play_resume');
  await advance(3 * SECOND);
  assert.equal(lastOf(gladys, 'playback_state'), PLAYING);
  assert.equal(events.length, 0);
  await say(...track('Two'));
  await advance(3 * SECOND);
  assert.deepEqual(keys(events), ['track_changed']);
  await say('active_end');
  await advance(SECOND);
  assert.equal(keys(events).at(-1), 'playback_ended');
});

test('playing but silent for 3 h: no longer vouched for, and back at the next message', async () => {
  const { gladys, events, say, advance } = await setup();
  await say(...START);
  await advance(2 * HOUR);
  assert.equal(badge(gladys).degraded, undefined);
  await advance(HOUR + 2 * MINUTE);
  assert.equal(badge(gladys).degraded, true);
  assert.match(badge(gladys).message.en, /silent for more than 3 h/);
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.deepEqual(statesOf(gladys, 'playback_state'), [PLAYING], 'not said to be stopped');
  assert.deepEqual(keys(events), ['playback_started']);
  await say(['volume', '-3.00,0,0,0']);
  await advance(2 * SECOND);
  assert.equal(badge(gladys).degraded, undefined);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('stopped and silent for a day is normal', async () => {
  const { gladys, say, advance } = await setup();
  await say('active_start', 'active_end');
  await advance(24 * HOUR);
  assert.equal(badge(gladys).degraded, undefined);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('paused and silent for hours is normal too', async () => {
  const { gladys, say, advance } = await setup();
  await say(...START, 'play_flush');
  await advance(5 * HOUR);
  assert.equal(lastOf(gladys, 'playback_state'), PAUSED);
  assert.equal(badge(gladys).degraded, undefined);
});

test('a device added before any message: nothing known, nothing sent', async () => {
  const { gladys, advance } = await setup({ devices: [] });
  await gladys.fake.deviceCreated(createdDevice());
  await advance(MINUTE);
  assert.equal(gladys.fake.states.length, 0);
});

test('a configuration saved again and again does not reset the budget of states', async () => {
  const { gladys, app, mqtt, say, advance } = await setup();
  await say(...START);
  await advance(SECOND);
  const used = app.publisher.window.length;
  assert.ok(used > 0);
  await gladys.fake.configUpdated({ ...CONFIG, topics: 'shairport, other' });
  assert.equal(mqtt.clients.length, 2);
  assert.equal(app.publisher.window.length, used);
});

// --- Gladys ------------------------------------------------------------------------

test('a volume being dragged: one batch per second, the last value wins', async () => {
  const { gladys, say, advance } = await setup();
  await say(...START);
  await advance(2 * SECOND);
  const before = statesOf(gladys, 'volume').length;
  for (let i = 0; i < 50; i += 1) {
    await say(['volume', `-${(i * 0.5).toFixed(2)},0,0,0`]);
    await advance(100);
  }
  await advance(2 * SECOND);
  const sent = statesOf(gladys, 'volume').length - before;
  assert.ok(sent >= 4 && sent <= 7, `${sent} volumes in 5 s`);
  assert.equal(lastOf(gladys, 'volume'), 18);
});

test('never more than 250 states a minute, and nothing is lost after', async () => {
  const topics = Array.from({ length: 10 }, (_, i) => `r${i}`);
  const { gladys, clock, mqtt, advance } = await setup({
    config: { ...CONFIG, topics: topics.join(',') },
    devices: topics.map((topic) => createdDevice({ topic })),
  });
  const sent = [];
  const original = gladys.publishStates.bind(gladys);
  gladys.publishStates = (states) => {
    sent.push({ at: clock.elapsed, count: states.length });
    return original(states);
  };
  for (const topic of topics) mqtt.last.deliver(`${topic}/active_start`, '--');
  for (let second = 0; second < 120; second += 1) {
    for (const topic of topics) {
      mqtt.last.deliver(`${topic}/volume`, `-${second % 30}.00,0,0,0`);
    }
    await advance(SECOND);
  }
  for (const { at } of sent) {
    const total = sent
      .filter((s) => s.at >= at && s.at < at + MINUTE)
      .reduce((sum, s) => sum + s.count, 0);
    assert.ok(total <= LIMITS.statesPerMinute + 7, `${total} states in a minute`);
  }
  await advance(2 * MINUTE);
  for (const topic of topics) {
    assert.equal(lastOf(gladys, 'volume', topic), 3, topic);
  }
});

test('Gladys refusing the states: spaced tries, then the values of now, never the old ones', async () => {
  const { gladys, say, advance } = await setup();
  const original = gladys.publishStates.bind(gladys);
  let tries = 0;
  gladys.publishStates = async () => {
    tries += 1;
    throw new GladysApiError(503, 'DOWN', 'down');
  };
  await say(...START, ...track('One'));
  await advance(MINUTE);
  assert.ok(tries >= 3 && tries <= 5, `${tries} tries in a minute`);
  await say(...track('Two'));
  gladys.publishStates = original;
  await advance(MINUTE);
  assert.deepEqual(statesOf(gladys, 'title'), ['Two']);
  assert.equal(lastOf(gladys, 'playback_state'), PLAYING);
});

test('a scene event is tried again until Gladys takes it, a minute at most', async () => {
  const { gladys, events, say, advance } = await setup();
  const original = gladys.publishSceneEvent;
  let error = new GladysApiError(429, 'TOO_MANY', 'slow down');
  let tries = 0;
  gladys.publishSceneEvent = async (...args) => {
    tries += 1;
    if (error) throw error;
    return original(...args);
  };
  await say('active_start');
  await advance(10 * SECOND);
  assert.equal(events.length, 0);
  error = undefined;
  await advance(15 * SECOND);
  assert.deepEqual(keys(events), ['playback_started']);
  // Too long: the end is given up rather than told much later.
  error = new Error('fetch failed');
  await say('active_end');
  await advance(2 * MINUTE);
  error = undefined;
  await advance(MINUTE);
  assert.deepEqual(keys(events), ['playback_started']);
  // A clear refusal is not repeated.
  error = new GladysApiError(404, 'NOT_FOUND', 'unknown trigger');
  tries = 0;
  await say('active_start');
  await advance(2 * MINUTE);
  assert.equal(tries, 1);
});

test('a start Gladys did not take yet never leaves after the end', async () => {
  const { gladys, events, say, advance } = await setup();
  const original = gladys.publishSceneEvent;
  gladys.publishSceneEvent = async () => {
    throw new Error('fetch failed');
  };
  await say('active_start');
  await advance(SECOND);
  gladys.publishSceneEvent = original;
  await say('active_end');
  await advance(20 * SECOND);
  assert.deepEqual(keys(events), ['playback_ended']);
});

test('a start being sent when the music ends is not tried again', async () => {
  const { gladys, events, say, advance } = await setup();
  const original = gladys.publishSceneEvent;
  const { promise, reject } = Promise.withResolvers();
  gladys.publishSceneEvent = () => promise;
  await say('active_start');
  await say('active_end');
  gladys.publishSceneEvent = original;
  reject(new Error('socket hang up'));
  await advance(20 * SECOND);
  assert.deepEqual(keys(events), ['playback_ended']);
});

test('a receiver not added in Gladys: followed, but neither state nor event', async () => {
  const { gladys, events, say, advance } = await setup({ devices: [] });
  await say(...START, ...track('One'));
  await advance(3 * SECOND);
  assert.equal(gladys.fake.states.length, 0);
  assert.equal(events.length, 0);
  assert.equal(gladys.fake.connectionStatus.connected, true);
  // Added while it plays: what it plays now.
  await gladys.fake.deviceCreated(createdDevice());
  await advance(2 * SECOND);
  assert.equal(lastOf(gladys, 'title'), 'One');
  assert.equal(lastOf(gladys, 'playback_state'), PLAYING);
  assert.equal(badge(gladys).transport, 'local');
});

test('two receivers do not mix', async () => {
  const { gladys, mqtt, events, advance } = await setup({
    config: { ...CONFIG, topics: 'kitchen, home/bedroom' },
    devices: ['kitchen', 'home/bedroom'].map((topic) => createdDevice({ topic })),
  });
  mqtt.last.deliver('kitchen/active_start', '--');
  mqtt.last.deliver('home/bedroom/title', 'Other');
  mqtt.last.deliver('kitchen/title', 'Mine');
  await advance(3 * SECOND);
  assert.equal(lastOf(gladys, 'title', 'kitchen'), 'Mine');
  assert.equal(lastOf(gladys, 'title', 'home/bedroom'), 'Other');
  assert.equal(lastOf(gladys, 'playback_state', 'home/bedroom'), undefined);
  assert.ok(events.every(([, data]) => data.receiver === DEVICE('kitchen')));
  assert.match(statusText(gladys), /known for 1 receiver\(s\) out of 2/);
});

test('only the features of the created device are sent', async () => {
  const device = createdDevice();
  device.features = device.features.filter((f) => f.type === 'title');
  const { gladys, say, advance } = await setup({ devices: [device] });
  await say(...START, ...track('One'), ['cover', png()]);
  await advance(3 * SECOND);
  assert.deepEqual(
    new Set(gladys.fake.states.map((s) => s.device_feature_external_id)),
    new Set([F('title')]),
  );
});
