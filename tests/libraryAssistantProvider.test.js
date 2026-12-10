'use strict';
// Assistant stage B, Task 5: the Room knows the assistant — provider, name, new/AI-layer picks, order-date sorts.
// The SQL builders are pure functions of local-db.js: they run here on a real SQLite (json1) in memory.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const sqlite3 = require('sqlite3');

const ROOT = path.join(__dirname, '..');
const DB_SRC = fs.readFileSync(path.join(ROOT, 'public', 'db', 'local-db.js'), 'utf8');
const UI_SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'library-ui.js'), 'utf8');
const core = require('../public/js/catalog-discovery-core.js');

function fn(name) {
  const at = DB_SRC.indexOf('function ' + name + '(');
  assert.ok(at >= 0, name + ' exists in local-db.js');
  const end = DB_SRC.indexOf('\n}\n', at);
  return DB_SRC.slice(at, end + 2);
}
const lib = new Function(['_assistantMetaSql', '_assistantTextSql', '_catalogProvidersSql', '_b6SortSpec'].map(fn).join('\n')
  + '\nreturn { _assistantMetaSql, _assistantTextSql, _catalogProvidersSql, _b6SortSpec };')();

const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)));
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));
async function fixture() {
  const db = new sqlite3.Database(':memory:');
  await exec(db, `CREATE TABLE texts (id TEXT PRIMARY KEY, text_key TEXT, title TEXT, last_opened_at TEXT, updated_at TEXT, created_at TEXT,
      source_meta_json TEXT, table_model_meta_json TEXT, is_archived INTEGER DEFAULT 0);
    CREATE TABLE sentences (id INTEGER PRIMARY KEY, text_id TEXT, translation_provider TEXT);`);
  const meta = o => JSON.stringify(o);
  const rows = [
    // delivered by 3.11.971: provider in source_meta and on every row
    ['a1', 'assistant:ao_1', 'Новое', null, meta({ provider: 'assistant', assistant: { name: 'dot', ordered_at: '2026-12-10T10:00:00Z', delivered_at: '2026-12-10T10:20:00Z', gloss_rows: 3 } }), 'assistant'],
    // delivered by 3.11.970: only {assistant:{name}} and no row providers
    ['a2', 'assistant:ao_2', 'Старое', '2026-12-10T12:00:00Z', meta({ assistant: { name: 'ChatGPT', ordered_at: '2026-12-09T10:00:00Z', delivered_at: '2026-12-09T10:05:00Z' } }), null],
    ['g1', 'gem:1', 'Gemini', null, meta({}), 'gemini'],
    ['u1', 'own:1', 'Без даты', null, meta({}), null],
  ];
  for (const [id, key, title, opened, src, prov] of rows) {
    await all(db, 'INSERT INTO texts(id,text_key,title,last_opened_at,updated_at,created_at,source_meta_json,table_model_meta_json) VALUES(?,?,?,?,?,?,?,?)',
      [id, key, title, opened, '2026-12-01', '2026-12-01', src, '{}']);
    if (prov) await all(db, 'INSERT INTO sentences(text_id,translation_provider) VALUES(?,?)', [id, prov]);
  }
  return db;
}

test('assistant provider is labelled and counted', async () => {
  const db = await fixture();
  const r = await all(db, `SELECT t.id, ${lib._catalogProvidersSql()} AS p FROM texts t ORDER BY t.id`);
  assert.deepEqual(Object.fromEntries(r.map(x => [x.id, x.p])), { a1: 'assistant', a2: 'assistant', g1: 'gemini', u1: '' });
  assert.equal(core.normalizeProvider('assistant'), 'assistant');
  assert.match(UI_SRC, /assistant: 'library\.providerAssistant'/);
});

test('materials delivered before provenance still count as assistant', async () => {
  const db = await fixture();
  const r = await all(db, `SELECT t.id FROM texts t WHERE ${lib._assistantTextSql()} ORDER BY t.id`);
  assert.deepEqual(r.map(x => x.id), ['a1', 'a2']);
});

test('assistant name refinement filters by name', async () => {
  const db = await fixture();
  const r = await all(db, `SELECT t.id FROM texts t WHERE ${lib._assistantMetaSql('name')} = ?`, ['ChatGPT']);
  assert.deepEqual(r.map(x => x.id), ['a2']);
  assert.match(DB_SRC, /filters\.assistantName/);
  assert.match(DB_SRC, /assistantNames/);
});

test('assistant-new and assistant-ai smart counts', async () => {
  const db = await fixture();
  const fresh = await all(db, `SELECT t.id FROM texts t WHERE ${lib._assistantTextSql()} AND t.last_opened_at IS NULL`);
  assert.deepEqual(fresh.map(x => x.id), ['a1']);
  const ai = await all(db, `SELECT t.id FROM texts t WHERE ${lib._assistantTextSql()} AND COALESCE(${lib._assistantMetaSql('gloss_rows')}, 0) > 0`);
  assert.deepEqual(ai.map(x => x.id), ['a1']);
  const keys = core.SMART_FILTERS.map(x => x[0]);
  assert.ok(keys.includes('assistant-new') && keys.includes('assistant-ai'));
  assert.match(DB_SRC, /'assistant-new': Number\(smart\.assistant_new \|\| 0\)/);
  assert.match(DB_SRC, /'assistant-ai': Number\(smart\.assistant_ai \|\| 0\)/);
});

test('assistant sorts put dated materials first, newest first', async () => {
  const db = await fixture();
  for (const [sort, expect] of [['assistant_ordered_desc', ['a1', 'a2']], ['assistant_delivered_desc', ['a1', 'a2']]]) {
    const spec = lib._b6SortSpec(sort);
    assert.equal(spec.dir, 'desc');
    const r = await all(db, `SELECT t.id, ${spec.primary} AS k FROM texts t ORDER BY k DESC, t.id ASC`);
    assert.deepEqual(r.slice(0, 2).map(x => x.id), expect);
    assert.equal(r[2].k, ''); assert.equal(r[3].k, '');
    assert.ok(core.SORTS.includes(sort));
  }
});

test('browse filters carry the assistant name and the new sorts', async () => {
  const b6 = await import(pathToFileURL(path.join(ROOT, 'public', 'js', 'room-b6-core.js')).href);
  const f = b6.normalizeBrowseFilters({ assistantName: 'dot', sort: 'assistant_delivered_desc' });
  assert.equal(f.assistantName, 'dot');
  assert.equal(f.sort, 'assistant_delivered_desc');
  assert.equal(b6.normalizeBrowseFilters({}).assistantName, undefined);
  assert.equal(core.state({ assistantName: 'dot' }).assistantName, 'dot');
});

test('My materials wires the name refinement and the assistant sorts', () => {
  assert.match(UI_SRC, /key: 'assistantName'/);
  assert.match(UI_SRC, /'assistant_ordered_desc'/);
  assert.match(UI_SRC, /'assistant_delivered_desc'/);
  for (const l of ['ru', 'en', 'he']) {
    global.window = { I18N_LOCALES: {} };
    delete require.cache[require.resolve(`../public/i18n/locales/${l}.js`)];
    require(`../public/i18n/locales/${l}.js`);
    const L = window.I18N_LOCALES[l];
    for (const k of ['providerAssistant', 'assistantName', 'allAssistants', 'sortAssistantOrdered', 'sortAssistantDelivered'])
      assert.equal(typeof L.library[k], 'string', `${l}.library.${k}`);
    for (const k of ['smartAssistantNew', 'smartAssistantAi']) assert.equal(typeof L.discovery[k], 'string', `${l}.discovery.${k}`);
  }
  assert.equal(window.I18N_LOCALES.he.library.providerAssistant.length > 0, true);
});

// The Studio library reads the provider from the text row (no sentence rows): an assistant: text_key is the assistant,
// also for the 3.11.970 probe delivery that has no provider in source_meta.
test('translationProvenance: an assistant: text_key is the assistant provider', () => {
  const CD = require('../public/js/catalog-discovery-core.js');
  const p = CD.translationProvenance({ text_key: 'assistant:ao_1', source_meta_json: '{"assistant":{"name":"ChatGPT"}}' }, []);
  assert.deepEqual(p.providers, ['assistant']);
  assert.equal(p.kind, 'single');
});

test('Studio library: an AI-assistant provider option, its label and an assistant-name filter', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const sel = html.slice(html.indexOf('id="v3LibraryProvider"'), html.indexOf('</select>', html.indexOf('id="v3LibraryProvider"')));
  assert.match(sel, /<option value="assistant" data-i18n="library.providerAssistant">/);
  assert.match(html, /assistant: \["library.providerAssistant", "ИИ-ассистент"\]/);
  assert.match(html, /id="v3LibraryAssistantName"/);
  assert.match(html, /function v3LibraryAssistantNameOf\(t\)/);
});
