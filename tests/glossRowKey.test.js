'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ReaderMorph = require('../public/js/reader-morph.js');
const { rowGlossKey } = require('../publication/glossRowKey');

// The browser module, run as-is with a minimal window: its rowPayloadFromData(row).key is the reference.
function browserGloss() {
  const window = { ReaderMorph, addEventListener() {}, removeEventListener() {}, localStorage: null, indexedDB: null };
  const document = { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }) };
  const ctx = vm.createContext({ window, document, console, setTimeout, clearTimeout, navigator: {}, Promise, Map, Set, JSON, Math, Date });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'word-gloss-ai.js'), 'utf8'), ctx);
  return window.WordGlossAI;
}

test('server key equals browser key', () => {
  const G = browserGloss();
  const rows = [
    { hebrew_niqqud: 'שָׁלוֹם לְכֻלָּם', hebrew_plain: 'שלום לכולם', russian: 'Привет всем' },
    { hebrew_niqqud: '', hebrew_plain: 'אין לנו עומק אסטרטגי', russian: '  Потому что у нас   нет глубины ' },
    { he_niqqud: 'מָה נִשְׁמָע', he_plain: 'מה נשמע', ru: 'Как дела?' },
  ];
  for (const row of rows) assert.equal(rowGlossKey(row), G.rowPayloadFromData(row).key);
});

test('key changes with the translation and keeps the word count', () => {
  const a = rowGlossKey({ hebrew_plain: 'אין לנו', russian: 'по его оценке, у нас нет' });
  const b = rowGlossKey({ hebrew_plain: 'אין לנו', russian: 'у нас нет' });
  assert.notEqual(a, b);
  assert.equal(a.split(':')[1], b.split(':')[1]);
});
