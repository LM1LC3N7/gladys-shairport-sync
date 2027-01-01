// The parsers, the configuration, the ids, the files: pure functions and small classes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  connectionKey,
  credentialsKey,
  normalizeConfig,
  parseBrokerUrl,
  parseTopics,
} from '../src/config.js';
import { LIMITS } from '../src/constants.js';
import { buildDevice, commandOf, keepCreated } from '../src/device.js';
import { age, BADGE } from '../src/i18n.js';
import { receiverId, refusedMark, sameMark } from '../src/identity.js';
import { SUBTOPICS, parseCover, parseText, parseVolume } from '../src/messages.js';
import { errorReason } from '../src/mqtt.js';
import { fileStore, normalizeMemory, serializeMemory } from '../src/store.js';
import { SALT, png } from './helpers/app.js';

const buf = (text) => Buffer.from(text);

test('volume: the dB of AirPlay become a percentage, -144 is muted', () => {
  // The exact strings of a real Shairport Sync 5.9.
  assert.deepEqual(parseVolume(buf('-15.00,-28.89,-96.30,0.00')), { volume: 50, mute: false });
  assert.deepEqual(parseVolume(buf('-24.00,-54.89,-96.30,0.00')), { volume: 20, mute: false });
  assert.deepEqual(parseVolume(buf('-144.00,0.00,0.00,0.00')), { mute: true });
  assert.deepEqual(parseVolume(buf('0.00,0.00,0.00,0.00')), { volume: 100, mute: false });
  assert.deepEqual(parseVolume(buf('-30.00,-96.30,-96.30,0.00')), { volume: 0, mute: false });
  assert.deepEqual(parseVolume(buf('-7.5')), { volume: 75, mute: false });
});

test('volume: anything else is unknown, never 0 nor muted', () => {
  for (const text of [
    '',
    '--',
    ',',
    'NaN',
    'loud',
    '-30.01',
    '-143.9',
    '-145',
    '0.1',
    '1e1',
    ' ',
  ]) {
    assert.equal(parseVolume(buf(text)), undefined, JSON.stringify(text));
  }
  assert.equal(parseVolume(Buffer.alloc(LIMITS.textBytes + 1, 0x30)), undefined);
  assert.equal(parseVolume(undefined), undefined);
});

test('text: "--", empty, too large or not UTF-8 is unknown; one line of 200 characters', () => {
  assert.equal(parseText(buf('Élan – 東京')), 'Élan – 東京');
  for (const payload of [buf('--'), buf(''), Buffer.from([0xff, 0xfe]), Buffer.alloc(5000, 0x41)]) {
    assert.equal(parseText(payload), '');
  }
  assert.equal(parseText(buf(' a\r\nb\u0000c\u0085d ')), 'a b c d');
  assert.equal(parseText(buf('x'.repeat(300))).length, 200);
  // An emoji is never cut in half.
  const cut = parseText(buf(`${'x'.repeat(199)}🎵🎵`));
  assert.equal(cut, 'x'.repeat(199));
  assert.ok(cut.isWellFormed());
});

test('cover: the rules of Gladys; none is not a refusal', () => {
  assert.equal(parseCover(buf('--')), null);
  assert.equal(parseCover(Buffer.alloc(0)), null);
  assert.equal(parseCover(png()).image, png().toString('base64'));
  assert.match(parseCover(png({ size: 400 * 1024 })).refused, /KB/);
  assert.match(parseCover(png({ width: 5000 })).refused, /4096/);
  assert.match(parseCover(buf('<html>not an image</html>')).refused, /not a PNG/);
});

test('only what is shown is subscribed to: nothing about the phone that plays', () => {
  assert.ok(SUBTOPICS.every((name) => !/client|ip|dacp|remote|[#+]/.test(name)));
});

test('broker address: completed, and refused when wrong', () => {
  assert.deepEqual(parseBrokerUrl(' 192.168.1.10 '), {
    url: 'mqtt://192.168.1.10',
    host: '192.168.1.10',
    port: 1883,
    tls: false,
  });
  assert.equal(parseBrokerUrl('mqtts://broker.lan').port, 8883);
  assert.equal(parseBrokerUrl('mqtt://[fe80::1]:1884').host, 'fe80::1');
  for (const [raw, error] of [
    ['', 'empty'],
    [undefined, 'empty'],
    ['http://a', 'invalid'],
    ['ws://a', 'invalid'],
    ['mqtt://u:p@a', 'credentials'],
    ['a/b', 'invalid'],
    ['a\nb', 'invalid'],
    ['0.0.0.0', 'invalid'],
    ['239.1.1.1', 'invalid'],
  ]) {
    assert.equal(parseBrokerUrl(raw).error, error, String(raw));
  }
});

test('topics: a list without doubles, no wildcard ever', () => {
  assert.deepEqual(parseTopics(undefined).topics, ['shairport']);
  assert.deepEqual(parseTopics(' Living room , home/kitchen,,Living room').topics, [
    'Living room',
    'home/kitchen',
  ]);
  for (const raw of ['a/+', '#', '$SYS', 'a\u0000', 'a/', 'x'.repeat(201)]) {
    assert.equal(parseTopics(raw).error, 'topic', JSON.stringify(raw));
  }
  assert.equal(parseTopics(' , ').error, 'no_topic');
  const many = Array.from({ length: LIMITS.receivers + 1 }, (_, i) => `r${i}`).join(',');
  assert.equal(parseTopics(many).error, 'too_many_topics');
});

test('configuration: strict options, credentials checked', () => {
  const base = { broker_url: 'a' };
  assert.equal(normalizeConfig(base).remote, false, 'off by default');
  assert.equal(normalizeConfig({ ...base, enable_remote: 1 }).remote, false);
  assert.equal(normalizeConfig({ ...base, enable_remote: 'true' }).remote, true);
  assert.equal(normalizeConfig(base).verifyCertificate, true);
  assert.equal(normalizeConfig({ ...base, verify_certificate: false }).verifyCertificate, false);
  assert.equal(normalizeConfig({ ...base, password: 'x' }).problem, 'password_without_user');
  assert.equal(normalizeConfig({ ...base, username: 'a\nb' }).problem, 'control');
  assert.equal(normalizeConfig(null).problem, 'empty');
  const a = normalizeConfig(base);
  assert.equal(connectionKey(a), connectionKey({ ...a, remote: true, language: 'en' }));
  assert.notEqual(connectionKey(a), connectionKey({ ...a, topics: ['b'] }));
  assert.equal(credentialsKey(a), credentialsKey({ ...a, topics: ['b'] }));
});

test('ids: frozen, one per topic', () => {
  // Written once and for all: changing the rule would orphan every device.
  assert.equal(receiverId('shairport'), '8f02aaaac4d2');
  assert.notEqual(receiverId('shairport'), receiverId('Shairport'));
});

test('marks of refused credentials: salted, two bytes', () => {
  const mark = refusedMark(SALT, 'a');
  assert.equal(mark.length, 2);
  assert.ok(sameMark(mark, refusedMark(SALT, 'a')));
  assert.ok(!sameMark(mark, refusedMark(SALT, 'b')));
  assert.ok(!sameMark(null, mark));
});

test('device: read only without the option; the buttons with it; never a switch', () => {
  const gladys = createFakeGladys({ selector: 's' });
  const off = buildDevice(gladys, 'a', { remote: false, language: 'en' });
  assert.ok(off.features.every((f) => f.read_only && !f.has_feedback));
  const on = buildDevice(gladys, 'a', { remote: true, language: 'en' });
  const writable = on.features.filter((f) => !f.read_only).map((f) => f.type);
  assert.deepEqual(writable.sort(), ['next', 'pause', 'play', 'playback_state', 'previous']);
  assert.ok(on.features.every((f) => f.category === 'music' && f.keep_history === false));
  // The option turned off again: no feature is lost.
  const kept = keepCreated(off, on);
  assert.equal(kept.features.length, on.features.length);
  assert.equal(kept.features.find((f) => f.type === 'playback_state').read_only, true);
  assert.equal(keepCreated(off, undefined), off);
});

test('commands: the words of Shairport Sync, nothing else', () => {
  assert.equal(commandOf('playback_state', 1), 'play');
  assert.equal(commandOf('playback_state', 0), 'pause');
  assert.equal(commandOf('playback_state', 2), 'stop');
  for (const value of [3, -1, 0.5, null, undefined, 'play']) {
    assert.equal(commandOf('playback_state', value), undefined);
  }
  assert.deepEqual(
    ['play', 'pause', 'previous', 'next'].map((key) => commandOf(key, 1)),
    ['play', 'pause', 'previtem', 'nextitem'],
  );
  for (const key of ['volume', 'mute', 'title', undefined]) {
    assert.equal(commandOf(key, 1), undefined);
  }
});

test('texts: durations, badges within the 200 characters of Gladys', () => {
  assert.deepEqual([45_000, 300_000, 7_200_000].map(age), ['45 s', '5 min', '2 h']);
  for (const [key, text] of Object.entries(BADGE)) {
    for (const lang of ['en', 'fr']) {
      assert.ok(text[lang].length <= 200, `${key}.${lang}: ${text[lang].length}`);
    }
  }
});

test('a reason never shows the credentials of an address', () => {
  assert.equal(errorReason(new Error('bad mqtt://u:p@host')), 'bad mqtt://host');
  assert.equal(errorReason({ code: 'ECONNREFUSED' }), 'ECONNREFUSED');
  assert.equal(errorReason({ code: 135 }), 'not authorized');
});

// --- /data ---------------------------------------------------------------------

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'shairport-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('store: a round trip, readable by its user only', async (t) => {
  const path = join(await folder(t), 'state.json');
  const store = fileStore(path);
  assert.equal(await store.load(), null, 'no file');
  await Promise.all([store.save({ a: 1 }), store.save({ a: 2 })]);
  assert.deepEqual(await store.load(), { a: 2 });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test('store: truncated or over 1 MB is not ours; unreadable rejects', async (t) => {
  const dir = await folder(t);
  const path = join(dir, 'state.json');
  await writeFile(path, '{"salt":"00');
  assert.equal(await fileStore(path).load(), null);
  await writeFile(path, Buffer.alloc(1024 * 1024 + 1, 0x20));
  assert.equal(await fileStore(path).load(), null);
  await mkdir(join(dir, 'folder'));
  const error = (code) => Object.assign(new Error(code), { code });
  const failing = (code, step) =>
    fileStore(path, {
      stat: async () => (step === 'stat' ? Promise.reject(error(code)) : { size: 10 }),
      readFile: async () => Promise.reject(error(code)),
    });
  for (const [code, step] of [
    ['EACCES', 'stat'],
    ['EIO', 'readFile'],
    ['EISDIR', 'readFile'],
  ]) {
    await assert.rejects(failing(code, step).load(), { code });
  }
});

test('store: a failed save rejects and does not block the next one', async (t) => {
  const path = join(await folder(t), 'state.json');
  let fail = true;
  const store = fileStore(path, {
    writeFile: async (...args) => {
      if (fail) throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
      return writeFile(...args);
    },
    chmod: async () => {},
    rename: async (from, to) => writeFile(to, await readFile(from)),
  });
  await assert.rejects(store.save({ a: 1 }), { code: 'EROFS' });
  fail = false;
  await store.save({ a: 2 });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { a: 2 });
});

test('memory: only known shapes are read back, a pause never longer than its maximum', () => {
  assert.equal(normalizeMemory(null, 0).fresh, true);
  assert.equal(normalizeMemory({ salt: 'zz' }, 0).fresh, true);
  const memory = normalizeMemory(
    { salt: SALT, refused: [1, 2], pause: { failures: 2, until: 1e15 }, password: 'x' },
    1000,
  );
  assert.equal(memory.fresh, false);
  assert.deepEqual(memory.refused, [1, 2]);
  assert.equal(memory.pause.until, 1000 + 24 * 3600 * 1000);
  assert.deepEqual(Object.keys(serializeMemory(memory)), ['salt', 'refused', 'pause']);
  assert.equal(normalizeMemory({ salt: SALT, refused: [1, 300] }, 0).refused, null);
});
