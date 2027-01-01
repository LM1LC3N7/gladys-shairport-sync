// -----------------------------------------------------------------------------
// The app on the REAL clock (sped up 20 times): the periods it keeps are
// measured, not assumed. Wide margins (a timer is late under load, never
// early); everything is stopped in t.after, so a failure never leaves a timer.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TIMINGS } from '../src/constants.js';
import { lastOf, setup } from './helpers/app.js';
import { realClock } from './helpers/clock.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition, what, ms = 10_000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (condition()) return;
    await sleep(5);
  }
  throw new Error(`never: ${what}`);
}

test('real clock: one batch per second at most, and a pause after 5 s', async (t) => {
  const clock = realClock({ speed: 20 });
  const { gladys, mqtt, app } = await setup({ clock });
  let feeder;
  t.after(() => {
    clearInterval(feeder);
    app.stop();
    clock.close();
  });
  const sends = [];
  const original = app.publisher.send;
  app.publisher.send = (...args) => {
    sends.push(app.publisher.sentAt.get(args[0]));
    return original(...args);
  };
  const say = (name, payload = '--') => mqtt.last.deliver(`shairport/${name}`, payload);
  say('active_start');
  // A volume being dragged: a message every 0.2 s (simulated).
  let level = 0;
  feeder = setInterval(() => {
    level = (level + 1) % 30;
    say('volume', `-${level}.00,0,0,0`);
  }, 10);
  await waitFor(() => sends.length >= 5, 'five batches');
  clearInterval(feeder);
  const gaps = sends.slice(1, 5).map((at, i) => at - sends[i]);
  for (const gap of gaps) {
    assert.ok(
      gap >= TIMINGS.publishInterval && gap <= TIMINGS.publishInterval * 10,
      `gaps ${gaps.map(Math.round).join(', ')} ms`,
    );
  }
  const flushedAt = clock.monotonic();
  say('play_flush');
  await waitFor(() => lastOf(gladys, 'playback_state') === 0, 'paused');
  const waited = clock.monotonic() - flushedAt;
  assert.ok(waited >= TIMINGS.pauseAfterFlush * 0.98, `paused after ${Math.round(waited)} ms`);
});
