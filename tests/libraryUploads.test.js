'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { people, sha, page, meta, book } = require('./helpers/libraryFixture.cjs');
const { createUploads } = require('../mylibrary/uploads');
const { textVersion } = require('../mylibrary/textVersion');
const { shelfOf } = require('../mylibrary/shelves');

const GB = 1024 ** 3;
async function setup(t, { bytes = 2 * GB, free = 10 * GB } = {}) {
  const f = await people(t), room = { bytes, free };
  f.store.freeBytes = async () => room.free;
  const up = createUploads({ store: f.store, limits: { bytesFor: async () => room.bytes, minFree: 3 * GB } });
  return { ...f, up, room, lib: () => f.store.open('u1') };
}
const file = (id, b, extra = {}) => ({ key: sha(id), sha: b.sha, textSha: textVersion(b.pages), folder: '', meta: b.meta, ...extra });
const A = book({ id: 'a' }), B = book({ id: 'b', title: 'שני' }), C = book({ id: 'c', title: 'שלישי' });
const body = b => ({ textSha: textVersion(b.pages), pages: b.pages });
const begin = (up, sourceId = 's1', kind = 'folder') => up.begin('u1', { sourceId, kind, name: 'Книги' });
async function send(up, books, opts = {}) {
  const { scanId } = await begin(up, opts.source, opts.kind);
  const { missing } = await up.list('u1', scanId, books.map(([key, b]) => file(key, b)));
  for (const s of missing) await up.book('u1', scanId, s, body(books.find(([, b]) => b.sha === s)[1]));
  return { scanId, missing, ...(opts.finish === false ? {} : await up.finish('u1', scanId, {})) };
}

test('повтор обхода просит только недостающее', async t => {
  const { up } = await setup(t);
  const { scanId } = await begin(up);
  assert.deepEqual((await up.list('u1', scanId, [file('1', A), file('2', B)])).missing, [A.sha, B.sha]);
  await up.book('u1', scanId, A.sha, body(A));
  const again = await begin(up);
  assert.deepEqual((await up.list('u1', again.scanId, [file('1', A), file('2', B)])).missing, [B.sha]);
});

test('изменённый текст просит книгу заново; дубликат хранится один раз', async t => {
  const { up, lib } = await setup(t);
  await send(up, [['1', A], ['2', A], ['3', B]]);
  assert.equal((await (await lib()).books({})).length, 2);
  const { scanId } = await begin(up);
  assert.deepEqual((await up.list('u1', scanId, [file('1', A, { textSha: sha('9') }), file('3', B)])).missing, [A.sha]);
  // the browser may not know the text yet: a stored book is enough
  assert.deepEqual((await up.list('u1', scanId, [file('1', A, { textSha: undefined })])).missing, []);
});

test('пустой обход не очищает полки', async t => {
  const { up, lib } = await setup(t);
  await send(up, [['1', A], ['2', B], ['3', C]]);
  const { scanId } = await begin(up);
  await assert.rejects(up.finish('u1', scanId, {}), { code: 'SCAN_EMPTY' });
  assert.equal((await (await lib()).books({})).length, 3);
  assert.equal((await up.finish('u1', scanId, { emptied: true })).books, 0);
});

test('незавершённый обход ничего не убирает, завершённый убирает исчезнувшие', async t => {
  const { up, lib } = await setup(t);
  await send(up, [['1', A], ['2', B]]);
  const part = await send(up, [['1', A]], { finish: false });
  assert.equal((await (await lib()).books({})).length, 2);
  assert.deepEqual(await up.finish('u1', part.scanId, {}), { books: 1, removed: 1 });
  assert.equal(await (await lib()).book(B.sha), null);
});

test('книга из двух источников остаётся после ухода из одного; отдельные файлы ничего не убирают', async t => {
  const { up, lib } = await setup(t);
  await send(up, [['1', A], ['2', B]]);
  await send(up, [['1', B]], { source: 's2' });
  await send(up, [['1', A]]);
  assert.ok(await (await lib()).book(B.sha));
  await send(up, [['5', C]], { source: 's3', kind: 'files' });
  await send(up, [['6', B]], { source: 's3', kind: 'files' });
  assert.ok(await (await lib()).book(C.sha));
});

test('старый обход не завершается поверх нового', async t => {
  const { up } = await setup(t);
  const old = await begin(up);
  await up.list('u1', old.scanId, [file('1', A)]);
  await begin(up);
  await assert.rejects(up.finish('u1', old.scanId, {}), { code: 'SCAN_STALE' });
  await assert.rejects(up.list('u1', old.scanId, [file('1', A)]), { code: 'SCAN_STALE' });
});

test('лимит и мало места на диске останавливают приём, принятое цело', async t => {
  const { up, lib, room } = await setup(t);
  const { scanId } = await begin(up);
  await up.list('u1', scanId, [file('1', A), file('2', B)]);
  await up.book('u1', scanId, A.sha, body(A));
  room.free = 2 * GB;
  await assert.rejects(up.book('u1', scanId, B.sha, body(B)), { code: 'LIBRARY_FULL' });
  room.free = 10 * GB; room.bytes = 10;
  await assert.rejects(up.book('u1', scanId, B.sha, body(B)), { code: 'LIBRARY_FULL' });
  assert.equal((await (await lib()).pages(A.sha, 0, 9)).length, 3);
});

test('повреждённая, незаявленная и неверно устроенная книга не принимается', async t => {
  const { up } = await setup(t);
  const { scanId } = await begin(up);
  await up.list('u1', scanId, [file('1', A)]);
  await assert.rejects(up.book('u1', scanId, B.sha, body(B)), { code: 'BOOK_NOT_LISTED' });
  await assert.rejects(up.book('u1', scanId, A.sha, { ...body(A), textSha: sha('9') }), { code: 'BOOK_DAMAGED' });
  for (const pages of [[], [{ ...page(0), anchor: '../x' }], [{ ...page(0), text: 5 }], 'x', [page(1)]])
    await assert.rejects(up.book('u1', scanId, A.sha, { pages }), { code: 'BOOK_INVALID' });
  await assert.rejects(up.list('u1', scanId, [{ ...file('1', A), sha: 'C:\\x' }]), { code: 'LIST_INVALID' });
  await assert.rejects(up.list('u1', scanId, Array.from({ length: 1001 }, () => file('1', A))), { code: 'LIST_INVALID' });
  await assert.rejects(up.list('u1', 'none', [file('1', A)]), { code: 'SCAN_NOT_FOUND' });
  await assert.rejects(up.begin('u1', { sourceId: '', kind: 'folder', name: '' }), { code: 'SCAN_INVALID' });
});

test('новое описание появляется без повторной отправки текста', async t => {
  const { up, lib } = await setup(t);
  await send(up, [['1', A]]);
  const { scanId } = await begin(up);
  const r = await up.list('u1', scanId, [file('1', A, { meta: meta({ titleRu: 'Другое имя', kind: 'Литературный журнал' }) })]);
  assert.deepEqual(r.missing, []);
  const b = await (await lib()).book(A.sha);
  assert.equal(b.titleRu, 'Другое имя'); assert.equal(b.shelf, 'journals');
});

test('полка: вид, иначе папка, иначе «Книги»', () => {
  assert.equal(shelfOf({ kind: 'Выпуск литературного журнала', folder: 'x' }).id, 'journals');
  assert.equal(shelfOf({ kind: 'Сборник стихотворений' }).id, 'poetry');
  assert.equal(shelfOf({ kind: 'Детский рассказ' }).id, 'children');
  assert.equal(shelfOf({ kind: 'Историческое исследование' }).id, 'history');
  assert.equal(shelfOf({ kind: 'Непонятное' }).id, 'books');
  assert.equal(shelfOf({}).title.ru, 'Книги');
  const own = shelfOf({ kind: '', folder: 'Учебники' });
  assert.match(own.id, /^f-[a-f0-9]{12}$/);
  assert.deepEqual(own.title, { ru: 'Учебники', en: 'Учебники', he: 'Учебники' });
  assert.ok(shelfOf({}).title.he && shelfOf({}).title.en);
});

test('файл без описания: известная книга узнаётся по отпечатку, неизвестная просится целиком', async t => {
  const { up: uploads, store } = await setup(t), A = book({ id: 'a', title: 'ספר ידוע' });
  const one = await uploads.begin('u1', { sourceId: 'web', kind: 'files', name: '' });
  await uploads.list('u1', one.scanId, [{ key: sha('1'), sha: A.sha, folder: '', meta: A.meta }]);
  await uploads.book('u1', one.scanId, A.sha, { pages: A.pages });
  const two = await uploads.begin('u1', { sourceId: 'folder', kind: 'folder', name: 'Книги' });
  const r = await uploads.list('u1', two.scanId, [{ key: sha('2'), sha: A.sha, folder: '' }, { key: sha('3'), sha: sha('b'), folder: '' }]);
  assert.deepEqual(r.missing, [sha('b')]);
  await uploads.finish('u1', two.scanId, {});
  const lib = await store.open('u1');
  assert.equal((await lib.book(A.sha)).title, 'ספר ידוע');
  assert.deepEqual((await lib.all('SELECT sha FROM files WHERE source_id=?', ['folder'])).map(f => f.sha), [A.sha]);
  await assert.rejects(uploads.book('u1', two.scanId, sha('b'), { pages: A.pages }), { code: /SCAN_STALE|BOOK_NOT_LISTED/ });
});

test('описание из каталога программы не заменяется именем файла с сайта', async t => {
  const { up: uploads, store } = await setup(t), A = book({ id: 'a', title: 'ספר מהקטלוג' });
  const pc = await uploads.begin('u1', { sourceId: 'pc', kind: 'program', name: 'ПК' });
  await uploads.list('u1', pc.scanId, [{ key: sha('1'), sha: A.sha, folder: '', meta: A.meta }]);
  await uploads.book('u1', pc.scanId, A.sha, { pages: A.pages });
  const web = await uploads.begin('u1', { sourceId: 'web', kind: 'files', name: '' });
  await uploads.list('u1', web.scanId, [{ key: sha('2'), sha: A.sha, folder: '', meta: { ...A.meta, title: 'scan_001' } }]);
  assert.equal((await (await store.open('u1')).book(A.sha)).title, 'ספר מהקטלוג');
});

test('ключ программы не трогает книги, добавленные с сайта, и не очищает полки', async t => {
  const { up, lib } = await setup(t), key = { program: true };
  await send(up, [['1', A]], { source: 'web-files', kind: 'files' });
  await assert.rejects(up.begin('u1', { sourceId: 'web-files', kind: 'program', name: '' }, key), { code: 'SCAN_INVALID' });
  await assert.rejects(up.begin('u1', { sourceId: 'web-files', kind: 'folder', name: '' }), { code: 'SCAN_INVALID' });
  await assert.rejects(up.begin('u1', { sourceId: 's9', kind: 'folder', name: '' }, key), { code: 'SCAN_INVALID' });
  const site = await begin(up, 'web-files', 'files');
  await assert.rejects(up.list('u1', site.scanId, [file('2', B)], key), { code: 'SCAN_NOT_FOUND' });
  await assert.rejects(up.finish('u1', site.scanId, {}, key), { code: 'SCAN_NOT_FOUND' });
  const own = await up.begin('u1', { sourceId: 'program-1', kind: 'program', name: 'ПК' }, key);
  await assert.rejects(up.finish('u1', own.scanId, { emptied: true }, key), { code: 'SCAN_EMPTY' });
  assert.ok(await (await lib()).book(A.sha));
});

test('одну книгу, добавленную файлом, можно убрать; книгу из папки убирает папка', async t => {
  const { up, lib } = await setup(t);
  await send(up, [['1', A], ['2', B]], { source: 'web-files', kind: 'files' });
  await send(up, [['3', B]], { source: 'folder-1' });
  await up.remove('u1', A.sha);
  assert.equal(await (await lib()).book(A.sha), null);
  await assert.rejects(up.remove('u1', B.sha), { code: 'BOOK_FROM_FOLDER' });
  await assert.rejects(up.remove('u1', C.sha), { code: 'BOOK_NOT_FOUND' });
  assert.ok(await (await lib()).book(B.sha));
});

test('замена файла на том же месте сообщается один раз и только после конца просмотра', async t => {
  const f = await people(t), told = []; f.store.freeBytes = async () => 10 * GB;
  let broken = false;
  const up = createUploads({ store: f.store, limits: { bytesFor: async () => 2 * GB, minFree: 3 * GB }, replaced: async (user, pairs, gone) => { if (broken) throw Error('down'); told.push([user, pairs.map(p => p.map(s => s[0]).join('>')).join(' '), [...gone].map(s => s[0]).join('')]); } });
  const D = book({ id: 'd', title: 'רביעי' });
  await send(up, [['1', A], ['2', B], ['3', C]]); assert.deepEqual(told, []);
  await send(up, [['1', B], ['2', A], ['3', C]]); assert.deepEqual(told, [], 'two files changed places: both books are known');
  await send(up, [['1', D], ['2', A], ['3', C]], { finish: false }); assert.deepEqual(told, [], 'the look is not over');
  broken = true; await send(up, [['1', D], ['2', A], ['3', C]]).catch(() => {}); broken = false; assert.deepEqual(told, []);
  await send(up, [['1', D], ['2', A], ['3', C]]); assert.deepEqual(told.splice(0), [['u1', 'b>d', 'b']]);
  await send(up, [['1', D], ['2', A], ['3', C]]); assert.deepEqual(told, [], 'only once');
  await send(up, [['1', D], ['4', D], ['2', A], ['3', C]]); await send(up, [['1', D], ['4', B], ['2', A], ['3', C]]); assert.deepEqual(told, [['u1', 'd>b', '']]);
});
