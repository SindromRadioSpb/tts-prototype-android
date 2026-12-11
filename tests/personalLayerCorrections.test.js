'use strict';
// dot corrects the «В контексте (ИИ)» layer of the owner's personal texts (3.11.944). The layer lives on the devices:
// the server checks against the paid answer for the row + applied changes, the device applies it as the owner's own
// correction, a corrected translation carries the row's layer, other devices replay the applied feed.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { openDb } = require('./helpers/newsDb.cjs');
const { createPersonalCorrections } = require('../lib/personalCorrections');
const { rowGlossInput } = require('../publication/glossRowKey');
const { cacheFileFor, readCachedRow } = require('../ingest/wordGlossCache');
const { getGeminiScenario } = require('../ingest/geminiPolicy');
const PC = require('../public/js/personal-corrections.js');

const OWNER = 'owner-1', DOT = { id: 'ed', kind: 'editor' };
const L = (...g) => ({ glosses: g.map(x => ({ gloss: x })), mwe: [] });
function cloudCopy(rows) {
  return JSON.stringify({ texts: [{ title: 'Мой текст', rows: rows.map((r, i) => ({ row_id: 's' + (i + 1), order_index: i, hebrew_plain: r[0], hebrew_niqqud: r[0], russian: r[1] })) }] });
}
async function server(t, cache) {
  const db = await openDb(['105_publication_corrections.sql']);
  t.after(() => new Promise(r => db.close(r)));
  const store = new Map([['tk-1', { payload_json: cloudCopy([['בית גדול', 'большой дом'], ['ים', 'море']]), updated_at: '2026-12-01T00:00:00Z' }]]);
  const artifacts = { listWithMeta: async () => [], payloadJsonFor: async r => r.payload_json, get: async (uid, key) => uid === OWNER && store.has(key) ? { artifact_key: key, ...store.get(key) } : null };
  const pc = createPersonalCorrections({ db, artifacts, ownerId: async () => OWNER, aiRow: row => cache.get(row.he + '|' + row.ru) || null });
  return { pc, setCloud: rows => store.set('tk-1', { payload_json: cloudCopy(rows), updated_at: '2026-12-02T00:00:00Z' }) };
}
const batch = changes => ({ batch: { label: 'слой' }, targets: [{ text_key: 'tk-1', changes }] });

test('the server cache file is the one the route writes, and the row input is what the device sends', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wgc-'));
  const row = rowGlossInput({ hebrew_niqqud: 'בַּיִת גָּדוֹל', russian: '  большой   дом ' });
  assert.deepEqual(row, { he: 'בַּיִת גָּדוֹל', ru: 'большой дом', words: [{ w: 'בַּיִת' }, { w: 'גָּדוֹל' }] });
  const s = getGeminiScenario('word-gloss-ctx');
  fs.writeFileSync(cacheFileFor(dir, row), JSON.stringify({ row: L('дом', 'большой'), model: s.model, promptId: s.promptId, schemaId: s.schemaId }));
  assert.deepEqual(readCachedRow(dir, row), L('дом', 'большой'));
  assert.equal(readCachedRow(dir, { ...row, ru: 'другое' }), null);
});

test('dot reads the layer, a valid gloss change waits for the device, the journal overlays it, rollback reverses it', async t => {
  const cache = new Map([['בית גדול|большой дом', L('дом', 'большой')]]);
  const { pc, setCloud } = await server(t, cache);
  const text = await pc.text('tk-1');
  assert.deepEqual(text.rows.map(r => r.context_ai), [L('дом', 'большой'), null]);
  const r = await pc.apply(DOT, batch([
    { order_index: 0, field: 'gloss', expected: L('дом', 'большой'), replacement: L('дом', 'огромный') },
    { order_index: 1, field: 'gloss', expected: L('волна'), replacement: L('море') },
    { order_index: 0, field: 'russian', expected: 'большой дом', replacement: 'огромный дом' },
  ]), { idempotencyKey: 'a' });
  assert.deepEqual(r.results.map(x => x.status + ':' + (x.code || '')), ['pending:', 'rejected:PERSONAL_CONTEXT_NOT_FOUND', 'pending:']);
  assert.deepEqual(r.results[0].after, L('дом', 'огромный'));
  const bad = await pc.apply(DOT, batch([{ order_index: 1, field: 'russian', expected: 'море', replacement: 'морe' }]), { idempotencyKey: 'x' });
  assert.equal(bad.results[0].status, 'pending');
  const invalid = await pc.apply({ id: 'ed2', kind: 'editor' }, batch([{ order_index: 0, field: 'gloss', expected: L('дом', 'большой'), replacement: L('дом') }]), { idempotencyKey: 'b' });
  assert.equal(invalid.results[0].code, 'PERSONAL_ROW_PENDING', 'one waiting change per row and field');
  const pending = await pc.pending();
  assert.deepEqual(pending.map(p => [p.field, p.replacement]), [['gloss', L('дом', 'огромный')], ['russian', 'огромный дом'], ['russian', 'морe']]);
  for (const p of pending.slice(0, 2)) await pc.receipt(p.correction_id, { result: 'applied', device: 'room' });
  // the device synced: the cloud copy has the new translation; the layer is the corrected one
  setCloud([['בית גדול', 'огромный дом'], ['ים', 'море']]);
  assert.deepEqual((await pc.text('tk-1')).rows[0].context_ai, L('дом', 'огромный'));
  const wrong = await pc.apply(DOT, batch([{ order_index: 0, field: 'gloss', expected: L('дом', 'большой'), replacement: L('дом', 'крупный') }]), { idempotencyKey: 'c' });
  assert.equal(wrong.results[0].code, 'CORRECTION_EXPECTED_MISMATCH');
  const gl = await pc.apply(DOT, batch([{ order_index: 0, field: 'gloss', expected: L('дом', 'огромный'), replacement: L('дом', 'בית') }]), { idempotencyKey: 'd' });
  assert.equal(gl.results[0].code, 'CORRECTION_GLOSS_INVALID', 'no Hebrew in a gloss');
  const feed = await pc.applied({ after: 0 });
  assert.deepEqual(feed.map(f => f.field), ['gloss', 'russian']);
  assert.ok(feed[1].seq > feed[0].seq);
  assert.deepEqual(await pc.applied({ after: feed[1].seq }), []);
  // rollback: both applied changes get reverse changes for the device
  const back = await pc.rollback(DOT, { batchId: r.batch_id });
  assert.deepEqual(back.results.map(x => [x.field, x.status, x.after]), [['gloss', 'pending', L('дом', 'большой')], ['russian', 'pending', 'большой дом']]);
  assert.equal(back.withdrawn, 0);
});

test('without a layer correction the read finds the paid answer of an earlier translation (carried by the device)', async t => {
  const cache = new Map([['בית גדול|большой дом', L('дом', 'большой')]]);
  const { pc, setCloud } = await server(t, cache);
  const r = await pc.apply(DOT, batch([{ order_index: 0, field: 'russian', expected: 'большой дом', replacement: 'огромный дом' }]), { idempotencyKey: 'a' });
  await pc.receipt(r.results[0].correction_id, { result: 'applied' });
  setCloud([['בית גדול', 'огромный дом'], ['ים', 'море']]);
  assert.deepEqual((await pc.text('tk-1')).rows[0].context_ai, L('дом', 'большой'));
});

// ── device ──
// A layer store with the WordGlossAI semantics that matter here: an entry under the row's own key (row id + content)
// and under the shared content key; a read falls back to the shared key.
function fakeLayer() {
  const own = new Map(), common = new Map();
  const ck = row => row.he_niqqud + '|' + row.ru;
  return { own, common,
    readData: async row => own.get(row._v3_sentenceId + '|' + ck(row)) || common.get(ck(row)) || null,
    writeData: async (row, v) => { own.set(row._v3_sentenceId + '|' + ck(row), v); common.set(ck(row), v); },
    removeData: async row => { own.delete(row._v3_sentenceId + '|' + ck(row)); common.delete(ck(row)); },
    seed: (id, he, ru, v) => { own.set(id + '|' + he + '|' + ru, v); common.set(he + '|' + ru, v); } };
}
function device(rows) {
  const sentences = rows.map((r, i) => ({ id: r[0], text_id: 't1', order_index: i, he_plain: r[1], he_niqqud: r[1], ru: r[2], meta_json: null, edit_meta_json: null }));
  const ldb = {
    sentences,
    dbQuery: async (sql, p) => /FROM texts/.test(sql) ? (p[0] === 'tk-1' ? [{ id: 't1' }] : []) : sentences.filter(s => s.text_id === p[0]).map(s => ({ ...s })),
    updateSentence: async (textId, id, f) => { sentences.find(s => s.id === id).ru = f.ru; },
  };
  return ldb;
}
function fakeServer({ pending = [], applied = [] }) {
  const receipts = [];
  return { receipts, jfetch: async (method, url, body) => {
    if (url === '/api/personal-corrections/pending') return { status: 200, json: { ok: true, pending } };
    const f = /^\/api\/personal-corrections\/applied\?after=(\d+)/.exec(url);
    if (f) return { status: 200, json: { ok: true, applied: applied.filter(a => a.seq > Number(f[1])) } };
    const m = /\/(pcr_[a-f0-9]{24})\/receipt$/.exec(url);
    if (m) { receipts.push([m[1], body.result]); return { status: 200, json: { ok: true, status: body.result } }; }
    return { status: 404, json: null };
  } };
}
const id = n => 'pcr_' + String(n).repeat(24).slice(0, 24);
const AIROW = { glosses: [{ gloss: 'дом', wrong_hint: false }, { gloss: 'большой', wrong_hint: true }], mwe: [], model: 'gemini' };

test('the device applies a gloss change as the owner correction, keeps the owner own words, moves the layer with the translation', async () => {
  const ldb = device([['s1', 'בית גדול', 'большой дом'], ['s2', 'ים', 'море'], ['s3', 'עץ', 'дерево']]);
  const ai = fakeLayer();
  ai.seed('s1', 'בית גדול', 'большой дом', AIROW);
  ai.seed('s2', 'ים', 'море', { glosses: [{ gloss: 'морюшко', manual: true, ai_gloss: 'море', ai_wrong_hint: false }], mwe: [] });
  const srv = fakeServer({ pending: [
    { correction_id: id(1), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'russian', expected: 'большой дом', replacement: 'огромный дом' },
    { correction_id: id(2), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'gloss', expected: { glosses: [{ gloss: 'дом' }, { gloss: 'большой', wrong_hint: true }], mwe: [] }, replacement: { glosses: [{ gloss: 'дом' }, { gloss: 'огромный' }], mwe: [{ from: 0, to: 1, gloss: 'огромный дом' }] } },
    { correction_id: id(3), text_key: 'tk-1', order_index: 1, row_id: 's2', field: 'gloss', expected: L('море'), replacement: L('морская гладь') },
    { correction_id: id(4), text_key: 'tk-1', order_index: 2, row_id: 's3', field: 'gloss', expected: L('дерево'), replacement: L('древо') },
  ] });
  const out = await PC.applyPending({ ldb, jfetch: srv.jfetch, repo: null, ai, device: 'test' });
  assert.deepEqual(srv.receipts.map(r => r[1]), ['applied', 'applied', 'changed', 'applied']);
  assert.equal(out.layer, 2);
  assert.equal(ldb.sentences[0].ru, 'огромный дом');
  const now = await ai.readData({ _v3_sentenceId: 's1', he_niqqud: 'בית גדול', ru: 'огромный дом' });
  assert.deepEqual(now.glosses, [{ gloss: 'дом', wrong_hint: false }, { gloss: 'огромный', wrong_hint: false, manual: true, ai_gloss: 'большой', ai_wrong_hint: true, at: now.glosses[1].at }]);
  assert.deepEqual(now.mwe, [{ from: 0, to: 1, gloss: 'огромный дом' }]);
  assert.equal(now.model, 'gemini', 'the paid entry is kept, only the words changed');
  assert.equal(PC.glossText(now), PC.glossText({ glosses: [{ gloss: 'дом' }, { gloss: 'огромный' }], mwe: [{ from: 0, to: 1, gloss: 'огромный дом' }] }), 'the device now holds what the journal says');
  // the owner's own word stays
  assert.equal((await ai.readData({ _v3_sentenceId: 's2', he_niqqud: 'ים', ru: 'море' })).glosses[0].gloss, 'морюшко');
  // a row without a layer on this device takes the server-verified value
  assert.equal((await ai.readData({ _v3_sentenceId: 's3', he_niqqud: 'עץ', ru: 'дерево' })).glosses[0].gloss, 'древо');
  // undo of a dot word goes back to the AI answer
  const undo = PC.mergeLayer(now, { glosses: [{ gloss: 'дом' }, { gloss: 'большой', wrong_hint: true }], mwe: [] });
  assert.deepEqual(undo.glosses[1], { gloss: 'большой', wrong_hint: true });
});

test('no layer module: gloss changes wait, translations still apply', async () => {
  const ldb = device([['s1', 'ים', 'море']]);
  const srv = fakeServer({ pending: [{ correction_id: id(5), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'gloss', expected: L('море'), replacement: L('гладь') }] });
  const out = await PC.applyPending({ ldb, jfetch: srv.jfetch, repo: null, ai: null });
  assert.equal(out.waiting, 1);
  assert.deepEqual(srv.receipts, []);
});

test('another device replays the applied feed: the layer follows the synced translation, gloss changes land, the cursor moves', async () => {
  // this device got the text by a sync replace: new row ids, the new translation; its layer is under the old content
  const ldb = device([['n1', 'בית גדול', 'огромный дом'], ['n2', 'ים', 'море']]);
  const ai = fakeLayer();
  ai.common.set('בית גדול|большой дом', AIROW);
  ai.common.set('ים|море', { glosses: [{ gloss: 'море' }], mwe: [] });
  const applied = [
    { seq: 4, correction_id: id(1), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'russian', expected: 'большой дом', replacement: 'огромный дом' },
    { seq: 7, correction_id: id(2), text_key: 'tk-1', order_index: 1, row_id: 's2', field: 'gloss', expected: L('море'), replacement: L('морская гладь') },
    { seq: 9, correction_id: id(3), text_key: 'tk-other', order_index: 0, row_id: 'z', field: 'gloss', expected: L('a'), replacement: L('b') },
  ];
  const store = new Map();
  const srv = fakeServer({ applied });
  const store_ = { get: k => store.get(k), set: (k, v) => store.set(k, v) };
  const out = await PC.applyFeed({ ldb, jfetch: srv.jfetch, ai, store: store_ });
  assert.deepEqual({ layer: out.layer, carried: out.carried, seen: out.seen }, { layer: 1, carried: 1, seen: 3 });
  assert.equal(store.get(PC.FEED_KEY), '9');
  assert.equal((await ai.readData({ _v3_sentenceId: 'n1', he_niqqud: 'בית גדול', ru: 'огромный дом' })).glosses[1].gloss, 'большой');
  assert.equal((await ai.readData({ _v3_sentenceId: 'n2', he_niqqud: 'ים', ru: 'море' })).glosses[0].gloss, 'морская гладь');
  const again = await PC.applyFeed({ ldb, jfetch: srv.jfetch, ai, store: store_ });
  assert.equal(again.seen, 0, 'nothing twice');
});

// Assistant corrections review I3: a niqqud change re-keys the row's «В контексте (ИИ)» entry; the paid layer moves with it.
test('the layer moves with a niqqud change', async () => {
  const ldb = device([['s1', 'בית גדול', 'большой дом']]);
  ldb.updateSentence = async (textId, sid, f) => Object.assign(ldb.sentences.find(s => s.id === sid), f);
  const ai = fakeLayer();
  ai.seed('s1', 'בית גדול', 'большой дом', AIROW);
  const srv = fakeServer({ pending: [{ correction_id: id(5), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'hebrew_niqqud', expected: 'בית גדול', replacement: 'בַּיִת גָּדוֹל' }] });
  assert.equal((await PC.applyPending({ ldb, jfetch: srv.jfetch, repo: null, ai, device: 'test' })).applied, 1);
  assert.deepEqual(await ai.readData({ _v3_sentenceId: 's1', he_niqqud: 'בַּיִת גָּדוֹל', ru: 'большой дом' }), AIROW);
});

test('another device moves the layer with a niqqud change it received through the sync', async () => {
  const ldb = device([['s1', 'בַּיִת גָּדוֹל', 'большой дом']]);
  const ai = fakeLayer();
  ai.seed('s1', 'בית גדול', 'большой дом', AIROW);
  const srv = fakeServer({ applied: [{ seq: 1, correction_id: id(6), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'hebrew_niqqud', expected: 'בית גדול', replacement: 'בַּיִת גָּדוֹל' }] });
  const store = new Map();
  const out = await PC.applyFeed({ ldb, jfetch: srv.jfetch, ai, store: { get: k => store.get(k), set: (k, v) => store.set(k, v) } });
  assert.equal(out.carried, 1);
  assert.deepEqual(await ai.readData({ _v3_sentenceId: 's1', he_niqqud: 'בַּיִת גָּדוֹל', ru: 'большой дом' }), AIROW);
});

test('a change already in place (it came with the sync) still moves this device\'s layer', async () => {
  const ldb = device([['s1', 'בית גדול', 'огромный дом']]);
  const ai = fakeLayer();
  ai.seed('s1', 'בית גדול', 'большой дом', AIROW);
  const srv = fakeServer({ pending: [{ correction_id: id(7), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'russian', expected: 'большой дом', replacement: 'огромный дом' }] });
  const out = await PC.applyPending({ ldb, jfetch: srv.jfetch, repo: null, ai, device: 'test' });
  assert.equal(out.noop, 1);
  assert.deepEqual(await ai.readData({ _v3_sentenceId: 's1', he_niqqud: 'בית גדול', ru: 'огромный дом' }), AIROW);
});

// Release B: the assistant sends the new translation and the row's new layer together; either order lands the new layer.
for (const order of [['russian', 'gloss'], ['gloss', 'russian']]) {
  test('the new translation and the new layer of one row, sent ' + order.join(' then '), async () => {
    const ldb = device([['s1', 'בית גדול', 'большой дом']]);
    ldb.updateSentence = async (textId, sid, f) => Object.assign(ldb.sentences.find(s => s.id === sid), f);
    const ai = fakeLayer();
    ai.seed('s1', 'בית גדול', 'большой дом', AIROW);
    const NEW = { glosses: [{ gloss: 'здание' }, { gloss: 'огромное' }], mwe: [] };
    const ch = {
      russian: { correction_id: id(11), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'russian', expected: 'большой дом', replacement: 'огромное здание' },
      gloss: { correction_id: id(12), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'gloss', expected: { glosses: [{ gloss: 'дом' }, { gloss: 'большой', wrong_hint: true }], mwe: [] }, replacement: NEW },
    };
    const srv = fakeServer({ pending: order.map(f => ch[f]) });
    const out = await PC.applyPending({ ldb, jfetch: srv.jfetch, repo: null, ai, device: 'test' });
    assert.equal(out.applied, 2);
    const now = await ai.readData({ _v3_sentenceId: 's1', he_niqqud: 'בית גדול', ru: 'огромное здание' });
    assert.deepEqual(now.glosses.map(g => g.gloss), ['здание', 'огромное']);
    // the other device: the text came with the sync, the feed replays both
    const ldb2 = device([['s1', 'בית גדול', 'огромное здание']]);
    const ai2 = fakeLayer();
    ai2.seed('s1', 'בית גדול', 'большой дом', AIROW);
    const store = new Map();
    const srv2 = fakeServer({ applied: order.map((f, k) => ({ seq: k + 1, ...ch[f] })) });
    await PC.applyFeed({ ldb: ldb2, jfetch: srv2.jfetch, ai: ai2, store: { get: k => store.get(k), set: (k, v) => store.set(k, v) } });
    const there = await ai2.readData({ _v3_sentenceId: 's1', he_niqqud: 'בית גדול', ru: 'огромное здание' });
    assert.deepEqual(there.glosses.map(g => g.gloss), ['здание', 'огромное']);
  });
}

// Owner 2026-12-11: a row without the layer may get one by a correction (the assistant's material had a row whose
// layer was refused at the build). The server takes expected null as "no layer here", the device writes the new
// layer as the assistant's own (not the person's), and undoing it removes the layer again.
test('server: a layer is added where the row has none; a layer expected where there is none is still refused', async t => {
  const cache = new Map([['בית גדול|большой дом', L('дом', 'большой')]]);
  const { pc } = await server(t, cache);
  const r = await pc.apply(DOT, batch([
    { order_index: 1, field: 'gloss', expected: null, replacement: L('море') },
    { order_index: 0, field: 'gloss', expected: null, replacement: L('дом', 'огромный') },
  ]), { idempotencyKey: 'add' });
  assert.deepEqual(r.results.map(x => x.status + ':' + (x.code || '')), ['pending:', 'rejected:CORRECTION_EXPECTED_MISMATCH']);
  const bad = await pc.apply({ id: 'e2', kind: 'editor' }, batch([{ order_index: 1, field: 'gloss', expected: L('волна'), replacement: L('море', 'x') }]), { idempotencyKey: 'bad' });
  assert.equal(bad.results[0].code, 'PERSONAL_ROW_PENDING');
  const [p] = await pc.pending();
  assert.equal(p.expected, null); assert.deepEqual(p.replacement, L('море'));
  await pc.receipt(p.correction_id, { result: 'applied' });
  assert.deepEqual((await pc.text('tk-1')).rows[1].context_ai, L('море'));
  // undoing the addition asks the device to remove the layer
  const back = await pc.rollback(DOT, { batchId: r.batch_id });
  assert.deepEqual(back.results.map(x => [x.status, x.after]), [['pending', null]]);
  const [rev] = await pc.pending();
  assert.equal(rev.reverse, true); assert.equal(rev.replacement, null); assert.deepEqual(rev.expected, L('море'));
  await pc.receipt(rev.correction_id, { result: 'applied' });
  assert.equal((await pc.text('tk-1')).rows[1].context_ai, null);
  // the other devices replay the removal too: the feed says it is an undo
  const feed = await pc.applied({ after: 0 });
  assert.deepEqual(feed.map(f => [f.replacement === null, f.reverse]), [[true, true]], 'the undone addition leaves only its undo in the feed');
  assert.equal(PC.accepted(feed[0]), true);
});

test('device: an added layer is written as the assistant\'s, a row that has a layer by now keeps it, undo removes it', async () => {
  const ldb = device([['s1', 'בית גדול', 'большой дом'], ['s2', 'ים', 'море']]);
  const ai = fakeLayer();
  ai.seed('s1', 'בית גדול', 'большой дом', L('дом', 'свой'));
  const srv = fakeServer({ pending: [
    { correction_id: id(1), text_key: 'tk-1', order_index: 1, row_id: 's2', field: 'gloss', expected: null, replacement: L('море') },
    { correction_id: id(2), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'gloss', expected: null, replacement: L('дом', 'огромный') },
  ] });
  const out = await PC.applyPending({ ldb, jfetch: srv.jfetch, repo: null, ai, device: 'test' });
  assert.deepEqual(srv.receipts.map(r => r[1]), ['applied', 'changed']);
  assert.equal(out.layer, 1);
  const added = await ai.readData({ _v3_sentenceId: 's2', he_niqqud: 'ים', ru: 'море' });
  assert.deepEqual(added.glosses, [{ gloss: 'море' }]);
  assert.equal(added.model, 'assistant');
  assert.equal((await ai.readData({ _v3_sentenceId: 's1', he_niqqud: 'בית גדול', ru: 'большой дом' })).glosses[1].gloss, 'свой');
  const undo = fakeServer({ pending: [{ correction_id: id(3), text_key: 'tk-1', order_index: 1, row_id: 's2', field: 'gloss', expected: L('море'), replacement: null, reverse: true }] });
  await PC.applyPending({ ldb, jfetch: undo.jfetch, repo: null, ai, device: 'test' });
  assert.deepEqual(undo.receipts.map(r => r[1]), ['applied']);
  assert.equal(await ai.readData({ _v3_sentenceId: 's2', he_niqqud: 'ים', ru: 'море' }), null);
  // undo on a row whose layer the person changed meanwhile keeps theirs
  ai.seed('s2', 'ים', 'море', L('морюшко'));
  const late = fakeServer({ pending: [{ correction_id: id(4), text_key: 'tk-1', order_index: 1, row_id: 's2', field: 'gloss', expected: L('море'), replacement: null, reverse: true }] });
  await PC.applyPending({ ldb, jfetch: late.jfetch, repo: null, ai, device: 'test' });
  assert.deepEqual(late.receipts.map(r => r[1]), ['changed']);
});
