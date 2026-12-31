'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { createPageCut, qpdf } = require('../mylibrary/pageCut');

const code = c => e => e.code === c, tick = (ms = 10) => new Promise(ok => setTimeout(ok, ms));

// A book of n empty pages, each of its own width: the width tells which page it is.
function pdfOf(n) {
  const kids = Array.from({ length: n }, (_, i) => `${i + 3} 0 R`).join(' ');
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${kids}]/Count ${n}>>`,
    ...Array.from({ length: n }, (_, i) => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${101 + i} 300]>>`)];
  let body = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const p = body.length; body += `${i + 1} 0 obj${o}endobj\n`; return p; });
  return body + `xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map(p => String(p).padStart(10, '0') + ' 00000 n \n').join('')}trailer<</Size ${at.length + 1}/Root 1 0 R>>\nstartxref\n${body.length}\n%%EOF`;
}

test('вырезка идёт по одной, номера страниц считаются с 1', async () => {
  const seen = [];
  let now = 0, most = 0;
  const cut = createPageCut({ run: async (file, first, last) => { most = Math.max(most, ++now); await tick(); now--; seen.push([file, first, last]); return Buffer.from('pdf'); } });
  await Promise.all([cut({ file: 'a', from: 0, to: 2 }), cut({ file: 'b', from: 4, to: 4 })]);
  assert.equal(most, 1);
  assert.deepEqual(seen, [['a', 1, 3], ['b', 5, 5]]);
});

test('сбой и предел времени: PAGES_UNREADABLE, следующая вырезка работает', async () => {
  let killed = false;
  const cut = createPageCut({ timeoutMs: 30, run: (file, a, b, signal) => file === 'bad' ? Promise.reject(new Error('broken'))
    : file === 'slow' ? new Promise(() => signal.addEventListener('abort', () => { killed = true; })) : Promise.resolve(Buffer.from('ok')) });
  await assert.rejects(cut({ file: 'bad', from: 0, to: 0 }), code('PAGES_UNREADABLE'));
  await assert.rejects(cut({ file: 'slow', from: 0, to: 0 }), code('PAGES_UNREADABLE'));
  assert.equal(killed, true);
  assert.equal(String(await cut({ file: 'good', from: 0, to: 0 })), 'ok');
});

const real = spawnSync('qpdf', ['--version']).status === 0;
test('настоящая вырезка: страницы 2–4 из 5; повреждённый файл отклонён', { skip: !real && 'qpdf не установлен' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-cut-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.pdf'), out = path.join(dir, 'o.pdf'), cut = createPageCut({ run: qpdf });
  fs.writeFileSync(file, pdfOf(5));
  fs.writeFileSync(out, await cut({ file, from: 1, to: 3 }));
  const pages = JSON.parse(execFileSync('qpdf', ['--json', '--json-key=pages', '--json-key=qpdf', out], { maxBuffer: 1e7 }));
  assert.equal(pages.pages.length, 3);
  for (const width of [102, 103, 104]) assert.ok(JSON.stringify(pages).includes(`[0,0,${width},300]`), String(width));
  fs.writeFileSync(file, 'not a pdf');
  await assert.rejects(cut({ file, from: 0, to: 0 }), code('PAGES_UNREADABLE'));
});
