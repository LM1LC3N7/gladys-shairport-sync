// -----------------------------------------------------------------------------
// The REAL transport (src/mqtt.js: guarded socket, mqtt.js client, MQTT 5
// then 3.1.1) against a real MQTT broker on 127.0.0.1 (test/helpers/broker.js),
// on the real clock, short reconnection period. Every wait is bounded; the
// app, the broker and the servers are closed in t.after.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import tls from 'node:tls';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ShairportApp } from '../src/app.js';
import { registerHandlers } from '../src/handlers.js';
import { SUBTOPICS } from '../src/messages.js';
import { MAX_PACKET, PacketGuard, connectBroker } from '../src/mqtt.js';
import { broker } from './helpers/broker.js';
import {
  F,
  SELECTOR,
  createdDevice,
  lastOf,
  memoryLogger,
  png,
  saltedStore,
} from './helpers/app.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition, what, ms = 5000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (condition()) return;
    await sleep(10);
  }
  throw new Error(`never: ${what}`);
}

async function launch(t, { port, config = {} } = {}) {
  const logger = memoryLogger();
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config: { broker_url: `127.0.0.1:${port}`, ...config },
    devices: [createdDevice({ remote: true })],
    logger,
  });
  const events = [];
  const sendEvent = gladys.publishSceneEvent.bind(gladys);
  gladys.publishSceneEvent = (key, data) => {
    events.push(key);
    return sendEvent(key, data);
  };
  const store = saltedStore();
  const app = new ShairportApp({
    gladys,
    logger,
    store,
    connect: (c, o) => connectBroker(c, { ...o, reconnectPeriod: 200, connectTimeout: 2000 }),
  });
  t.after(() => app.stop());
  registerHandlers(gladys, app, logger);
  await gladys.connect();
  const status = () => gladys.fake.connectionStatus?.message?.en ?? '';
  return { gladys, app, store, logger, status, events };
}

async function started(t, options) {
  const b = broker(options);
  await b.listen();
  t.after(() => b.close());
  return b;
}

test('transport: a live title over a real socket; MQTT 5 announces its largest packet', async (t) => {
  const b = await started(t);
  b.publish('shairport/active_start', '--', { retain: true });
  const a = await launch(t, { port: b.port });
  await waitFor(() => b.subs.length === SUBTOPICS.length, 'subscribed');
  assert.equal(b.connectLog[0].version, 5);
  assert.equal(b.connectLog[0].maxPacket, MAX_PACKET);
  assert.equal(b.connectLog[0].will, undefined, 'no will left on the broker');
  const cover = png({ size: 250 * 1024 });
  b.publish('shairport/play_start', '--');
  b.publish('shairport/title', 'Élan');
  b.publish('shairport/cover', cover);
  await waitFor(() => lastOf(a.gladys, 'title') === 'Élan', 'the title');
  await waitFor(() => lastOf(a.gladys, 'artwork')?.startsWith('art-'), 'the cover');
  const ack = await a.gladys.fake.musicGetArtwork(lastOf(a.gladys, 'artwork'));
  assert.equal(ack.data.image, cover.toString('base64'));
  assert.equal(a.events.length, 0, 'the retained start is not one');
  assert.equal(b.received.length, 0, 'nothing was published on the broker');
});

test('transport: a packet announced at 100 MB is cut at once, then the covers are left out', async (t) => {
  const b = await started(t);
  const a = await launch(t, { port: b.port });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  const [c] = b.conns;
  const first = b.subs.length;
  const name = Buffer.from('shairport/cover');
  const length = [];
  for (let x = 100 * 1024 * 1024; x > 0; x = Math.floor(x / 128)) {
    length.push((x % 128) | (x >= 128 ? 128 : 0));
  }
  const t0 = performance.now();
  let closedAfter;
  c.sock.on('close', () => {
    closedAfter = performance.now() - t0;
  });
  c.sock.write(Buffer.concat([Buffer.from([0x30, ...length, 0, name.length]), name]));
  for (let i = 0; i < 50 && closedAfter === undefined; i += 1) {
    c.sock.write(Buffer.alloc(64 * 1024, 0x35));
    await sleep(5);
  }
  await waitFor(() => closedAfter !== undefined, 'the connection cut');
  assert.ok(closedAfter < 1000, `cut after ${Math.round(closedAfter)} ms`);
  await waitFor(() => b.subs.length > first, 'subscribed again');
  assert.ok(!b.subs.slice(first).includes('shairport/cover'));
  b.publish('shairport/title', 'Next');
  await waitFor(() => lastOf(a.gladys, 'title') === 'Next', 'the next title');
});

test('transport: a packet length that never ends is cut, the packets before it delivered', async () => {
  const guard = new PacketGuard();
  const out = [];
  guard.on('data', (chunk) => out.push(chunk));
  const failed = new Promise((resolve) => guard.on('error', resolve));
  const good = Buffer.from([0xd0, 0x00]);
  guard.write(Buffer.concat([good, Buffer.from([0x30, 0x80, 0x80, 0x80, 0x80])]));
  const err = await Promise.race([failed, sleep(2000)]);
  assert.match(err?.message ?? 'no error', /malformed/);
  assert.deepEqual(Buffer.concat(out), good);
});

test('transport: a command, its answers, and never a second time after a reconnection', async (t) => {
  const b = await started(t);
  const a = await launch(t, { port: b.port, config: { enable_remote: true } });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  const device = createdDevice({ remote: true });
  const next = () => a.gladys.fake.setValue(device, { external_id: F('next') }, 1);
  assert.equal((await next()).success, true);
  b.puback = 16;
  assert.match((await next()).error, /No Shairport Sync listens/);
  b.puback = 135;
  assert.match((await next()).error, /refused/);
  assert.deepEqual(b.received[0], {
    topic: 'shairport/remote',
    payload: 'nextitem',
    qos: 1,
    retain: false,
  });
  b.muteAcks = true;
  const last = next();
  await waitFor(() => b.received.length === 4, 'the last command');
  const subs = b.subs.length;
  for (const c of b.conns) c.sock.destroy();
  assert.equal((await last).success, true, 'sent, without confirmation');
  await waitFor(() => b.subs.length > subs, 'reconnected');
  await sleep(300);
  assert.equal(b.received.length, 4, 'not sent again');
});

for (const [name, options] of [
  ['MQTT 5 reason 135', { mode: 'refuse', refuseCode: 5 }],
  ['MQTT 5 reason 138 (banned)', { mode: 'refuse', refuseCode: 138 }],
  ['MQTT 3.1.1 return code 5', { mode: 'v3only', auth: { username: 'u', password: 'right' } }],
]) {
  test(`transport: ${name} stops the client, no new try`, async (t) => {
    const b = await started(t, options);
    const a = await launch(t, { port: b.port, config: { username: 'u', password: 'wrong' } });
    await waitFor(() => /refused/.test(a.status()), 'refused');
    const connects = b.connects;
    await sleep(800);
    assert.equal(b.connects, connects, 'no new try');
    assert.equal(a.store.data.refused.length, 2);
  });
}

test('transport: a CONNECT closed once, then accepted: no stop', async (t) => {
  const b = await started(t, { mode: 'closeAfterConnect', times: 1 });
  const a = await launch(t, { port: b.port, config: { username: 'u', password: 'p' } });
  await waitFor(() => b.subs.length > 0, 'subscribed after the second CONNECT');
  assert.equal(a.app.memory.pause.failures, 0);
  assert.doesNotMatch(a.status(), /refused/);
});

test('transport: a CONNECT with credentials closed twice: paused, not said refused', async (t) => {
  const b = await started(t, { mode: 'closeAfterConnect' });
  const a = await launch(t, { port: b.port, config: { username: 'u', password: 'p' } });
  await waitFor(() => /twice without answering/.test(a.status()), 'paused');
  const connects = b.connects;
  await sleep(800);
  assert.equal(b.connects, connects, 'no new try before the pause is over');
  assert.equal(a.store.data.refused, null);
  assert.equal(a.store.data.pause.failures, 1);
});

test('transport: "server unavailable" (136) is tried again, not a stop', async (t) => {
  const b = await started(t, { mode: 'refuse', refuseCode: 136, times: 2 });
  const a = await launch(t, { port: b.port });
  await waitFor(() => b.subs.length > 0, 'subscribed after the refusals');
  assert.equal(a.app.memory.pause.failures, 0);
});

test('transport: a 3.1.1 broker is used in 3.1.1', async (t) => {
  const b = await started(t, { mode: 'v3only' });
  const a = await launch(t, { port: b.port, config: { enable_remote: true } });
  await waitFor(() => b.subs.length > 0, 'subscribed');
  assert.deepEqual(
    b.connectLog.map((l) => l.version),
    [5, 4],
  );
  b.publish('shairport/active_start', '--');
  await waitFor(() => /known for 1/.test(a.status()), 'status');
  // Without reason codes (3.1.1), an answer only says that the broker has it.
  const device = createdDevice({ remote: true });
  const ack = await a.gladys.fake.setValue(device, { external_id: F('next') }, 1);
  assert.equal(ack.success, true, ack.error);
});

test('transport: TLS with a self-signed certificate: nothing leaves unless allowed', async (t) => {
  const key = readFileSync(new URL('./fixtures/device.key', import.meta.url));
  const cert = readFileSync(new URL('./fixtures/device.crt', import.meta.url));
  let bytes = 0;
  const server = tls.createServer({ key, cert }, (s) => {
    s.on('data', (d) => {
      bytes += d.length;
    });
    s.on('error', () => {});
  });
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const config = { broker_url: `mqtts://127.0.0.1:${port}`, username: 'u', password: 'PW-1' };
  const a = await launch(t, { port, config });
  await waitFor(() => /unreachable/.test(a.status()), 'refused certificate');
  await sleep(500);
  assert.equal(bytes, 0, 'verified: the password never left');
  a.app.stop();
  const b = await launch(t, { port, config: { ...config, verify_certificate: false } });
  await waitFor(() => bytes > 0, 'not verified (the user chose it): the CONNECT leaves');
  b.app.stop();
});
