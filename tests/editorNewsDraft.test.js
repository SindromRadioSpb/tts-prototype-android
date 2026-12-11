'use strict';
// Editor connector, Task 6: read and fill a News draft and the day overview (plan 2026-12-11-editor-connector).
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../editor/newsDraft');
const C = require('../news/newsPackCore');
const { rowGlossKey } = require('../publication/glossRowKey');

const draft = (rows = 3) => ({ source: { outlet_id: 'ynet' },
  learning: { title_he: 'הכותרת', title_ru: '', subtitle_he: 'כותרת משנה', subtitle_ru: '', summary_ru: '', story_key: 'sk', sensitive: { heavy: false, kinds: [] },
    versions: [{ level: 'OR', rows: Array.from({ length: rows }, (_, i) => ({ p: 1 + (i >> 1), he_plain: 'שלום עולם ' + i, he_niqqud: '', translit: '', translit_ru: '', ru: '' })) }] },
  images: [{ file: 'img-1.jpg', role: 'hero', source_url: 'https://x/1.jpg', caption_he: 'כיתוב', caption_ru: '', alt_ru: '' }, { file: 'img-2.jpg', role: 'inline', after_p: 1, source_url: 'https://x/2.jpg', alt_ru: '' }] });
const filled = i => ({ he_niqqud: 'שָׁלוֹם עוֹלָם ' + i, translit: 'shalom olam ' + i, translit_ru: 'шалом олам ' + i, ru: 'Привет, мир ' + i });

test('applyArticle fills rows and leaves he_plain and p byte for byte', () => {
  const d = draft(), before = JSON.stringify(d.learning.versions[0].rows.map(r => [r.p, r.he_plain]));
  const r = D.applyArticle(d, null, { rows: { from: 0, to: 2, items: [filled(0), filled(1), filled(2)] } }, { label: 'Claude' });
  assert.deepEqual(r.problems, []);
  const rows = r.draft.learning.versions[0].rows;
  assert.equal(JSON.stringify(rows.map(x => [x.p, x.he_plain])), before);
  assert.equal(rows[1].ru, 'Привет, мир 1');
  assert.deepEqual(rows[1].field_meta.ru, { authority: 'provider', provider: 'Claude' });
  assert.deepEqual(C.checkStudyLayers(r.draft, { glossLayer: null }), ['GLOSS_MISSING']);
});

test('a row touching he_plain or p is refused alone; unknown fields too', () => {
  const r = D.applyArticle(draft(), null, { rows: { from: 0, to: 2, items: [filled(0), { ...filled(1), he_plain: 'אחר' }, { ...filled(2), colour: 'red' }] } }, { label: 'Claude' });
  assert.deepEqual(r.problems, [{ row: 1, code: 'FIELD_FORBIDDEN', field: 'he_plain' }, { row: 2, code: 'FIELD_FORBIDDEN', field: 'colour' }]);
  const rows = r.draft.learning.versions[0].rows;
  assert.equal(rows[0].ru, 'Привет, мир 0'); assert.equal(rows[1].ru, ''); assert.equal(rows[1].he_plain, 'שלום עולם 1');
});

test('the item count must match the range', () => {
  const r = D.applyArticle(draft(), null, { rows: { from: 0, to: 2, items: [filled(0)] } }, { label: 'Claude' });
  assert.deepEqual(r.problems, [{ code: 'ROWS_RANGE_MISMATCH' }]);
  assert.equal(r.draft.learning.versions[0].rows[0].ru, '');
  assert.deepEqual(D.applyArticle(draft(), null, { rows: { from: 2, to: 3, items: [filled(2), filled(3)] } }, { label: 'C' }).problems, [{ code: 'ROWS_RANGE_MISMATCH' }]);
});

test('glosses in a row build the layer row with the server key; a wrong count is refused with the words', () => {
  const items = [{ ...filled(0), glosses: [{ gloss: 'привет' }, { gloss: 'мир' }] }, { ...filled(1), glosses: [{ gloss: 'один' }] }];
  const r = D.applyArticle(draft(), null, { rows: { from: 0, to: 1, items } }, { label: 'Claude' });
  const row0 = r.draft.learning.versions[0].rows[0];
  assert.equal(r.glossLayer.schema, 'word-gloss-ai-layer-v1');
  assert.deepEqual(r.glossLayer.rows.map(g => [g.order_index, g.key, g.model]), [[0, rowGlossKey(row0), 'Claude']]);
  assert.deepEqual(r.problems, [{ row: 1, code: 'GLOSS_COUNT_MISMATCH', words: ['שָׁלוֹם', 'עוֹלָם'] }]);
  assert.equal(r.draft.learning.versions[0].word_gloss_ai, 'or.word-gloss-ai.json');
});

test('changing a row later re-keys its gloss row; a changed word count drops it with GLOSS_STALE', () => {
  const first = D.applyArticle(draft(), null, { rows: { from: 0, to: 0, items: [{ ...filled(0), glosses: [{ gloss: 'a' }, { gloss: 'b' }] }] } }, { label: 'C' });
  const ru = D.applyArticle(first.draft, first.glossLayer, { rows: { from: 0, to: 0, items: [{ ru: 'Здравствуй, мир 0' }] } }, { label: 'C' });
  assert.equal(ru.glossLayer.rows[0].key, rowGlossKey(ru.draft.learning.versions[0].rows[0]));
  const words = D.applyArticle(ru.draft, ru.glossLayer, { rows: { from: 0, to: 0, items: [{ he_niqqud: 'שָׁלוֹם' }] } }, { label: 'C' });
  assert.equal(words.glossLayer.rows.length, 0);
  assert.deepEqual(words.problems, [{ row: 0, code: 'GLOSS_STALE' }]);
});

test('article fields and photos: allowed ones are written, protected ones refused', () => {
  const r = D.applyArticle(draft(), null, { fields: { title_ru: 'Заголовок', subtitle_ru: 'Подзаголовок', summary_ru: 'О чём.', sensitive: { heavy: true, kinds: ['war'] },
    glossary: [{ he: 'שלום', ru: 'мир' }], title_he: 'x', story_key: 'y' },
    photos: [{ index: 0, caption_ru: 'Подпись', alt_ru: 'Фото' }, { index: 1, alt_ru: 'Второе', caption_ru: 'нет иврита' }, { index: 0, source_url: 'https://evil' }] }, { label: 'C' });
  const l = r.draft.learning;
  assert.equal(l.title_ru, 'Заголовок'); assert.equal(l.subtitle_ru, 'Подзаголовок'); assert.deepEqual(l.sensitive, { heavy: true, kinds: ['war'] });
  assert.equal(l.title_he, 'הכותרת'); assert.equal(l.story_key, 'sk');
  assert.equal(r.draft.images[0].caption_ru, 'Подпись'); assert.equal(r.draft.images[1].alt_ru, 'Второе'); assert.equal(r.draft.images[1].caption_ru, undefined);
  assert.equal(r.draft.images[0].source_url, 'https://x/1.jpg');
  assert.deepEqual(r.problems, [{ field: 'title_he', code: 'FIELD_FORBIDDEN' }, { field: 'story_key', code: 'FIELD_FORBIDDEN' },
    { photo: 1, field: 'caption_ru', code: 'FIELD_FORBIDDEN' }, { photo: 0, field: 'source_url', code: 'FIELD_FORBIDDEN' }]);
});

test('readArticle gives at most 100 rows with what is filled', () => {
  const d = draft(150);
  const r = D.readArticle(d, null, { from: 0, to: 500 });
  assert.equal(r.rows.length, 100); assert.equal(r.row_count, 150); assert.equal(r.rows[0].i, 0); assert.equal(r.rows[99].i, 99);
  assert.equal(r.fields.title_he, 'הכותרת'); assert.equal(r.photos[0].caption_he, 'כיתוב');
  assert.equal(D.readArticle(d, null, { from: 140 }).rows.length, 10);
});

const overview = () => ({ schema: 'linguistpro-news-overview', schema_version: 2, day: '2026-12-11', edition_id: 'ne_aaaaaaaaaaaaaaaaaa', slot: 'evening',
  stories: [{ story_key: 's1', context_title_ru: 'Тема', items: [
    { item_key: 'na_' + 'a'.repeat(24), title_he: 'א', title_ru: '', subtitle_he: 'ב', subtitle_ru: '', lead_he: 'ג', lead_ru: '' },
    { item_key: 'na_' + 'b'.repeat(24), title_he: 'ד', title_ru: 'Готово' }] }] });

test('readOverview lists only items still to translate; applyOverview fills only *_ru', () => {
  const o = overview();
  assert.deepEqual(D.readOverview(o).map(x => x.item_key), ['na_' + 'a'.repeat(24)]);
  const r = D.applyOverview(o, { items: [{ item_key: 'na_' + 'a'.repeat(24), title_ru: 'А', subtitle_ru: 'Б', lead_ru: 'В', title_he: 'זר' }, { item_key: 'na_' + 'c'.repeat(24), title_ru: 'x' }] });
  const it = r.ov.stories[0].items[0];
  assert.deepEqual([it.title_ru, it.subtitle_ru, it.lead_ru, it.title_he], ['А', 'Б', 'В', 'א']);
  assert.deepEqual(r.problems, [{ item_key: 'na_' + 'a'.repeat(24), field: 'title_he', code: 'FIELD_FORBIDDEN' }, { item_key: 'na_' + 'c'.repeat(24), code: 'OVERVIEW_ITEM_NOT_FOUND' }]);
  assert.equal(r.ov.stories[0].items[1].title_ru, 'Готово');
});

test('excluded_items switch the overview to schema 3', () => {
  const r = D.applyOverview(overview(), { items: [], excluded_items: [{ item_key: 'na_' + 'b'.repeat(24), reason: 'SOURCE_MISMATCH', note: 'Подзаголовок от другой статьи' }] });
  assert.equal(r.ov.schema_version, 3);
  assert.equal(r.ov.excluded_items.length, 1);
  assert.deepEqual(D.applyOverview(overview(), { items: [], excluded_items: [{ item_key: 'na_' + 'f'.repeat(24), reason: 'SOURCE_MISMATCH', note: 'x' }] }).problems,
    [{ item_key: 'na_' + 'f'.repeat(24), code: 'OVERVIEW_ITEM_NOT_FOUND' }]);
});

// Polish 3.11.994: authorship of a field is the server's to write — an assistant cannot mark its own text as a person's.
test('field_meta sent by the assistant cannot change who wrote the field', () => {
  const r = D.applyArticle(draft(), null, { rows: { from: 0, to: 0, items: [{ ...filled(0), field_meta: { ru: { authority: 'user', locked: true }, he_niqqud: { authority: 'source' } } }] } }, { label: 'Claude' });
  const fm = r.draft.learning.versions[0].rows[0].field_meta;
  assert.deepEqual(fm.ru, { authority: 'provider', provider: 'Claude' });
  assert.deepEqual(fm.he_niqqud, { authority: 'provider', provider: 'Claude' });
});

test('readOverview pages: offset and a next offset', () => {
  const o = { schema: 'linguistpro-news-overview', schema_version: 2, day: '2026-12-11', edition_id: 'ne_aaaaaaaaaaaaaaaaaa', slot: 'evening',
    stories: [{ story_key: 's', items: Array.from({ length: 130 }, (_, i) => ({ item_key: 'na_' + String(i).padStart(24, '0'), title_he: 'א' + i, title_ru: '' })) }] };
  const p1 = D.readOverviewPage(o, {});
  assert.equal(p1.items.length, 100); assert.equal(p1.total, 130); assert.equal(p1.next_offset, 100);
  const p2 = D.readOverviewPage(o, { offset: 100 });
  assert.equal(p2.items.length, 30); assert.equal(p2.next_offset, undefined);
});
