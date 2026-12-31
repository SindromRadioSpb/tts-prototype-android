// Reads the person's files one by one away from the screen. Keeps nothing: a book goes straight to the account.
import { extract } from '../extract.mjs';
import { digest, enrich } from '../catalog.mjs';

const SUPPORTED = /\.(pdf|html?|epub|txt|docx)$/i, MAX = 256 * 1024 * 1024;
const JUNK = /^(microsoft word|untitled|без имени|document\d*$|scan)|\.(docx?|indd|pdf|qxd|rtf|pmd|cdr)$/i;
const KINDS = { story: 'story', article: 'article', monograph: 'monograph' };
const entries = new Map();
const hex = text => digest(new TextEncoder().encode(text));

async function* walk(dir, prefix = '') {
  for await (const [name, h] of dir.entries()) {
    if (h.kind === 'directory') { try { yield* walk(h, prefix + name + '/'); } catch (e) { yield { path: prefix + name + '/', error: 'access' }; } }
    else if (SUPPORTED.test(name)) yield { path: prefix + name, handle: h };
  }
}
const reason = e => e?.name === 'PasswordException' ? 'password' : ['too-large', 'size'].includes(e?.message) ? 'size' : e?.message === 'no-text' ? 'empty'
  : ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SecurityError'].includes(e?.name) ? 'access' : 'file';

const methods = {
  // `seen` remembers the fingerprints of unchanged files, so a second look at a big folder takes seconds.
  async walk({ handle, files }) {
    entries.clear();
    const list = [], lost = [];
    const add = (path, entry) => { const id = list.length; entries.set(id, entry); list.push({ id, path, name: path.split('/').pop(), folder: path.includes('/') ? path.split('/')[0] : '' }); };
    if (handle) { for await (const e of walk(handle)) { if (e.error) lost.push(e.path); else add(e.path, { handle: e.handle }); } }
    else for (const file of files) if (SUPPORTED.test(file.name)) add((file.webkitRelativePath || file.name).split('/').slice(file.webkitRelativePath ? 1 : 0).join('/'), { file });
    return { list, lost };
  },
  async mark({ id, seen }) {
    const e = entries.get(id);
    try {
      const file = e.file ||= await e.handle.getFile();
      if (seen && seen[0] === file.size && seen[1] === file.lastModified) return { sha: seen[2], size: file.size, at: file.lastModified };
      if (file.size > MAX) throw Error('size');
      return { sha: await digest(await file.arrayBuffer()), size: file.size, at: file.lastModified };
    } catch (error) { return { error: reason(error) }; }
    finally { if (e.handle) e.file = null; }
  },
  async key({ path }) { return hex(path); },
  async read({ id }) {
    const e = entries.get(id);
    try {
      const file = e.file || await e.handle.getFile();
      const { metadata, pages } = await extract(file, {});
      if (!pages.some(p => p.text.trim()) && !pages.some(p => p.needsOcr)) throw Error('no-text');
      const m = enrich(file, JUNK.test(metadata.title || '') ? { ...metadata, title: '' } : metadata, pages), format = file.name.split('.').pop().toLowerCase();
      const hebrew = /[א-ת]/.test(m.title);
      const meta = { title: m.title, titleRu: m.titleRu || (hebrew ? '' : m.title), author: m.author || '', authorRu: '', year: String(m.year || ''), kind: KINDS[m.type] || '', section: '', description: String(m.summary || '').slice(0, 1600), format };
      const body = JSON.stringify({ pages: pages.map((p, n) => ({ n, anchor: p.anchor, printed: p.printed ?? null, chapter: p.chapter ?? null, text: p.text, needsOcr: !!p.needsOcr, ocr: !!p.ocr })) });
      return { meta, book: await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).blob() };
    } catch (error) { return { error: reason(error) }; }
  }
};
self.onmessage = async ({ data: { call, method, args } }) => {
  try { postMessage({ call, result: await methods[method](args) }); }
  catch (e) { postMessage({ call, error: reason(e) }); }
};
