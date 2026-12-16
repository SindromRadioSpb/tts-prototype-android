const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/js/transcribe-resume-store');

const plan = [{ startSec: 0, endSec: 900 }, { startSec: 870, endSec: 1200 }];
const meta = { engine: 'gemini-transcribe-1', sha256: 'a'.repeat(64), durationSec: 1200, plan, name: 'talk.mp3' };
const w = t => ({ words: [{ text: t, start_ms: 1, end_ms: 2 }] });

test('the key changes with the file, the engine and the window plan', () => {
  const k = R.resumeKey(meta);
  assert.notEqual(k, R.resumeKey({ ...meta, sha256: 'b'.repeat(64) }));
  assert.notEqual(k, R.resumeKey({ ...meta, engine: 'other' }));
  assert.notEqual(k, R.resumeKey({ ...meta, plan: [{ startSec: 0, endSec: 1200 }] }));
  assert.equal(k, R.resumeKey({ ...meta, name: 'renamed.mp3' }));
});

test('finished windows accumulate by index and clear removes them', async () => {
  const store = R.createStore(R.memoryBackend(), { now: () => 1000 });
  const key = R.resumeKey(meta);
  assert.equal(await store.get(key), null);
  await store.putWindow(key, meta, 1, w('ב'));
  await store.putWindow(key, meta, 0, w('א'));
  const got = await store.get(key);
  assert.equal(got.done, 2); assert.equal(got.windowCount, 2); assert.equal(got.name, 'talk.mp3');
  assert.deepEqual(got.windows.map(x => x.words[0].text), ['א', 'ב']);
  await store.clear(key);
  assert.equal(await store.get(key), null);
});

test('entries older than 7 days are gone', async () => {
  let t = 0;
  const store = R.createStore(R.memoryBackend(), { now: () => t });
  const key = R.resumeKey(meta);
  await store.putWindow(key, meta, 0, w('א'));
  t = 7 * 24 * 3600 * 1000 + 1;
  assert.equal(await store.get(key), null);
});

test('at most 5 unfinished recordings: the oldest is dropped', async () => {
  let t = 0;
  const backend = R.memoryBackend();
  const store = R.createStore(backend, { now: () => ++t });
  const keys = [];
  for (let i = 0; i < 6; i++) { const m = { ...meta, sha256: String(i).repeat(64) }; keys.push(R.resumeKey(m)); await store.putWindow(keys[i], m, 0, w('א')); }
  assert.equal(await store.get(keys[0]), null);
  assert.ok(await store.get(keys[5]));
  assert.equal((await backend.all()).length, 5);
});

test('list shows unfinished recordings; matchesFile finds one by name and length before hashing', async () => {
  const store = R.createStore(R.memoryBackend(), { now: () => 5 });
  const key = R.resumeKey(meta);
  await store.putWindow(key, meta, 0, w('א'));
  const [entry] = await store.list();
  assert.deepEqual([entry.name, entry.done, entry.windowCount], ['talk.mp3', 1, 2]);
  assert.equal(R.matchesFile(entry, 'talk.mp3', 1200), true);
  assert.equal(R.matchesFile(entry, 'talk.mp3', 1201), false);
  assert.equal(R.matchesFile(entry, 'other.mp3', 1200), false);
});

test('overlapping writers and a reopened store recover both independently committed windows', async () => {
  const backend = R.memoryBackend();
  const one = R.createStore(backend), two = R.createStore(backend);
  const key = R.resumeKey(meta);
  const counts = await Promise.all([one.putWindow(key, meta, 0, w('a')), two.putWindow(key, meta, 1, w('b'))]);
  assert.deepEqual(counts, [1, 2]);
  const restored = await R.createStore(backend).get(key);
  assert.deepEqual(restored.windows.map(x => x.words[0].text), ['a', 'b']);
});

test('a second recording does not replace a fully recognized recording in the keyed cache', async () => {
  const backend = R.memoryBackend();
  const store = R.createStore(backend);
  const first = R.resumeKey(meta);
  const other = { ...meta, sha256: 'b'.repeat(64), name: 'next.mp3' };
  const second = R.resumeKey(other);
  await store.putWindow(first, meta, 0, w('a'));
  await store.putWindow(first, meta, 1, w('b'));
  await store.putWindow(second, other, 0, w('c'));
  const restarted = R.createStore(backend);
  assert.deepEqual((await restarted.get(first)).windows.map(x => x.words[0].text), ['a', 'b']);
  assert.equal((await restarted.get(second)).done, 1);
  assert.equal((await restarted.list()).find(entry => entry.key === first).done, 2);
});
