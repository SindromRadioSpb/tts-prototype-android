'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkPart, assemble } = require('../mylibrary/lessonCheck');

const src = (...texts) => texts.map((t, i) => Array.isArray(t) ? { page: t[0], text: t[1] } : { page: 1, text: t });
const row = (s, he, extra = {}) => { const words = he.split(/[\s־]+/).filter(w => /[א-ת]/.test(w)).length;
  return { src: s, kind: 'text', he_plain: he, he_niqqud: he.replace(/([א-ת])(?=[א-ת])/, '$1ָ'), translit: 'x', translit_ru: 'х', ru: 'перевод', glosses: Array.from({ length: words }, () => ({ gloss: 'слово' })), ...extra }; };
const part = (from, to, rows, skipped = []) => ({ src_from: from, src_to: to, rows, skipped });
const good = (s, p) => { const r = checkPart(s, p); assert.equal(r.ok, true, JSON.stringify(r)); return { from: p.src_from, to: p.src_to, body: r.body }; };
const bad = (s, p, code, detail) => { const r = checkPart(s, p); assert.equal(r.error, code, JSON.stringify(r)); if (detail) assert.deepEqual(r.detail, detail); };

test('две строки объединены, одна разделена на три: всё покрыто, видно, что было в файле', () => {
  const s = src('הילד הלך', 'אל הבית.', 'בוקר טוב. ערב טוב. לילה טוב.');
  const a = assemble(s, [good(s, part(0, 2, [row([0, 1], 'הילד הלך אל הבית.'), row([2], 'בוקר טוב.'), row([2], 'ערב טוב.'), row([2], 'לילה טוב.')]))]);
  assert.deepEqual(a.missing, []); assert.deepEqual(a.withoutContext, []);
  assert.deepEqual(a.rows.map(r => [r.order_index, r.hebrew_plain]), [[0, 'הילד הלך אל הבית.'], [1, 'בוקר טוב.'], [2, 'ערב טוב.'], [3, 'לילה טוב.']]);
  assert.equal(a.layers[0].was, 'הילד הלך\nאל הבית.'); assert.equal(a.layers[2].was, 'בוקר טוב. ערב טוב. לילה טוב.');
  assert.deepEqual(a.gloss.map(g => g.order_index), [0, 1, 2, 3]);
});

test('перевёрнутая строка проходит без пометки, но исправление видно', () => {
  const s = src('ןהכ השמ', 'שלום לכם');
  const a = assemble(s, [good(s, part(0, 1, [row([0], 'משה כהן'), row([1], 'שלום לכם')]))]);
  assert.equal(a.layers[0].changed, true); assert.equal(a.layers[1].changed, false); assert.equal(a.fixed, 1);
});

test('сокращение без пометки не проходит, с пометкой проходит', () => {
  const s = src('הילד הלך בבוקר אל בית הספר הישן');
  bad(s, part(0, 0, [row([0], 'הילד הלך')]), 'TEXT_CHANGED', { row: 0, src: [0] });
  const a = assemble(s, [good(s, part(0, 0, [row([0], 'הילד הלך', { fixed: 'на странице строка короче' })]))]);
  assert.equal(a.layers[0].fixed, 'на странице строка короче');
});

test('потерянная строка, строка и там и там, чужая граница', () => {
  const s = src('אחת אחת', 'שתיים שתיים', 'שלוש שלוש');
  bad(s, part(0, 2, [row([0], 'אחת אחת'), row([2], 'שלוש שלוש')]), 'SOURCE_LOST', { src: [1] });
  bad(s, part(0, 1, [row([0], 'אחת אחת'), row([1], 'שתיים שתיים')], [{ src: [1], reason: 'повтор строки' }]), 'SOURCE_TWICE', { src: [1] });
  bad(s, part(0, 1, [row([0], 'אחת אחת'), row([1, 2], 'שתיים שתיים שלוש שלוש')]), 'PART_BORDER', { row: 1, src: [1, 2], from: 0, to: 1 });
  for (const p of [part(0, 3, []), part(2, 1, []), part(-1, 0, []), { rows: [] }, null]) bad(s, p, 'PART_RANGE_INVALID', { lines: 3 });
});

test('пропуск только с причиной словами', () => {
  const s = src('כותרת עליונה', 'שלום לכם');
  for (const reason of [undefined, '', 'junk', 'ок'])
    bad(s, part(0, 1, [row([1], 'שלום לכם')], [{ src: [0], reason }]), 'REASON_REQUIRED', { src: [0] });
  const a = assemble(s, [good(s, part(0, 1, [row([1], 'שלום לכם')], [{ src: [0], reason: 'Колонтитул повторяется на каждой странице' }]))]);
  assert.deepEqual(a.missing, []);
  assert.deepEqual(a.skipped, [{ reason: 'Колонтитул повторяется на каждой странице', lines: [{ page: 1, text: 'כותרת עליונה' }] }]);
});

test('страница-картинка: строки, прочитанные по ней, или причина', () => {
  const s = src('שלום לכם', [2, null], [3, null]);
  bad(s, part(0, 2, [row([0], 'שלום לכם')]), 'SOURCE_LOST', { src: [1, 2] });
  const a = assemble(s, [good(s, part(0, 2, [row([0], 'שלום לכם'), row([1], 'כתוב בתמונה'), row([1], 'עוד שורה')], [{ src: [2], reason: 'Пустая страница' }]))]);
  assert.deepEqual(a.layers.map(l => [l.page, l.unread]), [[1, false], [2, true], [2, true]]);
  assert.equal(a.layers[1].was, '');
});

test('другой язык: хватает строки и перевода; ивритской строке нужно всё', () => {
  const s = src('Only English here', '1970', 'שלום לכם');
  const en = { src: [0], kind: 'text', lang: 'en', he_plain: 'Only English here', ru: 'Здесь только английский' };
  const a = assemble(s, [good(s, part(0, 2, [en, { src: [1], he_plain: '1970' }, row([2], 'שלום לכם')]))]);
  assert.deepEqual(a.withoutContext, []); assert.equal(a.rows[0].hebrew_niqqud, ''); assert.equal(a.rows[1].russian, '1970');
  bad(s, part(2, 2, [row([2], 'שלום לכם', { he_niqqud: '' })]), 'ROW_FIELD_MISSING', { row: 0, field: 'he_niqqud' });
  bad(s, part(2, 2, [row([2], 'שלום לכם', { lang: 'en' })]), 'LANG_INVALID', { row: 0 });
  bad(s, part(0, 0, [{ ...en, ru: '' }]), 'ROW_FIELD_MISSING', { row: 0, field: 'ru' });
  bad(s, part(0, 0, [{ ...en, he_plain: 'Only' }]), 'TEXT_CHANGED');
});

test('без перевода слов часть принята, но названа; досдача закрывает', () => {
  const s = src('שלום לכם', 'תודה רבה'), p = part(0, 1, [row([0], 'שלום לכם', { glosses: [] }), row([1], 'תודה רבה', { glosses: [{ gloss: 'один' }] })]);
  assert.deepEqual(checkPart(s, p).context.map(c => [c.row, c.src]), [[0, [0]], [1, [1]]]);
  const first = good(s, p);
  assert.deepEqual(assemble(s, [first]).withoutContext, [0, 1]);
  const again = good(s, part(1, 1, [row([1], 'תודה רבה')]));
  assert.deepEqual(assemble(s, [first, again]).withoutContext, [0]);
});

test('повторная сдача заменяет, ничего не теряется и не удваивается', () => {
  const s = src('אחת אחת', 'שתיים שתיים', 'שלוש שלוש', 'ארבע ארבע');
  const all = good(s, part(0, 3, [row([0], 'אחת אחת'), row([1, 2], 'שתיים שתיים שלוש שלוש'), row([3], 'ארבע ארבע')]));
  assert.equal(assemble(s, [all, all]).rows.length, 3);
  const two = good(s, part(1, 2, [row([1], 'שתיים שתיים'), row([2], 'שלוש שלוש')]));
  assert.deepEqual(assemble(s, [all, two]).rows.map(r => r.hebrew_plain), ['אחת אחת', 'שתיים שתיים', 'שלוש שלוש', 'ארבע ארבע']);
  // Only half of a joined row is sent anew: the other half is asked for again, never silently lost.
  assert.deepEqual(assemble(s, [all, good(s, part(2, 2, [row([2], 'שלוש שלוש')]))]).missing, [[1, 1]]);
  assert.deepEqual(assemble(s, []).missing, [[0, 3]]);
});

test('вид строки, страница и длина проверяются', () => {
  const s = src([4, 'שלום לכם'], [5, 'תודה רבה']);
  bad(s, part(0, 0, [row([0], 'שלום לכם', { kind: 'poem' })]), 'KIND_INVALID', { row: 0 });
  bad(s, part(0, 0, [row([0], 'שלום לכם', { page: 9 })]), 'PAGE_INVALID', { row: 0, from: 4, to: 5 });
  bad(s, part(0, 0, [row([0], 'שלום לכם '.repeat(80), { fixed: 'x' })]), 'ROW_TOO_LONG', { row: 0, max: 600 });
  const a = assemble(s, [good(s, part(0, 1, [row([0], 'שלום לכם', { kind: 'heading' }), row([1], 'תודה רבה', { kind: undefined })]))]);
  assert.deepEqual(a.layers.map(l => [l.kind, l.page]), [['heading', 4], ['text', 5]]);
});
