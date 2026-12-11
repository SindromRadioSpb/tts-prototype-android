'use strict';
// Editor connector, Task 6 tools: read and fill articles and the overview in the workspace (plan 2026-12-11-editor-connector).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const AdmZip = require('adm-zip');
const { createWorkspace } = require('../editor/workspace');
const { createEditorTools } = require('../editor/tools');

const ACTOR = { id: 'editor:ned_1', editor_id: 'ned_1', label: 'Claude', kind: 'editor', via: 'connection' };
const ED = 'ne_aaaaaaaaaaaaaaaaaa';
const draft = () => ({ learning: { title_he: 'כותרת', title_ru: '', summary_ru: '', versions: [{ level: 'OR', rows: [0, 1, 2].map(i => ({ p: 1, he_plain: 'שלום עולם ' + i, ru: '' })) }] }, images: [] });
const overview = { schema: 'linguistpro-news-overview', schema_version: 2, day: '2026-12-11', edition_id: ED, slot: 'evening',
  stories: [{ story_key: 's', items: [{ item_key: 'na_' + 'a'.repeat(24), title_he: 'א', title_ru: '' }] }] };
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-editor-fill-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const z = new AdmZip();
  z.addFile('ynet-0001.draft.json', Buffer.from(JSON.stringify(draft())));
  z.addFile('rework/kan-0002.draft.json', Buffer.from(JSON.stringify(draft())));
  z.addFile('kan-0002/img.jpg', Buffer.from([1]));
  z.addFile('overview.json', Buffer.from(JSON.stringify(overview)));
  const ws = createWorkspace({ root });
  const { work_id } = ws.open('ned_1', 'edition', ED, z.toBuffer());
  const tools = createEditorTools({ ws });
  return { ws, work_id, dir: ws.dir('ned_1', work_id), call: (name, args = {}) => tools.call(ACTOR, name, { work_id, ...args }) };
}
const f2 = i => ({ he_niqqud: 'שָׁלוֹם עוֹלָם', translit: 'shalom olam', translit_ru: 'шалом олам', ru: 'Привет ' + i, glosses: [{ gloss: 'привет' }, { gloss: 'мир' }] });

test('submit then read an article: rows, gloss layer file in the article folder, what is left', async t => {
  const h = setup(t);
  const s = await h.call('news_submit_article', { draft: 'ynet-0001.draft.json', fields: { title_ru: 'Заголовок' }, rows: { from: 0, to: 1, items: [f2(0), f2(1)] } });
  assert.equal(s.ok, true, JSON.stringify(s)); assert.deepEqual(s.problems, []);
  assert.deepEqual(s.left, { rows_done: 2, gloss_rows: 2, fields_missing: ['summary_ru'] });
  const layer = JSON.parse(fs.readFileSync(path.join(h.dir, 'ynet-0001', 'or.word-gloss-ai.json'), 'utf8'));
  assert.equal(layer.rows.length, 2);
  const r = await h.call('news_read_article', { draft: 'ynet-0001.draft.json', from: 1, to: 2 });
  assert.deepEqual(r.rows.map(x => [x.i, x.ru, x.has_gloss]), [[1, 'Привет 1', true], [2, '', false]]);
  assert.equal(r.fields.title_ru, 'Заголовок');
});

test('rework drafts keep their own folder; unknown drafts and foreign paths are refused', async t => {
  const h = setup(t);
  const s = await h.call('news_submit_article', { draft: 'rework/kan-0002.draft.json', rows: { from: 0, to: 0, items: [f2(0)] } });
  assert.equal(s.ok, true);
  assert.ok(fs.existsSync(path.join(h.dir, 'rework', 'kan-0002', 'or.word-gloss-ai.json')));
  for (const bad of ['../x.draft.json', 'nope.draft.json', 'overview.json']) assert.equal((await h.call('news_read_article', { draft: bad })).error, 'DRAFT_NOT_FOUND');
  assert.equal((await h.call('news_read_article', { draft: 'ynet-0001.draft.json', work_id: 'e_other' })).error, 'WORK_NOT_FOUND');
});

test('drop removes the draft and its folder', async t => {
  const h = setup(t);
  const r = await h.call('news_drop_article', { draft: 'rework/kan-0002.draft.json', reason: 'реклама' });
  assert.equal(r.ok, true);
  assert.equal(fs.existsSync(path.join(h.dir, 'rework', 'kan-0002.draft.json')), false);
  assert.deepEqual(r.articles.map(a => a.draft), ['ynet-0001.draft.json']);
});

test('the overview is read and filled in the folder', async t => {
  const h = setup(t);
  assert.equal((await h.call('news_read_overview')).items.length, 1);
  const s = await h.call('news_submit_overview', { items: [{ item_key: 'na_' + 'a'.repeat(24), title_ru: 'А' }] });
  assert.equal(s.ok, true); assert.equal(s.left, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.dir, 'overview.json'), 'utf8')).stories[0].items[0].title_ru, 'А');
});

// Polish 3.11.994: working only on «Обзор дня» keeps the folder alive too; the overview is read in pages.
test('submitting the overview renews the folder; reading it gives total and pages', async t => {
  const h = setup(t);
  const r = await h.call('news_read_overview');
  assert.equal(r.total, 1); assert.equal(r.next_offset, undefined);
  const touched = () => Number(fs.readFileSync(path.join(h.dir, '.touched'), 'utf8'));
  const before = touched();
  await new Promise(res => setTimeout(res, 5));
  await h.call('news_submit_overview', { items: [{ item_key: 'na_' + 'a'.repeat(24), title_ru: 'А' }] });
  assert.ok(touched() > before);
});
