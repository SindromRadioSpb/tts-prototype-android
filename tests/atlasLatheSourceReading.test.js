'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const { mount } = require('../public/js/atlas-reader');

function fixture(id, pointed, partial) {
  const row = { id: id + ':p194:prose', type: 'block', kind: 'paragraph', he: 'תנועה', ru: 'Движение' };
  if (pointed) Object.assign(row, { he_niqqud: 'תְּנוּעָה', translit: 'tnua', translit_ru: 'тнуа' });
  const items = partial ? [row, { ...row, id: row.id + '-unpointed', he: 'שלום', he_niqqud: '', translit: '', translit_ru: '' }] : [row];
  return { id: 'external', atlas_id: id, sections: [], pages: [{
    page: 194, page_layout: 'semantic-v2', translated: true, sequence: items.map(item => item.id),
    items, figures: [], tables: [], examples: [],
  }] };
}

async function open(id, pointed, partial) {
  const { document, window } = parseHTML('<!doctype html><main></main>');
  const changes = [];
  const reader = mount(document.querySelector('main'), { atlasId: id,
    layers: { he: false, niqqud: true, translit: true, ru: true },
    fetchJson: async () => fixture(id, pointed, partial), onLayers: value => changes.push(value) });
  await reader.openSection('external');
  const section = document.querySelector('.atlas-section');
  assert.ok(section);
  return { document, window, reader, section, changes };
}

test('original lathe booklet keeps the original when the requested language layers were never supplied', async () => {
  const { section, document, window, reader, changes } = await open('lathe97002-source', false);
  try {
    assert.ok(!section.classList.contains('atlas-hide-he'));
    assert.ok(section.classList.contains('atlas-hide-niqqud'));
    assert.ok(section.classList.contains('atlas-hide-translit'));
    assert.equal(section.querySelector('.atlas-he-sole').textContent, 'תנועה');
    assert.equal(section.querySelector('.atlas-niqqud, .atlas-translit'), null);
    assert.equal(section.querySelector('.atlas-ru').textContent, 'Движение');
    assert.deepEqual(changes, [], 'fallback is not written back as the global preference');
    const warning = document.querySelector('.atlas-source-columns-note');
    assert.match(warning.textContent, /Огласовка, Транслитерация/);
    assert.equal(warning.hidden, false);
    document.querySelector('[data-preset="plain"]').dispatchEvent(new window.Event('click'));
    assert.equal(warning.hidden, true);
    assert.deepEqual(changes.at(-1), { he: true, niqqud: false, translit: false, ru: true, script: 'lat' });
  } finally { reader.destroy(); }
});

test('original lathe booklet displays supplied vowel points and either supplied transliteration', async () => {
  const { section, document, window, reader } = await open('lathe97002-source', true);
  try {
    assert.ok(section.classList.contains('atlas-hide-he'));
    assert.ok(!section.classList.contains('atlas-hide-niqqud'));
    assert.ok(!section.classList.contains('atlas-hide-translit'));
    assert.equal(section.querySelector('.atlas-niqqud').textContent, 'תְּנוּעָה');
    assert.equal(section.querySelector('.atlas-translit[lang="he-Latn"]').textContent, 'tnua');
    document.querySelector('[data-script="cyr"]').dispatchEvent(new window.Event('click'));
    assert.ok(section.classList.contains('atlas-tl-cyr'));
    assert.equal(section.querySelector('.atlas-translit-ru').textContent, 'тнуа');
    assert.equal(document.querySelector('.atlas-source-columns-note').hidden, true);
  } finally { reader.destroy(); }
});

test('the separately authored lathe atlas keeps its existing layer switch behavior', async () => {
  const { section, document, reader } = await open('lathe97002', true);
  try {
    assert.ok(section.classList.contains('atlas-hide-he'));
    assert.ok(!section.classList.contains('atlas-hide-niqqud'));
    assert.equal(document.querySelector('.atlas-source-columns-note'), null);
  } finally { reader.destroy(); }
});

test('a partially reviewed section shows the supplied layers and identifies rows using plain source', async () => {
  const { section, document, reader } = await open('lathe97002-source', true, true);
  try {
    assert.ok(!section.classList.contains('atlas-hide-niqqud'));
    assert.equal(section.querySelector('.atlas-he-sole').textContent, 'שלום');
    const note = document.querySelector('.atlas-source-columns-note');
    assert.equal(note.hidden, false);
    assert.match(note.textContent, /Есть не во всех строках: Огласовка, Транслитерация/);
  } finally { reader.destroy(); }
});
