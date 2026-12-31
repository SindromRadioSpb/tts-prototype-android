'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { people, meta, page } = require('./helpers/libraryFixture.cjs');
const { createFolderBox, createSftpBox } = require('../mylibrary/box');
const { createOriginals, PART_BYTES } = require('../mylibrary/originals');

const hash = b => createHash('sha256').update(b).digest('hex');
const read = async s => { const out = []; for await (const c of s) out.push(c); return Buffer.concat(out); };
const DAY = 24 * 3600e3;

async function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-box-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, box: createFolderBox(dir), names: () => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => f.name) };
}
async function setup(t, make = folder) {
  const f = await people(t), b = await make(t);
  let ms = Date.UTC(2027, 0, 1);
  const now = () => new Date(ms).toISOString();
  const create = (box = b.box) => createOriginals({ db: () => f.db, store: f.store, box, now, partBytes: 10 });
  const add = async (body, user = 'owner', format = 'pdf') => {
    const sha = hash(body);
    await (await f.store.open(user)).putBook({ sha, meta: meta({ format }), pages: [page(0)] });
    return { sha, bytes: body.length, format };
  };
  const send = async (o, file, body, from = 0) => {
    let r;
    for (let at = from; at < body.length; at += 10) r = await o.append('owner', file.sha, { offset: at, total: body.length }, body.subarray(at, at + 10));
    return r;
  };
  return { ...f, ...b, o: create(), create, add, send, later: d => { ms += d * DAY; } };
}

const throughParts = async (t, make) => {
  const h = await setup(t, make), body = randomBytes(25), file = await h.add(body);
  assert.deepEqual(await h.o.wanted('owner', [file]), { missing: [{ sha: file.sha, offset: 0 }], first: [] });
  assert.deepEqual(await h.o.append('owner', file.sha, { offset: 0, total: 25 }, body.subarray(0, 10)), { offset: 10, ready: false });
  assert.deepEqual(await h.o.append('owner', file.sha, { offset: 10, total: 25 }, body.subarray(10, 20)), { offset: 20, ready: false });
  assert.equal(await h.o.state('owner', file.sha), null);
  assert.deepEqual(await h.o.append('owner', file.sha, { offset: 20, total: 25 }, body.subarray(20)), { offset: 25, ready: true });
  assert.deepEqual(await h.o.state('owner', file.sha), { bytes: 25, format: 'pdf' });
  assert.deepEqual(await read(await h.o.open('owner', file.sha)), body);
  assert.deepEqual(await read(await h.o.open('owner', file.sha, { start: 3, end: 7 })), body.subarray(3, 8));
  assert.deepEqual(await h.o.wanted('owner', [file]), { missing: [], first: [] });
  assert.deepEqual(await h.o.counts('owner'), { ready: 1, total: 1 });
  return { h, file };
};
const repeated = async (t, make) => {
  const h = await setup(t, make), body = randomBytes(25), file = await h.add(body);
  await h.o.wanted('owner', [file]);
  await h.o.append('owner', file.sha, { offset: 0, total: 25 }, body.subarray(0, 10));
  assert.deepEqual(await h.o.append('owner', file.sha, { offset: 0, total: 25 }, body.subarray(0, 10)), { offset: 10, ready: false });
  await assert.rejects(h.o.append('owner', file.sha, { offset: 20, total: 25 }, body.subarray(20)), e => e.code === 'ORIGINAL_OFFSET' && e.detail.offset === 10);
  assert.equal((await h.send(h.o, file, body, 10)).ready, true);
  assert.deepEqual(await read(await h.o.open('owner', file.sha)), body);
};

test('файл из трёх частей виден только после сверки', async t => {
  const { h, file } = await throughParts(t);
  assert.deepEqual(h.names(), [file.sha]);
  assert.ok(!fs.readdirSync(h.dir).includes('owner'), 'имя человека не видно в хранилище');
});
test('повтор и пропуск части', t => repeated(t));

test('другие байты под тем же хешем не принимаются', async t => {
  const h = await setup(t), body = randomBytes(25), file = await h.add(body), other = randomBytes(25);
  await h.o.wanted('owner', [file]);
  await assert.rejects(h.send(h.o, file, other), e => e.code === 'ORIGINAL_DAMAGED');
  assert.deepEqual(h.names(), []);
  assert.equal(await h.o.state('owner', file.sha), null);
  assert.deepEqual((await h.o.wanted('owner', [file])).missing, [{ sha: file.sha, offset: 0 }]);
  assert.equal((await h.send(h.o, file, body)).ready, true);
});

test('файл другого размера начинается заново, старые части не склеиваются', async t => {
  const h = await setup(t), body = randomBytes(25), file = await h.add(body);
  await h.o.wanted('owner', [{ ...file, bytes: 40 }]);
  await h.o.append('owner', file.sha, { offset: 0, total: 40 }, randomBytes(10));
  assert.deepEqual((await h.o.wanted('owner', [file])).missing, [{ sha: file.sha, offset: 0 }]);
  assert.equal((await h.send(h.o, file, body)).ready, true);
  assert.deepEqual(await read(await h.o.open('owner', file.sha)), body);
});

test('после перезапуска продолжается с места, которое есть в хранилище', async t => {
  const h = await setup(t), body = randomBytes(35), file = await h.add(body);
  await h.o.wanted('owner', [file]);
  await h.o.append('owner', file.sha, { offset: 0, total: 35 }, body.subarray(0, 10));
  await h.o.append('owner', file.sha, { offset: 10, total: 35 }, body.subarray(10, 20));
  const part = path.join(h.dir, fs.readdirSync(h.dir, { recursive: true }).find(n => n.endsWith('.part')));
  fs.truncateSync(part, 7);
  const again = h.create();
  assert.deepEqual((await again.wanted('owner', [file])).missing, [{ sha: file.sha, offset: 7 }]);
  assert.equal((await h.send(again, file, body, 7)).ready, true);
  assert.deepEqual(await read(await again.open('owner', file.sha)), body);
});

test('две части одного файла сразу не портят его', async t => {
  const h = await setup(t), body = randomBytes(20), file = await h.add(body);
  await h.o.wanted('owner', [file]);
  const part = () => h.o.append('owner', file.sha, { offset: 0, total: 20 }, body.subarray(0, 10));
  assert.deepEqual(await Promise.all([part(), part()]), [{ offset: 10, ready: false }, { offset: 10, ready: false }]);
  assert.equal((await h.send(h.o, file, body, 10)).ready, true);
});

test('только владелец и только его книги', async t => {
  const h = await setup(t), body = randomBytes(10), file = await h.add(body, 'u1');
  const refused = e => e.code === 'BOOK_NOT_FOUND';
  await assert.rejects(h.o.wanted('u1', [file]), refused);
  await assert.rejects(h.o.append('u1', file.sha, { offset: 0, total: 10 }, body), refused);
  await assert.rejects(h.o.open('u1', file.sha), refused);
  assert.equal(await h.o.state('u1', file.sha), null);
  assert.equal(await h.o.counts('u1'), null);
  assert.deepEqual(await h.o.wanted('owner', [file]), { missing: [], first: [] }, 'книги нет на полке владельца');
  await assert.rejects(h.o.append('owner', file.sha, { offset: 0, total: 10 }, body), refused);
  await assert.rejects(h.o.wanted('owner', [{ sha: '../x', bytes: 1, format: 'pdf' }]), e => e.code === 'LIST_INVALID');
});

test('часть длиннее положенного или за концом файла не принимается', async t => {
  const h = await setup(t), body = randomBytes(25), file = await h.add(body);
  await h.o.wanted('owner', [file]);
  for (const [offset, total, part] of [[0, 25, randomBytes(11)], [0, 25, Buffer.alloc(0)], [0, 5, randomBytes(10)], [-1, 25, randomBytes(5)], [0, 26, randomBytes(5)]])
    await assert.rejects(h.o.append('owner', file.sha, { offset, total }, part), e => e.code === 'LIST_INVALID', JSON.stringify([offset, total]));
  assert.equal(PART_BYTES, 8 * 1024 * 1024);
});

test('сначала нужное: читаемые и заказанные, поздние первыми', async t => {
  const h = await setup(t), files = [];
  for (let i = 0; i < 4; i++) files.push(await h.add(randomBytes(10)));
  await h.run("INSERT INTO library_positions(user_id,sha,n,off,at) VALUES('owner',?,0,0,'2026-12-01'),('owner',?,0,0,'2026-12-03')", [files[3].sha, files[1].sha]);
  await h.run("INSERT INTO library_courses(user_id,sha,state,executor,title,author,updated_at) VALUES('owner',?,'ACTIVE','dot','','','2026-12-02')", [files[2].sha]);
  assert.deepEqual((await h.o.wanted('owner', files)).first, [files[1].sha, files[2].sha, files[3].sha]);
});

test('книга ушла с полки: файл хранится 30 дней', async t => {
  const h = await setup(t), body = randomBytes(10), file = await h.add(body), lib = await h.store.open('owner');
  await h.o.wanted('owner', [file]); await h.send(h.o, file, body);
  const row = async () => (await h.all('SELECT * FROM library_originals'))[0];
  const back = () => lib.putBook({ sha: file.sha, meta: meta(), pages: [page(0)] });
  await lib.dropBooks([file.sha]);
  await h.o.sweep(); assert.ok((await row()).gone_at);
  assert.equal(await h.o.state('owner', file.sha), null, 'книги нет, оригинала тоже не видно');
  h.later(10); await back(); await h.o.sweep(); assert.equal((await row()).gone_at, null);
  assert.ok(await h.o.state('owner', file.sha));
  await lib.dropBooks([file.sha]); await h.o.sweep(); await back();
  assert.deepEqual(await h.o.wanted('owner', [file]), { missing: [], first: [] }, 'вернувшуюся книгу не просят заново');
  assert.equal((await row()).gone_at, null);
  await lib.dropBooks([file.sha]); await h.o.sweep();
  h.later(29); await h.o.sweep(); assert.deepEqual(h.names(), [file.sha]);
  h.later(2); await h.o.sweep(); assert.deepEqual(h.names(), []);
  assert.equal(await row(), undefined);
});

test('сверка с хранилищем: пропавшее и испорченное просят снова', async t => {
  const h = await setup(t), bodies = [randomBytes(10), randomBytes(10), randomBytes(10)], files = [];
  for (const b of bodies) { const f = await h.add(b); files.push(f); await h.o.wanted('owner', [f]); await h.send(h.o, f, b); }
  const at = i => path.join(h.dir, fs.readdirSync(h.dir, { recursive: true }).find(n => n.endsWith(files[i].sha)));
  const offline = { ...h.box, list: async () => { throw Object.assign(new Error('x'), { code: 'BOX_OFFLINE' }); } };
  await assert.rejects(h.create(offline).verify(), e => e.code === 'BOX_OFFLINE');
  assert.deepEqual(await h.o.counts('owner'), { ready: 3, total: 3 });
  fs.rmSync(at(0)); fs.writeFileSync(at(1), randomBytes(10));
  assert.deepEqual(await h.o.verify(), { checked: 3, lost: 2 });
  assert.deepEqual((await h.o.wanted('owner', files)).missing.map(m => [m.sha, m.offset]), [[files[0].sha, 0], [files[1].sha, 0]]);
  assert.equal((await h.send(h.o, files[1], bodies[1])).ready, true);
  assert.deepEqual(await read(await h.o.open('owner', files[1].sha)), bodies[1]);
});

test('сверка убирает ничьи файлы и не трогает чужое', async t => {
  const h = await setup(t), body = randomBytes(10), file = await h.add(body);
  await h.o.wanted('owner', [file]); await h.send(h.o, file, body);
  await h.box.append('.ssh/authorized_keys', 0, Buffer.from('key'));
  await h.box.append('0123456789abcdef/aa/' + 'a'.repeat(64), 0, Buffer.from('nobody'));
  await h.o.verify();
  assert.deepEqual(h.names().sort(), [file.sha, 'authorized_keys'].sort());
});

test('forget при недоступном хранилище: сразу не видно, убирается позже', async t => {
  const h = await setup(t), body = randomBytes(10), file = await h.add(body);
  await h.o.wanted('owner', [file]); await h.send(h.o, file, body);
  const down = { ...h.box, remove: async () => { throw Object.assign(new Error('x'), { code: 'BOX_OFFLINE' }); } };
  const o = h.create(down); await o.forget('owner'); await o.idle();
  assert.equal(await h.o.state('owner', file.sha), null);
  assert.deepEqual(h.names(), [file.sha]);
  await h.o.sweep();
  assert.deepEqual(h.names(), []);
});

test('forget убирает файлы, части и записи сразу', async t => {
  const h = await setup(t), a = randomBytes(10), b = randomBytes(25), fa = await h.add(a), fb = await h.add(b);
  await h.o.wanted('owner', [fa, fb]); await h.send(h.o, fa, a);
  await h.o.append('owner', fb.sha, { offset: 0, total: 25 }, b.subarray(0, 10));
  await h.o.forget('owner'); await h.o.idle();
  assert.deepEqual(h.names(), []);
  assert.deepEqual(await h.all('SELECT * FROM library_originals'), []);
});

test('forget не ждёт хранилище, а книга, отправленная снова, не пропадает', async t => {
  const h = await setup(t), body = randomBytes(10), file = await h.add(body);
  await h.o.wanted('owner', [file]); await h.send(h.o, file, body);
  let go; const gate = new Promise(ok => { go = ok; }), slow = h.create({ ...h.box, remove: async n => { await gate; return h.box.remove(n); } });
  assert.equal(await Promise.race([slow.forget('owner').then(() => 'answered'), new Promise(ok => setTimeout(ok, 500, 'waits'))]), 'answered');
  assert.equal(await slow.state('owner', file.sha), null);
  const again = slow.wanted('owner', [file]); go(); await slow.idle(); assert.equal((await again).missing[0].offset, 0);
  assert.equal((await h.send(slow, file, body)).ready, true); await slow.sweep();
  assert.equal((await slow.state('owner', file.sha)).bytes, 10);
});

test('аккаунт удалён при недоступном хранилище: файлы убирает обход', async t => {
  const h = await setup(t), body = randomBytes(10), file = await h.add(body);
  await h.o.wanted('owner', [file]); await h.send(h.o, file, body); await h.o.sweep();
  const down = { on: true }, o = h.create({ ...h.box, remove: async n => { if (down.on) throw Object.assign(new Error('x'), { code: 'BOX_OFFLINE' }); return h.box.remove(n); } });
  await o.sweep(); await o.forget('owner'); await o.idle();
  await new Promise(ok => h.db.run('DELETE FROM library_originals', ok)); assert.deepEqual(h.names(), [file.sha]);
  await assert.rejects(o.sweep(), { code: 'BOX_OFFLINE' }); down.on = false; await o.sweep(); assert.deepEqual(h.names(), []);
});

// The same behaviour over SFTP, against a small server from the same package.
async function sftp(t) {
  const f = await folder(t), { Server, utils } = require('ssh2'), { STATUS_CODE: S, OPEN_MODE: M } = utils.sftp;
  const host = utils.generateKeyPairSync('ed25519'), key = utils.generateKeyPairSync('ed25519');
  const allowed = utils.parseKey(key.public).getPublicSSH();
  const connections = new Set();
  const real = p => path.join(f.dir, path.posix.normalize('/' + p));
  const server = new Server({ hostKeys: [host.private] }, client => {
    connections.add(client); client.on('close', () => connections.delete(client)); client.on('error', () => {});
    client.on('authentication', c => c.method === 'publickey' && c.key.data.equals(allowed) ? c.accept() : c.reject(['publickey']));
    client.on('session', ok => ok().on('sftp', go => {
      const s = go(), handles = new Map(); let next = 0;
      const wrap = (id, work) => { try { work(); } catch (e) { s.status(id, e.code === 'ENOENT' ? S.NO_SUCH_FILE : S.FAILURE); } };
      const attrs = st => ({ mode: st.mode, uid: 0, gid: 0, size: st.size, atime: 0, mtime: 0 });
      const give = (id, v) => { const h = Buffer.alloc(4); h.writeUInt32BE(++next); handles.set(next, v); s.handle(id, h); };
      const of = h => handles.get(h.readUInt32BE(0));
      s.on('OPEN', (id, p, flags) => wrap(id, () => give(id, { fd: fs.openSync(real(p), flags & M.WRITE ? (fs.existsSync(real(p)) && !(flags & M.TRUNC) ? 'r+' : 'w+') : 'r') })))
        .on('READ', (id, h, off, len) => wrap(id, () => { const b = Buffer.alloc(len), n = fs.readSync(of(h).fd, b, 0, len, off); n ? s.data(id, b.subarray(0, n)) : s.status(id, S.EOF); }))
        .on('WRITE', (id, h, off, data) => wrap(id, () => { fs.writeSync(of(h).fd, data, 0, data.length, off); s.status(id, S.OK); }))
        .on('FSTAT', (id, h) => wrap(id, () => s.attrs(id, attrs(fs.fstatSync(of(h).fd)))))
        .on('CLOSE', (id, h) => wrap(id, () => { const v = of(h); if (v.fd != null) fs.closeSync(v.fd); handles.delete(h.readUInt32BE(0)); s.status(id, S.OK); }))
        .on('STAT', (id, p) => wrap(id, () => s.attrs(id, attrs(fs.statSync(real(p))))))
        .on('LSTAT', (id, p) => wrap(id, () => s.attrs(id, attrs(fs.statSync(real(p))))))
        .on('MKDIR', (id, p) => wrap(id, () => { fs.mkdirSync(real(p)); s.status(id, S.OK); }))
        .on('REMOVE', (id, p) => wrap(id, () => { fs.rmSync(real(p)); s.status(id, S.OK); }))
        .on('RENAME', (id, a, b) => wrap(id, () => { if (fs.existsSync(real(b))) return s.status(id, S.FAILURE); fs.renameSync(real(a), real(b)); s.status(id, S.OK); }))
        .on('OPENDIR', (id, p) => wrap(id, () => give(id, { list: fs.readdirSync(real(p)).map(n => ({ filename: n, longname: n, attrs: attrs(fs.statSync(path.join(real(p), n))) })) })))
        .on('READDIR', (id, h) => wrap(id, () => { const v = of(h); if (v.done) return s.status(id, S.EOF); v.done = true; v.list.length ? s.name(id, v.list) : s.status(id, S.EOF); }));
    }));
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const box = createSftpBox({ host: '127.0.0.1', port: server.address().port, user: 'box', key: key.private, hostKey: utils.parseKey(host.public).getPublicSSH().toString('base64') });
  t.after(async () => { await box.close(); server.close(); for (const c of connections) c.end(); });
  return { ...f, box, connections, server, key, host };
}
test('SFTP: файл из трёх частей виден только после сверки', t => throughParts(t, sftp).then(() => {}));
test('SFTP: повтор и пропуск части', t => repeated(t, sftp));
test('настройки хранилища: нет файла или он неполный — хранилища нет', async t => {
  const f = await folder(t), file = path.join(f.dir, 'library-box.json'), { openBox } = require('../mylibrary/box');
  assert.equal(openBox(file), null);
  fs.writeFileSync(file, '{ "host": "h"'); assert.equal(openBox(file), null);
  fs.writeFileSync(file, JSON.stringify({ host: 'h', user: 'u', hostKey: 'k' })); assert.equal(openBox(file), null, 'без ключа');
  fs.writeFileSync(path.join(f.dir, 'library-box'), 'key'); assert.equal(typeof openBox(file).append, 'function');
  fs.writeFileSync(file, JSON.stringify({ folder: f.dir }));
  await openBox(file).append('x', 0, Buffer.from('1')); assert.equal(fs.readFileSync(path.join(f.dir, 'x'), 'utf8'), '1', 'папка вместо хранилища: для стенда');
});
test('раз в неделю всё сверяется само', async t => {
  const h = await setup(t), body = randomBytes(10), file = await h.add(body);
  await h.o.wanted('owner', [file]); await h.send(h.o, file, body);
  fs.rmSync(path.join(h.dir, fs.readdirSync(h.dir, { recursive: true }).find(n => n.endsWith(file.sha))));
  h.later(6); await h.o.sweep(); assert.ok(await h.o.state('owner', file.sha));
  h.later(2); await h.o.sweep(); assert.equal(await h.o.state('owner', file.sha), null);
});
test('SFTP: обрыв связи чинится одним повтором, список и удаление работают', async t => {
  const s = await sftp(t);
  await s.box.append('a/b/one', 0, Buffer.from('12345'));
  for (const c of s.connections) c.end();
  await new Promise(ok => setTimeout(ok, 50));
  assert.equal(await s.box.size('a/b/one'), 5);
  assert.equal(await s.box.size('a/b/none'), null);
  await s.box.append('a/b/two', 0, Buffer.alloc(100000, 7));
  assert.deepEqual((await s.box.list('a')).sort((x, y) => x.size - y.size), [{ path: 'a/b/one', size: 5 }, { path: 'a/b/two', size: 100000 }]);
  assert.deepEqual(await s.box.list('nothing'), []);
  assert.equal((await read(await s.box.read('a/b/two'))).length, 100000);
  await s.box.remove('a/b/one'); await s.box.remove('a/b/one');
  assert.equal(await s.box.size('a/b/one'), null);
});
test('SFTP: чужой сервер и недоступный адрес дают BOX_OFFLINE', async t => {
  const s = await sftp(t), { utils } = require('ssh2'), port = s.server.address().port;
  const wrong = createSftpBox({ host: '127.0.0.1', port, user: 'box', key: s.key.private, hostKey: utils.parseKey(s.key.public).getPublicSSH().toString('base64') });
  await assert.rejects(wrong.size('a'), e => e.code === 'BOX_OFFLINE');
  const nobody = createSftpBox({ host: '127.0.0.1', port: 1, user: 'box', key: s.key.private, hostKey: 'x' });
  await assert.rejects(nobody.size('a'), e => e.code === 'BOX_OFFLINE' && !/127/.test(e.message));
  await wrong.close(); await nobody.close();
});
