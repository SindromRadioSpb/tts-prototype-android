'use strict';
// The shelves screen: its words and its address book. Its security policy is checked on the running server
// by scripts/premium/my-library-smoke.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '..'), read = p => fs.readFileSync(path.join(root, p), 'utf8');
const dir = 'public/js/knowledge/cloud/', module_ = f => import(pathToFileURL(path.join(root, dir + f)));
const files = fs.readdirSync(path.join(root, dir));

test('every line exists in three languages and speaks without technical words', async () => {
  const { strings, languages, setLang, t } = await module_('strings.mjs');
  assert.deepEqual(languages, ['ru', 'en', 'he']);
  for (const [key, line] of Object.entries(strings)) for (const l of languages) {
    assert.ok(line[l]?.trim(), key + ' ' + l);
    assert.doesNotMatch(line[l], /сопряжен|индекс|sha|модел|токен|реле|pairing|index|token|relay|model/i, key + ' ' + l);
    assert.deepEqual([...line[l].matchAll(/\{\w+\}/g)].map(String).sort(), [...line.ru.matchAll(/\{\w+\}/g)].map(String).sort(), key + ' ' + l);
  }
  assert.equal(strings.orderDot.ru, 'Сделать учебной (заказ dot)');
  assert.equal(strings.bookOrdered.ru, 'Заказана вся книга');
  setLang('he'); assert.equal(t('found', { n: 3 }), 'נמצאו: 3'); setLang('ru');
});

test('every word the screens ask for is in the list, and none is left over', async () => {
  const { strings } = await module_('strings.mjs');
  const code = files.filter(f => f !== 'strings.mjs').map(f => read(dir + f)).join('\n');
  for (const [, key] of code.matchAll(/\bt\('(\w+)'/g)) assert.ok(strings[key], key);
  const unused = Object.keys(strings).filter(k => !new RegExp(`'${k}'`).test(code));
  assert.deepEqual(unused, []);
});

test('the page talks to its own server only and leaves the PC connection to the previous screen', () => {
  const page = read('public/knowledge.html');
  for (const text of [page, ...files.map(f => read(dir + f))]) assert.doesNotMatch(text, /local-engine|remote-|127\.0\.0\.1|https?:\/\/(?!www\.w3\.org)/);
  assert.doesNotMatch(page, /<script(?![^>]*src=)/, 'no inline scripts');
  assert.match(read('public/knowledge-classic.html'), /knowledge\/main\.mjs/);
});

test('a cover always gets the same cloth, one of eight', async () => {
  const { cloth } = await module_('cover.mjs');
  const seen = new Set(Array.from({ length: 200 }, (_, i) => cloth('ספר ' + i)));
  assert.equal(seen.size, 8);
  assert.equal(cloth('ספר הגעגועים'), cloth('ספר הגעגועים'));
});
