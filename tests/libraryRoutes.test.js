'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { serve, book, sha } = require('./helpers/libraryFixture.cjs');
const { textVersion } = require('../mylibrary/textVersion');

const A = book({ id: 'a', title: 'סוד גדול' });
const scan = { sourceId: 's1', kind: 'folder', name: 'Книги' };
const listed = { files: [{ key: sha('1'), sha: A.sha, textSha: textVersion(A.pages), folder: '', meta: A.meta }] };
const payload = () => zlib.gzipSync(JSON.stringify({ textSha: textVersion(A.pages), pages: A.pages }));

test('книга отправляется, принимается и удаляется вместе с библиотекой', async t => {
  const h = await serve(t);
  const { scanId } = (await h.call('u1', 'POST', '/scans', scan)).body;
  assert.deepEqual((await h.call('u1', 'POST', `/scans/${scanId}/files`, listed)).body.missing, [A.sha]);
  const put = await h.call('u1', 'PUT', `/scans/${scanId}/books/${A.sha}`, payload());
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.headers.get('cache-control'), 'private, no-store');
  assert.equal((await h.call('u1', 'POST', `/scans/${scanId}/finish`, {})).body.books, 1);
  assert.equal((await h.call('u1', 'DELETE', '', {})).status, 400);
  assert.equal((await h.call('u1', 'DELETE', '', { confirm: 'DELETE' })).status, 200);
  assert.equal(await h.store.has('u1'), false);
});

test('без сессии, без CSRF, без согласия и с чужим обходом — отказ', async t => {
  const h = await serve(t);
  const { scanId } = (await h.call('u1', 'POST', '/scans', scan)).body;
  assert.equal((await h.call('guest', 'POST', '/scans', scan)).status, 401);
  assert.equal((await h.call('u1', 'POST', '/scans', scan, { csrf: 'bad' })).status, 403);
  assert.equal((await h.call('u2', 'POST', `/scans/${scanId}/files`, listed)).status, 404);
  assert.equal((await h.call('u2', 'POST', `/scans/${scanId}/finish`, {})).status, 404);
  await h.grant('u1', false);
  const r = await h.call('u1', 'POST', '/scans', scan);
  assert.equal(r.status, 409); assert.equal(r.body.error, 'CLOUD_CONSENT_REQUIRED');
});

test('архивная бомба обрывается', async t => {
  const h = await serve(t);
  const { scanId } = (await h.call('u1', 'POST', '/scans', scan)).body;
  await h.call('u1', 'POST', `/scans/${scanId}/files`, listed);
  const bomb = zlib.gzipSync(Buffer.alloc(41 * 1024 * 1024, 32));
  assert.ok(bomb.length < 100000);
  const r = await h.call('u1', 'PUT', `/scans/${scanId}/books/${A.sha}`, bomb);
  assert.equal(r.status, 413); assert.equal(r.body.error, 'BOOK_TOO_LARGE');
  assert.equal((await h.call('u1', 'PUT', `/scans/${scanId}/books/${A.sha}`, Buffer.from('not gzip'))).status, 400);
});

test('в журналах нет названия и текста книги, даже при сбое', async t => {
  const h = await serve(t), lines = [];
  for (const k of ['log', 'warn', 'error', 'info']) t.mock.method(console, k, (...a) => lines.push(a.map(String).join(' ')));
  const { scanId } = (await h.call('u1', 'POST', '/scans', scan)).body;
  await h.call('u1', 'POST', `/scans/${scanId}/files`, listed);
  const lib = await h.store.open('u1');
  lib.putBook = async () => { throw new Error('סוד גדול ' + A.pages[0].text); };
  const r = await h.call('u1', 'PUT', `/scans/${scanId}/books/${A.sha}`, payload());
  assert.equal(r.status, 500);
  assert.ok(!JSON.stringify(r.body).includes('סוד'));
  assert.ok(lines.length > 0);
  assert.ok(!lines.join('\n').includes('סוד') && !lines.join('\n').includes('עמוד'));
});

test('forget убирает книги, а отозвавшие согласие вычищаются и позже', async t => {
  const h = await serve(t);
  for (const u of ['u1', 'u2']) await (await h.store.open(u)).putBook(A);
  await h.api.forget('u1');
  assert.equal(await h.store.has('u1'), false);
  await h.grant('u2', false);
  await h.api.sweepRevoked();
  assert.equal(await h.store.has('u2'), false);
});
