'use strict';
// Assistant corrections, release A (plan docs/superpowers/plans/2026-12-11-assistant-corrections.md, Task 1): the journal of
// personal corrections serves every person, each in a corpus of their own; the assistant may change more fields than dot.
const test = require('node:test'), assert = require('node:assert/strict');
const { openDb } = require('./helpers/newsDb.cjs');
const { createPersonalCorrections, corpusOf } = require('../lib/personalCorrections');

const OWNER = 'owner-1';
function copy(title, rows) {
  return JSON.stringify({ schema_version: 1, texts: [{ title, rows: rows.map((r, i) => ({ row_id: 's' + i, order_index: i, hebrew_plain: r.he, hebrew_niqqud: r.nq || r.he,
    russian: r.ru, translit: r.tr || 'shalom', translit_ru: r.trr || 'шалом' })) }] });
}
async function setup(t) {
  const db = await openDb(['105_publication_corrections.sql']);
  t.after(() => new Promise(r => db.close(r)));
  const store = { [OWNER]: new Map([['tk-1', copy('Владельца', [{ he: 'שלום', ru: 'привет' }])]]),
    ua: new Map([['tk-1', copy('Мой', [{ he: 'שלום', ru: 'мир' }, { he: 'בית גדול', ru: 'большой дом', nq: 'בַּיִת גָּדוֹל' }])]]),
    ub: new Map([['tk-b', copy('Чужой', [{ he: 'ים', ru: 'море' }])]]) };
  const artifacts = {
    listWithMeta: async uid => [...(store[uid] || new Map()).keys()].map(k => ({ artifact_key: k, updated_at: '2026-12-01', title: 't', rows_count: 1 })),
    get: async (uid, key) => store[uid] && store[uid].has(key) ? { artifact_key: key, payload_json: store[uid].get(key), updated_at: '2026-12-01' } : null,
    payloadJsonFor: async row => row.payload_json,
  };
  return createPersonalCorrections({ db, artifacts, ownerId: async () => OWNER });
}
const AS = { id: 'assistant:ao_1', kind: 'assistant' };
const one = (key, changes) => ({ batch: { label: 'Ассистент' }, targets: [{ text_key: key, changes }] });
const ALL = ['russian', 'hebrew_niqqud', 'translit', 'translit_ru'];

test('corpusOf: the owner keeps the personal corpus, everyone else has one of their own', async () => {
  assert.equal(corpusOf('u1', 'owner-1'), 'personal:u1');
  assert.equal(corpusOf('owner-1', 'owner-1'), 'personal');
});

test('each person sees, settles and rolls back only their own corrections', async t => {
  const pc = await setup(t);
  const a = await pc.forUser('ua'), b = await pc.forUser('ub'), o = await pc.forUser(OWNER);
  assert.equal(o, pc, 'the owner is served by the same journal as before');
  const r = await a.apply(AS, one('tk-1', [{ order_index: 0, expected: 'мир', replacement: 'мир вам' }]), { idempotencyKey: 'k', source: 'assistant' });
  assert.equal(r.pending, 1);
  assert.equal((await a.pending()).length, 1);
  assert.deepEqual(await b.pending(), []);
  assert.deepEqual(await pc.pending(), [], 'the owner does not see another person\'s change');
  const id = r.results[0].correction_id;
  await assert.rejects(b.receipt(id, { result: 'applied' }), /CORRECTION_NOT_FOUND/);
  await assert.rejects(b.rollback(AS, { correctionId: id }), /CORRECTION_NOT_FOUND/);
  assert.equal(await b.owns({ correctionId: id }), false);
  assert.equal((await b.apply(AS, one('tk-1', [{ order_index: 0, expected: 'мир', replacement: 'x' }]), { idempotencyKey: 'k' })).results[0].code,
    'PERSONAL_TEXT_NOT_FOUND', 'the same key in another library is not reachable, and the same idempotency key is not a shared batch');
  assert.equal((await a.list()).length, 1);
  assert.ok((await b.list()).every(x => x.corrections.every(c => c.corpus_id === 'personal:ub')), 'another journal never lists this person\'s rows');
});

test('the assistant may change niqqud and both transliterations; dot\'s default fields are unchanged', async t => {
  const pc = await setup(t);
  const a = await pc.forUser('ua');
  const r = await a.apply(AS, one('tk-1', [
    { order_index: 1, field: 'hebrew_niqqud', expected: 'בַּיִת גָּדוֹל', replacement: 'בַּיִת גָּדֹל' },
    { order_index: 0, field: 'hebrew_niqqud', expected: 'שלום', replacement: 'שָׁלוֹם עוֹלָם' },
    { order_index: 0, field: 'translit', expected: 'shalom', replacement: 'shalóm' },
    { order_index: 1, field: 'translit_ru', expected: 'шалом', replacement: 'ба́йит гадо́ль' },
    { order_index: 1, field: 'translit', expected: 'shalom', replacement: 'בית' },
    { order_index: 1, field: 'english', expected: '', replacement: 'big house' },
  ]), { idempotencyKey: 'n', source: 'assistant', fields: ALL });
  assert.deepEqual(r.results.map(x => x.status + ':' + (x.code || '')), ['pending:', 'rejected:CORRECTION_NIQQUD_TEXT_MISMATCH', 'pending:', 'pending:',
    'rejected:CORRECTION_REPLACEMENT_INVALID', 'rejected:CORRECTION_FIELD_UNSUPPORTED']);
  assert.deepEqual((await a.pending()).map(c => [c.order_index, c.field, c.expected, c.replacement]),
    [[1, 'hebrew_niqqud', 'בַּיִת גָּדוֹל', 'בַּיִת גָּדֹל'], [0, 'translit', 'shalom', 'shalóm'], [1, 'translit_ru', 'шалом', 'ба́йит гадо́ль']]);
  const dot = await pc.apply({ id: 'ed', kind: 'editor' }, one('tk-1', [{ order_index: 0, field: 'translit', expected: 'shalom', replacement: 'x' }]), { idempotencyKey: 'd' });
  assert.equal(dot.results[0].code, 'CORRECTION_FIELD_UNSUPPORTED', 'dot keeps russian and gloss only');
});

test('device routes serve every signed-in person from their own journal', async t => {
  const { installDeviceRoutes } = require('../lib/personalCorrections');
  const pc = await setup(t);
  const a = await pc.forUser('ua');
  await a.apply(AS, one('tk-1', [{ order_index: 0, expected: 'мир', replacement: 'мир вам' }]), { idempotencyKey: 'r' });
  const routes = {};
  const app = { get: (path, ...h) => { routes['GET ' + path] = h[h.length - 1]; }, post: (path, ...h) => { routes['POST ' + path] = h[h.length - 1]; } };
  let who = null;
  installDeviceRoutes(app, { api: () => pc, requireUser: async (req, res, policy = 'trusted') => (!who ? (res.status(401).json({ ok: false }), null)
    : policy !== 'account' && !['owner', 'member'].includes(who.role) ? (res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' }), null) : { user: who }), requireCsrf: () => true });
  const call = async (key, req = {}) => {
    const out = {}; const res = { set() {}, status(c) { out.status = c; return res; }, json(j) { out.json = j; out.status = out.status || 200; } };
    await routes[key]({ query: {}, params: {}, body: {}, ...req }, res); return out;
  };
  assert.equal((await call('GET /api/personal-corrections/pending')).status, 401);
  who = { id: 'ua', role: 'learner' };
  const mine = await call('GET /api/personal-corrections/pending');
  assert.equal(mine.status, 200);
  assert.equal(mine.json.pending.length, 1);
  who = { id: 'ub', role: 'learner' };
  assert.deepEqual((await call('GET /api/personal-corrections/pending')).json.pending, []);
  const stranger = await call('POST /api/personal-corrections/:id/receipt', { params: { id: mine.json.pending[0].correction_id }, body: { result: 'applied' } });
  assert.equal(stranger.status, 404);
});

test('rolling back an applied niqqud or transliteration change journals the reverse change', async t => {
  const db = await openDb(['105_publication_corrections.sql']);
  t.after(() => new Promise(r => db.close(r)));
  let payload = copy('Мой', [{ he: 'בית', ru: 'дом', nq: 'בית', tr: 'bayt' }]);
  const artifacts = { listWithMeta: async () => [{ artifact_key: 'tk-1', updated_at: 'x', title: 't', rows_count: 1 }],
    get: async (uid, key) => uid === 'ua' && key === 'tk-1' ? { artifact_key: key, payload_json: payload, updated_at: 'x' } : null, payloadJsonFor: async row => row.payload_json };
  const a = await createPersonalCorrections({ db, artifacts, ownerId: async () => OWNER }).forUser('ua');
  const r = await a.apply(AS, one('tk-1', [{ order_index: 0, field: 'hebrew_niqqud', expected: 'בית', replacement: 'בַּיִת' }, { order_index: 0, field: 'translit', expected: 'bayt', replacement: 'báyit' }]),
    { idempotencyKey: 'k1', source: 'assistant', fields: ALL });
  assert.equal(r.pending, 2);
  for (const c of r.results) await a.receipt(c.correction_id, { result: 'applied' });
  payload = copy('Мой', [{ he: 'בית', ru: 'дом', nq: 'בַּיִת', tr: 'báyit' }]);   // the device synced the corrected row
  const back = await a.rollback({ id: 'ua', kind: 'person' }, { batchId: r.batch_id }, { source: 'owner' });
  assert.deepEqual(back.results.map(x => [x.field, x.status, x.after]), [['hebrew_niqqud', 'pending', 'בית'], ['translit', 'pending', 'bayt']]);
});

test('niqqud points the same letters: a vowel letter may drop out, never appear or change', async () => {
  const { sameLetters } = require('../lib/personalCorrections');
  assert.equal(sameLetters('בית גדול', 'בַּיִת גָּדֹל'), true, 'ktiv haser: ו dropped');
  assert.equal(sameLetters('סיפור', 'סִפּוּר'), true);
  assert.equal(sameLetters('בית-ספר', 'בֵּית־סֵפֶר'), true, 'maqaf and hyphen');
  assert.equal(sameLetters('‏שלום', 'שָׁלוֹם‎'), true, 'bidi marks');
  assert.equal(sameLetters('שבת', 'שַׁבָּת'), true, 'presentation forms');
  assert.equal(sameLetters('ספר', 'סִפּוּר'), false, 'sefer → sipur: a new ו');
  assert.equal(sameLetters('שיר', 'שׁוֹר'), false, 'shir → shor: a vowel letter changed');
  assert.equal(sameLetters('שר', 'שִׁיר'), false, 'sar → shir: a new י');
  assert.equal(sameLetters('ים', 'יָם הַגָּדוֹל'), false, 'a word added');
});
