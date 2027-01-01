// A book on the whole screen: opens at the reading place, the neighbouring pages are already here.
import { el, button, icon, ICONS } from './dom.mjs';
import { t, number } from './strings.mjs';
import { get, send } from './api.mjs';
import * as offline from './offline.mjs';
import { joinLines } from '../paragraphs.mjs';
import { orderButton } from './order.mjs';
import { bookOrder } from './course.mjs';
import { dialog, confirmRemoval } from './menu.mjs';
import { nameOf, place as came } from './names.mjs';
import { starButton, tagsLine, tagsDialog } from './tags.mjs';
import { selectionPlace, saveFind } from './finds.mjs';
import { originalView, fileLink } from './original.mjs';
import { wordAt, openWord, closeWord, wrapWords } from './words.mjs';

const VOWELS = /[\u05b0-\u05bc\u05c1\u05c2\u05c7]/, MARKS = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/g;
const splitter = globalThis.Intl?.Segmenter ? new Intl.Segmenter('he', { granularity: 'sentence' }) : null;
const sentencesOf = line => splitter ? [...splitter.segment(line)].map(s => s.segment) : line.match(/[^.!?]+[.!?]*\s*|[.!?]+\s*/g) || [line];
const REST = 2000, SIZES = 6, LONG_QUOTE = 600;
const wait = ms => new Promise(ok => setTimeout(ok, ms));
const leafAt = (starts, n) => { if (!starts) return n; let a = 0, b = starts.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (starts[m] <= n) a = m; else b = m - 1; } return a; };

// Reading places go out after a moment of rest; without a network they wait on the device.
async function sendPlace(sha, place, keepalive) {
  try { const r = await send('PUT', `/books/${sha}/place`, place, { tries: keepalive ? 1 : 2, keepalive }); await offline.placeSent(sha, place); if (r.place?.at > place.at) await offline.placeSent(sha, r.place); }
  catch (e) { if (e.code && e.code !== 'OFFLINE') await offline.placeSent(sha, place); }
}
const later = (mine, other) => mine && !(other?.at > mine.at) ? mine : null;   // this device read last
export async function flushPlaces() { for (const [sha, place] of await offline.places() || []) await sendPlace(sha, place); }

export function readerView({ sha, n, anchor, start, end }) {
  const back = el('a', { class: 'lib-icon', href: came.back, 'aria-label': t('back') }, icon(ICONS.back, 26));
  const title = el('bdi'), sub = el('bdi');
  const page = el('div', { class: 'lib-page', tabindex: -1 }), scroll = el('div', { class: 'lib-paper' }, page);
  const prev = button('', () => go(goal - 1), 'lib-turn'), next = button('', () => go(goal + 1), 'lib-turn'), counter = el('span', { class: 'lib-counter' });
  const footer = el('footer', { class: 'lib-reader-foot' }), pager = el('div', { class: 'lib-pager' }, prev, counter, next);
  const tools = el('div', { class: 'lib-reader-tools' });
  const view = el('div', { class: 'lib-reader' }, el('header', { class: 'lib-reader-head' }, back, el('div', { class: 'lib-reader-name' }, el('b', {}, title), el('small', {}, sub)), tools), scroll, footer);
  prev.append(t('prev')); next.append(t('next'));
  let detail = null, at = 0, moved = false, timer = null, pending = null, order = null, quote = null, closed = false, rtl = true, turn = 0;
  let goal = 0;   // the page asked for last: quick presses count from it even while its text is on the way
  let mode = 'text', scan = null, rest = null;   // the text or the page itself; the place in the text while the page is looked at
  const leaves = new Map(), asked = new Map();

  let size = 2;
  try { size = Math.min(SIZES - 1, Math.max(0, Number(localStorage.getItem('lib.size') ?? 2))); } catch (_) {}
  const resize = d => { if (mode === 'page' && scan) return scan.larger(d); size = Math.min(SIZES - 1, Math.max(0, size + d)); view.dataset.size = size; try { localStorage.setItem('lib.size', size); } catch (_) {} };
  resize(0);

  // ── pages ──
  const have = list => { for (const l of list || []) leaves.set(l.i, l); };
  async function bring(i) {
    if (i < 0 || i >= detail.leafCount) return null;
    if (leaves.has(i)) return leaves.get(i);
    const kept = await offline.leaf(sha, i);
    if (kept) { leaves.set(i, kept); return kept; }
    const from = Math.max(0, i - 2);
    if (!asked.has(from)) asked.set(from, get(`/books/${sha}/pages?from=${from}&count=6`).then(r => { have(r.leaves); return offline.keepLeaves(sha, r.leaves); }).finally(() => asked.delete(from)));
    await asked.get(from);
    return leaves.get(i) || null;
  }
  async function go(i, { top = true, user = true } = {}) {
    if (!detail || i < 0 || i >= detail.leafCount) return;
    const mine = ++turn; goal = i;
    if (user) moved = true;
    closeWord();
    let leaf = leaves.get(i);
    if (!leaf) {
      scroll.setAttribute('aria-busy', 'true');
      try { leaf = await bring(i); } catch (e) {
        if (mine === turn) { goal = at; scroll.removeAttribute('aria-busy'); document.dispatchEvent(new CustomEvent('lib-toast', { detail: t(e.code === 'OFFLINE' ? 'needNet' : 'failed') })); }
        return;
      }
      if (mine !== turn) return;
    }
    scroll.removeAttribute('aria-busy');
    if (!leaf) { goal = at; return; }
    at = i; draw(leaf, top);
    if (user) remember(leaf.pages[0].n);
    for (const d of [1, -1, 2, -2]) bring(i + d).catch(() => {});
  }
  function draw(leaf, top) {
    const joined = ['pdf', 'txt'].includes(detail.book.format), blocks = [], rows = [];
    let target = null, hebrew = 0, letters = 0, base = null;
    for (const p of leaf.pages) {
      if (p.chapter && !joined && p.chapter !== blocks.chapter) blocks.chapter = p.chapter;
      if (p.needsOcr && scan) { blocks.push(el('p', { class: 'lib-unread lib-unread-shown', text: t('unreadShown') })); continue; }
      if (p.needsOcr) { blocks.push(el('p', { class: 'lib-unread', text: t('unread') })); continue; }
      const text = joined ? joinLines(p.text) : p.text;
      hebrew += (text.match(/[א-ת]/g) || []).length; letters += (text.match(/\p{L}/gu) || []).length;
      if (quote && p.n >= quote.n) base = base === null ? 0 : base;
      let pos = 0;
      for (const line of text.split('\n')) {
        const from = quote && base !== null ? quote.start - base - pos : -1, to = quote && base !== null ? quote.end - base - pos : -1;
        const a = Math.max(0, from), b = Math.min(line.length, to);
        if (line.trim()) {
          const inside = quote && base !== null && b > a;
          let at = 0;
          const par = el('p', { dir: 'auto' }, sentencesOf(line).map(s => {
            const cut = inside && !quote.long ? [Math.max(0, a - at), Math.min(s.length, b - at)] : [0, 0], pointed = VOWELS.test(s);
            const stands = pos + at;
            at += s.length;
            rows.push(pointed ? { he: s.replace(MARKS, ''), he_niqqud: s } : { he: s, he_niqqud: '' });
            return el('span', { class: 'lib-s', 'data-i': rows.length - 1, 'data-n': p.n, 'data-at': stands, 'data-col': pointed ? 'niqqud' : 'he' }, cut[1] > cut[0] ? [s.slice(0, cut[0]), el('mark', { text: s.slice(...cut) }), s.slice(cut[1])] : s);
          }));
          if (inside && !target) target = par.querySelector('mark') || par;
          blocks.push(par);
        }
        pos += line.length + 1;
      }
      if (base !== null) base += text.length + 1;
    }
    if (!blocks.length) blocks.push(el('p', { class: 'lib-unread', text: t('emptyPage') }));
    rtl = hebrew * 2 >= letters;
    page.dir = rtl ? 'rtl' : 'ltr'; page.lang = rtl ? 'he' : '';
    const picture = scan && (mode === 'page' || leaf.pages.some(p => p.needsOcr));
    page.classList.toggle('lib-page-scan', !!picture);
    if (picture && mode === 'page') { page.replaceChildren(scan.el); page.sentences = []; target = null; }
    else { page.replaceChildren(...blocks, ...(picture ? [scan.el] : [])); page.sentences = rows; wrapWords(page); }
    if (picture) scan.show(leaf.pages[0].n); else scan?.rest();
    pager.dir = rtl ? 'rtl' : 'ltr';
    if (target) target.scrollIntoView({ block: 'center' }); else if (top) scroll.scrollTop = 0;
    const first = leaf.pages[0], last = detail.leafCount - 1, chapter = leaf.pages.find(p => p.chapter)?.chapter || detail.chapters.filter(c => c.n <= first.n).at(-1)?.title;
    const where = detail.starts ? t('part', { n: number(at + 1), all: number(detail.leafCount) }) : t('page', { n: number(at + 1), all: number(detail.leafCount) });
    sub.textContent = chapter || where; counter.textContent = where;
    prev.disabled = at === 0; next.disabled = at === last;
  }

  // ── the reading place ──
  function remember(p) {
    pending = { n: p, offset: 0, at: new Date().toISOString() };
    offline.keepPlace(sha, pending);
    clearTimeout(timer); timer = setTimeout(() => flush(), REST);
  }
  async function flush(leaving) {
    clearTimeout(timer);
    const p = pending; pending = null;
    if (p) await sendPlace(sha, p, leaving);
  }

  // ── opening ──
  async function show(r, first) {
    detail = r; have(r.leaves);
    title.textContent = nameOf(r.book); document.title = nameOf(r.book) + ' · LinguistPro';
    const paged = r.original?.format === 'pdf' && !r.starts;
    if (paged && !scan) scan = originalView({ sha, pages: r.book.pages, scroll, view });
    if (!paged && scan) { scan.close(); scan = null; mode = 'text'; }
    if (first || !!r.original !== !!tools.querySelector('[data-original]')) {
      tools.replaceChildren(...(paged ? [modes] : []), el('button', { type: 'button', class: 'lib-icon', 'aria-label': t('contents'), 'data-original': !!r.original, onclick: contents }, icon(ICONS.list)),
        el('button', { type: 'button', class: 'lib-icon lib-size', 'aria-label': t('textSize'), text: 'Аа', onclick: sizes }));
    }
  }
  const modes = el('div', { class: 'lib-mode', role: 'group', 'aria-label': t('view') }, ['text', 'page'].map(m => el('button', { type: 'button', 'data-mode': m, text: t(m === 'page' ? 'viewPage' : 'viewText'), onclick: () => { choose(m); keepMode(); } })));
  const mark = () => { for (const b of modes.children) b.setAttribute('aria-pressed', String(b.dataset.mode === mode)); };
  mark();
  function choose(m) {
    if (m === mode || !leaves.has(at)) return;
    if (m === 'page') rest = { at, top: scroll.scrollTop };
    mode = m; mark(); closeWord(); draw(leaves.get(at), true);
    if (m === 'text' && rest?.at === at) scroll.scrollTop = rest.top;
  }
  // The books looked at as pages, the last fifty of them, on this device.
  async function keepMode() { const others = (await offline.setting('pages') || []).filter(x => x !== sha); await offline.keepSetting('pages', mode === 'page' ? [sha, ...others].slice(0, 50) : others); }
  function setOrder(state) {
    if (order || !state) return;
    const before = async () => { if (!pending && !moved) remember(leaves.get(at)?.pages[0].n ?? 0); await flush(); };
    order = state.kind === 'book' ? bookOrder({ sha, state, page: () => (leaves.get(at)?.pages[0].n ?? 0) + 1, pages: detail.book.format === 'pdf' ? detail.book.pages : 0 }) : orderButton({ sha, state, before });
    footer.replaceChildren(order, pager);
  }
  async function open() {
    page.replaceChildren(el('p', { class: 'lib-unread', text: t('loading') })); footer.replaceChildren(pager);
    const query = new URLSearchParams(); if (n != null) query.set('n', n); if (anchor) query.set('anchor', anchor);
    const net = get(`/books/${sha}${query.size ? '?' + query : ''}`), kept = await offline.book(sha), local = await offline.place(sha);
    net.catch(() => {});
    // A quotation is marked in the text, so it opens as text.
    if (start == null && (await offline.setting('pages') || []).includes(sha)) { mode = 'page'; mark(); }
    const early = kept && await Promise.race([net.then(() => null, e => e.code === 'BOOK_NOT_FOUND' ? null : 'old'), wait(500).then(() => 'old')]);
    if (early === 'old') {
      await show(kept.detail, true);
      const wanted = n ?? later(local, kept.detail.place)?.n ?? kept.detail.place.n;
      if (start != null && n != null) quote = { n, start, end, long: end - start > LONG_QUOTE };
      await go(leafAt(kept.detail.starts, Math.min(wanted, kept.detail.book.pages - 1)), { user: false });
    }
    let r;
    try { r = await net; } catch (e) { if (kept && e.code === 'OFFLINE') { if (!leaves.size) return problem(e); return; } return problem(e); }
    if (closed) return;
    const version = [r.book.pages, r.leafCount, r.book.version].join(':');
    await show(r, !detail || !early);
    setOrder(r.order);
    if (start != null && (n ?? r.target) != null) quote = { n: n ?? r.target, start, end, long: end - start > LONG_QUOTE };
    // Read on this device without a network: the later of the two places opens.
    const own = n == null && !anchor && !moved && later(local, r.place), mine = own ? leafAt(r.starts, Math.min(own.n, r.book.pages - 1)) : null;
    if (!moved) await go(mine ?? r.leaf, { user: false });
    if (local) sendPlace(sha, local);
    await offline.keepBook(sha, { ...r, leaves: [], order: null }, version);
    await offline.keepLeaves(sha, r.leaves);
    if (!navigator.connection?.saveData) wait(3000).then(keepAll);
  }
  // The whole book comes to the device quietly, so that it opens on the road.
  async function keepAll() {
    const keys = new Set((await offline.leafKeys(sha) || []).map(k => k[1]));
    for (let i = 0; i < detail.leafCount && !closed; i++) {
      if (keys.has(i)) continue;
      try { const r = await get(`/books/${sha}/pages?from=${i}&count=40`, { tries: 1 }); if (!await offline.keepLeaves(sha, r.leaves)) return; r.leaves.forEach(l => keys.add(l.i)); } catch (_) { return; }
      await wait(400);
    }
    view.dataset.kept = 'yes';
  }
  function problem(e) {
    const gone = e.code === 'BOOK_NOT_FOUND';
    page.dir = 'auto';
    page.replaceChildren(el('p', { class: 'lib-unread', text: t(gone ? 'gone' : e.code === 'OFFLINE' ? 'needNet' : 'failed') }), gone ? el('a', { class: 'lib-quiet', href: '/knowledge-classic.html' + location.search + location.hash.replace('#b/', '#'), text: t('classic') }) : button(t('retry'), open));
  }

  // ── tools ──
  function sizes() {
    dialog(t('textSize'), el('div', { class: 'lib-actions' }, button(t('smaller'), () => resize(-1)), button(t('larger'), () => resize(1))));
  }
  function contents() {
    const file = detail.original && fileLink(sha);
    const input = el('input', { type: 'number', min: 1, max: detail.leafCount, value: at + 1, inputmode: 'numeric', 'aria-label': t('goTo') });
    const book = detail.book, tags = el('button', { type: 'button', class: 'lib-link', onclick: () => { d.close(); tagsDialog(book); } }, tagsLine(book) || t('addTags'));
    const d = dialog(t('contents'), el('div', { class: 'lib-book-marks' }, starButton(book), tags), el('form', { class: 'lib-goto', onsubmit: e => { e.preventDefault(); d.close(); go(Math.min(detail.leafCount, Math.max(1, Number(input.value) || 1)) - 1); } }, el('label', {}, t('goTo'), input), el('button', { class: 'lib-quiet', type: 'submit', text: t('find') })),
      el('div', { class: 'lib-chapters' }, detail.chapters.map(c => button(c.title, () => { d.close(); go(leafAt(detail.starts, c.n)); }, 'lib-menu-item'))));
    d.querySelectorAll('.lib-chapters button').forEach(b => { b.dir = 'auto'; });
    d.append(button(t('savePage'), () => { d.close(); saveFind({ sha, n: leaves.get(at)?.pages[0].n ?? 0 }); }, 'lib-menu-item'));
    if (file) d.append(file);
    if (detail.book.removable) d.append(button(t('removeOne'), () => { d.close(); confirmRemoval(t('removeOne'), t('removeOneAsk'), async () => { await send('DELETE', '/books/' + sha, {}); await offline.dropBook(sha); pending = null; location.hash = ''; }); }, 'lib-menu-item'));
  }
  // «Сохранить место» stands while something is selected. On a phone the press itself takes the selection away before the
  // button hears it, so the last place is remembered for a moment.
  const keep = el('button', { type: 'button', class: 'lib-key lib-keep', hidden: true, text: t('savePlace'), onclick: async () => { const place = held; if (!place) return; keep.disabled = true; if (await saveFind({ sha, ...place })) { getSelection()?.removeAllRanges(); keep.hidden = true; } keep.disabled = false; } });
  let held = null, settle = null;
  const selected = () => { clearTimeout(settle); settle = setTimeout(() => { const place = detail && mode === 'text' ? selectionPlace(page, getSelection()) : null; if (place) { held = place; keep.hidden = false; } else if (!keep.disabled) keep.hidden = true; }, getSelection()?.isCollapsed === false ? 120 : 700); };
  keep.addEventListener('pointerdown', () => clearTimeout(settle));
  document.addEventListener('selectionchange', selected);
  view.append(keep);
  page.addEventListener('click', e => {
    if (String(getSelection()) || e.target.closest?.('.lib-scan')) return;
    if (e.target.closest?.('.rm-w')) return;   // the word card listens to its own words
    const hit = wordAt(e.clientX, e.clientY);
    if (hit) openWord(page, hit, e.clientX, e.clientY).catch(() => document.dispatchEvent(new CustomEvent('lib-toast', { detail: t(navigator.onLine ? 'failed' : 'needNet') })));
  });
  let touch = null;
  scroll.addEventListener('touchstart', e => { touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null; }, { passive: true });
  scroll.addEventListener('touchend', e => {
    if (!touch || String(getSelection()) || e.touches.length || scan?.enlarged()) return;
    const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
    if (Date.now() - touch.t < 700 && Math.abs(dx) > 70 && Math.abs(dy) < Math.abs(dx) / 2) go(goal + ((dx > 0) === rtl ? 1 : -1));
  }, { passive: true });
  const keys = e => {
    if (document.querySelector('dialog[open]') || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || document.querySelector('.rm-sheet.rm-open')) return;
    if (e.key === 'ArrowLeft') go(goal + (rtl ? 1 : -1)); else if (e.key === 'ArrowRight') go(goal + (rtl ? -1 : 1));
    else if (e.key === 'PageDown' && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 4) go(goal + 1);
    else if (e.key === 'Escape') location.hash = '';
  };
  const leaving = () => { if (document.hidden) flush(true); };
  document.addEventListener('keydown', keys); document.addEventListener('visibilitychange', leaving); addEventListener('pagehide', leaving);
  view.close = () => { closed = true; scan?.close(); closeWord(); flush(true); clearTimeout(settle); document.removeEventListener('selectionchange', selected); document.removeEventListener('keydown', keys); document.removeEventListener('visibilitychange', leaving); removeEventListener('pagehide', leaving); };
  view.ready = open();
  return view;
}
