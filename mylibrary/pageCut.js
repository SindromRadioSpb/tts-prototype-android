'use strict';
// A few pages of a PDF as a PDF of their own: what the person who does a lesson sees beside its text.
const { execFile } = require('node:child_process');
const os = require('node:os');
const OUT_MAX = 60 * 1024 * 1024;
const fail = code => Object.assign(new Error(code), { code });

// qpdf copies the pages as they are. Its exit code 3 means "done, with remarks about the file".
const qpdf = (file, first, last, signal) => new Promise((ok, no) => {
  const child = execFile('qpdf', ['--empty', '--pages', file, `${first}-${last}`, '--', '--object-streams=generate', '-'],
    { signal, killSignal: 'SIGKILL', windowsHide: true, encoding: 'buffer', maxBuffer: OUT_MAX }, (e, out) => e && !(e.code === 3 && out.length) ? no(e) : ok(out));
  try { os.setPriority(child.pid, 10); } catch (_) { /* it has already finished */ }
});

function createPageCut({ run = qpdf, timeoutMs = 20000 } = {}) {
  let chain = Promise.resolve();
  const one = async ({ file, from, to }) => {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), timeoutMs);
    try { return await Promise.race([run(file, from + 1, to + 1, stop.signal), new Promise((_, no) => stop.signal.addEventListener('abort', () => no(new Error('late'))))]); }
    catch (_) { throw fail('PAGES_UNREADABLE'); }
    finally { clearTimeout(timer); }
  };
  // `from` and `to` are counted from 0, like everywhere inside; one cut at a time.
  return part => { const next = chain.then(() => one(part)); chain = next.catch(() => {}); return next; };
}

module.exports = { createPageCut, qpdf };
