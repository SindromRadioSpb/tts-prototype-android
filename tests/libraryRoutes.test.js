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

// ---- the files themselves ----
const { createHash, randomBytes } = require('node:crypto');
const { createFolderBox } = require('../mylibrary/box');
const fs = require('node:fs');
const path = require('node:path');
async function withFile(t, { format = 'pdf', body = randomBytes(500), box: change = b => b, render } = {}) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lp-box-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = createFolderBox(dir), h = await serve(t, { box: change(real), render, pagesDir: path.join(dir, 'pages') }), hash = createHash('sha256').update(body).digest('hex');
  await (await h.store.open('owner')).putBook({ ...A, sha: hash, meta: { ...A.meta, format } });
  await h.run("INSERT INTO library_devices(device_id,user_id,label,key_sha256,created_at) VALUES('d1','owner','ПК',?,'2026-12-31')",
    [createHash('sha256').update('lpl_' + 'k'.repeat(43)).digest('hex')]);
  const pc = (method, url, data) => h.call(null, method, url, data, { headers: { authorization: 'Library lpl_' + 'k'.repeat(43) } });
  const send = async () => {
    const asked = await pc('POST', '/originals/wanted', { files: [{ sha: hash, bytes: body.length, format }], unlisted: 12 });
    assert.deepEqual(asked.body, { ok: true, missing: [{ sha: hash, offset: 0 }], first: [] }, JSON.stringify(asked));
    return pc('PUT', `/originals/${hash}?offset=0&total=${body.length}`, body);
  };
  const file = (user, headers = {}) => fetch(`${h.base}/api/me/library/books/${hash}/original`, { headers: { ...(user ? { 'x-test-user': user } : {}), ...headers } });
  return { ...h, dir, hash, body, pc, send, file };
}

test('оригинал приходит с компьютера и открывается только владельцу', async t => {
  const h = await withFile(t);
  assert.equal((await h.call('owner', 'GET', '/books/' + h.hash)).body.original, null);
  assert.deepEqual((await h.call('owner', 'GET', '/home')).body.originals, { ready: 0, total: 1, seenAt: null, unlisted: null });
  const sent = await h.send();
  assert.deepEqual([sent.status, sent.body], [200, { ok: true, offset: 500, ready: true }]);
  assert.deepEqual((await h.call('owner', 'GET', '/books/' + h.hash)).body.original, { bytes: 500, format: 'pdf' });
  const { originals } = (await h.call('owner', 'GET', '/home')).body;
  assert.deepEqual({ ...originals, seenAt: !!originals.seenAt }, { ready: 1, total: 1, seenAt: true, unlisted: 12 });
  const r = await h.file('owner');
  assert.equal(r.status, 200);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), h.body);
  assert.equal(r.headers.get('content-length'), '500');
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition'), /^attachment; filename="book\.pdf"; filename\*=UTF-8''/);
  assert.equal(r.headers.get('content-security-policy'), 'sandbox');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  assert.equal((await h.file('u1')).status, 404);
  assert.equal((await h.file(null)).status, 401);
  assert.equal((await h.file(null, { authorization: 'Library lpl_' + 'k'.repeat(43) })).status, 401, 'ключ компьютера не читает');
  assert.equal((await h.call('u1', 'GET', '/home')).body.originals, null);
});

test('оригинал: части файла, HTML только вложением, плохой диапазон', async t => {
  const h = await withFile(t, { format: 'html', body: Buffer.from('<script>alert(1)</script>'.repeat(20)) });
  await h.send();
  const part = await h.file('owner', { range: 'bytes=0-99' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 0-99/500');
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), h.body.subarray(0, 100));
  assert.deepEqual(Buffer.from(await (await h.file('owner', { range: 'bytes=490-' })).arrayBuffer()), h.body.subarray(490));
  assert.deepEqual(Buffer.from(await (await h.file('owner', { range: 'bytes=-5' })).arrayBuffer()), h.body.subarray(495));
  const bad = await h.file('owner', { range: 'bytes=600-' });
  assert.deepEqual([bad.status, bad.headers.get('content-range')], [416, 'bytes */500']);
  assert.equal(part.headers.get('content-type'), 'application/octet-stream');
  assert.match(part.headers.get('content-disposition'), /^attachment/);
});

test('оригиналы принимает только ключ компьютера', async t => {
  const h = await withFile(t), files = [{ sha: h.hash, bytes: 500, format: 'pdf' }];
  assert.equal((await h.call('owner', 'POST', '/originals/wanted', { files })).status, 401);
  assert.equal((await h.call('owner', 'PUT', `/originals/${h.hash}?offset=0&total=500`, h.body)).status, 401);
  await h.pc('POST', '/originals/wanted', { files });
  const late = await h.pc('PUT', `/originals/${h.hash}?offset=100&total=500`, h.body.subarray(100));
  assert.deepEqual([late.status, late.body], [409, { ok: false, error: 'ORIGINAL_OFFSET', offset: 0 }]);
  assert.equal((await h.pc('PUT', `/originals/${h.hash}?offset=0&total=500`, randomBytes(500))).status, 422);
  assert.equal((await h.pc('PUT', `/originals/${h.hash}?offset=0&total=500`, Buffer.alloc(8 * 1024 * 1024 + 1))).status, 413);
});

test('хранилище не отвечает: текст книги открывается, оригинал честно недоступен', async t => {
  let down = false;
  const offline = () => { throw Object.assign(new Error('storage.example 10.0.0.1'), { code: 'BOX_OFFLINE' }); };
  const lines = [];
  for (const k of ['log', 'warn', 'error', 'info']) t.mock.method(console, k, (...a) => lines.push(a.map(String).join(' ')));
  const h = await withFile(t, { box: b => new Proxy(b, { get: (o, k) => down && k !== 'close' ? async () => offline() : o[k] }) });
  await h.send(); down = true;
  const r = await h.file('owner');
  assert.deepEqual([r.status, await r.json()], [503, { ok: false, error: 'BOX_OFFLINE' }]);
  const open = await h.call('owner', 'GET', '/books/' + h.hash);
  assert.equal(open.status, 200); assert.ok(open.body.leaves[0].pages[0].text);
  assert.ok(!/storage\.example|סוד|Проверочная/.test(lines.join('\n')));
});

test('страница оригинала картинкой', async t => {
  const h = await withFile(t, { render: async (pdf, n, out) => { if (n === 2) throw new Error('bad'); fs.writeFileSync(out, 'jpeg ' + n); } });
  const image = (user, n) => fetch(`${h.base}/api/me/library/books/${h.hash}/image/${n}`, { headers: { 'x-test-user': user } });
  assert.equal((await image('owner', 0)).status, 404, 'файла ещё нет');
  await h.send();
  const r = await image('owner', 1);
  assert.deepEqual([r.status, r.headers.get('content-type'), r.headers.get('cache-control'), await r.text()], [200, 'image/jpeg', 'private, max-age=86400', 'jpeg 1']);
  const bad = await image('owner', 2);
  assert.deepEqual([bad.status, bad.headers.get('cache-control'), (await bad.json()).error], [422, 'private, no-store', 'PAGE_UNREADABLE']);
  assert.equal((await image('u1', 1)).status, 404);
  for (const n of ['3', '-1', '1.5', 'x']) assert.equal((await image('owner', n)).status, 400, n);
});

test('без хранилища всё как раньше', async t => {
  const h = await serve(t);
  await (await h.store.open('owner')).putBook(A);
  assert.equal((await h.call('owner', 'GET', '/home')).body.originals, null);
  assert.equal((await h.call('owner', 'GET', '/books/' + A.sha)).body.original, null);
  assert.equal((await fetch(`${h.base}/api/me/library/books/${A.sha}/original`, { headers: { 'x-test-user': 'owner' } })).status, 404);
  await h.api.forget('owner'); await h.api.sweepOriginals();
});

test('вместе с библиотекой уходят и оригиналы', async t => {
  const h = await withFile(t);
  await h.send();
  assert.equal((await h.call('owner', 'DELETE', '', { confirm: 'DELETE' })).status, 200); await h.api.originals.idle();
  assert.deepEqual(fs.readdirSync(h.dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile()), []);
  assert.deepEqual(await h.all('SELECT * FROM library_originals'), []);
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

test('владелец заказывает всю книгу одним нажатием; страницы, остановка, содержание', async t => {
  const h = await serve(t), lib = await h.store.open('owner');
  await lib.putBook(book({ id: 'a', pages: 5 }));
  await (await h.store.open('u1')).putBook(book({ id: 'a', pages: 5 }));
  const A = sha('a'), get = (u, user = 'owner') => h.call(user, 'GET', `/books/${A}${u}`), post = (u, body, user = 'owner') => h.call(user, 'POST', `/books/${A}/order${u}`, body);
  assert.deepEqual((await get('/volume')).body.volume, { pages: 5, rows: 5, chars: 23 * 5, scans: 0 });
  assert.deepEqual((await get('')).body.order, { kind: 'book', status: 'none' });
  const o = (await post('')).body.order;
  assert.deepEqual([o.kind, o.scope, o.status, o.percent, o.ready], ['book', 'book', 'active', 0, 0]);
  assert.equal((await h.all('SELECT * FROM assistant_orders')).length, 0);
  const next = await h.api.plan.nextFor('owner');
  assert.deepEqual((await get('/lessons')).body.course.parts.map(p => [p.orderId, p.status, p.from, p.to]), [[next.order_id, 'taken', 1, 5]]);
  assert.equal((await post('/stop')).body.course.status, 'stopped');
  assert.equal((await post('/resume')).body.course.status, 'active');
  assert.equal((await post('', { scope: 'pages', from: 4, to: 9 })).status, 400);
  assert.equal((await post('', { scope: 'pages', from: 1, to: 2 })).status, 200);
  assert.equal((await post('/parts/nothing/retry')).status, 404); assert.equal((await post(`/parts/${next.order_id}/force`, { index: 0 })).status, 404);
  // Somebody else's order goes to their own assistant, as before, and these screens are not theirs.
  assert.equal((await post('', null, 'u1')).body.error, 'NO_CONNECTION');
  for (const u of ['/volume', '/lessons']) assert.equal((await get(u, 'u1')).status, 404);
  assert.equal((await post('/stop', null, 'u1')).status, 404);
  assert.equal((await h.call(null, 'GET', `/books/${A}/lessons`)).status, 401);
});
