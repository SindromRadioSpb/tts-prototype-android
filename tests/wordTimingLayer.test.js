const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/js/word-timing-layer');
const T = require('../public/js/transcribe-client');
const HE = require('./fixtures/transcribe/he-sample-interaction.json');

const WORDS = T.normalizeInteraction(HE).words;

function segmentsFromLines(lines) {
  return lines.map((l, i) => ({ caption_segment_id: 'seg' + i, start_ms: l.start_ms, end_ms: l.end_ms, text: l.text, words: l.words }));
}

test('linesFromWords: sentence end breaks, 15 s cap, no word lost', () => {
  const lines = L.linesFromWords(WORDS);
  assert.ok(lines[0].text.endsWith('הלך.'), lines[0].text);
  for (const l of lines) assert.ok(l.end_ms - l.start_ms <= 15000);
  assert.deepEqual(lines.flatMap(l => l.words).map(w => w.text), WORDS.map(w => w.text));
  assert.equal(lines[0].text, lines[0].words.map(w => w.text).join(' '));
});

test('linesFromWords: pause >= 600 ms starts a new line', () => {
  const w = (t, s, e) => ({ text: t, start_ms: s, end_ms: e });
  const lines = L.linesFromWords([w('א', 0, 300), w('ב', 300, 600), w('ג', 1200, 1500)]);
  assert.deepEqual(lines.map(l => l.text), ['א ב', 'ג']);
});

test('buildLayer + wordsForSegment: hash guards the text', async () => {
  const segs = segmentsFromLines(L.linesFromWords(WORDS));
  const layer = await L.buildLayer(segs);
  assert.equal(layer.schema, 'studio-word-timing-v1');
  assert.equal(layer.version, 1);
  const got = await L.wordsForSegment(layer, segs[0]);
  assert.deepEqual(got.map(w => w.text), segs[0].words.map(w => w.text));
  assert.equal(got[0].start_ms, segs[0].words[0].start_ms);
  assert.equal(await L.wordsForSegment(layer, { ...segs[0], text: segs[0].text + ' x' }), null);
  assert.equal(await L.wordsForSegment(layer, { caption_segment_id: 'nope', text: 'a' }), null);
});

test('applyOperation: offset/retime recompute, edits drop only touched lines', async () => {
  const segs = segmentsFromLines(L.linesFromWords(WORDS));
  assert.ok(segs.length >= 3);
  const layer = await L.buildLayer(segs);
  const before = JSON.stringify(layer);
  const off = L.applyOperation(layer, { type: 'offset', delta_ms: 500 });
  assert.equal(off.entries[0].words[0].s, layer.entries[0].words[0].s + 500);
  assert.equal(off.entries[0].words[0].e, layer.entries[0].words[0].e + 500);
  const rt = L.applyOperation(layer, { type: 'retime', scale: 1.05, delta_ms: -200 });
  const w0 = layer.entries[1].words[0];
  assert.equal(rt.entries[1].words[0].s, Math.round(w0.s * 1.05) - 200);
  const ed = L.applyOperation(layer, { type: 'edit_text', caption_segment_id: 'seg1' });
  assert.deepEqual(ed.entries.map(e => e.caption_segment_id), layer.entries.map(e => e.caption_segment_id).filter(id => id !== 'seg1'));
  const tm = L.applyOperation(layer, { type: 'edit_timing', caption_segment_id: 'seg0' });
  assert.ok(!tm.entries.some(e => e.caption_segment_id === 'seg0'));
  const sp = L.applyOperation(layer, { type: 'split', caption_segment_id: 'seg2' });
  assert.ok(!sp.entries.some(e => e.caption_segment_id === 'seg2'));
  const mg = L.applyOperation(layer, { type: 'merge', tombstoned_caption_segment_ids: ['seg0', 'seg1'], created_caption_segment_id: 'm' });
  assert.deepEqual(mg.entries.map(e => e.caption_segment_id), layer.entries.map(e => e.caption_segment_id).slice(2));
  assert.equal(L.applyOperation(layer, { type: 'replace_text_layout' }).entries.length, 0);
  assert.deepEqual(L.applyOperation(layer, { type: 'edit_speaker', caption_segment_id: 'seg0' }), layer);
  assert.equal(JSON.stringify(layer), before, 'input not mutated');
});

test('validateLayer rejects foreign schema, inverted or negative marks', async () => {
  const layer = await L.buildLayer(segmentsFromLines(L.linesFromWords(WORDS)));
  assert.deepEqual(L.validateLayer(layer), { ok: true });
  assert.equal(L.validateLayer({ ...layer, schema: 'x' }).ok, false);
  const bad = JSON.parse(JSON.stringify(layer)); bad.entries[0].words[0].s = bad.entries[0].words[0].e + 1;
  assert.equal(L.validateLayer(bad).ok, false);
  const neg = JSON.parse(JSON.stringify(layer)); neg.entries[0].words[0].s = -1;
  assert.equal(L.validateLayer(neg).ok, false);
  assert.equal(L.validateLayer(null).ok, false);
});

test('review #1: recorded split (tombstoned_caption_segment_id) drops the old line', async () => {
  const segs = segmentsFromLines(L.linesFromWords(WORDS));
  const layer = await L.buildLayer(segs);
  const sp = L.applyOperation(layer, { type: 'split', tombstoned_caption_segment_id: 'seg1', created_caption_segment_ids: ['x', 'y'], at_ms: 5000 });
  assert.ok(!sp.entries.some(e => e.caption_segment_id === 'seg1'));
  assert.equal(sp.entries.length, layer.entries.length - 1);
});

test('review #1: offset that clamps lines to 0 keeps the layer valid', async () => {
  const layer = await L.buildLayer(segmentsFromLines(L.linesFromWords(WORDS)));
  const off = L.applyOperation(layer, { type: 'offset', delta_ms: -3000, clamped_count: 1 });
  assert.deepEqual(L.validateLayer(off), { ok: true });
  assert.ok(off.entries[0].words.every(w => w.s >= 0 && w.e >= w.s));
});
