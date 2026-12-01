'use strict';
// dot-editor corrections, Reading Room side (spec 2026-12-01-dot-corrections §6.3): a corrected public lesson updates
// the learner's copy of the older snapshot in place.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const initSqlJs = require('sql.js');
const M = require('../public/js/corpus-materialize.js');
const source = fs.readFileSync(require('node:path').join(__dirname, '../public/db/local-db.js'), 'utf8');
let SQL;
test.before(async () => { SQL = await initSqlJs(); });

async function localDb() {
  const db = new SQL.Database();
  const { MIGRATIONS } = await import('../public/db/migrations.js');
  for (const migration of MIGRATIONS) db.run(migration);
  db.run('PRAGMA foreign_keys=ON');
  const q = async (sql, params = []) => { const stmt = db.prepare(sql), rows = []; try { stmt.bind(params); while (stmt.step()) rows.push(stmt.getAsObject()); } finally { stmt.free(); } return rows; };
  const r = async (sql, params = []) => { db.run(sql, params); };
  const x = async sql => { db.run(sql); };
  class DbUnavailableError extends Error { constructor(code) { super(code); this.code = code; } }
  const context = vm.createContext({ q, r, x, DbUnavailableError });
  const start = source.indexOf('export async function rebasePublicText(');
  vm.runInContext(source.slice(start, source.indexOf('// B+C: a repeated local media import', start)).replaceAll('export ', ''), context);
  return { db, q, rebasePublicText: context.rebasePublicText };
}
function seed(h) {
  h.db.run("INSERT INTO texts(id,text_key,title,source_text,source_meta_json) VALUES ('t1','pub:s:w:old','Урок','שלום שלום','{\"v\":1}')");
  h.db.run("INSERT INTO sentences(id,text_id,order_index,he_plain,ru) VALUES ('s0','t1',0,'שלום','по его оценке, нет'),('s1','t1',1,'שלום','мой перевод'),('s2','t1',2,'שלום','без правки')");
  h.db.run("INSERT INTO text_progress(text_id) VALUES ('t1')");
}

test('rebases in place; learner edit wins', async () => {
  const h = await localDb(); seed(h);
  const out = await h.rebasePublicText('t1', { fromTextKey: 'pub:s:w:old', textKey: 'pub:s:w:new', title: 'Урок', sourceMetaJson: '{"v":2}',
    rowChanges: [{ order_index: 0, field: 'russian', from: 'по его оценке, нет', to: 'нет' }, { order_index: 1, field: 'russian', from: 'опубликованный', to: 'исправленный' }] });
  assert.deepEqual({ ...out }, { updated: 1, kept: 1 });
  const rows = await h.q('SELECT id,ru FROM sentences WHERE text_id=? ORDER BY order_index', ['t1']);
  assert.deepEqual(rows.map(r => r.ru), ['нет', 'мой перевод', 'без правки']);
  assert.deepEqual(rows.map(r => r.id), ['s0', 's1', 's2']);
  const t = (await h.q('SELECT id,text_key,source_meta_json FROM texts'))[0];
  assert.deepEqual([t.id, t.text_key, t.source_meta_json], ['t1', 'pub:s:w:new', '{"v":2}']);
  await h.rebasePublicText('t1', { fromTextKey: 'pub:s:w:new', textKey: 'pub:s:w:newer', topic: 'Новое описание', tagsJson: '["a"]', rowChanges: [] });
  const t2 = (await h.q('SELECT topic,tags_json FROM texts'))[0];
  assert.deepEqual([t2.topic, t2.tags_json], ['Новое описание', '["a"]']);
  assert.equal((await h.q('SELECT COUNT(*) n FROM text_progress WHERE text_id=?', ['t1']))[0].n, 1);
});

test('a copy that no longer carries the older key is refused, nothing changes', async () => {
  const h = await localDb(); seed(h);
  await assert.rejects(h.rebasePublicText('t1', { fromTextKey: 'pub:s:w:other', textKey: 'pub:s:w:new', rowChanges: [{ order_index: 0, field: 'russian', from: 'по его оценке, нет', to: 'нет' }] }), /DB_TEXT_CHANGED/);
  assert.equal((await h.q('SELECT ru FROM sentences WHERE id=?', ['s0']))[0].ru, 'по его оценке, нет');
});

// ensurePublicWork with continuity
const OLD = 'a'.repeat(64), MID = 'b'.repeat(64), NEW = 'c'.repeat(64);
const Adapter = { localTextKey: (slug, w, s) => 'pub:' + slug + ':' + w + ':' + s, prepareImportBundle: () => ({ library: { texts: [{ text_key: 'k', title: 'T', source_meta: { v: 2 }, word_gloss_ai_layer: { schema: 'word-gloss-ai-layer-v1', rows: [] } }] } }) };
function fakeDb(keys) {
  const map = new Map(Object.entries(keys)), calls = { rebase: [], imported: 0 };
  return { calls,
    dbQuery: async (_sql, [key]) => (map.has(key) ? [{ id: map.get(key) }] : []),
    rebasePublicText: async (id, args) => { calls.rebase.push([id, args]); map.delete(args.fromTextKey); map.set(args.textKey, id); return { updated: 1, kept: 0 }; },
    getSentences: async () => [],
    importBundle: async () => { calls.imported++; map.set('pub:s:w:' + NEW, 'fresh'); } };
}
const fetchWith = payload => async () => ({ ok: true, status: 200, json: async () => payload });
const payload = preds => ({ item: { snapshot_sha256: NEW }, continuity: { predecessors: preds } });

test('rebases older copy in place', async () => {
  const db = fakeDb({ ['pub:s:w:' + OLD]: 'mine' });
  const changes = [{ order_index: 0, field: 'russian', from: 'x', to: 'y' }];
  const r = await M.ensurePublicWork('s', { public_work_id: 'w', snapshot_sha256: NEW }, { db, Adapter, fetch: fetchWith(payload([{ snapshot_sha256: OLD, changes }])) });
  assert.deepEqual(r, { localId: 'mine', imported: false, rebased: true });
  assert.equal(db.calls.imported, 0);
  assert.deepEqual(db.calls.rebase[0], ['mine', { fromTextKey: 'pub:s:w:' + OLD, textKey: 'pub:s:w:' + NEW, title: 'T', topic: null, tagsJson: null, sourceMetaJson: '{"v":2}', rowChanges: changes }]);
});

test('a concurrent open that already rebased the copy is reused, not an error', async () => {
  const db = fakeDb({ ['pub:s:w:' + OLD]: 'mine' });
  db.rebasePublicText = async () => { db.dbQuery = async (_s, [key]) => (key === 'pub:s:w:' + NEW ? [{ id: 'mine' }] : []); throw Object.assign(new Error('DB_TEXT_CHANGED'), { code: 'DB_TEXT_CHANGED' }); };
  const r = await M.ensurePublicWork('s', { public_work_id: 'w', snapshot_sha256: NEW }, { db, Adapter, fetch: fetchWith(payload([{ snapshot_sha256: OLD, changes: [] }])) });
  assert.deepEqual(r, { localId: 'mine', imported: false, rebased: true });
});

test('two-hop: the copy of the oldest snapshot gets the composed changes', async () => {
  const db = fakeDb({ ['pub:s:w:' + OLD]: 'mine' });
  const composed = [{ order_index: 0, field: 'russian', from: 'orig', to: 'final' }];
  await M.ensurePublicWork('s', { public_work_id: 'w', snapshot_sha256: NEW }, { db, Adapter,
    fetch: fetchWith(payload([{ snapshot_sha256: MID, changes: [{ order_index: 0, field: 'russian', from: 'mid', to: 'final' }] }, { snapshot_sha256: OLD, changes: composed }])) });
  assert.deepEqual(db.calls.rebase[0][1].rowChanges, composed);
});

test('no predecessor on the device → import as before', async () => {
  const db = fakeDb({});
  const r = await M.ensurePublicWork('s', { public_work_id: 'w', snapshot_sha256: NEW }, { db, Adapter, fetch: fetchWith(payload([{ snapshot_sha256: OLD, changes: [] }])) });
  assert.equal(db.calls.imported, 1); assert.equal(db.calls.rebase.length, 0); assert.equal(r.localId, 'fresh');
});

test('a «В контексте (ИИ)» row the publication no longer has is dropped from the device; a kept row is rewritten', async () => {
  const db = fakeDb({ ['pub:s:w:' + OLD]: 'mine' });
  const calls = { remember: 0, forget: null };
  const WordGlossAI = { remember: async () => { calls.remember++; return {}; }, forgetImported: async (rows) => { calls.forget = rows; return rows.length; } };
  const AdapterWithRow = { ...Adapter, prepareImportBundle: () => ({ library: { texts: [{ text_key: 'k', title: 'T', source_meta: { v: 2 },
    word_gloss_ai_layer: { schema: 'word-gloss-ai-layer-v1', rows: [{ order_index: 3, key: 'k:1', glosses: [{ gloss: 'a' }], mwe: [] }] } }] } }) };
  const changes = [{ order_index: 2, field: 'gloss', from: '{"glosses":[]}', to: '' }, { order_index: 3, field: 'gloss', from: '', to: '{"glosses":[]}' }];
  await M.ensurePublicWork('s', { public_work_id: 'w', snapshot_sha256: NEW }, { db, Adapter: AdapterWithRow, WordGlossAI, fetch: fetchWith(payload([{ snapshot_sha256: OLD, changes }])) });
  assert.equal(calls.remember, 1);
  assert.deepEqual(calls.forget, [2], 'only the row the layer lost');
});
