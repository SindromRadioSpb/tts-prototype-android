'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Readable } = require('node:stream');
const { createPageImages, renderPage } = require('../mylibrary/pageImages');
const { sha } = require('./helpers/libraryFixture.cjs');

const A = sha('a'), B = sha('b'), tick = (ms = 5) => new Promise(ok => setTimeout(ok, ms));
const code = c => e => e.code === c;

function setup(t, { bytes = 100, limitBytes = 1e6, minFree = 0, free = () => 1e12, timeoutMs = 1000, open } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-pages-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const jobs = [], opened = [];
  const images = createPageImages({ dir, limitBytes, minFree, freeBytes: free, timeoutMs,
    originals: { state: async (u, s) => s === B ? { bytes, format: 'epub' } : { bytes, format: 'pdf' },
      open: open || (async (u, s) => { opened.push(s); return Readable.from([Buffer.alloc(bytes, 1)]); }) },
    render: (pdf, n, out, signal) => new Promise((ok, no) => {
      assert.equal(fs.statSync(pdf).size, bytes);
      signal.addEventListener('abort', () => no(new Error('stopped')));
      jobs.push({ n, done: (size = 10) => { try { fs.writeFileSync(out, Buffer.alloc(size, n)); ok(); } catch (e) { no(e); } }, broken: () => no(new Error('bad')) });
    }) });
  const files = () => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => f.name).sort();
  const until = async n => { for (let i = 0; i < 200 && jobs.length < n; i++) await tick(); assert.equal(jobs.length, n); };
  return { dir, images, jobs, opened, files, until };
}

test('одна страница рисуется один раз, файл книги берётся один раз', async t => {
  const h = setup(t), a = h.images.page('o', A, 3), b = h.images.page('o', A, 3);
  await h.until(1); h.jobs[0].done();
  assert.equal(await a, await b);
  assert.equal(fs.readFileSync(await a)[0], 3);
  assert.equal(await h.images.page('o', A, 3), await a);
  const c = h.images.page('o', A, 4); await h.until(2); h.jobs[1].done(); await c;
  assert.deepEqual(h.opened, [A]);
});

test('рисуется по одной; нужная сейчас обгоняет соседние, последняя нажатая первой', async t => {
  const h = setup(t), all = [h.images.page('o', A, 1, { ahead: true })];
  await h.until(1);
  all.push(h.images.page('o', A, 2, { ahead: true }), h.images.page('o', A, 3, { ahead: true })); await tick(20);
  all.push(h.images.page('o', A, 7)); await tick(20);
  all.push(h.images.page('o', A, 8)); await tick(20);
  all.push(h.images.page('o', A, 3)); await tick(20);   // the neighbour is now the page itself
  assert.equal(h.jobs.length, 1);
  for (let i = 0; i < 5; i++) { await h.until(i + 1); h.jobs[i].done(); await tick(20); }
  await Promise.all(all);
  assert.deepEqual(h.jobs.map(j => j.n), [1, 3, 8, 7, 2]);
});

test('страница, которую уже пролистали, не рисуется', async t => {
  const h = setup(t), stop = new AbortController(), first = h.images.page('o', A, 1);
  await h.until(1);
  const gone = h.images.page('o', A, 2, { signal: stop.signal }), kept = h.images.page('o', A, 3); await tick(20);
  stop.abort();
  await assert.rejects(gone, code('PAGE_LEFT'));
  h.jobs[0].done(); await first; await h.until(2); h.jobs[1].done(); await kept;
  assert.deepEqual(h.jobs.map(j => j.n), [1, 3]);
});

test('слишком долго или с ошибкой: страница не читается, следующая рисуется', async t => {
  const h = setup(t, { timeoutMs: 60 }), slow = h.images.page('o', A, 1), bad = h.images.page('o', A, 2);
  await assert.rejects(slow, code('PAGE_UNREADABLE')); await h.until(2);
  h.jobs[1].broken(); await assert.rejects(bad, code('PAGE_UNREADABLE'));
  await assert.rejects(h.images.page('o', A, 2), code('PAGE_UNREADABLE'));
  assert.equal(h.jobs.length, 2, 'о нечитаемой странице помнят');
  const good = h.images.page('o', A, 3); await h.until(3); h.jobs[2].done(0);
  await assert.rejects(good, code('PAGE_UNREADABLE'), 'пустая картинка');
  assert.ok(!h.files().some(f => f.endsWith('.tmp')));
});

test('только страницы PDF', async t => {
  const h = setup(t);
  await assert.rejects(h.images.page('o', B, 0), code('PAGE_UNREADABLE'));
});

test('кэш выше предела теряет давние файлы, при нехватке диска остаётся только нужное', async t => {
  let free = 1e12;
  const h = setup(t, { limitBytes: 450, minFree: 1000, free: () => free });
  const draw = async (n, s = A) => { const p = h.images.page('o', s, n), k = h.jobs.length; await h.until(k + 1); h.jobs[k].done(100); await p; await tick(20); };
  for (const n of [1, 2, 3]) await draw(n);
  await h.images.page('o', A, 1); await tick(20);
  await draw(4);
  assert.deepEqual(h.files().map(f => f.replace(A, 'A')), ['A-1.jpg', 'A-3.jpg', 'A-4.jpg', 'A.pdf']);
  free = 10;
  await draw(5);
  assert.deepEqual(h.files().map(f => f.replace(A, 'A')), ['A-5.jpg', 'A.pdf']);
});

test('оборванная скачка ничего не оставляет, связь вернулась — страница открылась', async t => {
  let broken = true;
  const h = setup(t, { open: async () => broken ? Readable.from((async function* () { yield Buffer.alloc(50); throw Object.assign(new Error('x'), { code: 'BOX_OFFLINE' }); })()) : Readable.from([Buffer.alloc(100, 1)]) });
  await assert.rejects(h.images.page('o', A, 1), code('BOX_OFFLINE'));
  assert.deepEqual(h.files(), []);
  broken = false;
  const p = h.images.page('o', A, 1); await h.until(1); h.jobs[0].done(); await p;
});

test('короткий ответ хранилища не принимается за книгу', async t => {
  const h = setup(t, { open: async () => Readable.from([Buffer.alloc(40)]) });
  await assert.rejects(h.images.page('o', A, 1), code('BOX_OFFLINE'));
  assert.deepEqual(h.files(), []);
});

test('forget убирает картинки человека, даже рисуемую сейчас', async t => {
  const h = setup(t), other = h.images.page('p', A, 1); await h.until(1); h.jobs[0].done(); await other;
  const p = h.images.page('o', A, 1); await h.until(2);
  await h.images.forget('o'); h.jobs[1].done(); await assert.rejects(p, code('BOOK_NOT_FOUND'));
  assert.equal(h.files().length, 2);
});

const poppler = spawnSync('pdftocairo', ['-v']).status === 0;
test('настоящая отрисовка: страница, повреждённый файл, файл под паролем', { skip: !poppler && 'pdftocairo не установлен' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-poppler-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 300]/CropBox[0 0 200 200]>>'];
  let body = '%PDF-1.4\n'; const at = objects.map((o, i) => { const p = body.length; body += `${i + 1} 0 obj${o}endobj\n`; return p; });
  body += `xref\n0 4\n0000000000 65535 f \n${at.map(p => String(p).padStart(10, '0') + ' 00000 n \n').join('')}trailer<</Size 4/Root 1 0 R>>\nstartxref\n${body.length}\n%%EOF`;
  const pdf = path.join(dir, 'a.pdf'), out = path.join(dir, 'o.jpg'), signal = new AbortController().signal;
  fs.writeFileSync(pdf, body);
  await renderPage(pdf, 0, out, signal);
  assert.deepEqual([...fs.readFileSync(out).subarray(0, 2)], [0xff, 0xd8]);
  fs.writeFileSync(pdf, 'not a pdf'); await assert.rejects(renderPage(pdf, 0, out + '2', signal));
});
