'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { randomBytes, createHash } = require('node:crypto');
const { serve, book, sha } = require('./helpers/libraryFixture.cjs');

const A = book({ id: 'a' });
const pair = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('hex') }; };
const claim = (h, verifier) => h.call(null, 'POST', '/api/library-connect', { verifier });
async function connect(h, user = 'u1', label = 'Домашний ПК') {
  const p = pair();
  assert.deepEqual((await claim(h, p.verifier)).body, { ok: true, pending: true });
  const r = await h.call(user, 'POST', '/devices', { challenge: p.challenge, label });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { ...p, key: (await claim(h, p.verifier)).body.key };
}
const as = key => ({ headers: { authorization: 'Library ' + key } });

test('ключ компьютера отправляет книги, но ничего не читает', async t => {
  const h = await serve(t), { key } = await connect(h);
  assert.match(key, /^lpl_[\w-]{43}$/);
  const { scanId } = (await h.call(null, 'POST', '/scans', { sourceId: 'pc', kind: 'program', name: 'ПК' }, as(key))).body;
  await h.call(null, 'POST', `/scans/${scanId}/files`, { files: [{ key: sha('1'), sha: A.sha, folder: '', meta: A.meta }] }, as(key));
  assert.equal((await h.call(null, 'PUT', `/scans/${scanId}/books/${A.sha}`, zlib.gzipSync(JSON.stringify({ pages: A.pages })), as(key))).status, 200);
  assert.equal((await h.call(null, 'POST', `/scans/${scanId}/finish`, {}, as(key))).body.books, 1);
  assert.ok(await (await h.store.open('u1')).book(A.sha));
  for (const [method, url, body] of [['GET', '/devices'], ['POST', '/devices', { challenge: sha('1'), label: 'x' }], ['DELETE', '', { confirm: 'DELETE' }]])
    assert.equal((await h.call(null, method, url, body, as(key))).status, 401, url);
});

test('до нажатия ключа нет, после нажатия он выдаётся один раз', async t => {
  const h = await serve(t), { verifier, key } = await connect(h);
  assert.ok(key);
  assert.equal((await claim(h, verifier)).status, 410);
  assert.equal((await claim(h, 'short')).status, 400);
  const rows = await h.all('SELECT * FROM library_devices');
  assert.ok(!JSON.stringify(rows).includes(key));
});

test('через 10 минут подтверждение недействительно', async t => {
  let ms = Date.UTC(2026, 11, 31);
  const h = await serve(t, { now: () => new Date(ms).toISOString() }), p = pair();
  await h.call('u1', 'POST', '/devices', { challenge: p.challenge, label: 'ПК' });
  ms += 10 * 60 * 1000 + 1;
  assert.equal((await claim(h, p.verifier)).status, 410);
  assert.deepEqual((await h.call('u1', 'GET', '/devices')).body.devices, []);
});

test('список и отключение видит только свой аккаунт, отключённый ключ не работает', async t => {
  const h = await serve(t), { key } = await connect(h);
  const [device] = (await h.call('u1', 'GET', '/devices')).body.devices;
  assert.equal(device.label, 'Домашний ПК');
  assert.deepEqual(Object.keys(device).sort(), ['connectedAt', 'id', 'label', 'seenAt']);
  assert.deepEqual((await h.call('u2', 'GET', '/devices')).body.devices, []);
  assert.equal((await h.call('u2', 'DELETE', '/devices/' + device.id)).status, 404);
  const scan = { sourceId: 'pc', kind: 'program', name: 'ПК' };
  assert.equal((await h.call(null, 'POST', '/scans', scan, as(key))).status, 200);
  assert.equal((await h.call('u1', 'DELETE', '/devices/' + device.id)).status, 200);
  const r = await h.call(null, 'POST', '/scans', scan, as(key));
  assert.equal(r.status, 401); assert.equal(r.body.error, 'DEVICE_DISCONNECTED');
  assert.deepEqual((await h.call('u1', 'GET', '/devices')).body.devices, []);
});

test('чужое подтверждение нельзя перехватить, без CSRF подключить нельзя', async t => {
  const h = await serve(t), p = pair();
  assert.equal((await h.call('u1', 'POST', '/devices', { challenge: p.challenge, label: 'ПК' }, { csrf: 'bad' })).status, 403);
  await h.call('u1', 'POST', '/devices', { challenge: p.challenge, label: 'ПК' });
  assert.equal((await h.call('u2', 'POST', '/devices', { challenge: p.challenge, label: 'ПК' })).status, 409);
  await claim(h, p.verifier);
  assert.equal((await h.call('u1', 'GET', '/devices')).body.devices.length, 1);
  assert.equal((await h.call('u1', 'POST', '/devices', { challenge: 'zz', label: 'ПК' })).status, 400);
});

test('«Удалить все книги» отключает компьютеры: сами книги не возвращаются', async t => {
  const h = await serve(t), { key } = await connect(h), other = await connect(h, 'u2'), waiting = pair();
  await h.call('u1', 'POST', '/devices', { challenge: waiting.challenge, label: 'ещё один' });
  assert.equal((await h.call('u1', 'DELETE', '', { confirm: 'DELETE' })).status, 200);
  assert.deepEqual((await h.call('u1', 'GET', '/devices')).body.devices, []);
  const scan = { sourceId: 'pc', kind: 'program', name: 'ПК' };
  assert.equal((await h.call(null, 'POST', '/scans', scan, as(key))).body.error, 'DEVICE_DISCONNECTED');
  assert.equal((await claim(h, waiting.verifier)).body.key, undefined);
  assert.equal(await h.store.has('u1'), false);
  assert.equal((await h.call(null, 'POST', '/scans', scan, as(other.key))).status, 200);
});
