'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const sqlite3 = require('sqlite3');
const { createLibraryStore } = require('../mylibrary/store');
const { textVersion } = require('../mylibrary/textVersion');

const SHA = 'a'.repeat(64), OTHER = 'b'.repeat(64);
const page = (n, text = `דף ${n} מילה${n}`, extra = {}) => ({ n, anchor: `pdf:${n + 1}`, printed: String(n + 1), chapter: null, text, needsOcr: false, ocr: false, ...extra });
const book = ({ sha = SHA, pages = 3, meta = {}, list } = {}) => ({
  sha, meta: { title: 'ספר בדיקה', titleRu: 'Проверочная', author: 'מחבר', authorRu: '', format: 'pdf', kind: 'Книга', folder: '', year: '1970', section: '', description: '', shelf: 'books', ...meta },
  pages: list || Array.from({ length: pages }, (_, n) => page(n))
});
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-library-'));
  const store = createLibraryStore({ dir });
  t.after(async () => { await store.closeAll(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, store, lib: await store.open('u1') };
}
const raw = (file, sql) => new Promise((ok, no) => {
  const db = new sqlite3.Database(file, e => { if (e) return no(e); db.all(sql, (err, rows) => db.close(() => err ? no(err) : ok(rows))); });
});
const files = dir => fs.readdirSync(dir).map(f => path.join(dir, f));
const found = (dir, word) => raw(files(dir).find(f => f.endsWith('.sqlite')), `SELECT rowid FROM terms WHERE terms MATCH '"${word}"'`);

test('книга читается обратно без потерь', async t => {
  const { lib } = await setup(t), b = book({ pages: 40 });
  await lib.putBook(b);
  assert.deepEqual((await lib.pages(SHA, 15, 3)).map(p => p.n), [15, 16, 17]);
  assert.deepEqual(await lib.pages(SHA, 0, 40), b.pages);
  const saved = await lib.book(SHA);
  assert.equal(saved.textSha, textVersion(b.pages));
  assert.equal(saved.pages, 40);
  assert.equal(saved.titleRu, 'Проверочная');
  assert.deepEqual(await lib.pages(SHA, 39, 5), [b.pages[39]]);
  assert.deepEqual(await lib.pages(OTHER, 0, 5), []);
});

test('сбой посреди записи оставляет прежнюю версию', async t => {
  const { dir, lib } = await setup(t);
  await lib.putBook(book({ pages: 40 }));
  const before = await lib.book(SHA), file = files(dir).find(f => f.endsWith('.sqlite'));
  await raw(file, "CREATE TRIGGER boom BEFORE INSERT ON blocks WHEN NEW.first=16 BEGIN SELECT RAISE(ABORT,'boom'); END");
  const next = book({ list: Array.from({ length: 40 }, (_, n) => page(n, `חדש${n}`)) });
  await assert.rejects(lib.putBook(next), /boom/);
  assert.equal((await lib.book(SHA)).textSha, before.textSha);
  assert.equal((await found(dir, 'חדש0')).length, 0);
  assert.equal((await found(dir, 'מילה7')).length, 1);
  await raw(file, 'DROP TRIGGER boom');
  await lib.putBook(next);
  assert.equal((await found(dir, 'חדש0')).length, 1);
});

test('замена и удаление книги убирают её слова из поиска', async t => {
  const { dir, lib } = await setup(t);
  await lib.putBook(book({ pages: 20 }));
  await lib.putBook(book({ sha: OTHER, pages: 2 }));
  await lib.putBook(book({ list: [page(0, 'אחרת לגמרי')] }));
  assert.equal((await found(dir, 'מילה7')).length, 0);
  assert.equal((await found(dir, 'מילה1')).length, 1);
  assert.equal((await lib.pages(SHA, 0, 40)).length, 1);
  await lib.dropBooks([SHA]);
  assert.equal((await found(dir, 'לגמרי')).length, 0);
  assert.equal(await lib.book(SHA), null);
  assert.deepEqual((await lib.books({})).map(b => b.sha), [OTHER]);
});

test('большая страница, NUL и половина суррогатной пары принимаются', async t => {
  const { lib } = await setup(t), big = 'שלום '.repeat(600000);
  await lib.putBook(book({ list: [page(0, big), page(1, 'א\0ב \ud83d ג')] }));
  const got = await lib.pages(SHA, 0, 2);
  assert.equal(got[0].text.length, big.length);
  assert.equal(got[1].text, 'א\ufffdב \ufffd ג');
  assert.equal(textVersion(got), (await lib.book(SHA)).textSha);
});

test('ненадёжная страница хранится, но не ищется', async t => {
  const { dir, lib } = await setup(t);
  await lib.putBook(book({ list: [page(0), page(1, 'מקולקל', { needsOcr: true })] }));
  assert.equal((await lib.book(SHA)).needsOcr, 1);
  assert.equal((await found(dir, 'מקולקל')).length, 0);
});

test('смена описания не трогает текст', async t => {
  const { lib } = await setup(t);
  await lib.putBook(book({}));
  await lib.setMeta(SHA, { ...book({}).meta, title: 'שם חדש', shelf: 'journals' });
  const b = await lib.book(SHA);
  assert.equal(b.title, 'שם חדש'); assert.equal(b.pages, 3);
  assert.deepEqual((await lib.books({ shelf: 'journals' })).map(x => x.sha), [SHA]);
  assert.deepEqual(await lib.books({ shelf: 'books' }), []);
});

test('книга из коротких абзацев читается листами, лист не переходит через главу', async t => {
  const { lib } = await setup(t);
  const list = Array.from({ length: 60 }, (_, n) => ({ ...page(n, 'מ'.repeat(200)), anchor: `epub:1:${n + 1}`, chapter: n < 5 ? 'א' : 'ב' }));
  await lib.putBook(book({ list, meta: { format: 'epub' } }));
  const leaves = await lib.leaves(SHA);
  assert.equal(leaves[0], 0);
  assert.ok(leaves.includes(5));
  for (let i = 0; i < leaves.length; i++) {
    const chars = list.slice(leaves[i], leaves[i + 1] ?? 60).reduce((s, p) => s + p.text.length, 0);
    assert.ok(chars <= 2000, String(chars));
  }
  assert.ok(leaves.length < 12);
  assert.deepEqual(await lib.chapters(SHA), [{ n: 0, title: 'א' }, { n: 5, title: 'ב' }]);
});

test('страница PDF остаётся отдельным листом', async t => {
  const { lib } = await setup(t);
  await lib.putBook(book({ pages: 4 }));
  assert.deepEqual(await lib.leaves(SHA), [0, 1, 2, 3]);
});

test('файл одного человека не виден другому и удаляется целиком', async t => {
  const { dir, store, lib } = await setup(t);
  await lib.putBook(book({}));
  const other = await store.open('u2');
  assert.deepEqual(await other.books({}), []);
  assert.ok(!files(dir).some(f => path.basename(f).includes('u1')));
  assert.ok(await store.bytes('u1') > 0);
  const kept = files(dir).length;
  await store.remove('u1');
  assert.equal(await store.has('u1'), false);
  assert.equal(await store.has('u2'), true);
  assert.ok(files(dir).length < kept);
  assert.equal(await store.bytes('u1'), 0);
  await store.remove('u1');
});

test('удалённые книги возвращают место на диске', async t => {
  const { store, lib } = await setup(t);
  await lib.putBook(book({ list: Array.from({ length: 200 }, (_, n) => page(n, require('node:crypto').randomBytes(3000).toString('base64'))) }));
  const full = await store.bytes('u1');
  await lib.dropBooks([SHA]);
  assert.ok(await store.bytes('u1') < full / 2);
});

test('хеш текста одинаков в JS и Python', () => {
  const f = require('./fixtures/library-text-version.json');
  assert.equal(textVersion(f.pages), f.textSha);
});
