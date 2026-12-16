'use strict';
// Live corrections, phase 4: the owner's personal materials (docs/superpowers/plans/2026-12-02-live-corpora-p4-personal.md).
const test = require('node:test'), assert = require('node:assert/strict');
const { openDb } = require('./helpers/newsDb.cjs');
const { createPersonalCorrections, normalize } = require('../lib/personalCorrections');
const PC = require('../public/js/personal-corrections.js');
const initSqlJs = require('sql.js');
const Core = require('../public/js/material-revision-core.js');
const Repository = require('../public/js/material-revision-repository.js');

const OWNER = 'owner-1';
function cloudCopy(rows) {
  return JSON.stringify({ schema_version: 1, texts: [{ title: 'Мой текст', text_key: 'tk-1', rows: rows.map((r, i) => ({ row_id: 's' + (i + 1), order_index: i, hebrew_plain: r[0], hebrew_niqqud: r[0], russian: r[1] })) }] });
}
async function setup(t, rows = [['שלום', 'привет'], ['בית', 'дом'], ['ים', 'море']]) {
  const db = await openDb(['105_publication_corrections.sql']);
  t.after(() => new Promise(r => db.close(r)));
  const store = new Map([['tk-1', { payload_json: cloudCopy(rows), updated_at: '2026-12-01T00:00:00Z' }]]);
  const reads = [];
  const artifacts = {
    listWithMeta: async uid => { reads.push(uid); return [...store].map(([k, v]) => ({ artifact_key: k, updated_at: v.updated_at, title: 'Мой текст', rows_count: rows.length })).concat([{ artifact_key: '__state__', updated_at: 'x' }]); },
    get: async (uid, key) => { reads.push(uid); return store.has(key) ? { artifact_key: key, ...store.get(key) } : null; },
    payloadJsonFor: async row => row.payload_json,
  };
  const pc = createPersonalCorrections({ db, artifacts, ownerId: async () => OWNER });
  return { db, pc, store, reads, setCloud: r => store.set('tk-1', { payload_json: cloudCopy(r), updated_at: '2026-12-02T00:00:00Z' }) };
}
const DOT = { id: 'ed', kind: 'editor' };
const batch = changes => ({ batch: { label: 'личное' }, targets: [{ text_key: 'tk-1', changes }] });

test('dot reads only the owner library; a valid change waits for the device, invalid ones are rejected at once', async t => {
  const { pc, reads } = await setup(t);
  const list = await pc.texts();
  assert.deepEqual(list.map(x => x.text_key), ['tk-1'], 'the state bundle is not a text');
  const text = await pc.text('tk-1');
  assert.deepEqual(text.rows.map(r => [r.row_id, r.order_index, r.russian]), [['s1', 0, 'привет'], ['s2', 1, 'дом'], ['s3', 2, 'море']]);
  assert.ok(reads.every(u => u === OWNER));
  const r = await pc.apply(DOT, batch([
    { order_index: 0, expected: 'привет', replacement: 'здравствуй' },
    { order_index: 1, expected: 'дома', replacement: 'жильё' },
    { order_index: 9, expected: 'x', replacement: 'y' },
    { order_index: 2, expected: 'море', replacement: 'a\nb' },
    { order_index: 2, field: 'hebrew_niqqud', expected: 'ים', replacement: 'יָם' },
  ]), { idempotencyKey: 'a' });
  assert.deepEqual(r.results.map(x => x.status + ':' + (x.code || '')), ['pending:', 'rejected:CORRECTION_EXPECTED_MISMATCH', 'rejected:PERSONAL_ROW_NOT_FOUND', 'rejected:CORRECTION_REPLACEMENT_INVALID', 'rejected:CORRECTION_FIELD_UNSUPPORTED']);
  assert.equal(r.pending, 1);
  const again = await pc.apply(DOT, batch([{ order_index: 0, expected: 'привет', replacement: 'салют' }]), { idempotencyKey: 'b' });
  assert.equal(again.results[0].code, 'PERSONAL_ROW_PENDING', 'one waiting change per row');
  const same = await pc.apply(DOT, batch([{ order_index: 0, expected: 'привет', replacement: 'здравствуй' }]), { idempotencyKey: 'a' });
  assert.equal(same.batch_id, r.batch_id, 'idempotent');
  const missing = await pc.apply(DOT, { batch: { label: 'x' }, targets: [{ text_key: 'nope', changes: [{ order_index: 0, expected: 'a', replacement: 'b' }] }] }, { idempotencyKey: 'c' });
  assert.equal(missing.results[0].code, 'PERSONAL_TEXT_NOT_FOUND');
  assert.deepEqual(await pc.pending(), [{ correction_id: r.results[0].correction_id, text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'russian', expected: 'привет', replacement: 'здравствуй', reverse: false }]);
  assert.throws(() => normalize({ batch: { label: 'x' }, targets: [{ text_key: 'bad key!', changes: [] }] }), /PUBLICATION_INPUT_INVALID/);
});

test('receipts settle the journal; rollback withdraws a waiting change and reverses an applied one through the device', async t => {
  const { pc, setCloud } = await setup(t);
  const a = await pc.apply(DOT, batch([{ order_index: 0, expected: 'привет', replacement: 'здравствуй' }, { order_index: 1, expected: 'дом', replacement: 'жилище' }]), { idempotencyKey: 'a' });
  const [c0, c1] = a.results.map(x => x.correction_id);
  assert.deepEqual(await pc.receipt(c0, { result: 'applied', device: 'room' }), { ok: true, status: 'applied' });
  assert.deepEqual(await pc.receipt(c0, { result: 'applied' }), { ok: true, status: 'applied', withdrawn: false }, 'a repeated receipt changes nothing');
  await assert.rejects(pc.receipt(c1, { result: 'bogus' }), /PUBLICATION_INPUT_INVALID/);
  // row 1 still waits: rolling back the batch withdraws it and reverses row 0 (the cloud copy has the device's text now)
  setCloud([['שלום', 'здравствуй'], ['בית', 'дом'], ['ים', 'море']]);
  const back = await pc.rollback(DOT, { batchId: a.batch_id });
  assert.equal(back.withdrawn, 1);
  assert.deepEqual(back.results.map(x => [x.order_index, x.status, x.before, x.after]), [[0, 'pending', 'здравствуй', 'привет']]);
  assert.deepEqual(await pc.receipt(c1, { result: 'applied' }), { ok: true, status: 'rolled_back', withdrawn: true }, 'a device that applied a withdrawn change hears it');
  const reverse = (await pc.pending())[0];
  assert.equal(reverse.expected, 'здравствуй');
  await pc.receipt(reverse.correction_id, { result: 'applied' });
  const journal = await pc.list();
  const original = journal.find(b => b.batch_id === a.batch_id);
  assert.deepEqual(original.corrections.map(c => c.status), ['rolled_back', 'rolled_back']);
  assert.ok(await pc.owns({ batchId: a.batch_id }));
  assert.equal(await pc.owns({ batchId: 'pcb_nothing' }), false);
  // the owner's own text wins
  const b = await pc.apply(DOT, batch([{ order_index: 2, expected: 'море', replacement: 'морской простор' }]), { idempotencyKey: 'd' });
  assert.deepEqual(await pc.receipt(b.results[0].correction_id, { result: 'changed' }), { ok: true, status: 'rejected' });
  assert.equal((await pc.list()).find(x => x.batch_id === b.batch_id).corrections[0].reject_code, 'PERSONAL_ROW_CHANGED');
});

// ── device ──
function fakeServer(pending) {
  const receipts = [], withdrawn = new Set();
  return { receipts, withdrawn, jfetch: async (method, path, body) => {
    if (method === 'GET' && path === '/api/personal-corrections/pending') return { status: 200, json: { ok: true, pending } };
    const m = /^\/api\/personal-corrections\/(pcr_[a-f0-9]{24})\/receipt$/.exec(path);
    if (method === 'POST' && m) { receipts.push([m[1], body.result]); return { status: 200, json: withdrawn.has(m[1]) ? { ok: true, status: 'rolled_back', withdrawn: true } : { ok: true, status: body.result } }; }
    return { status: 404, json: null };
  } };
}
const id = n => 'pcr_' + String(n).repeat(24).slice(0, 24);
async function device() {
  const SQL = await initSqlJs(), db = new SQL.Database();
  db.run(`CREATE TABLE texts(id TEXT PRIMARY KEY, text_key TEXT, source_meta_json TEXT, updated_at TEXT);
    CREATE TABLE sentences(id TEXT PRIMARY KEY, text_id TEXT NOT NULL, order_index INTEGER NOT NULL, he_plain TEXT, he_niqqud TEXT, translit TEXT, translit_ru TEXT, ru TEXT,
      meta_json TEXT, edit_meta_json TEXT, translation_provider TEXT, translation_meta_json TEXT, created_at TEXT, UNIQUE(text_id, order_index));
    CREATE TABLE studio_media_packages(package_id TEXT PRIMARY KEY);
    CREATE TABLE studio_caption_revisions(revision_id TEXT PRIMARY KEY, canonical_sha256 TEXT);
    CREATE TABLE studio_text_media_bindings(text_id TEXT PRIMARY KEY, package_id TEXT, revision_id TEXT, revision_sha256 TEXT, mapping_json TEXT);`);
  const migrations = await import('../public/db/migrations.js');
  db.run(migrations.MIGRATIONS[45]);
  const rows = (sql, p = []) => { const s = db.prepare(sql); s.bind(p); const out = []; while (s.step()) out.push(s.getAsObject()); s.free(); return out; };
  const adapter = { dbQuery: async (sql, p) => rows(sql, p), dbRun: async (sql, p) => { const s = db.prepare(sql); s.run(p || []); s.free(); return { changes: db.getRowsModified() }; }, execRaw: async sql => db.run(sql) };
  db.run("INSERT INTO texts VALUES ('t1','tk-1','{}','2026-12-01T00:00:00Z'),('t2','tk-2','{}','2026-12-01T00:00:00Z')");
  db.run("INSERT INTO sentences(id,text_id,order_index,he_plain,he_niqqud,ru) VALUES ('s1','t1',0,'שלום','שלום','привет'),('s2','t1',1,'בית','בית','мой дом'),('s3','t1',2,'ים','ים','море'),('m1','t2',0,'ספר','ספר','книга'),('m2','t2',1,'עט','עט','ручка')");
  const ldb = { ...adapter, updateSentence: async (textId, sid, f) => { await adapter.dbRun('UPDATE sentences SET ru=? WHERE id=? AND text_id=?', [f.ru, sid, textId]); await adapter.dbRun('UPDATE texts SET updated_at=? WHERE id=?', [new Date().toISOString(), textId]); } };
  return { rows, ldb, repo: Repository.createRepository(adapter, Core) };
}

test('the device applies waiting changes: the owner text wins, a missing text waits, a withdrawn change is put back', async () => {
  const d = await device();
  const pending = [
    { correction_id: id(1), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'russian', expected: 'привет', replacement: 'здравствуй' },
    { correction_id: id(2), text_key: 'tk-1', order_index: 1, row_id: 's2', field: 'russian', expected: 'дом', replacement: 'жилище' },
    { correction_id: id(3), text_key: 'tk-1', order_index: 2, row_id: 'gone', field: 'russian', expected: 'море', replacement: 'море' },
    { correction_id: id(4), text_key: 'tk-1', order_index: 7, row_id: 'gone', field: 'russian', expected: 'x', replacement: 'y' },
    { correction_id: id(5), text_key: 'tk-elsewhere', order_index: 0, row_id: 'z', field: 'russian', expected: 'a', replacement: 'b' },
  ];
  const srv = fakeServer(pending);
  const out = await PC.applyPending({ ldb: d.ldb, jfetch: srv.jfetch, repo: d.repo, device: 'test' });
  assert.deepEqual({ applied: out.applied, noop: out.noop, changed: out.changed, missing: out.missing, waiting: out.waiting }, { applied: 1, noop: 1, changed: 1, missing: 1, waiting: 1 });
  assert.deepEqual(d.rows("SELECT ru FROM sentences WHERE text_id='t1' ORDER BY order_index").map(r => r.ru), ['здравствуй', 'мой дом', 'море']);
  assert.notEqual(d.rows("SELECT updated_at FROM texts WHERE id='t1'")[0].updated_at, '2026-12-01T00:00:00Z', 'the next sync uploads the text');
  assert.deepEqual(srv.receipts.map(r => r[1]), ['applied', 'changed', 'noop', 'missing']);
  // withdrawn meanwhile: the row goes back
  const srv2 = fakeServer([{ correction_id: id(6), text_key: 'tk-1', order_index: 2, row_id: 's3', field: 'russian', expected: 'море', replacement: 'морская гладь' }]);
  srv2.withdrawn.add(id(6));
  const out2 = await PC.applyPending({ ldb: d.ldb, jfetch: srv2.jfetch, repo: d.repo });
  assert.equal(out2.withdrawn, 1);
  assert.equal(d.rows("SELECT ru FROM sentences WHERE id='s3'")[0].ru, 'море');
  // not the owner / signed out: nothing happens
  assert.equal((await PC.applyPending({ ldb: d.ldb, jfetch: async () => ({ status: 403, json: { ok: false } }), repo: d.repo })).ok, false);
});

test('a promoted Studio material changes through a new table revision', async () => {
  const d = await device();
  const material = await d.repo.promoteLegacyText('t2');
  const before = await d.repo.getCurrentRevision(material.material_id);
  const srv = fakeServer([{ correction_id: id(7), text_key: 'tk-2', order_index: 1, row_id: 'm2', field: 'russian', expected: 'ручка', replacement: 'перо' }]);
  const out = await PC.applyPending({ ldb: d.ldb, jfetch: srv.jfetch, repo: d.repo });
  assert.equal(out.applied, 1);
  const after = await d.repo.getCurrentRevision(material.material_id);
  assert.equal(after.revision_no, before.revision_no + 1);
  assert.equal(after.rows.find(r => r.stable_row_id === 'm2').ru, 'перо');
  assert.equal(d.rows("SELECT ru FROM sentences WHERE id='m2'")[0].ru, 'перо', 'the projection follows the revision');
});

// Assistant corrections, release A (plan 2026-12-11-assistant-corrections, Task 3): niqqud and both transliterations.
test('the device applies niqqud and transliteration changes, on rows and through a Studio revision', async () => {
  const d = await device();
  d.ldb.updateSentence = async (textId, sid, f) => {
    for (const [k, v] of Object.entries(f)) await d.ldb.dbRun(`UPDATE sentences SET ${k}=? WHERE id=? AND text_id=?`, [v, sid, textId]);
  };
  await d.ldb.dbRun("UPDATE sentences SET translit='shalom', translit_ru='шалом' WHERE id='s1'");
  const srv = fakeServer([
    { correction_id: id(8), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'hebrew_niqqud', expected: 'שלום', replacement: 'שָׁלוֹם' },
    { correction_id: id(9), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'translit', expected: 'shalom', replacement: 'shalóm' },
    { correction_id: 'pcr_' + 'c'.repeat(24), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'translit_ru', expected: 'шалом!', replacement: 'шало́м' },
  ]);
  const out = await PC.applyPending({ ldb: d.ldb, jfetch: srv.jfetch, repo: d.repo });
  assert.deepEqual([out.applied, out.changed], [2, 1]);
  assert.deepEqual(d.rows("SELECT he_niqqud, translit, translit_ru, ru FROM sentences WHERE id='s1'")[0], { he_niqqud: 'שָׁלוֹם', translit: 'shalóm', translit_ru: 'шалом', ru: 'привет' });
  // a promoted material: a new revision with the field marked as the person's
  const material = await d.repo.promoteLegacyText('t2');
  const srv2 = fakeServer([{ correction_id: 'pcr_' + 'd'.repeat(24), text_key: 'tk-2', order_index: 0, row_id: 'm1', field: 'hebrew_niqqud', expected: 'ספר', replacement: 'סֵפֶר' }]);
  assert.equal((await PC.applyPending({ ldb: d.ldb, jfetch: srv2.jfetch, repo: d.repo })).applied, 1);
  const rev = await d.repo.getCurrentRevision(material.material_id);
  const row = rev.rows.find(r => r.stable_row_id === 'm1');
  assert.equal(row.he_niqqud, 'סֵפֶר');
  assert.deepEqual(row.field_meta.he_niqqud, { authority: 'user', locked: true, status: 'current' });
});

// Live check 3.11.976: the table derives transliteration from niqqud unless the cell is marked as the person's own
// (edit_meta_json.edited, public/js/translit-display.js) — a correction must mark the field it changed.
test('a transliteration correction marks the field as the person\'s, so the table shows it instead of deriving', async () => {
  const d = await device();
  d.ldb.updateSentence = async (textId, sid, f) => {
    for (const [k, v] of Object.entries(f)) await d.ldb.dbRun(`UPDATE sentences SET ${k}=? WHERE id=? AND text_id=?`, [v, sid, textId]);
  };
  await d.ldb.dbRun("UPDATE sentences SET translit='shalom', translit_ru='шалом', edit_meta_json=? WHERE id='s1'", [JSON.stringify({ edited: { ru: true }, _studio_source: 'x' })]);
  const srv = fakeServer([
    { correction_id: 'pcr_' + 'e'.repeat(24), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'translit', expected: 'shalom', replacement: 'SHALOM' },
    { correction_id: 'pcr_' + 'f'.repeat(24), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'translit_ru', expected: 'шалом', replacement: 'ШАЛОМ' },
  ]);
  assert.equal((await PC.applyPending({ ldb: d.ldb, jfetch: srv.jfetch, repo: d.repo })).applied, 2);
  const row = d.rows("SELECT translit, translit_ru, edit_meta_json FROM sentences WHERE id='s1'")[0];
  assert.deepEqual([row.translit, row.translit_ru], ['SHALOM', 'ШАЛОМ']);
  assert.deepEqual(JSON.parse(row.edit_meta_json), { edited: { ru: true, translit: true, translit_ru: true }, _studio_source: 'x', assistant_prior: { translit: false, translit_ru: false } });
  const TD = require('../public/js/translit-display.js');
  const store = TD.createStore(() => 'derived');
  assert.equal(store.displayNow({ ...row, he_niqqud: 'שָׁלוֹם' }, 'learner-latin'), 'SHALOM');
  assert.equal(store.displayNow({ ...row, he_niqqud: 'שָׁלוֹם' }, 'ru-phonetic'), 'ШАЛОМ');
});

// Live 3.11.977: the Studio and the Room tabs share one device database and both applied the same pending changes;
// the second found them in place and reported «noop» first, so the journal never saw them applied (no undo, no layer).
test('two tabs of one device apply the pending changes once: the second waits and finds nothing left', async () => {
  const d = await device();
  const left = new Map([[id(1), { correction_id: id(1), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'russian', expected: 'привет', replacement: 'ПРИВЕТ' }]]);
  const receipts = [];
  const jfetch = async (method, path, body) => {
    if (path === '/api/personal-corrections/receipts') return { status: 404, json: null }; // the single-receipt route
    if (method === 'GET') { await new Promise(r => setTimeout(r, 5)); return { status: 200, json: { ok: true, pending: [...left.values()] } }; }
    const m = /(pcr_[a-f0-9]{24})\/receipt$/.exec(path);
    await new Promise(r => setTimeout(r, 20));   // the network: the other tab reads meanwhile
    receipts.push(body.result); left.delete(m[1]);
    return { status: 200, json: { ok: true, status: body.result } };
  };
  let chain = Promise.resolve();
  const locks = { request: (name, fn) => { const run = chain.then(() => fn()); chain = run.catch(() => {}); return run; } };
  const [a, b] = await Promise.all([PC.applyPending({ ldb: d.ldb, jfetch, repo: d.repo, locks }), PC.applyPending({ ldb: d.ldb, jfetch, repo: d.repo, locks })]);
  assert.deepEqual(receipts, ['applied'], 'one receipt, and it says applied');
  assert.equal(a.applied + b.applied, 1);
});

// Item 4 (3.11.981): undoing an assistant change gives the field back its own state — not the person's when it was
// derived before (the table derives the transliteration again), still the person's when they had edited it.
test('a reverse change restores the field\'s edited mark as it was before the change', async () => {
  const sentences = [{ id: 's1', order_index: 0, he_plain: 'ים', he_niqqud: 'יָם', translit: 'yam', translit_ru: 'ям', ru: 'море', meta_json: null, edit_meta_json: JSON.stringify({ edited: { translit_ru: true } }) }];
  const ldb = { dbQuery: async sql => /FROM texts/.test(sql) ? [{ id: 't1' }] : sentences.map(s => ({ ...s })),
    updateSentence: async (t, sid, f) => Object.assign(sentences.find(s => s.id === sid), f) };
  const run = async pending => PC.applyPending({ ldb, repo: null, jfetch: async (m) => m === 'GET' ? { status: 200, json: { ok: true, pending } } : { status: 200, json: { ok: true } } });
  const edited = () => JSON.parse(sentences[0].edit_meta_json).edited || {};
  await run([{ correction_id: id(1), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'translit', expected: 'yam', replacement: 'YAM' },
    { correction_id: id(2), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'translit_ru', expected: 'ям', replacement: 'ЯМ' }]);
  assert.deepEqual(edited(), { translit: true, translit_ru: true });
  await run([{ correction_id: id(3), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'translit', expected: 'YAM', replacement: 'yam', reverse: true },
    { correction_id: id(4), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'translit_ru', expected: 'ЯМ', replacement: 'ям', reverse: true }]);
  assert.equal(sentences[0].translit, 'yam');
  assert.deepEqual(edited(), { translit_ru: true }, 'translit is derived again; the hand-edited translit_ru stays the person\'s');
});

// Item 3 (3.11.981): the device changes the text record's title and tags; a title the person changed since stays.
test('title and tags changes reach the text record; a changed title keeps the person\'s', async () => {
  const text = { id: 't1', title: 'Рассказ', tags_json: '["армия"]' };
  const updates = [];
  const ldb = { dbQuery: async sql => /FROM texts WHERE text_key/.test(sql) ? [{ id: 't1' }] : /FROM texts WHERE id/.test(sql) ? [{ ...text }] : [],
    updateText: async (id, f) => { updates.push(f); Object.assign(text, f); } };
  const receipts = [];
  const pending = [
    { correction_id: id(1), text_key: 'tk-1', order_index: 0, row_id: null, field: 'title', expected: 'Рассказ', replacement: 'Блокпост' },
    { correction_id: id(2), text_key: 'tk-1', order_index: 0, row_id: null, field: 'tags', expected: ['армия'], replacement: ['армия', 'юмор'] },
  ];
  const jfetch = async (m, p, b) => m === 'GET' ? { status: 200, json: { ok: true, pending } }
    : b.items ? (b.items.forEach(x => receipts.push(x.result)), { status: 200, json: { ok: true, results: b.items.map(x => ({ correction_id: x.correction_id, ok: true, status: x.result })) } })
    : (receipts.push(b.result), { status: 200, json: { ok: true } });
  const out = await PC.applyPending({ ldb, repo: null, jfetch });
  assert.equal(out.applied, 2);
  assert.equal(text.title, 'Блокпост');
  assert.deepEqual(JSON.parse(text.tags_json), ['армия', 'юмор']);
  receipts.length = 0;
  text.title = 'Моё название';
  pending.splice(0, 2, { correction_id: id(3), text_key: 'tk-1', order_index: 0, field: 'title', expected: 'Блокпост', replacement: 'Рассказ', reverse: true });
  await PC.applyPending({ ldb, repo: null, jfetch });
  assert.deepEqual(receipts, ['changed']);
  assert.equal(text.title, 'Моё название');
});

// Item 2 (3.11.981): the device fixes the row's letters together with its niqqud; undo puts both back.
test('a typo fix changes the row\'s letters and niqqud on the device; the reverse puts them back', async () => {
  const sentences = [{ id: 's1', order_index: 0, he_plain: 'יש מחסום', he_niqqud: 'יֵשׁ מַחְסוֹם', translit: '', translit_ru: '', ru: 'есть шлагбаум', meta_json: null, edit_meta_json: null }];
  const ldb = { dbQuery: async sql => /FROM texts/.test(sql) ? [{ id: 't1' }] : sentences.map(s => ({ ...s })),
    updateSentence: async (t, sid, f) => Object.assign(sentences.find(s => s.id === sid), f) };
  const run = async pending => PC.applyPending({ ldb, repo: null, jfetch: async m => m === 'GET' ? { status: 200, json: { ok: true, pending } } : { status: 200, json: { ok: true } } });
  const out = await run([
    { correction_id: id(1), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'hebrew_niqqud', expected: 'יֵשׁ מַחְסוֹם', replacement: 'יֵשׁ מַחְסוֹמִים' },
    { correction_id: id(2), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'hebrew_plain', expected: 'יש מחסום', replacement: 'יש מחסומים' }]);
  assert.equal(out.applied, 2);
  assert.deepEqual([sentences[0].he_plain, sentences[0].he_niqqud], ['יש מחסומים', 'יֵשׁ מַחְסוֹמִים']);
  await run([
    { correction_id: id(3), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'hebrew_niqqud', expected: 'יֵשׁ מַחְסוֹמִים', replacement: 'יֵשׁ מַחְסוֹם', reverse: true },
    { correction_id: id(4), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'hebrew_plain', expected: 'יש מחסומים', replacement: 'יש מחסום', reverse: true }]);
  assert.deepEqual([sentences[0].he_plain, sentences[0].he_niqqud], ['יש מחסום', 'יֵשׁ מַחְסוֹם']);
  assert.deepEqual(JSON.parse(sentences[0].edit_meta_json).edited || {}, {});
});

// 3.11.985: the page reads again the open material a change landed in — the result names the texts it touched.
test('applyPending names the texts it changed', async () => {
  const d = await device();
  const srv = fakeServer([{ correction_id: id(7), text_key: 'tk-1', order_index: 0, row_id: 's1', field: 'russian', expected: 'привет', replacement: 'салют' }]);
  const out = await PC.applyPending({ ldb: d.ldb, jfetch: srv.jfetch, repo: d.repo });
  assert.equal(JSON.stringify(out.texts), JSON.stringify(['tk-1']));
  const none = await PC.applyPending({ ldb: d.ldb, jfetch: fakeServer([]).jfetch, repo: d.repo });
  assert.equal(JSON.stringify(none.texts), '[]');
});

// Owner's live run 2026-12-16: the assistant translated 768 rows = 3072 changes. The device sent one receipt request
// per change against a 240-a-minute limit and read one page of 200 a sync: tens of minutes, some receipts refused.
// Receipts now go in batches; one apply pass reads every page.
function batchServer(pending) {
  const calls = { get: 0, batch: 0, single: 0 }, done = new Set();
  return { calls, jfetch: async (method, path, body) => {
    if (method === 'GET' && path.startsWith('/api/personal-corrections/pending')) {
      calls.get++;
      const limit = Number((/limit=(\d+)/.exec(path) || [])[1] || 200);
      return { status: 200, json: { ok: true, pending: pending.filter(c => !done.has(c.correction_id)).slice(0, limit) } };
    }
    if (method === 'POST' && path === '/api/personal-corrections/receipts') {
      calls.batch++;
      assert.ok(body.items.length <= 200);
      body.items.forEach(x => done.add(x.correction_id));
      return { status: 200, json: { ok: true, results: body.items.map(x => ({ correction_id: x.correction_id, ok: true, status: x.result })) } };
    }
    if (method === 'POST' && /\/receipt$/.test(path)) { calls.single++; return { status: 200, json: { ok: true, status: body.result } }; }
    return { status: 404, json: null };
  } };
}
test('a long correction is applied in one pass: batched receipts, every page read', async () => {
  const d = await device();
  await d.ldb.dbRun("DELETE FROM sentences WHERE text_id='t2'");
  for (let i = 0; i < 450; i++) await d.ldb.dbRun('INSERT INTO sentences(id,text_id,order_index,he_plain,he_niqqud,ru) VALUES (?,?,?,?,?,?)', ['b' + i, 't2', i, 'שורה', '', '']);
  const pending = Array.from({ length: 450 }, (_, i) => ({ correction_id: 'pcr_' + String(i).padStart(24, '0'), text_key: 'tk-2', order_index: i, row_id: 'b' + i, field: 'russian', expected: '', replacement: 'строка ' + i }));
  const srv = batchServer(pending);
  const out = await PC.applyPending({ ldb: d.ldb, jfetch: srv.jfetch, repo: null, device: 'test' });
  assert.equal(out.applied, 450);
  assert.equal(srv.calls.single, 0);
  assert.ok(srv.calls.batch <= 3, 'batches of up to 200: ' + srv.calls.batch);
  assert.ok(srv.calls.get <= 4, 'pages: ' + srv.calls.get);
  assert.equal(d.rows("SELECT COUNT(*) n FROM sentences WHERE text_id='t2' AND ru LIKE 'строка %'")[0].n, 450);
});

test('receipts(): one call settles many changes, each answered on its own', async t => {
  const { pc } = await setup(t);
  const b = await pc.apply(DOT, batch([{ order_index: 0, expected: 'привет', replacement: 'здравствуй' }, { order_index: 1, expected: 'дом', replacement: 'жилище' }]), { idempotencyKey: 'rc' });
  const ids = b.results.map(r => r.correction_id);
  const out = await pc.receipts([{ correction_id: ids[0], result: 'applied' }, { correction_id: ids[1], result: 'changed' }, { correction_id: 'pcr_' + '0'.repeat(24), result: 'applied' }], { device: 'd' });
  assert.deepEqual(out.map(r => r.status || r.error), ['applied', 'rejected', 'CORRECTION_NOT_FOUND']);
});
