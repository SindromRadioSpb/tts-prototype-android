'use strict';
// Engineering atlas in the Reading Room: data route, reader module wiring, locales, service worker.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('atlas data is served from the data volume before public static files', () => {
  const server = read('server.js');
  const route = server.indexOf("app.use('/data/atlas', express.static(path.join(DATA_DIR, 'atlas')");
  assert.ok(route > 0, 'route /data/atlas from DATA_DIR/atlas');
  assert.ok(route < server.indexOf('app.use(express.static(path.join(__dirname, "public")'), 'volume route wins over public');
  const block = server.slice(route, route + 600);
  assert.match(block, /fallthrough: true/);
  assert.match(block, /immutable/);           // sha-named images never change
  assert.match(block, /max-age=300/);         // section JSON is re-published
});

// ---- reader rendering (linkedom) ----
const { parseHTML } = require('linkedom');
const fixture = (name) => JSON.parse(read('tests/fixtures/atlas/' + name));

function env() {
  const { document, window } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  return { document, window, R: api.factory(document), T: (k, fb) => fb };
}

test('image residency releases offscreen sources, restores them on return and disconnects on cleanup', () => {
  const { document, window, R, T } = env();
  let notify, disconnected = false;
  window.IntersectionObserver = class {
    constructor(fn) { notify = fn; }
    observe() {}
    disconnect() { disconnected = true; }
  };
  const section = R.renderSection(T, fixture('s09-belt.json'), {});
  document.body.appendChild(section);
  const img = section.querySelector('img'), src = img.getAttribute('src');
  const stop = require('../public/js/atlas-reader.js').manageImages(section);
  assert.equal(img.hasAttribute('src'), false, 'no eager fetch before intersection');
  notify([{ target: img, isIntersecting: true }]);
  assert.equal(img.getAttribute('src'), src);
  notify([{ target: img, isIntersecting: false }]);
  assert.equal(img.hasAttribute('src'), false);
  assert(img.hasAttribute('width') && img.hasAttribute('height'), 'space is reserved after eviction');
  notify([{ target: img, isIntersecting: true }]);
  assert.equal(img.getAttribute('src'), src);
  stop();
  assert(disconnected);
  assert.equal(img.hasAttribute('src'), false);
  delete window.IntersectionObserver;
});

test('destroying an atlas rejects a late section response and releases the word host', async () => {
  const { document } = env();
  let resolve, attached = 0, detached = 0;
  const pending = new Promise(r => { resolve = r; });
  const reader = require('../public/js/atlas-reader.js').mount(document.querySelector('#m'), {
    fetchJson: () => pending,
    words: { attach: () => attached++, detach: () => detached++ },
  });
  const opening = reader.openSection('s09-belt', 197);
  reader.destroy();
  resolve(fixture('s09-belt.json'));
  await opening;
  assert.equal(document.querySelector('.atlas-root'), null);
  assert.equal(attached, 0);
  assert(detached > 0);
});

test('home lists sections by part with honest translation state and a page jump', () => {
  const { R, T } = env();
  let opened = null;
  const home = R.renderHome(T, fixture('index.json'), (id, page) => { opened = [id, page]; });
  const buttons = home.querySelectorAll('.atlas-section-btn');
  assert.equal(buttons.length, 2);
  assert.match(home.textContent, /переведено/);
  assert.match(home.textContent, /без перевода/);
  const form = home.querySelector('.atlas-jump');
  form.querySelector('input').value = '197';
  form.dispatchEvent(new form.ownerDocument.defaultView.Event('submit'));
  assert.deepEqual(opened, ['s09-belt', 197]);
});

test('translated section: rows, MathML formula with variables, figure regions, pending status', () => {
  const { R, T } = env();
  const section = R.renderSection(T, fixture('s09-belt.json'), {});
  assert.ok(section.querySelector('#atlas-p197'));
  const row = section.querySelector('.atlas-row');
  assert.equal(row.querySelector('.atlas-he').getAttribute('dir'), 'rtl');
  assert.ok(row.querySelector('.atlas-ru').textContent.length > 0);
  assert.ok(section.querySelector('.atlas-math math'), 'build-time MathML is inserted');
  assert.ok(section.querySelectorAll('.atlas-vars tr').length > 0);
  assert.ok(section.querySelector('.atlas-rg[data-region]'));
  assert.match(section.textContent, /ждёт вычитки/);
  assert.match(section.textContent, /Словарь раздела/);
});

test('every figure region is a numbered pin; the labels live in the legend (no text over the scan)', () => {
  const { R, T } = env();
  const data = fixture('s09-belt.json');
  data.pages[0].figures[0].regions = data.pages[0].figures[0].regions.slice(0, 2);   // even a sparse figure
  const section = R.renderSection(T, data, {});
  const fig = section.querySelector('figure[data-ref="' + data.pages[0].figures[0].id + '"]');
  const pins = fig.querySelectorAll('.atlas-rg i');
  assert.equal(pins.length, 2);
  pins.forEach((p) => assert.ok(p.classList.contains('n')));
  assert.equal(fig.querySelectorAll('.atlas-regions li').length, 2);
  assert.equal(section.querySelectorAll('.atlas-rg i:not(.n)').length, 0);
});

// ---- acceptance report 2026-10-30 (docs/research/engineering-atlas/acceptance/) ----
test('R01: a crowded figure shows numbers on the picture and the labels in the legend', () => {
  const { R, T } = env();
  const section = R.renderSection(T, fixture('s09-belt.json'), {});
  const marks = section.querySelectorAll('.atlas-rg i');
  assert.ok(marks.length >= 4);
  marks.forEach((m) => assert.ok(m.classList.contains('n'), 'numbered marker'));
  assert.equal(section.querySelectorAll('.atlas-regions li').length, marks.length);
});

function page(extra) {
  return Object.assign({ page: 5, image: '', items: [], figures: [], tables: [], examples: [], errata: [], editor: [] }, extra);
}
function section(pages) { return { id: 's01', title_he: 'מבוא', title_ru: 'Введение', first: 5, last: 5, translated: true, pages, terms: {} }; }

test('source example anchors do not create empty worked-example cards', () => {
  const { R, T } = env();
  const el = R.renderPage(T, page({examples:[{id:'a97001:p5:e01',title_ru:'',steps:[]},
    {id:'a97001:p5:e02',title_ru:'Проверенный пример',steps:[]}]}));
  assert.equal(el.querySelectorAll('.atlas-example').length, 1);
  assert.match(el.querySelector('.atlas-example').textContent, /Проверенный пример/);
});

test('a second book recognizes captioned margin marks without a book-specific ID list', () => {
  const { R, T } = env();
  const p = page({items:[{id:'a97001:p5:b001',type:'block',kind:'list_item',y:140,he:'יתרון',ru:'Преимущество'}],
    figures:[{id:'a97001:p5:img01',number:null,bbox:[520,100,540,120],caption_he:'יתרונות',caption_ru:'Преимущества',regions:[]}]});
  const el = R.renderPage(T,p);
  assert.equal(el.querySelectorAll('.atlas-mark-group[data-mark="pro"] .atlas-row').length,1);
  assert.equal(el.querySelectorAll('figure').length,0);
});

test('R07: a page with a translated table is not marked "without translation"; empty and partial pages say so', () => {
  const { R, T } = env();
  const table = { title_ru: 'Основные размеры', cells: [{ row: 0, col: 0, rowspan: 1, colspan: 1, he: 'מידות', ru: 'Основные размеры' }] };
  const html = (p) => R.renderPage(T, page(p)).querySelector('.atlas-page-head').textContent;
  assert.doesNotMatch(html({ state: 'translated', translated: true, tables: [table] }), /без перевода/);
  assert.match(html({ state: 'empty', translated: true }), /нет текста/);
  assert.match(html({ state: 'partial', translated: true }), /частично/);
  assert.match(html({ state: 'none', translated: false }), /без перевода/);
});

test('R03/R06: editor notes sit in a closed panel apart from the reading text', () => {
  const { R, T } = env();
  const el = R.renderPage(T, page({ state: 'translated', editor: [{ about: 'formula', ref: 'a97002:p5:f01', text: 'source_text извлёк только знаменатель' }] }));
  const panel = el.querySelector('details.atlas-editor');
  assert.ok(panel && !panel.hasAttribute('open'));
  assert.match(panel.textContent, /Заметки редактора \(1\)/);
  assert.match(panel.textContent, /к формуле: source_text/);
});

test('R02: a formula whose left side was restored says so under the book crop', () => {
  const { R, T } = env();
  const el = R.renderPage(T, page({ items: [{ id: 'a97002:p5:f01', type: 'formula', latex: '\\sin\\alpha=\\frac{a}{c}', crop: '/x.png', lhs_restored: true, vars: [] }] }));
  assert.match(el.querySelector('.atlas-orig').textContent, /только правую часть/);
});

test('R08: a recount shows the computed value, the gap, and rounding apart from a mismatch', () => {
  const { R, T } = env();
  const steps = [
    { compute: 'H1*9550000/n1', bindings: { H1: 10, n1: 600 }, printed: '159170', value: 159166.666666667, math_review: 'core_rounded' },
    { compute: 'x*Fr+y*Fa', bindings: { x: 0.56, Fr: 2000, y: 2, Fa: 600 }, printed: '2200', value: 2320, math_review: 'core_mismatch' }];
  const items = R.renderPage(T, page({ examples: [{ id: 'x', title_ru: 'Пример 4', steps }] })).querySelectorAll('.atlas-steps li');
  assert.match(items[0].textContent, /сошлось с округлением/);
  assert.match(items[0].textContent, /пересчёт даёт 159166\.667/);
  assert.match(items[0].textContent, /разница с напечатанным -3\.33333333 \(0\.0021 %\)/);
  assert.match(items[1].textContent, /арифметика не сошлась/);
  assert.match(items[1].textContent, /разница с напечатанным 120 \(5\.5 %\)/);
  assert.match(items[1].textContent, /не доказанная ошибка/);
});

test('UI03: Russian layers of tables, legends, captions and notes are marked for the Hebrew-only mode', () => {
  const { R, T } = env();
  const el = R.renderSection(T, fixture('s09-belt.json'), {});
  const td = R.renderTable({ title_ru: 'Размеры', title_he: 'מידות', cells: [{ row: 0, col: 0, rowspan: 1, colspan: 1, he: 'קוטר', ru: 'Диаметр' }] });
  assert.equal(td.querySelector('td .atlas-l-ru').textContent, 'Диаметр');
  assert.equal(td.querySelector('td .atlas-l-he').textContent, 'קוטר');
  assert.equal(td.querySelector('caption .atlas-l-ru').textContent, 'Размеры');
  el.querySelectorAll('.atlas-regions li').forEach((li) => assert.ok(li.querySelector('.atlas-l-ru'), 'legend Russian part marked'));
  // a caption is either the page's own caption line (its translation is the row's) or a marked short caption
  el.querySelectorAll('figcaption').forEach((c) => assert.ok(c.querySelector('.atlas-l-ru, .atlas-row > .atlas-ru')));
  const css = read('public/css/atlas-reader.css');
  assert.match(css, /\.atlas-hebrew-only \.atlas-l-ru/);
  assert.match(css, /\.atlas-hebrew-only \.atlas-l-he/);
});

test('UI01: the reader reports the open section and page so the Room can keep them in the address', async () => {
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const calls = [];
  const data = fixture('s09-belt.json');
  const reader = api.mount(document.getElementById('m'), {
    fetchJson: (url) => Promise.resolve(url.endsWith('index.json') ? fixture('index.json') : data),
    onState: (sec, pg, mode) => calls.push([sec, pg, mode]) });
  await reader.openSection('s09-belt', 197);
  assert.deepEqual(calls.pop(), ['s09-belt', 197, 'push']);
  await reader.openSection('s09-belt', 197, { restore: true });
  assert.equal(calls.length, 0, 'restoring from the address does not add a history entry');
  await reader.home();
  assert.deepEqual(calls.pop(), ['', 0, 'push']);
});

test('search reports the number of matches and says when there are none', async () => {
  const { document, window } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const reader = api.mount(document.getElementById('m'), { fetchJson: () => Promise.resolve(fixture('s09-belt.json')) });
  await reader.openSection('s09-belt');
  document.querySelectorAll('.atlas-search-scope option').forEach(o=>o.removeAttribute('selected'));
  document.querySelector('.atlas-search-scope option[value="section"]').setAttribute('selected','');
  const input = document.querySelector('.atlas-search');
  input.value = 'זזזזזז';
  input.dispatchEvent(new window.Event('input'));
  assert.equal(document.querySelector('.atlas-search-count').textContent, 'ничего не найдено');
  input.value = 'ременн';
  input.dispatchEvent(new window.Event('input'));
  assert.match(document.querySelector('.atlas-search-count').textContent, /^1 \/ \d+$/);
});

test('untranslated section shows raw Hebrew and says so', () => {
  const { R, T } = env();
  const section = R.renderSection(T, fixture('s25-size-tolerance.json'), {});
  assert.match(section.textContent, /нет перевода/);
  assert.ok(section.querySelector('.atlas-raw'));
});

test('print view: one sheet per page with a repeating page header and two columns', () => {
  const { R, T } = env();
  const print = R.renderPrint(T, fixture('s09-belt.json'));
  const sheet = print.querySelector('.atlas-psheet table.atlas-sheet');
  assert.ok(sheet.querySelector('thead .atlas-shead'));
  assert.match(sheet.querySelector('thead').textContent, /стр\. 197/);
  assert.ok(print.querySelector('td.atlas-pru') && print.querySelector('td.atlas-phe[lang="he"]'));
});

test('table grid keeps sparse columns and repeats header rows', () => {
  const { R } = env();
  const wrap = R.renderTable({ title_ru: 't', cells: [
    { row: 0, col: 0, rowspan: 1, colspan: 1, ru: 'd' }, { row: 0, col: 1, rowspan: 1, colspan: 1, ru: 'Масса' },
    { row: 1, col: 1, rowspan: 1, colspan: 1, ru: '0.050' }] });
  assert.ok(wrap.querySelector('thead'));
  const last = wrap.querySelector('tbody tr');
  assert.equal(last.querySelectorAll('td').length, 2);
  assert.equal(last.querySelectorAll('td')[1].textContent, '0.050');
});

test('the section bar jumps to any page of the book without the contents', async () => {
  const { document, window } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const loaded = [];
  const reader = api.mount(document.getElementById('m'), {
    fetchJson: (url) => { loaded.push(url); return Promise.resolve(url.endsWith('index.json') ? fixture('index.json') : fixture('s09-belt.json')); } });
  await reader.openSection('s09-belt');
  const form = document.querySelector('.atlas-pagejump');
  form.querySelector('input').value = '485';
  form.dispatchEvent(new window.Event('submit'));
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(loaded.some((u) => u.endsWith('index.json')));
  assert.ok(loaded.some((u) => /sections\/s25-size-tolerance\.json$/.test(u)), 'opens the section that holds page 485');
});

// ---- dots retest 2026-10-30 (docs/research/engineering-atlas/acceptance/2026-10-30-dots-retest/) ----
test('P2-01: figure markers and legend use plain digits, not circled glyphs a font may lack', () => {
  const { R, T } = env();
  const el = R.renderSection(T, fixture('s09-belt.json'), {});
  const marks = [...el.querySelectorAll('.atlas-rg i.n')].map((i) => i.textContent);
  assert.deepEqual(marks.slice(0, 3), ['1', '2', '3']);
  assert.equal(el.querySelector('.atlas-regions li .atlas-mark').textContent, '1');
  assert.doesNotMatch(el.textContent, /[①-⑳]/);
});

test('P2-02: a page jump keeps the requested page in the address and in the jump field', async () => {
  const { document, window } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const calls = [];
  const data = fixture('s09-belt.json');
  const reader = api.mount(document.getElementById('m'), { fetchJson: () => Promise.resolve(data), onState: (s, p, m) => calls.push([s, p, m]) });
  await reader.openSection('s09-belt', 197);
  const input = document.querySelector('.atlas-pagejump input');
  assert.equal(input.value, '197');
  input.value = '197';
  document.querySelector('.atlas-pagejump').dispatchEvent(new window.Event('submit'));
  assert.deepEqual(calls.pop(), ['s09-belt', 197, 'replace']);
});

// ---- polish 2026-10-31: the Room's theme and the Room's column presets ----
test('theme: the atlas follows the Room theme classes and never paints a light surface under theme text', () => {
  const css = read('public/css/atlas-reader.css');
  assert.doesNotMatch(css, /:root\[data-theme/, 'the Room switches themes on body, not on :root');
  assert.match(css, /body\.theme-dark \.atlas-root/);
  assert.match(css, /body:not\(\.theme-light\) \.atlas-root/);
  const screen = css.slice(0, css.indexOf('@media print'));
  // white stays only behind book scans (page thumbnails, figure crops, the original-image overlay)
  screen.split('\n').filter((line) => /#fff\b|#ffffff\b|#f2f4f5|#d8efef/i.test(line) && !/--atlas-/.test(line)).forEach((line) => {
    assert.match(line, /atlas-thumb|atlas-figbox|atlas-orig img|atlas-overlay|atlas-scan|atlas-chipfig img/, 'hard light colour outside a scan: ' + line.trim());
  });
});

function mountWith(layers) {
  const { document, window } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const reported = [];
  const reader = api.mount(document.getElementById('m'), { layers, onLayers: (l) => reported.push(l),
    fetchJson: () => Promise.resolve(fixture('s09-belt.json')) });
  return { document, window, reader, reported };
}

test('columns: the bar offers the Room presets and four columns, applies them and reports the choice', async () => {
  const { document, window, reader, reported } = mountWith({ he: true, niqqud: true, translit: true, ru: true, script: 'lat' });
  await reader.openSection('s09-belt');
  assert.equal(document.querySelector('[data-toggle="hebrew-only"]'), null, 'the old Hebrew-only box is replaced by the column panel');
  const btn = document.querySelector('.atlas-view-btn');
  const panel = document.querySelector('.atlas-view-panel');
  assert.ok(panel.hasAttribute('hidden'));
  btn.dispatchEvent(new window.Event('click'));
  assert.ok(!panel.hasAttribute('hidden'));
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  const presets = panel.querySelectorAll('[data-preset]');
  assert.equal(presets.length, 6);
  assert.equal(panel.querySelector('[data-preset="all"]').getAttribute('aria-checked'), 'true');
  const section = document.querySelector('.atlas-section');
  panel.querySelector('[data-preset="niqqud"]').dispatchEvent(new window.Event('click'));
  assert.ok(section.classList.contains('atlas-hide-he'));
  assert.ok(section.classList.contains('atlas-hide-translit'));
  assert.ok(!section.classList.contains('atlas-hide-niqqud'));
  assert.ok(!section.classList.contains('atlas-hebrew-only'));
  assert.deepEqual(reported.pop(), { he: false, niqqud: true, translit: false, ru: true, script: 'lat' });
  const ru = panel.querySelector('input[data-col="ru"]');
  ru.checked = false; ru.dispatchEvent(new window.Event('change'));
  assert.ok(section.classList.contains('atlas-hebrew-only'), 'no translation = every Russian layer hidden');
  assert.equal(panel.querySelector('[data-preset="hebrew"]').getAttribute('aria-checked'), 'true');
  // the last Hebrew-side column cannot be switched off: a row always has its source
  assert.ok(panel.querySelector('input[data-col="niqqud"]').disabled);
  panel.querySelector('[data-script="cyr"]').dispatchEvent(new window.Event('click'));
  assert.ok(section.classList.contains('atlas-tl-cyr'));
  assert.equal(reported.pop().script, 'cyr');
});

test('columns: a row without a pointed line keeps its Hebrew when the plain column is off', () => {
  const { R, T } = env();
  const row = R.renderPage(T, { page: 1, items: [{ id: 'b1', he: 'מבוא', ru: 'Введение' }] }, {});
  assert.ok(row.querySelector('.atlas-he.atlas-he-sole'));
  const css = read('public/css/atlas-reader.css');
  assert.match(css, /\.atlas-hide-he [^{]*:not\(\.atlas-he-sole\)/);
});

test('columns: the Room hands its saved columns to the atlas and stores the atlas choice', () => {
  const ui = read('public/js/library-ui.js');
  const at = ui.indexOf('window.AtlasReader.mount(');
  const call = ui.slice(at, at + 1200);
  assert.match(call, /layers:/);
  assert.match(call, /onLayers:/);
  assert.match(call, /saveReaderCfg\(\)/);
});

test('columns: the panel labels are translated in every interface language', () => {
  ['ru', 'en', 'he'].forEach((lang) => {
    const src = read('public/i18n/locales/' + lang + '.js');
    const line = src.split('\n').find((l) => l.startsWith('window.I18N_LOCALES.' + lang + '.atlas = '));
    const atlas = JSON.parse(line.slice(line.indexOf('= ') + 2).replace(/;\s*$/, ''));
    assert.ok(atlas.columns, lang + ' atlas.columns');
    ['he', 'niqqud', 'translit', 'ru', 'custom', 'script', 'lat', 'cyr'].forEach((k) => assert.ok(atlas.col && atlas.col[k], lang + ' atlas.col.' + k));
  });
});

// ---- owner review 2026-10-31: row layout, margin marks, figure placement, page proofreading ----
function bookPage14() {
  // the shape of a97002 p14: 👍 above five advantages, 👎 above the drawbacks (tiny unnumbered margin figures)
  const li = (n, y) => ({ id: 'a97002:p14:b' + n, type: 'block', kind: 'list_item', y, he: '• ' + n, he_niqqud: '• ' + n, translit: 't' + n, ru: '• ru' + n,
    status: { language_review: 'producer_checked', owner_status: 'none' } });
  const icon = (id, y, he, ru) => ({ id, number: null, bbox: [522, y, 552, y + 29], caption_he: '', caption_ru: '',
    regions: [{ id: id + ':r', bbox: [522, y, 552, y + 29], label_he: he, label_ru: ru, links: [] }] });
  return page({ page: 14, state: 'translated', translated: true,
    items: [li(1, 147), li(2, 176), li(3, 206), li(4, 234), li(5, 262), li(6, 355), li(7, 383), li(8, 412),
      { id: 'a97002:p14:b9', type: 'block', kind: 'prose', y: 525, he: 'המלצות:', ru: 'Рекомендации:' }],
    figures: [icon('a97002:p14:img01', 104, '👍', 'Преимущества (графический значок)'), icon('a97002:p14:img02', 310, '👎', 'Недостатки (графический значок)')] });
}

test('margin marks wrap their own text: 👍 over the advantages, 👎 over the drawbacks, no stray pictures', () => {
  const { R, T } = env();
  const el = R.renderPage(T, bookPage14());
  const groups = el.querySelectorAll('.atlas-mark-group');
  assert.equal(groups.length, 2);
  assert.equal(groups[0].getAttribute('data-mark'), 'pro');
  assert.match(groups[0].querySelector('.atlas-mark-head').textContent, /👍.*Преимущества.*יתרונות/);
  assert.equal(groups[0].querySelectorAll('.atlas-row').length, 5);
  assert.equal(groups[1].getAttribute('data-mark'), 'con');
  assert.equal(groups[1].querySelectorAll('.atlas-row').length, 3);
  assert.ok(!groups[1].textContent.includes('Рекомендации'), 'the group ends with the list');
  assert.equal(el.querySelectorAll('figure').length, 0, 'the marks are not drawn as figures');
});

test('a ❗ mark highlights the paragraph right below it, and print keeps the mark as a heading', () => {
  const { R, T } = env();
  const p = page({ page: 13, state: 'translated', translated: true,
    items: [{ id: 'a', type: 'block', kind: 'prose', y: 340, he: 'א', ru: 'A' }, { id: 'b', type: 'block', kind: 'prose', y: 603, he: 'ב', ru: 'B' }],
    figures: [{ id: 'i', number: null, bbox: [542, 583, 553, 614], regions: [{ id: 'r', bbox: [542, 583, 553, 614], label_he: '!', label_ru: 'Внимание', links: [] }] }] });
  const g = R.renderPage(T, p).querySelector('.atlas-mark-group[data-mark="attn"]');
  assert.equal(g.querySelector('.atlas-row').getAttribute('data-ref'), 'b');
  const print = R.renderPrint(T, section([p]));
  assert.ok(print.querySelector('tr.atlas-pmark[data-mark="attn"]'));
  assert.equal(print.querySelectorAll('figure').length, 0);
});

test('a numbered figure stands above its own caption line, which keeps its study layers', () => {
  const { R, T } = env();
  const p = page({ page: 13, state: 'translated', translated: true,
    items: [{ id: 'a', type: 'block', kind: 'prose', y: 340, he: 'א', ru: 'A' },
      { id: 'cap', type: 'block', kind: 'caption', y: 562, he: 'איור 10', he_niqqud: 'אִיּוּר 10', translit: 'iyur 10', ru: 'Рисунок 10' },
      { id: 'b', type: 'block', kind: 'prose', y: 603, he: 'ב', ru: 'B' }],
    figures: [{ id: 'f10', number: 10, bbox: [101, 410, 494, 547], crop: '/x.png', caption_he: 'איור 10', caption_ru: 'Рисунок 10',
      regions: [{ id: 'r1', bbox: [110, 420, 200, 500], label_he: 'מסמרה', label_ru: 'Заклёпка', links: [] }] }] });
  const main = R.renderPage(T, p).querySelector('.atlas-main');
  const order = [...main.children].map((n) => n.getAttribute('data-ref'));
  assert.deepEqual(order, ['a', 'f10', 'b'], 'figure between the paragraphs, as in the book');
  const fig = main.querySelector('figure');
  assert.equal(fig.querySelector('figcaption .atlas-row').getAttribute('data-ref'), 'cap');
  assert.ok(fig.querySelector('figcaption .atlas-niqqud'), 'caption keeps the pointed line');
  assert.equal(main.querySelectorAll('[data-ref="cap"]').length, 1, 'the caption is not repeated');
});

test('a row is Hebrew | transliteration, then pointed Hebrew | translation, without per-row status', () => {
  const { R, T } = env();
  const el = R.renderPage(T, bookPage14());
  const cells = [...el.querySelector('.atlas-row').children].map((c) => c.className);
  assert.deepEqual(cells, ['atlas-he', 'atlas-translit', 'atlas-he atlas-niqqud', 'atlas-ru']);
  assert.equal(el.querySelectorAll('.atlas-row .atlas-badge').length, 0);
  const css = read('public/css/atlas-reader.css');
  assert.match(css, /\.atlas-row \{[^}]*grid-auto-flow: row dense/);
  assert.match(css, /\.atlas-row > \.atlas-he \{ grid-column: 1; \}/);
});

test('proofreading is one mark per page; only the owner gets the checkbox and it saves', async () => {
  const { R, T } = env();
  const head = R.renderPage(T, bookPage14()).querySelector('.atlas-page-head');
  assert.equal(head.querySelectorAll('.atlas-review').length, 1);
  assert.match(head.textContent, /ждёт вычитки/);
  const el = R.renderPage(T, bookPage14()).querySelector('.atlas-review');
  R.paintReview(T, el, false, true);
  assert.ok(el.querySelector('input[type="checkbox"]:not([checked])'));
  R.paintReview(T, el, true, false);
  assert.match(el.textContent, /✓ вычитано/);
  assert.ok(!el.querySelector('input'));

  const { document, window } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const data = section([bookPage14()]); data.first = 14; data.last = 14;
  const saved = [];
  const reader = api.mount(document.getElementById('m'), { t: (k, fb) => fb, fetchJson: async () => data,
    review: { load: async () => ({ pages: {} }), canEdit: async () => true,
      save: async (n, on) => { saved.push([n, on]); return { pages: on ? { [n]: {} } : {} }; } } });
  await reader.openSection('s01', 0, { restore: true });
  await new Promise((r) => setTimeout(r, 0));
  const box = document.querySelector('.atlas-review input');
  assert.ok(box, 'owner sees the checkbox');
  box.checked = true;
  box.dispatchEvent(new window.Event('change', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(saved, [[14, true]]);
  assert.equal(document.querySelector('.atlas-review').getAttribute('data-done'), '1');
  assert.match(document.querySelector('.atlas-review-count').textContent, /1 \/ 1/);
});

test('proofreading marks: the server keeps them on the data volume and only the owner writes', async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-review-'));
  const routes = {};
  const app = { get: (p, h) => { routes['GET ' + p] = h; }, post: (p, ...hs) => { routes['POST ' + p] = hs[hs.length - 1]; } };
  let user = { id: 'u1', role: 'member' };
  require('../lib/atlasReview').installRoutes(app, { dir, requireUser: async () => ({ user, session: {} }), requireCsrf: () => true });
  const call = async (key, params, body) => {
    const out = {}; const res = { set() { return res; }, status(c) { out.status = c; return res; }, json(j) { out.json = j; return res; } };
    await routes[key]({ params, body }, res); return out;
  };
  let r = await call('POST /api/atlas/:id/review', { id: 'a97002' }, { page: 14, reviewed: true });
  assert.equal(r.status, 403);
  user = { id: 'u1', role: 'owner' };
  r = await call('POST /api/atlas/:id/review', { id: 'a97002' }, { page: 14, reviewed: true });
  assert.ok(r.json.ok && r.json.pages['14']);
  assert.equal(r.json.pages['14'].by, undefined, 'who reviewed is not published');
  r = await call('GET /api/atlas/:id/review', { id: 'a97002' });
  assert.ok(r.json.pages['14']);
  r = await call('POST /api/atlas/:id/review', { id: '../x' }, { page: 1, reviewed: true });
  assert.equal(r.status, 404);
  r = await call('POST /api/atlas/:id/review', { id: 'a97002' }, { page: 14, reviewed: false });
  assert.deepEqual(r.json.pages, {});
  assert.match(read('server.js'), /require\("\.\/lib\/atlasReview"\)\.installRoutes\(app, \{ dir: path\.join\(DATA_DIR, "atlas-review"\)/);
});

test('margin marks and proofreading are labelled in every interface language', () => {
  ['ru', 'en', 'he'].forEach((lang) => {
    const src = read('public/i18n/locales/' + lang + '.js');
    const line = src.split('\n').find((l) => l.startsWith('window.I18N_LOCALES.' + lang + '.atlas = '));
    const atlas = JSON.parse(line.slice(line.indexOf('= ') + 2).replace(/;\s*$/, ''));
    ['pro', 'con', 'attn'].forEach((k) => assert.ok(atlas.mark && atlas.mark[k], lang + ' atlas.mark.' + k));
    ['pending', 'done', 'count', 'short', 'ownerHint', 'doneHint', 'pendingHint', 'saveError'].forEach((k) => assert.ok(atlas.review && atlas.review[k], lang + ' atlas.review.' + k));
  });
});

// ---- owner wave 2 (2026-10-31): tables in the text, contents progress, phone rows ----
const cell = (row, col, he, ru) => ({ row, col, rowspan: 1, colspan: 1, he, ru: ru == null ? he : ru });

test('a table takes the place of its own flattened copy in the text', () => {
  const { R, T } = env();
  const el = R.renderPage(T, page({ items: [
    { id: 'a', type: 'block', kind: 'heading', y: 100, he: 'עמידה', ru: 'Прочность' },
    { id: 'flat', type: 'block', kind: 'other', y: 150, he: 'סוג המאמץ תנאי חוזק גזירה מעיכה', ru: 'Вид; условие; срез; смятие' },
    { id: 'b', type: 'block', kind: 'prose', y: 300, he: 'טקסט', ru: 'Текст' }],
  tables: [{ id: 't1', cells: [cell(0, 0, 'סוג המאמץ', 'Вид'), cell(0, 1, 'תנאי חוזק', 'Условие'), cell(1, 0, 'גזירה', 'Срез'), cell(2, 0, 'מעיכה', 'Смятие')] }] }));
  const order = [...el.querySelector('.atlas-main').children].map((n) => n.getAttribute('data-ref'));
  assert.deepEqual(order, ['a', 'flat', 'b'], 'the table stands where the flattened line was');
  assert.ok(el.querySelector('.atlas-tablewrap[data-ref="flat"] table'));
  assert.ok(!el.querySelector('.atlas-row[data-ref="flat"]'), 'the flattened line itself is gone');
});

test('a symbol table follows «טבלת סמלים»; an unplaceable table stays at the end of the page', () => {
  const { R, T } = env();
  const el = R.renderPage(T, page({ items: [
    { id: 'h', type: 'block', kind: 'prose', y: 100, he: 'טבלת סמלים', ru: 'Таблица обозначений' },
    { id: 'b', type: 'block', kind: 'prose', y: 300, he: 'טקסט אחר', ru: 'Другой текст' }],
  tables: [{ id: 'sym', cells: [cell(0, 0, 'יחידות', 'Единицы'), cell(0, 1, 'תיאור', 'Описание'), cell(0, 2, 'סמל', 'Обозначение')] },
    { id: 'lost', cells: [cell(0, 0, 'אלפא', 'Альфа'), cell(1, 0, 'בטא', 'Бета')] }] }));
  const order = [...el.querySelector('.atlas-main').children].map((n) => n.getAttribute('data-ref'));
  assert.deepEqual(order, ['h', 'sym', 'b', 'lost']);
});

test('a table drawn from a scanned figure follows that figure', () => {
  const { R, T } = env();
  const el = R.renderPage(T, page({ items: [{ id: 'a', type: 'block', kind: 'prose', y: 100, he: 'א', ru: 'A' }, { id: 'b', type: 'block', kind: 'prose', y: 500, he: 'ב', ru: 'B' }],
    figures: [{ id: 'fig', number: null, bbox: [50, 200, 500, 400], crop: '/x.png', regions: [] }],
    tables: [{ id: 'ft', parent: 'fig', cells: [cell(0, 0, 'x', 'x')] }] }));
  const order = [...el.querySelector('.atlas-main').children].map((n) => n.getAttribute('data-ref'));
  assert.deepEqual(order, ['a', 'fig', 'ft', 'b']);
});

test('table cells: raw LaTeX becomes symbols with sub/superscripts; only a label row is the header', () => {
  const { R } = env();
  const t = R.renderTable({ cells: [cell(0, 0, 'סמל', 'Обозначение'), cell(0, 1, 'תיאור', 'Описание'),
    cell(1, 0, '\\tau_S'), cell(1, 1, 'גזירה', 'Срез'), cell(2, 0, '[\\sigma_{Lc}]'), cell(2, 1, 'מעיכה', 'Смятие')] });
  const tds = [...t.querySelectorAll('tbody td')].map((td) => td.innerHTML);
  assert.ok(tds.some((x) => x.includes('τ<sub>S</sub>')), tds.join(' | '));
  assert.ok(tds.some((x) => x.includes('[σ<sub>Lc</sub>]')));
  assert.equal(t.querySelectorAll('thead tr').length, 1);
  assert.equal(t.querySelectorAll('tbody tr').length, 2, 'label-less rows are body rows, not bold headers');
  const two = R.renderTable({ cells: [cell(0, 0, 'd ≤ 8'), cell(0, 1, 'בקור', 'холодная'), cell(1, 0, 'd > 8'), cell(1, 1, 'בחום', 'горячая')] });
  assert.equal(two.querySelectorAll('thead tr').length, 0);
  assert.ok(!t.textContent.includes('\\'), 'no backslash left');
});

test('contents: each translated section shows its proofreading progress, and the book total', async () => {
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const reader = api.mount(document.getElementById('m'), { t: (k, fb) => fb, fetchJson: async () => fixture('index.json'),
    review: { load: async () => ({ pages: { 197: {}, 198: {} } }), canEdit: async () => false, save: async () => ({}) } });
  await reader.home({ restore: true });
  await new Promise((r) => setTimeout(r, 0));
  const rev = [...document.querySelectorAll('.atlas-sec-review')];
  assert.equal(rev.length, fixture('index.json').sections.filter((s) => s.translated).length);
  assert.ok(rev.some((e) => /вычитано 2 \//.test(e.textContent)), rev.map((e) => e.textContent).join(' | '));
  assert.match(document.querySelector('.atlas-home-review').textContent, /вычитано страниц: 2 \//);
});

test('phones keep the 2×2 row (owner, 2026-10-31): no single-column override for rows', () => {
  const css = read('public/css/atlas-reader.css');
  const phone = css.slice(css.indexOf('@media (max-width: 760px)'), css.indexOf('/* ---- print'));
  assert.doesNotMatch(phone, /\.atlas-row \{ grid-template-columns: 1fr/);
  assert.doesNotMatch(phone, /grid-column: 1 !important/);
});

test('two marks over one merged block keep both labels (supplier merged pros and cons, a97002 p198/p210/p235)', () => {
  const { R, T } = env();
  const icon = (id, y, ru) => ({ id, number: null, bbox: [522, y, 552, y + 29], regions: [{ id: id + ':r', bbox: [522, y, 552, y + 29], label_he: '', label_ru: ru, links: [] }] });
  const el = R.renderPage(T, page({ items: [{ id: 'm', type: 'block', kind: 'prose', y: 338, he: 'כוח חיכוך גבוה; יקרה יותר', ru: 'Высокое трение; дороже' }],
    figures: [icon('p', 250, 'Пиктограмма преимуществ'), icon('c', 303, 'Пиктограмма недостатков')] }));
  const g = el.querySelector('.atlas-mark-group');
  assert.equal(g.getAttribute('data-mark'), 'mixed');
  assert.match(g.querySelector('.atlas-mark-head').textContent, /Преимущества.*Недостатки/);
});

// ---- whole-book quality audit 2026-10-31 (docs/planning/ENGINEERING_ATLAS_QUALITY_STANDARD.md) ----
const smallFig = (id, y, he, ru, w = 30) => ({ id, number: null, bbox: [520, y, 520 + w, y + 30], crop: '/c.png',
  regions: [{ id: id + ':r', bbox: [520, y, 520 + w, y + 30], label_he: he, label_ru: ru, links: [] }] });

test('3.1/3.2: a target becomes «🎯 Цель расчёта», tolerance signs show as signs, unlabelled book icons are known, 1×1 junk is dropped', () => {
  const { R, T } = env();
  const items = [{ id: 'a', type: 'block', kind: 'prose', y: 150, he: 'בדיקת תנאי התכנון', ru: 'Проверка условий' }];
  let el = R.renderPage(T, page({ items, figures: [smallFig('x', 130, '', 'Редакционное описание: мишень со стрелой, печатной текстовой подписи нет.')] }));
  assert.match(el.querySelector('.atlas-mark-group[data-mark="goal"] .atlas-mark-head').textContent, /🎯.*Цель расчёта.*מטרה/);
  assert.doesNotMatch(el.textContent, /Редакционное/);
  el = R.renderPage(T, page({ page: 505, items, figures: [smallFig('y', 130, '⌖', 'Знак позиционного допуска')] }));
  assert.match(el.querySelector('.atlas-mark-group[data-mark="sym"]').textContent, /⌖.*Знак позиционного допуска/);
  el = R.renderPage(T, page({ page: 348, items, figures: [Object.assign(smallFig('a97002:p348:img01', 130, '', ''), { regions: [] })] }));
  assert.ok(el.querySelector('.atlas-mark-group[data-mark="goal"]'), 'the unlabelled target of p348');
  el = R.renderPage(T, page({ items, figures: [{ id: 'j', number: null, bbox: [516, 596, 517, 597], crop: '/j.png', regions: [] }] }));
  assert.equal(el.querySelectorAll('figure').length, 0);
});

test('4.3: supplier remarks leave the reading text; the learner part of a note stays, the report goes to the editor notes', () => {
  const { R, T } = env();
  assert.equal(R.cleanMeta('Условный знак жёсткой заделки; редакционное описание'), 'Условный знак жёсткой заделки');
  assert.equal(R.cleanMeta('Шарнир на катке (графический знак, редакционное описание)'), 'Шарнир на катке');
  assert.equal(R.cleanMeta('Редакционное описание: знак «большой палец вверх».'), 'знак «большой палец вверх».');
  assert.equal(R.cleanMeta('Прямой угол — редакционное описание квадратного знака'), 'Прямой угол');
  const parts = R.noteParts('Shift tan означает арктангенс; градусы. Печатное фиксированное 30° сохранено, не заменено произвольным α.');
  assert.equal(parts.reader, 'Shift tan означает арктангенс; градусы.');
  assert.match(parts.editor, /сохранено/);
  assert.equal(R.noteParts('Полная дробь собрана по PNG. Sourcebbox сохранён исходным.').reader, '');
  const el = R.renderPage(T, page({ items: [{ id: 'f', type: 'formula', y: 100, latex: 'a=b', note: 'Радикал восстановлен по странице. Единицы: mm.', vars: [] }] }));
  assert.equal(el.querySelector('.atlas-formula .atlas-note').textContent, 'Единицы: mm.');
  assert.match(el.querySelector('details.atlas-editor').textContent, /восстановлен/);
});

test('1.1/2.3: copies of a table — «= = = =», a column of symbols, a flattened number line, a cut-out numerator — are not shown twice', () => {
  const { R, T } = env();
  const el = R.renderPage(T, page({ items: [
    { id: 'h', type: 'block', kind: 'prose', y: 90, he: '1) מידות תבריג', ru: '1) Размеры резьбы' },
    { id: 'eq', type: 'formula', y: 100, latex: '\\begin{matrix}=\\\\=\\\\=\\end{matrix}', vars: [] },
    { id: 'sym', type: 'formula', y: 110, latex: '\\begin{gathered}d\\\\p\\\\d_1\\end{gathered}', vars: [] },
    { id: 'num', type: 'formula', y: 120, latex: '[\\sigma_e]\\pi d_1^2', vars: [] },
    { id: 'q', type: 'formula', y: 130, latex: 'Q=\\frac{[\\sigma_e]\\pi d_1^2}{4}', vars: [] },
    { id: 'flat', type: 'block', kind: 'other', y: 140, he: 'M2 M2.5 M3 M3.5 M4 M5 1.5 2 2.5 3 3.5 4 1.1 1.2', ru: 'M2 M2.5 M3 M3.5 M4 M5 1.5 2 2.5 3 3.5 4 1.1 1.2' }],
  tables: [{ id: 't', cells: [cell(0, 0, 'd'), cell(0, 1, '='), cell(0, 2, 'mm'), cell(1, 0, 'p'), cell(1, 1, '='), cell(1, 2, 'mm')] }] }));
  ['eq', 'sym', 'num', 'flat'].forEach((id) => assert.ok(!el.querySelector('.atlas-main > [data-ref="' + id + '"]'), id + ' hidden'));
  assert.ok(el.querySelector('[data-ref="q"]'), 'the full formula stays');
});

test('5: table columns in reading order (symbol first), units named once, supplier table titles cleaned', () => {
  const { R, T } = env();
  const el = R.renderPage(T, page({ items: [{ id: 'h', type: 'block', kind: 'prose', y: 90, he: 'טבלת סמלים', ru: 'Таблица обозначений' }],
    tables: [{ id: 't', title_ru: 'Печатная компоновка формул наружного диаметра', cells: [cell(0, 0, 'יחידות', 'Единицы'), cell(0, 1, 'תיאור', 'Описание'), cell(0, 2, 'סמל', 'Символ'),
      cell(1, 0, 'mm', 'mm'), cell(1, 1, 'קוטר', 'Диаметр'), cell(1, 2, 'd', 'd'),
      Object.assign(cell(2, 0, '12', '12'), { unit: 'mm' }), cell(2, 1, 'אורך', 'Длина'), cell(2, 2, 'L', 'L')] }] }));
  const head = [...el.querySelector('.atlas-table tr').children].map((td) => td.querySelector('.atlas-l-ru').textContent);
  assert.deepEqual(head, ['Символ', 'Описание', 'Единицы']);
  assert.equal(el.querySelector('.atlas-table caption').textContent.trim(), 'Формулы наружного диаметра');
  assert.ok(!el.querySelector('.atlas-table td small'), 'mm is a column label, not repeated after 12');
  assert.ok(el.querySelector('.atlas-table td .atlas-l-he'), 'the book Hebrew is in the cell');
});

test('6: a legend groups equal labels; letters-only figures and figures whose labels a table repeats show clean; a one-label picture is a chip', () => {
  const { R, T } = env();
  const reg = (id, x, he, ru) => ({ id, bbox: [x, 10, x + 10, 20], label_he: he, label_ru: ru, links: [] });
  let el = R.renderPage(T, page({ items: [], figures: [{ id: 'f', number: null, bbox: [0, 0, 300, 200], crop: '/f.png',
    regions: [reg('a', 10, 'F', 'Сила F'), reg('b', 100, 'F', 'Сила F'), reg('c', 200, 't', 'Толщина t')] }] }));
  assert.equal(el.querySelectorAll('.atlas-regions li').length, 2);
  assert.equal(el.querySelectorAll('.atlas-rg').length, 3);
  el = R.renderPage(T, page({ items: [], figures: [{ id: 'g', number: null, bbox: [0, 0, 300, 200], crop: '/g.png',
    regions: [reg('a', 10, 'C', 'C'), reg('b', 100, 'a', 'a')] }] }));
  assert.equal(el.querySelectorAll('.atlas-rg').length, 0);
  el = R.renderPage(T, page({ items: [], figures: [smallFig('m', 100, '8.8', '8.8 — маркировка головки', 30)] }));
  assert.ok(el.querySelector('figure.atlas-chipfig'));
  assert.equal(el.querySelectorAll('.atlas-rg').length, 0);
});

test('2.6: a possible misprint is one line that opens; print shows it in full', () => {
  const { R, T } = env();
  const x = { id: 'e', target: 'a', as_printed: '660', proposed: '640', explanation_ru: 'Пояснение', origin: 'core' };
  const el = R.renderPage(T, page({ items: [{ id: 'a', type: 'block', kind: 'prose', y: 10, he: 'א', ru: 'A' }], errata: [x] }));
  const d = el.querySelector('details.atlas-erratum');
  assert.ok(d && !d.hasAttribute('open'));
  assert.match(d.querySelector('summary').textContent, /660.*640/);
  const print = R.renderPrint(T, section([page({ items: [{ id: 'a', type: 'block', kind: 'prose', y: 10, he: 'א', ru: 'A' }], errata: [x] })]));
  assert.ok(print.querySelector('div.atlas-erratum'));
});

test('the audit script checks every page of the book against the quality standard', () => {
  const src = read('scripts/atlas/audit-reader.cjs');
  assert.match(src, /ENGINEERING_ATLAS_QUALITY_STANDARD\.md/);
  ['1.7', '4.3', '4.4', '4.5', '6.2', '3.2'].forEach((rule) => assert.ok(src.includes("'" + rule + "'"), 'rule ' + rule));
  assert.ok(fs.existsSync(path.join(root, 'docs/planning/ENGINEERING_ATLAS_QUALITY_STANDARD.md')));
});

// Search is a mounted surface: a missing index is never reported as zero hits.
test('book search on home distinguishes unavailable index',async()=>{
 const {document,T}=env();const reader=require('../public/js/atlas-reader').mount(document.getElementById('m'),{t:T,fetchJson:async url=>{if(url.endsWith('index.json'))return fixture('index.json');throw Error('offline');}});
 await reader.home();assert.ok(document.querySelector('form[role="search"]'));await reader.search('пружина');assert.ok(document.querySelector('[data-search-unavailable]'));assert.equal(document.querySelectorAll('[data-search-result]').length,0);
});
test('book search result opens exact target and returns to retained query',async()=>{
 const {document,window,T}=env(),S=require('../public/js/atlas-search');const section=fixture('s09-belt.json');const ix=S.buildIndex([section]);const states=[];
 const reader=require('../public/js/atlas-reader').mount(document.getElementById('m'),{t:T,searchEngine:S,fetchJson:async url=>url.endsWith('index.json')?fixture('index.json'):url.endsWith('search.json')?ix:url.endsWith('search-details.json')?ix.details:section,onState:(...args)=>states.push(args)});
 await reader.home();await reader.search('ремень');const button=document.querySelector('[data-search-result]');assert.ok(button);button.dispatchEvent(new window.Event('click'));await new Promise(r=>setTimeout(r,30));assert.ok(document.querySelector('.atlas-section'));assert.ok(document.querySelector('.atlas-hit'));document.querySelector('.atlas-return-results').dispatchEvent(new window.Event('click'));await new Promise(r=>setTimeout(r,30));assert.equal(document.querySelector('.atlas-search').value,'ремень');assert.ok(states.some(x=>x[3]&&x[3].query==='ремень'));
});

test('atlas query and scope survive the Room sanitizer and URL round trip',async()=>{
 const core=await import(require('node:url').pathToFileURL(path.join(root,'public/js/room-b6-core.js')).href);
 const state=core.sanitizePresentationState({surface:'corpus',corpus:'atlas:a97002',anchor:{itemId:'',rowIndex:0,query:'והקפיץ',scope:'section',sid:'s05-springs',scroll:250}});
 const restored=core.presentationStateFromHash(core.presentationHash(state));assert.deepEqual(restored.anchor,state.anchor);
 const unrelated=core.sanitizePresentationState({...state,corpus:'benyehuda'});assert.equal(unrelated.anchor.query,undefined);
});

test('six-word Hebrew condition opens page coverage with formula links',async()=>{
 const {document,T}=env(),S=require('../public/js/atlas-search'),section=fixture('s09-belt.json'),ix=S.buildIndex([section]);
 const reader=require('../public/js/atlas-reader').mount(document.getElementById('m'),{t:T,searchEngine:S,fetchJson:async url=>url.endsWith('index.json')?fixture('index.json'):url.endsWith('search.json')?ix:section});
 await reader.search('גלגל מניע גלגל מונע תמסורת רצועה');assert.ok(document.querySelector('.atlas-search-fragment'));assert.ok(document.querySelectorAll('[data-search-result]').length);assert.match(document.querySelector('.atlas-search-results').textContent,/Формулы/);
});
// ---- search acceptance 2026-11-02 (docs/research/engineering-atlas/2026-11-02-search-acceptance/) ----
test('symbol card shows the notation with its subscript and unit, a long page list folds', async () => {
  const {document,window,T}=env(),S=require('../public/js/atlas-search');
  const pages=[];for(let p=1;p<=20;p++)pages.push({page:p,items:[{id:'a97002:p'+p+':b1',type:'block',he:'קפיץ',ru:'Пружина',terms:['a97002:term:t#t']}]});
  pages[0].items.push({id:'a97002:p1:f1',type:'formula',latex:'[\\sigma_{lc}]=F',vars:[{latex:'[\\sigma_{lc}]',ru:'Допускаемое напряжение смятия',unit:'MPa',ref:'a97002:p1:f1#s'}]});
  const book={id:'s1',first:1,last:20,pages,terms:{'a97002:term:t':{lemma_he:'קפיץ',senses:[{ru:'пружина'}]}}};
  const ix=S.buildIndex([book]);
  const reader=require('../public/js/atlas-reader').mount(document.getElementById('m'),{t:T,searchEngine:S,fetchJson:async url=>url.endsWith('index.json')?{sections:[{id:'s1',first:1,last:20,he:'קפיצים',ru:'Пружины',translated:true}]}:url.endsWith('search.json')?ix:url.endsWith('search-details.json')?ix.details:book});
  await reader.search('σ_lc');
  const sym=document.querySelector('.atlas-result-symbol');
  assert.ok(sym,'symbol card');assert.equal(sym.querySelector('sub').textContent,'lc');assert.match(sym.textContent,/σ/);assert.equal(sym.querySelector('.atlas-result-unit').textContent,'MPa');
  await reader.search('קפיץ');
  const chips=Array.from(document.querySelectorAll('.atlas-result-pages button'));
  assert.equal(chips.filter(b=>!b.hasAttribute('hidden')&&!b.classList.contains('atlas-result-pages-more')).length,12);
  const more=document.querySelector('.atlas-result-pages-more');assert.equal(more.textContent,'+8');
  more.dispatchEvent(new window.Event('click'));
  assert.equal(document.querySelectorAll('.atlas-result-pages button[hidden]').length,0);
});

// ---- Listening (P3 V3): recordings checked against the text on screen; no manifest — no buttons ----
function listenFixture() {
  const Speech = require('../public/js/atlas-speech.js');
  const crypto = require('node:crypto');
  const data = fixture('s09-belt.json');
  const items = {};
  const readable = data.pages[0].items.filter((it) => Speech.readable(it));
  readable.forEach((it, n) => {
    items[it.id] = { key: String(n).padStart(2, '0').repeat(32), src: crypto.createHash('sha256').update(Speech.sourceOf(it)).digest('hex') };
  });
  const blocks = readable.filter((x) => x.type !== 'formula').length, formulas = readable.length - blocks;
  const manifest = { schema: 'linguistpro.atlas-audio.1', atlas_id: 'a97002', section: 's09-belt', items,
    coverage: { blocks: [blocks, blocks + 1], formulas: [formulas, formulas] } };
  return { data, manifest, readable };
}
function fakeAudio() {
  const handlers = {};
  return { src: '', playbackRate: 1, played: [], paused: true,
    addEventListener(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    fire(ev) { (handlers[ev] || []).forEach((fn) => fn()); },
    play() { this.paused = false; this.played.push(this.src); this.fire('play'); return Promise.resolve(); },
    pause() { this.paused = true; this.fire('pause'); },
    removeAttribute() { this.src = ''; } };
}
async function settle() { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); }
async function waitForListening(document) {
  // openSection renders before asynchronous WebCrypto verification finishes.
  // Event-loop turns alone do not guarantee that the crypto worker has completed.
  const deadline = performance.now() + 5000;
  while (!document.querySelector('.atlas-listen-btn')) {
    assert.ok(performance.now() < deadline, 'verified listening controls appear within 5 seconds');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
function listenMount(document, extra) {
  const api = require('../public/js/atlas-reader.js');
  const { data, manifest, readable } = listenFixture();
  if (extra && extra.mutate) extra.mutate(manifest, readable);
  const index = { ...fixture('index.json'), audio: { 's09-belt': 'x' } };
  const reader = api.mount(document.getElementById('m'), {
    fetchJson: (url) => Promise.resolve(url.endsWith('index.json') ? index : /\/audio\//.test(url) ? manifest : data),
    audio: extra && extra.audio });
  return { reader, data, manifest, readable };
}

test('listening: a section without recordings has no buttons and asks for no manifest', async () => {
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const urls = [];
  const reader = api.mount(document.getElementById('m'), { fetchJson: (url) => { urls.push(url); return Promise.resolve(url.endsWith('index.json') ? fixture('index.json') : fixture('s09-belt.json')); } });
  await reader.openSection('s09-belt', 197); await settle();
  assert.equal(document.querySelector('.atlas-listen-btn'), null);
  assert.equal(document.querySelector('.atlas-say'), null);
  assert.ok(!urls.some((u) => /\/audio\//.test(u)), urls.join(' '));
});

test('listening: recordings whose text matches play in book order; a changed text stays silent', async () => {
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const audio = fakeAudio(), started = [];
  let changed = null;
  const { reader, manifest } = listenMount(document, { audio: { createElement: () => audio, onStart: () => started.push(1) },
    mutate: (m, readable) => { changed = readable.find((x) => x.type !== 'formula'); m.items[changed.id].src = '0'.repeat(64); } });
  await reader.openSection('s09-belt', 197); await waitForListening(document);
  const btn = document.querySelector('.atlas-listen-btn');
  assert.ok(btn, 'the bar offers listening');
  btn.dispatchEvent(new document.defaultView.Event('click'));
  assert.equal(started.length, 1, 'the Room stops its other audio first');
  assert.match(audio.src, /^\/api\/audio\/[0-9a-f]{64}$/);
  assert.ok(document.querySelector('.atlas-player'), 'mini-player is open');
  assert.equal(document.querySelectorAll('.atlas-speaking').length, 1);
  assert.equal(document.querySelector('.atlas-speaking').getAttribute('aria-current'), 'true');
  const heard = [audio.src];
  for (let i = 0; i < 60 && document.querySelector('.atlas-player-end').hasAttribute('hidden'); i++) {
    audio.fire('ended');
    if (audio.src && audio.src !== heard[heard.length - 1]) heard.push(audio.src);
  }
  assert.ok(!heard.includes('/api/audio/' + manifest.items[changed.id].key), 'a recording of the old text never plays');
  const shown = Array.from(document.querySelectorAll('.atlas-row[data-ref], .atlas-formula[data-ref]')).filter((n) => manifest.items[n.getAttribute('data-ref')] && n.getAttribute('data-ref') !== changed.id);
  assert.deepEqual(heard, shown.map((n) => '/api/audio/' + manifest.items[n.getAttribute('data-ref')].key), 'book order, every verified passage once');
  assert.match(document.querySelector('.atlas-player-status').textContent, /Раздел прослушан/);
  reader.stopAudio();
  assert.equal(document.querySelector('.atlas-player'), null);
  assert.equal(document.querySelectorAll('.atlas-speaking').length, 0);
});

test('listening: the status counts verified recordings honestly, and the formulas switch leaves them out', async () => {
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const audio = fakeAudio();
  const { reader, manifest } = listenMount(document, { audio: { createElement: () => audio } });
  await reader.openSection('s09-belt', 197); await waitForListening(document);
  document.querySelector('.atlas-listen-btn').dispatchEvent(new document.defaultView.Event('click'));
  const total = manifest.coverage.blocks[1] + manifest.coverage.formulas[1];
  assert.match(document.querySelector('.atlas-player-status').textContent, new RegExp('озвучено ' + Object.keys(manifest.items).length + ' из ' + total));
  reader.stopAudio();
});

function listenStore() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
function voicedLines(document, manifest) {
  return Array.from(document.querySelectorAll('.atlas-row[data-ref], .atlas-formula[data-ref]')).filter((n) => manifest.items[n.getAttribute('data-ref')]);
}
function sayOf(n) { return Array.from(n.children).find((c) => c.classList.contains('atlas-say')); }
function tap(document, el) { el.dispatchEvent(new document.defaultView.Event('click', { bubbles: true })); }
function choose(document, sel, v) { for (const o of sel.querySelectorAll('option')) { if (o.value === v) o.setAttribute('selected', ''); else o.removeAttribute('selected'); } sel.dispatchEvent(new document.defaultView.Event('change')); }
function lineEnds(audio) { audio.fire('pause'); audio.fire('ended'); }

test('listening: each voiced line has its own ▶; from the middle it reads straight on without the bar button first', async () => {
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  document.defaultView.localStorage = listenStore();
  const audio = fakeAudio();
  const { reader, manifest } = listenMount(document, { audio: { createElement: () => audio } });
  await reader.openSection('s09-belt', 197); await waitForListening(document);
  const lines = voicedLines(document, manifest), key = (n) => '/api/audio/' + manifest.items[n.getAttribute('data-ref')].key;
  assert.ok(lines.length >= 3, 'fixture has several voiced lines');
  for (const n of lines) assert.ok(sayOf(n), 'every voiced line has ▶: ' + n.getAttribute('data-ref'));
  const mid = lines[Math.floor(lines.length / 2)];
  tap(document, sayOf(mid));
  assert.ok(document.querySelector('.atlas-player'), 'one tap opens the player');
  assert.equal(audio.src, key(mid), 'starts at the tapped line');
  assert.equal(sayOf(mid).getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('[data-act="mode"]').value, 'queue');
  lineEnds(audio);
  assert.equal(audio.src, key(lines[lines.indexOf(mid) + 1]), 'straight on to the next line');
  tap(document, sayOf(mid));
  assert.equal(audio.src, key(mid), 'another ▶ jumps there');
  tap(document, sayOf(mid));
  assert.ok(audio.paused, 'the ▶ of the line being heard pauses');
  reader.stopAudio();
});

test('listening: line by line reads one line and stops; ▶ repeats it, ⏭ reads the next alone, the choice is remembered', async () => {
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const store = listenStore();
  document.defaultView.localStorage = store;
  const audio = fakeAudio();
  const { reader, manifest } = listenMount(document, { audio: { createElement: () => audio } });
  await reader.openSection('s09-belt', 197); await waitForListening(document);
  const lines = voicedLines(document, manifest), key = (n) => '/api/audio/' + manifest.items[n.getAttribute('data-ref')].key;
  const a = lines[1], b = lines[2], c = lines[0];
  tap(document, sayOf(a));
  const mode = document.querySelector('[data-act="mode"]');
  choose(document, mode, 'line');
  assert.equal(JSON.parse(store.getItem('room.atlas.listen')).mode, 'line');
  let heard = audio.played.length;
  lineEnds(audio);
  assert.equal(audio.played.length, heard, 'after the line nothing else plays');
  assert.ok(document.querySelector('.atlas-player'), 'the player stays');
  assert.ok(a.classList.contains('atlas-speaking'), 'the line stays marked');
  tap(document, document.querySelector('[data-act="toggle"]'));
  assert.equal(audio.src, key(a), '▶ repeats the line');
  lineEnds(audio);
  tap(document, document.querySelector('[data-act="next"]'));
  assert.equal(audio.src, key(b), '⏭ reads the next line');
  heard = audio.played.length;
  lineEnds(audio);
  assert.equal(audio.played.length, heard, 'and stops after it too');
  tap(document, sayOf(c));
  assert.equal(audio.src, key(c), 'another line ▶ reads that line');
  heard = audio.played.length;
  lineEnds(audio);
  assert.equal(audio.played.length, heard, 'one line only');
  // switching back to straight on: ▶ continues from the next line
  choose(document, mode, 'queue');
  tap(document, document.querySelector('[data-act="toggle"]'));
  assert.equal(audio.src, key(lines[1]), 'straight on from the line after');
  // the bar button is the whole section: it sets the player back to straight on
  choose(document, mode, 'line');
  reader.stopAudio();
  tap(document, document.querySelector('.atlas-listen-btn'));
  assert.equal(document.querySelector('[data-act="mode"]').value, 'queue');
  assert.equal(JSON.parse(store.getItem('room.atlas.listen')).mode, 'queue');
  reader.stopAudio();
});

test('listening: a formula ▶ plays its formula even with formulas off; leaving the section stops the sound', async () => {
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  document.defaultView.localStorage = listenStore();
  document.defaultView.localStorage.setItem('room.atlas.listen', JSON.stringify({ rate: 1, formulas: false }));
  const audio = fakeAudio();
  const { reader, manifest } = listenMount(document, { audio: { createElement: () => audio } });
  await reader.openSection('s09-belt', 197); await waitForListening(document);
  const say = document.querySelector('.atlas-formula > .atlas-say');
  assert.ok(say, 'the fixture page has a formula with a recording');
  const card = say.closest('.atlas-formula');
  tap(document, say);
  assert.equal(audio.src, '/api/audio/' + manifest.items[card.getAttribute('data-ref')].key);
  assert.equal(say.getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('[data-act="formulas"]').checked, true);
  await reader.home(); await settle();
  assert.ok(audio.paused, 'the home view stops the sound');
  assert.equal(document.querySelector('.atlas-player'), null);
});

test('listening: the Room loads the speech module, stops other audio and stops the atlas when leaving it', () => {
  const html = read('public/library.html'), ui = read('public/js/library-ui.js'), sw = read('public/sw.js');
  const speechAt = html.indexOf('/js/atlas-speech.js?v='), readerAt = html.indexOf('/js/atlas-reader.js?v=');
  assert.ok(speechAt > 0 && speechAt < readerAt, 'atlas-speech.js loads before the reader');
  assert.match(sw, /"\/js\/atlas-speech\.js\?v=\d+"/);
  assert.match(ui, /audio = \{ onStart: \(\) => \{ try \{ morphHost\.stopAudio\(\);/);
  assert.match(ui, /roomAtlasReader\.destroy\(\)/);
  for (const lang of ['ru', 'en', 'he']) {
    const loc = read('public/i18n/locales/' + lang + '.js');
    for (const k of ['line', 'mode', 'modeQueue', 'modeLine', 'button', 'start', 'formula', 'pause', 'prev', 'next', 'speed', 'formulas', 'close', 'follow', 'player', 'coverage', 'of', 'done', 'nextSection', 'unavailable'])
      assert.match(loc, new RegExp('atlas\\.listen = \\{[^}]*"' + k + '":'), lang + ' ' + k);
  }
});

test('P5 G1: a translation stage decides the columns shown, the saved columns stay and are locked meanwhile', async () => {
  const { parseHTML } = require('linkedom');
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const Train = require('../public/js/atlas-train.js');
  let stage = 3; const reported = []; let attached = null;
  const saved = { he: false, niqqud: true, translit: true, ru: true, script: 'lat' };
  const reader = api.mount(document.getElementById('m'), { layers: saved, onLayers: (l) => reported.push(l),
    stage: { of: (sid) => (sid === 's09-belt' ? stage : 0), layersFor: Train.layersFor },
    words: { attach: (_s, _d, how) => { attached = how; } },
    fetchJson: () => Promise.resolve(fixture('s09-belt.json')) });
  await reader.openSection('s09-belt');
  const section = document.querySelector('.atlas-section'), panel = document.querySelector('.atlas-view-panel');
  assert.ok(!section.classList.contains('atlas-hide-he'), 'stage 3 shows the plain Hebrew of the book');
  assert.ok(section.classList.contains('atlas-hide-niqqud'));
  assert.ok(section.classList.contains('atlas-hebrew-only'));
  assert.ok(panel.querySelector('input[data-col="ru"]').disabled, 'columns are locked while a stage is on');
  assert.ok(!panel.querySelector('.atlas-stage-note').hidden);
  assert.deepEqual(reported, [], 'a stage does not report or save columns');
  assert.equal(typeof attached.refreshLayers, 'function');
  stage = 0; attached.refreshLayers();
  assert.ok(section.classList.contains('atlas-hide-he'), 'back at stage 0 the saved columns return');
  assert.ok(!section.classList.contains('atlas-hebrew-only'));
  assert.ok(!panel.querySelector('input[data-col="ru"]').disabled);
});

test('P5 follow-up: the host can add its block to the atlas home', async () => {
  const { parseHTML } = require('linkedom');
  const { document } = parseHTML('<!doctype html><html><body><main id="m"></main></body></html>');
  const api = require('../public/js/atlas-reader.js');
  const calls = [];
  const reader = api.mount(document.getElementById('m'), { homeExtra: (home, index) => { calls.push(index && index.atlas_id); home.appendChild(document.createElement('aside')).className = 'host-block'; },
    fetchJson: () => Promise.resolve(fixture('index.json')) });
  await reader.home();
  assert.equal(calls.length, 1);
  assert.ok(document.querySelector('.atlas-home .host-block'));
});


test('numerical source errata remain beside formulas rather than hidden as process notes', () => {
  const { R, T } = env();
  const note = 'Ошибка исходника. После исправления момента квадратного отверстия y_c ≈ 82,17 мм; см. редакторскую проверку примера.';
  const el = R.renderPage(T, page({ items: [{ id: 'f', type: 'formula', y: 100, latex: 'y_c=44.2', note, vars: [] }] }));
  assert.match(el.querySelector('.atlas-formula .atlas-note').textContent, /82,17/);
  assert.doesNotMatch(el.querySelector('.atlas-formula .atlas-note').textContent, /редакторск/);
  assert.match(R.noteParts('Ошибка исходника: B = 109333,333 Н.').reader, /109333/);
  assert.equal(R.noteParts('Ошибка extraction: bbox 120 восстановлен.').reader, '');
});

test('atlas footer follows the current index, and chapter jumps preserve browser history semantics', async () => {
  const { document, window, T } = env();
  const api = require('../public/js/atlas-reader.js');
  const index = { title_ru: 'Synthetic atlas', sections: [
    { id: 'part-a', first: 2, last: 3, ru: 'First' },
    { id: 'part-b', first: 9, last: 10, ru: 'Second' },
    { id: 'part-c', first: 14, last: 14, ru: 'Last' },
  ] };
  const history = [];
  const mount = document.querySelector('#m');
  const reader = api.mount(mount, {
    t: T, onState: (...args) => history.push(args),
    fetchJson: async url => {
      if (url.endsWith('index.json')) return index;
      const sec = index.sections.find(s => url.endsWith('/' + s.id + '.json'));
      return { ...sec, pages: sec.first === sec.last
        ? [page({ page: sec.first })] : [page({ page: sec.first }), page({ page: sec.last })] };
    },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const jump = n => {
    const form = mount.querySelector('form.atlas-pagejump, form.atlas-jump');
    form.querySelector('input').value = String(n);
    form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  };
  await reader.openSection('part-a', 3);
  await settle();
  let nav = mount.querySelector('.atlas-footer-nav');
  assert.ok(nav);
  assert.ok(!nav.querySelector('.atlas-nav-prev'));
  assert.match(nav.querySelector('.atlas-nav-next').textContent, /Second.*9/);
  assert.equal(mount.querySelector('.atlas-pagejump input').getAttribute('min'), '2');
  assert.equal(mount.querySelector('.atlas-pagejump input').getAttribute('max'), '14');
  nav.querySelector('.atlas-nav-next').click();
  await settle();
  assert.deepEqual(history.at(-1), ['part-b', 9, 'push']);
  assert.ok(mount.querySelector('#atlas-p9'));
  jump(8);
  await settle();
  assert.equal(mount.querySelector('.atlas-pagejump input').getAttribute('aria-invalid'), 'true');
  assert.ok(mount.querySelector('.atlas-jump-status').textContent);
  assert.deepEqual(history.at(-1), ['part-b', 9, 'push']);
  jump(14);
  await settle();
  nav = mount.querySelector('.atlas-footer-nav');
  assert.ok(!nav.querySelector('.atlas-nav-next'));
  assert.match(nav.querySelector('.atlas-nav-prev').textContent, /Second.*9/);
  assert.deepEqual(history.at(-1), ['part-c', 14, 'push']);
  nav.querySelector('.atlas-nav-home').click();
  await settle();
  assert.equal(mount.querySelector('.atlas-jump input').getAttribute('max'), '14');
  jump(100);
  assert.equal(mount.querySelector('.atlas-jump input').getAttribute('aria-invalid'), 'true');
  jump(2);
  await settle();
  assert.deepEqual(history.at(-1), ['part-a', 2, 'push']);
  reader.destroy();
});

test('cached atlas chapter remains readable when loading its index fails', async () => {
  const { document, T } = env();
  const api = require('../public/js/atlas-reader.js');
  const mount = document.querySelector('#m');
  const reader = api.mount(mount, {
    t: T, fetchJson: async url => {
      if (url.endsWith('index.json')) throw new Error('Offline');
      return { id: 'a', first: 1, last: 1, pages: [page({ page: 1 })] };
    },
  });
  await reader.openSection('a', 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(mount.querySelector('#atlas-p1'));
  assert.ok(!mount.querySelector('.atlas-footer-nav'));
  reader.destroy();
});
