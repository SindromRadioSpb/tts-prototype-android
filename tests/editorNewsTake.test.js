'use strict';
// Editor connector, Task 5: take a News edition, an owner order or extra drafts into the workspace (plan 2026-12-11-editor-connector).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const AdmZip = require('adm-zip');
const { createWorkspace } = require('../editor/workspace');
const { createEditorTools } = require('../editor/tools');

const ACTOR = { id: 'editor:ned_1', editor_id: 'ned_1', label: 'Claude', kind: 'editor', via: 'connection' };
const ED = 'ne_aaaaaaaaaaaaaaaaaa';
const bigDraft = (n, rows) => ({ learning: { title_he: 'כותרת ' + n, title_ru: '', summary_ru: '', versions: [{ level: 'OR', rows: Array.from({ length: rows }, (_, i) => ({ p: 1, he_plain: 'משפט ארוך למדי בעברית מספר ' + i + ' עם עוד כמה מילים כדי לנפח', he_niqqud: '', translit: '', translit_ru: '', ru: '' })) }] }, images: [] });
function zipOf(files) { const z = new AdmZip(); for (const [k, v] of Object.entries(files)) z.addFile(k, Buffer.from(typeof v === 'string' ? v : JSON.stringify(v))); return z.toBuffer(); }

function setup(t, { drafts = 2, rows = 3, nextEdition } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-editor-take-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = { 'harvest.json': { edition_id: ED }, 'overview.json': { schema_version: 2, stories: [{ items: [{ item_key: 'na_1', title_he: 'א', title_ru: '' }, { item_key: 'na_2', title_he: 'ב', title_ru: 'Б' }] }] },
    'candidates.json': [{ item_key: 'na_9' }], 'interests.md': 'политика' };
  for (let i = 1; i <= drafts; i++) files[`ynet-${String(i).padStart(4, '0')}.draft.json`] = bigDraft(i, rows);
  const zipFile = path.join(root, 'edition.zip'); fs.writeFileSync(zipFile, zipOf(files));
  const calls = [];
  let leased = false;
  const harvester = {
    nextEdition: nextEdition || (async () => (leased ? null : { edition_id: ED, slot: 'evening', articles: drafts })),
    downloadEdition: async (id, opt) => { calls.push(['download', id, opt]); leased = true; return { path: zipFile, name: 'e.zip' }; },
    orderExtras: async (id, items) => { calls.push(['extras', id, items]); return { buffer: zipOf({ 'ynet-0099.draft.json': bigDraft(99, 2) }), name: 'x.zip', items }; },
    orderForOwner: async (o, actor) => { calls.push(['orderForOwner', o.order_id, actor.editor_id]); if (o.order_id === 'no_bad') throw Object.assign(new Error('x'), { code: 'SOURCES_EXPIRED', status: 410 });
      return { order_id: 'nao_1', buffer: zipOf({ 'archive-order.json': { order_id: 'nao_1' }, 'ynet-0001.draft.json': bigDraft(1, 2) }), name: 'o.zip' }; },
  };
  const orders = { list: async () => [{ order_id: 'no_1' }], take: async (actor, id) => { calls.push(['take', id]); return { order_id: id }; },
    setArchiveOrder: async (...a) => calls.push(['setArchiveOrder', ...a]), noteError: async (...a) => calls.push(['noteError', ...a]) };
  const ws = createWorkspace({ root: path.join(root, 'work') });
  const tools = createEditorTools({ harvester, orders, ws });
  return { calls, ws, call: (name, args = {}) => tools.call(ACTOR, name, args) };
}

test('news_take_edition leases the edition and returns a table of contents without rows', async t => {
  const h = setup(t, { drafts: 30, rows: 200 });
  const r = await h.call('news_take_edition');
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.deepEqual(h.calls[0], ['download', ED, { lease: true }]);
  assert.equal(r.work_id, 'e_' + ED);
  assert.deepEqual(r.edition, { edition_id: ED, slot: 'evening', retry: false });
  assert.equal(r.articles.length, 30);
  assert.equal(r.articles[0].rows, 200);
  assert.equal(r.overview_to_translate, 1);
  assert.equal(r.candidates, 1);
  assert.equal(r.orders_open, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) < 200 * 1024);
  assert.ok(!JSON.stringify(r).includes('משפט ארוך'));
});

test('after the lease the next editor gets edition null; the same editor again gets the same work', async t => {
  const h = setup(t);
  const a = await h.call('news_take_edition');
  const b = await h.call('news_take_edition');
  assert.equal(b.ok, true); assert.equal(b.edition, null); assert.equal(b.work_id, undefined);
  const again = setup(t, { nextEdition: async () => ({ edition_id: ED, slot: 'evening', retry: true }) });
  const x = await again.call('news_take_edition'), y = await again.call('news_take_edition');
  assert.equal(x.work_id, y.work_id); assert.equal(y.reopened, true);
  assert.ok(a.work_id);
});

test('news_take_order takes, builds the archive order, ties it and opens the workspace; a refusal notes the error', async t => {
  const h = setup(t);
  const r = await h.call('news_take_order', { order_id: 'no_1' });
  assert.equal(r.ok, true); assert.equal(r.work_id, 'o_no_1');
  assert.deepEqual(h.calls.filter(c => c[0] !== 'download'), [['take', 'no_1'], ['orderForOwner', 'no_1', 'ned_1'], ['setArchiveOrder', 'no_1', 'nao_1']]);
  assert.equal(r.articles.length, 1);
  const bad = await h.call('news_take_order', { order_id: 'no_bad' });
  assert.equal(bad.ok, false); assert.equal(bad.error, 'SOURCES_EXPIRED');
  assert.deepEqual(h.calls.at(-1), ['noteError', 'no_bad', 'SOURCES_EXPIRED']);
});

test('news_order_extras: more than 10 refused before the harvester; otherwise merged into the edition work', async t => {
  const h = setup(t);
  const { work_id } = await h.call('news_take_edition');
  const items = Array.from({ length: 11 }, (_, i) => ({ item_key: 'na_' + i, note_ru: 'интересно' }));
  assert.equal((await h.call('news_order_extras', { work_id, items })).error, 'ORDER_TOO_LARGE');
  assert.ok(!h.calls.some(c => c[0] === 'extras'));
  const r = await h.call('news_order_extras', { work_id, items: items.slice(0, 2) });
  assert.equal(r.ok, true);
  assert.deepEqual(h.calls.find(c => c[0] === 'extras').slice(1), [ED, items.slice(0, 2)]);
  assert.ok(r.articles.some(a => a.draft === 'ynet-0099.draft.json'));
  assert.equal((await h.call('news_order_extras', { work_id: 'o_no_1', items: items.slice(0, 1) })).error, 'WORK_NOT_FOUND');
});

test('news_candidates reads candidates, interests and reading of the edition work', async t => {
  const h = setup(t);
  const { work_id } = await h.call('news_take_edition');
  const r = await h.call('news_candidates', { work_id });
  assert.deepEqual(r.candidates, [{ item_key: 'na_9' }]);
  assert.equal(r.interests, 'политика');
  assert.equal(r.reading, null);
});

// A chat on the phone breaks off: the editor's own unfinished work is shown again instead of an empty answer.
test('with no new edition, news_take_edition lists the editor\'s own unfinished work', async t => {
  const h = setup(t);
  const a = await h.call('news_take_edition');
  const b = await h.call('news_take_edition');
  assert.deepEqual(b.your_work, [{ work_id: a.work_id, kind: 'edition', ref_id: ED }]);
});

test('editor_status shows the editor\'s own unfinished work', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-editor-status-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ws = createWorkspace({ root });
  ws.open('ned_1', 'order', 'no_7', zipOf({ 'ynet-0001.draft.json': bigDraft(1, 2) }));
  const tools = createEditorTools({ ws, harvester: { nextEdition: async () => null }, orders: { list: async () => [] }, cardTranslations: { next: async () => [] },
    queue: { nextForDot: async () => null }, channels: { candidates: async () => [] }, newsTask: { meta: () => ({ version: 'n' }) }, mediaTask: { meta: () => ({ version: 'm' }) } });
  const r = await tools.call(ACTOR, 'editor_status', {});
  assert.deepEqual(r.news.your_work, [{ work_id: 'o_no_7', kind: 'order', ref_id: 'no_7' }]);
});

// Final review I5: one answer stays small even when the edition's side files are large.
test('news_candidates stays under about 200 KB in all', async t => {
  const h = setup(t);
  const { work_id } = await h.call('news_take_edition');
  const dir = h.ws.dir('ned_1', work_id);
  fs.writeFileSync(path.join(dir, 'candidates.json'), JSON.stringify(Array.from({ length: 3000 }, (_, i) => ({ item_key: 'na_' + i, title_he: 'כותרת ארוכה מאוד '.repeat(4) }))));
  fs.writeFileSync(path.join(dir, 'interests.md'), 'и'.repeat(150000));
  fs.writeFileSync(path.join(dir, 'reading.json'), JSON.stringify({ rows: Array.from({ length: 3000 }, (_, i) => ({ t: 'прочитано ' + i })) }));
  const r = await h.call('news_candidates', { work_id });
  assert.equal(r.ok, true);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) < 220 * 1024, String(Buffer.byteLength(JSON.stringify(r))));
  assert.ok(r.candidates.length > 0); assert.ok(r.candidates_total === 3000);
  const page2 = await h.call('news_candidates', { work_id, offset: r.candidates.length });
  assert.ok(page2.candidates.length > 0);
});

// Polish 3.11.994: a refusal repeated after a dropped phone answer is not an error; journals come short by default.
test('news_fail_order repeated on an order already refused answers the order; journals default to 10', async t => {
  const seen = [];
  const tools = createEditorTools({
    orders: { fail: async () => { throw Object.assign(new Error('ORDER_CLOSED'), { code: 'ORDER_CLOSED', status: 409 }); }, get: async id => ({ order_id: id, status: 'failed', reason: 'нет текста' }) },
    newsRepo: { listCorrections: async o => { seen.push(['news', o]); return []; } }, mediaCorrections: { list: async o => { seen.push(['media', o]); return []; } } });
  const r = await tools.call(ACTOR, 'news_fail_order', { order_id: 'no_1', reason: 'нет текста' });
  assert.equal(r.ok, true); assert.equal(r.already, true); assert.equal(r.order.status, 'failed');
  await tools.call(ACTOR, 'news_corrections_journal', {});
  await tools.call(ACTOR, 'media_corrections_journal', {});
  assert.deepEqual(seen.map(s => s[1].limit), [10, 10]);
  const tools2 = createEditorTools({ orders: { fail: async () => { throw Object.assign(new Error('ORDER_CLOSED'), { code: 'ORDER_CLOSED', status: 409 }); }, get: async id => ({ order_id: id, status: 'published' }) } });
  assert.equal((await tools2.call(ACTOR, 'news_fail_order', { order_id: 'no_2', reason: 'x' })).error, 'ORDER_CLOSED');
});
