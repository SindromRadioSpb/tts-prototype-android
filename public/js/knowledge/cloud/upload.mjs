// «Указать папку один раз»: files are read on this computer, their texts go to the account as they become ready.
import { el, button } from './dom.mjs';
import { t, number } from './strings.mjs';
import { send } from './api.mjs';
import * as offline from './offline.mjs';

const WHY = { password: 'badPassword', size: 'badSize', empty: 'badEmpty', access: 'badAccess', file: 'badFile' };
const RECHECK = 30 * 60 * 1000, BATCH = 40, ACCEPT = '.pdf,.docx,.epub,.htm,.html,.txt';

function reader(url) {
  const worker = new Worker(url, { type: 'module' }), waiting = new Map();
  let call = 0;
  worker.onmessage = ({ data }) => { const w = waiting.get(data.call ?? data.id); if (!w) return; waiting.delete(data.call ?? data.id); data.error ? w[1](Object.assign(Error(data.error), { reason: data.error })) : w[0](data.result); };
  worker.onerror = () => { for (const w of waiting.values()) w[1](Error('file')); waiting.clear(); };
  return { ask: (method, args) => new Promise((ok, no) => { const id = ++call; waiting.set(id, [ok, no]); worker.postMessage({ call: id, id, method, args }); }), close: () => { worker.terminate(); worker.onerror(); } };
}

export function createUpload({ changed }) {
  const box = el('section', { class: 'lib-upload', 'aria-live': 'polite', hidden: true });
  let job = null, offer = null, moved = null, ended = null, remote = null, user = null;

  // ── what is shown ──
  function draw() {
    const parts = [], failed = (job || ended)?.failed || [];
    if (job) {
      const text = job.waiting ? t('waitNet') : job.total ? t('reading2', { done: number(job.done), all: number(job.total) }) : t('looking');
      parts.push(el('b', { text }), job.total ? el('progress', { class: 'lib-bar', max: job.total, value: job.done, 'aria-label': text }) : null, el('div', {}, button(t('stop'), stop)));
    } else if (ended) parts.push(el('b', { text: t(ended.text, ended.values) }));
    else if (offer) parts.push(el('p', { text: t(offer.lost ? 'folderLost' : 'folderAsk', { name: offer.name }) }), el('div', { class: 'lib-actions' }, button(t(offer.lost ? 'retry' : 'check'), recheck)));
    else if (moved) parts.push(el('p', { text: t('moveOld', { n: number(moved.length) }) }), el('div', { class: 'lib-actions' }, button(t('move'), move)));
    else if (remote) parts.push(el('b', { text: t('reading2', { done: number(remote.done), all: number(remote.total) }) }), el('progress', { class: 'lib-bar', max: remote.total, value: remote.done, 'aria-label': t('looking') }));
    if (failed.length) parts.push(el('details', {}, el('summary', { text: t('unreadable', { n: number(failed.length) }) }), el('ul', {}, failed.slice(0, 200).map(f => el('li', {}, el('bdi', { text: f.name }), ' — ' + t(WHY[f.reason] || 'badFile'))))));
    const open = box.querySelector('details')?.open;
    box.replaceChildren(...parts.filter(Boolean)); box.hidden = !parts.length;
    if (open && box.querySelector('details')) box.querySelector('details').open = true;
  }

  // ── sending: a broken connection or a restart of the site is waited out, not shown as an error ──
  async function sure(mine, fn) {
    for (let pause = 1000; ; pause = Math.min(30000, pause * 2)) {
      if (mine.stopped) throw Error('stopped');
      try { const r = await fn(); if (mine.waiting) { mine.waiting = false; draw(); } return r; }
      catch (e) {
        if (e.code !== 'OFFLINE' && e.status !== 429) throw e;
        if (pause > 4000 && !mine.waiting) { mine.waiting = true; draw(); }
        await new Promise(ok => { const timer = setTimeout(done, pause); mine.wake = done; function done() { clearTimeout(timer); removeEventListener('online', done); ok(); } addEventListener('online', done); });
      }
    }
  }
  const post = (mine, path, body) => sure(mine, () => send('POST', path, body, { signal: mine.abort.signal, timeout: 60000 }));

  async function run(source, begin, work) {
    if (job) return;
    const mine = job = { done: 0, total: 0, failed: [], abort: new AbortController() };
    ended = offer = null; draw();
    let text = 'uploadDone';
    try {
      mine.scan = (await post(mine, '/scans', source)).scanId;
      await work(mine);
      if (mine.stopped) throw Error('stopped');
      if (mine.whole !== false && mine.listed) await post(mine, `/scans/${mine.scan}/finish`, {});
    } catch (e) { text = mine.stopped || e.code === 'SCAN_STALE' || e.code === 'SCAN_NOT_FOUND' ? 'stopped' : e.code === 'LIBRARY_FULL' ? 'full' : 'failed'; }
    mine.worker?.close();
    if (job !== mine) return;
    job = null; ended = { text, failed: mine.failed }; draw();
    changed();
  }
  async function put(mine, item, meta, book) {
    const listed = { files: [{ key: item.key, sha: item.sha, folder: item.folder, meta }], total: mine.total || undefined };
    const { missing } = await post(mine, `/scans/${mine.scan}/files`, listed);
    mine.listed = true;
    if (missing.length) await sure(mine, () => send('PUT', `/scans/${mine.scan}/books/${item.sha}`, book, { signal: mine.abort.signal, timeout: 180000 }));
  }
  function step(mine, n = 1) { mine.done += n; const now = Date.now(); if (now - (mine.drawn || 0) > 150 || mine.done >= mine.total) { mine.drawn = now; draw(); } if (now - (mine.told || now - 4000) > 5000) { mine.told = now; changed(); } mine.told ||= now; }

  async function files(mine, what, seen, remember) {
    const w = mine.worker = reader(new URL('./books-worker.mjs', import.meta.url)), next = {}, wanted = [], shas = new Set();
    const { list, lost } = await w.ask('walk', what);
    // A part of the folder that cannot be read is not an empty one: such a look removes nothing.
    if (lost.length) mine.whole = false;
    for (const name of lost) mine.failed.push({ name, reason: 'access' });
    mine.total = list.length; draw();
    for (let i = 0; i < list.length; i += BATCH) {
      const batch = [];
      for (const item of list.slice(i, i + BATCH)) {
        if (mine.stopped) return;
        const m = await w.ask('mark', { id: item.id, seen: seen?.[item.path] });
        if (m.error) { if (m.error === 'access') mine.whole = false; mine.failed.push({ name: item.name, reason: m.error }); step(mine); continue; }
        next[item.path] = [m.size, m.at, m.sha];
        batch.push({ ...item, sha: m.sha, key: await w.ask('key', { path: what.handle ? item.path : item.path + '#' + m.sha }) });
      }
      if (!batch.length) continue;
      const missing = new Set((await post(mine, `/scans/${mine.scan}/files`, { total: mine.total, files: batch.map(b => ({ key: b.key, sha: b.sha, folder: b.folder })) })).missing);
      if (batch.some(b => !missing.has(b.sha))) mine.listed = true;
      for (const b of batch) if (missing.has(b.sha) && !shas.has(b.sha)) { shas.add(b.sha); wanted.push(b); } else step(mine);
      // New books are read as soon as they are found: the first ones are on the shelves long before the folder ends.
      await books(mine, w, wanted.splice(0));
    }
    remember?.(next);
  }
  async function books(mine, w, wanted) {
    const going = new Set();
    for (const item of wanted) {
      if (mine.stopped) return;
      const r = await w.ask('read', { id: item.id });
      if (r.error) { if (r.error === 'access') mine.whole = false; mine.failed.push({ name: item.name, reason: r.error }); step(mine); continue; }
      while (going.size >= 2) await Promise.race(going);
      const p = put(mine, item, r.meta, r.book).catch(e => {
        if (!['BOOK_TOO_LARGE', 'BOOK_INVALID', 'LIST_INVALID'].includes(e.code)) throw e;
        mine.failed.push({ name: item.name, reason: e.code === 'BOOK_TOO_LARGE' ? 'size' : 'file' });
      }).then(() => step(mine));
      going.add(p); p.then(() => going.delete(p), () => {});
    }
    await Promise.all(going);
  }

  // ── a folder, remembered on this computer ──
  async function folder(handle, id) {
    const sourceId = id || 'folder-' + crypto.randomUUID(), before = await offline.setting('folder');
    const seen = before?.sourceId === sourceId ? before.seen : null;
    await offline.keepSetting('folder', { handle, sourceId, name: handle.name, seen, at: Date.now() });
    await run({ sourceId, kind: 'folder', name: handle.name }, null, mine => files(mine, { handle }, seen, next => offline.keepSetting('folder', { handle, sourceId, name: handle.name, seen: next, at: Date.now() })));
  }
  async function same(handle) {   // the same folder chosen again is the same source, not a second one
    const kept = await offline.setting('folder');
    try { return kept?.handle && await kept.handle.isSameEntry(handle) ? kept.sourceId : null; } catch (_) { return null; }
  }
  async function pickFolder() {
    if (!window.showDirectoryPicker) return pick({ webkitdirectory: true });
    let handle; try { handle = await showDirectoryPicker({ id: 'lp-library', mode: 'read' }); } catch (_) { return; }
    await folder(handle, await same(handle));
  }
  function pick(extra = {}) {
    const input = el('input', { type: 'file', multiple: true, accept: extra.webkitdirectory ? null : ACCEPT, hidden: true, ...extra });
    input.addEventListener('change', () => { const chosen = [...input.files]; input.remove(); if (chosen.length) run({ sourceId: 'web-files', kind: 'files', name: '' }, null, mine => files(mine, { files: chosen })); });
    document.body.append(input); input.click();
  }
  async function recheck() {
    const kept = await offline.setting('folder');
    if (!kept) return;
    try {
      if (await kept.handle.requestPermission({ mode: 'read' }) !== 'granted') return;
      for await (const _ of kept.handle.keys()) break;
    } catch (_) { offer = { name: kept.name, lost: true }; draw(); return; }
    await folder(kept.handle, kept.sourceId);
  }

  // ── books read earlier by the previous screen in this browser ──
  async function old() {
    if (await offline.setting('moved') || !(await indexedDB.databases?.().catch(() => []) || []).some(d => d.name === 'lp-knowledge-' + user)) return;
    const w = reader(new URL('../worker.mjs', import.meta.url));
    try { await w.ask('init', { user }); moved = (await w.ask('list')).docs.filter(d => d.count > 0 && ['pdf', 'epub', 'docx', 'html', 'htm', 'txt'].includes(d.format)); if (!moved.length) moved = null; } catch (_) {}
    w.close(); draw();
  }
  async function move() {
    const list = moved; moved = null;
    await run({ sourceId: 'web-files', kind: 'files', name: '' }, null, async mine => {
      const w = mine.worker = reader(new URL('../worker.mjs', import.meta.url)); await w.ask('init', { user });
      const names = reader(new URL('./books-worker.mjs', import.meta.url));
      try {
        mine.total = list.length; draw();
        for (const d of list) {
          if (mine.stopped) return;
          try { const b = await w.ask('book', { sha256: d.sha256 }); await put(mine, { key: await names.ask('key', { path: 'moved#' + d.sha256 }), sha: d.sha256, folder: '' }, b.meta, b.book); }
          catch (e) { if (e.code && !['BOOK_TOO_LARGE', 'BOOK_INVALID', 'LIST_INVALID'].includes(e.code) || mine.stopped) throw e; mine.failed.push({ name: d.metadata.title || '', reason: 'file' }); }
          step(mine);
        }
        await offline.keepSetting('moved', true);
      } finally { names.close(); }
    });
  }
  function stop() { if (!job) return; job.stopped = true; job.abort.abort(); job.wake?.(); }
  addEventListener('beforeunload', e => { if (job) e.preventDefault(); });

  return {
    panel: () => { if (!job && ended && !ended.failed?.length && ended.text === 'uploadDone' && Date.now() - (ended.at ||= Date.now()) > 15000) { ended = null; draw(); } return box; },
    buttons: small => [small ? null : button(t('folder'), pickFolder, 'lib-key'), button(t('files'), () => pick(), small ? 'lib-key' : 'lib-quiet')],
    pickFolder, pickFiles: () => pick(), stop,
    forget() { stop(); offer = moved = ended = remote = null; draw(); },
    elsewhere(now) { remote = job ? null : now; draw(); },
    // The folder chosen once is looked at again by itself while the browser still allows it.
    // After «Удалить все книги» on another device it asks first instead of bringing everything back.
    async resume(who, { empty = false } = {}) {
      user = who;
      const kept = await offline.setting('folder');
      if (kept?.handle?.queryPermission) {
        const allowed = await kept.handle.queryPermission({ mode: 'read' }).catch(() => 'denied');
        if (allowed === 'granted' && !empty) {
          if (Date.now() - kept.at > RECHECK) { try { for await (const _ of kept.handle.keys()) break; folder(kept.handle, kept.sourceId); } catch (_) { offer = { name: kept.name, lost: true }; draw(); } }
        } else { offer = { name: kept.name }; draw(); }
      }
      old();
    }
  };
}
