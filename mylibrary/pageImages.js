'use strict';
// A page of a PDF as a picture. The file comes from the box once and stays for a while; Poppler draws in its own
// process, one page at a time, and what the reader is looking at now goes before the pages prepared for later.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const GB = 1024 ** 3, FORGET_BAD_MS = 10 * 60 * 1000;
const fail = code => Object.assign(new Error(code), { code });

// pdftocairo and not pdftoppm: the same picture, but pages with transparency take 2 s instead of 14.
const renderPage = (pdf, n, out, signal) => new Promise((ok, no) => {
  const child = execFile('pdftocairo', ['-q', '-jpeg', '-jpegopt', 'quality=80', '-cropbox', '-scale-to', '1600', '-f', n + 1, '-l', n + 1, '-singlefile', pdf, out.replace(/\.jpg$/, '')].map(String),
    { signal, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 1024 * 1024 }, e => e ? no(e) : ok());
  try { os.setPriority(child.pid, 10); } catch (_) { /* it has already finished */ }
});

function createPageImages({ originals, dir, limitBytes = GB, minFree = 7 * GB, timeoutMs = 20000, render = renderPage,
  freeBytes = () => { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const folder = userId => path.join(dir, createHash('sha256').update(String(userId)).digest('hex').slice(0, 16));
  const touch = file => { const at = new Date(); return fs.promises.utimes(file, at, at).then(() => true, () => false); };
  const jobs = new Map(), files = new Map(), bad = new Map(), ages = new Map(), used = new Map();
  const queue = [];
  let drawing = false, order = 0, serial = 0;

  // The whole file: a page anywhere in it may need its beginning and its end.
  function bookFile(userId, sha, bytes) {
    const file = path.join(folder(userId), sha + '.pdf');
    if (files.has(file)) return files.get(file);
    const work = (async () => {
      if (await touch(file)) return file;
      const part = `${file}.${++serial}.tmp`;
      try {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await pipeline(await originals.open(userId, sha), fs.createWriteStream(part));
        if ((await fs.promises.stat(part)).size !== bytes) throw fail('BOX_OFFLINE');
        await fs.promises.rename(part, file);
      } catch (e) { await fs.promises.rm(part, { force: true }); throw e; }
      return file;
    })().finally(() => files.delete(file));
    files.set(file, work);
    return work;
  }

  // What was needed longest ago goes first; on a full disk only the book that is open now stays.
  async function tidy() {
    const list = [];
    for (const f of await fs.promises.readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!f.isFile() || f.name.endsWith('.tmp')) continue;
      const file = path.join(f.parentPath, f.name), s = await fs.promises.stat(file).catch(() => null);
      if (s) list.push({ file, size: s.size, at: s.mtimeMs });
    }
    list.sort((a, b) => b.at - a.at);
    const tight = freeBytes() < minFree, last = list.find(f => f.file.endsWith('.pdf'))?.file, picture = list.find(f => f.file.endsWith('.jpg'))?.file;
    let sum = 0;
    for (const f of list) {
      const needed = used.has(f.file) || f.file === last || f.file === picture;
      sum += f.size;
      if (!needed && (tight || sum > limitBytes)) { await fs.promises.rm(f.file, { force: true }).catch(() => {}); sum -= f.size; }
    }
  }

  async function draw(job) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), timeoutMs), part = job.file.replace(/\.jpg$/, `.${++serial}.jpg`);
    try {
      await Promise.race([render(job.pdf, job.n, part, stop.signal), new Promise((_, no) => stop.signal.addEventListener('abort', () => no(fail('PAGE_UNREADABLE'))))]);
      if (!(await fs.promises.stat(part)).size) throw fail('PAGE_UNREADABLE');
      if (job.age !== (ages.get(job.userId) || 0)) throw fail('BOOK_NOT_FOUND');
      await fs.promises.rename(part, job.file);
    } catch (e) {
      await fs.promises.rm(part, { force: true }).catch(() => {});
      if (e.code === 'BOOK_NOT_FOUND' || job.age !== (ages.get(job.userId) || 0)) throw fail('BOOK_NOT_FOUND');
      if (bad.size > 1000) bad.clear();
      bad.set(job.file, Date.now());
      throw fail('PAGE_UNREADABLE');
    } finally { clearTimeout(timer); }
  }
  async function pump() {
    if (drawing) return;
    drawing = true;
    try {
      while (queue.length) {
        queue.sort((a, b) => a.ahead - b.ahead || (a.ahead ? a.order - b.order : b.order - a.order));
        const job = queue.shift();
        job.started = true;
        try { await draw(job); job.ok(job.file); } catch (e) { job.no(e); }
      }
    } finally { drawing = false; }
    await tidy().catch(() => {});
  }

  // The file of a book for some work: while it lasts, the file is not tidied away.
  async function withFile(userId, sha, work) {
    const state = await originals.state(userId, sha);
    if (!state) throw fail('BOOK_NOT_FOUND');
    if (state.format !== 'pdf') throw fail('PAGE_UNREADABLE');
    const pdf = path.join(folder(userId), sha + '.pdf');
    used.set(pdf, (used.get(pdf) || 0) + 1);
    try { return await work(await bookFile(userId, sha, state.bytes)); }
    finally { if (used.get(pdf) > 1) used.set(pdf, used.get(pdf) - 1); else used.delete(pdf); }
  }
  const start = job => withFile(job.userId, job.sha, pdf => {
    job.pdf = pdf;
    if (!job.waiting) throw fail('PAGE_LEFT');
    return new Promise((ok, no) => { Object.assign(job, { ok, no }); queue.push(job); pump(); });
  });

  async function page(userId, sha, n, { ahead = false, signal } = {}) {
    const file = path.join(folder(userId), `${sha}-${n}.jpg`);
    if (Date.now() - (bad.get(file) || 0) < FORGET_BAD_MS) throw fail('PAGE_UNREADABLE');
    if (!jobs.has(file) && await touch(file)) return file;
    let job = jobs.get(file);
    if (!job) {
      job = { userId, sha, n, file, ahead, order: ++order, waiting: 0, age: ages.get(userId) || 0 };
      jobs.set(file, job);
      job.done = start(job).finally(() => jobs.delete(file));
      job.done.catch(() => {});
    } else if (!ahead) Object.assign(job, { ahead: false, order: ++order });
    job.waiting++;
    let left;
    try {
      return await Promise.race([job.done, new Promise((_, no) => { left = () => no(fail('PAGE_LEFT')); if (signal?.aborted) left(); else signal?.addEventListener('abort', left); })]);
    } finally {
      signal?.removeEventListener('abort', left);
      const place = queue.indexOf(job);
      if (!--job.waiting && place >= 0) { queue.splice(place, 1); job.no(fail('PAGE_LEFT')); }
    }
  }
  async function forget(userId) {
    ages.set(userId, (ages.get(userId) || 0) + 1);
    await fs.promises.rm(folder(userId), { recursive: true, force: true });
  }
  return { page, withFile, forget };
}

module.exports = { createPageImages, renderPage };
