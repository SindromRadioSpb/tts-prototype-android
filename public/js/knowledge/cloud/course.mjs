// A book that becomes a study book: the button at the open book, and the book's own page with its parts.
import { el, button, icon, ICONS } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { get, send } from './api.mjs';
import { dialog } from './menu.mjs';
import { cover } from './cover.mjs';
import { starButton, tagsButton, tagsLine } from './tags.mjs';

const EVERY = 30000, GROUP = 50;
const ERRORS = { OFFLINE: 'needNet', ORDER_STATE: 'changed', ORDER_TAKEN: 'fixTaken', LESSON_NOT_FOUND: 'fixNoBook', BOOK_NOT_LISTED: 'fixNoBook', PLACE_INVALID: 'pagesWrong' };
export const partHref = orderId => '/library.html?study_book=' + encodeURIComponent(orderId);
export const courseHref = sha => '#c/' + sha;
const say = e => t(ERRORS[e.code] || 'failed');
const time = iso => new Intl.DateTimeFormat(lang === 'he' ? 'he-IL' : lang === 'en' ? 'en-GB' : 'ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export const readyText = s => [t('partsReady', { n: number(s.ready) }), s.percent != null && s.percent + ' %'].filter(Boolean).join(' · ');

// Asks again by itself while dot is at work, and at once when the person comes back to the page.
function follow(box, active, refresh) {
  let timer;
  const seen = () => { if (!box.isConnected) return document.removeEventListener('visibilitychange', seen); if (!document.hidden && active()) refresh(); };
  document.addEventListener('visibilitychange', seen);
  return function again() {
    clearTimeout(timer);
    if (active()) timer = setTimeout(async () => { if (!box.isConnected) return; if (!document.hidden) await refresh(); again(); }, EVERY);
  };
}

function askPages(sha, { page, pages, done }) {
  const field = (name, value) => el('input', { type: 'number', min: 1, max: pages, value, inputmode: 'numeric', 'aria-label': t(name), required: true });
  const from = field('pageFrom', page), to = field('pageTo', page), size = el('p', { class: 'lib-note', role: 'status' }), go = el('button', { type: 'submit', class: 'lib-key', text: t('orderPages') });
  let turn = 0;
  const range = () => { const a = Number(from.value), b = Number(to.value); return Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b >= a && b <= pages ? [a - 1, b - 1] : null; };
  async function count() {
    const r = range(), mine = ++turn;
    size.textContent = r ? '' : t('pagesWrong'); go.disabled = !r;
    if (r) try { const { volume } = await get(`/books/${sha}/volume?from=${r[0]}&to=${r[1]}`); if (mine === turn) size.textContent = sizeText(volume); } catch (_) {}
  }
  const d = dialog(t('onlyPages'), el('form', { class: 'lib-pages', onsubmit: async e => {
    e.preventDefault();
    const r = range();
    if (!r) return;
    go.disabled = true;
    try { done((await send('POST', `/books/${sha}/order`, { scope: 'pages', from: r[0], to: r[1] })).order); d.close(); } catch (err) { size.textContent = say(err); go.disabled = false; }
  } }, el('div', { class: 'lib-pages-row' }, el('label', {}, t('pageFrom'), from), el('label', {}, t('pageTo'), to)), size, go));
  from.addEventListener('input', () => { if (Number(to.value) < Number(from.value)) to.value = from.value; count(); }); to.addEventListener('input', count);
  count();
}
const sizeText = v => [t('rowsCount', { n: number(v.rows) }), v.scans && t('scansCount', { n: number(v.scans) })].filter(Boolean).join(' · ');

export function bookOrder({ sha, state, page, pages }) {
  const box = el('div', { class: 'lib-order', role: 'group', 'aria-live': 'polite' }), size = el('small');
  let current = state, busy = false, note = '', sized = false;
  const refresh = async () => { try { const { order } = await get(`/books/${sha}/order`); if (JSON.stringify(order) !== JSON.stringify(current)) set(order); } catch (_) {} };
  const again = follow(box, () => current.status === 'active', refresh);
  function set(s) { current = s; draw(); again(); }
  async function whole() {
    if (busy) return;
    busy = true; note = '';
    box.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try { set((await send('POST', `/books/${sha}/order`)).order); } catch (e) { note = say(e); } finally { busy = false; draw(); }
  }
  // The size of the work is seen before the press.
  async function measure() { if (sized) return; sized = true; try { size.textContent = t('wholeBook', { size: sizeText((await get(`/books/${sha}/volume`)).volume) }); } catch (_) { sized = false; } }
  function draw() {
    const s = current, parts = [], book = s.scope === 'book';
    const only = pages && button(t('onlyPages'), () => askPages(sha, { page: page(), pages, done: set }), 'lib-link');
    const older = s.older && el('a', { class: 'lib-link', href: '/library.html?open=' + encodeURIComponent(s.older), text: t('openLesson') });
    if (s.status === 'none') {
      measure();
      parts.push(button(t(s.older ? 'makeWhole' : 'orderDot'), whole, 'lib-key'), el('div', { class: 'lib-order-line lib-order-quiet' }, size, older || only));
    } else {
      const text = s.status === 'stopped' ? t('courseStopped') : s.status === 'done' ? t('courseDone') : s.working ? t('dotWorking') : t(book ? 'bookOrdered' : 'pagesOrdered');
      if (s.reading) parts.push(el('a', { class: 'lib-key lib-done', href: partHref(s.reading.orderId), text: t('readPart', { n: number(s.reading.number) }) }));
      parts.push(el('div', { class: 'lib-order-line' }, el('span', { text: !s.ready ? text : s.status === 'done' ? readyText(s) : text + ' · ' + readyText(s) }), el('a', { class: 'lib-link', href: courseHref(sha), text: t('allParts') })));
      if (s.lookAt) parts.push(el('small', { text: t('look', { time: time(s.lookAt) }) }));
      if (!book) parts.push(el('div', { class: 'lib-order-line lib-order-quiet' }, button(t('makeWhole'), whole, 'lib-link'), only));
    }
    if (note) parts.push(el('p', { class: 'lib-note', role: 'status', text: note }));
    box.replaceChildren(...parts);
  }
  draw(); again();
  box.refresh = refresh;
  return box;
}

// «Исправить урок»: the same lesson is checked by dot once more and stays readable meanwhile.
const fixText = f => f.status !== 'done' ? t({ queued: 'fixWaits', taken: 'fixGoes' }[f.status] || 'fixFailed') : f.undone ? t('fixUndone') : f.changed ? t('fixDone', { n: number(f.changed) }) : t('fixNothing');
function fixDialog(p, done) {
  const note = el('p', { class: 'lib-note', role: 'status' }), box = el('div', { class: 'lib-fix' }), d = dialog(t('fix'), box, note), url = `/study/parts/${p.orderId}/fix`, f = p.fix;
  async function act(method, path, body) {
    const keys = box.querySelectorAll('button'); keys.forEach(b => { b.disabled = true; }); note.textContent = '';
    try { await send(method, url + path, body); d.close(); done(); } catch (e) { note.textContent = say(e); keys.forEach(b => { b.disabled = false; }); }
  }
  const form = wish => {
    const text = el('textarea', { rows: 3, maxlength: 500, dir: 'auto', placeholder: t('fixWish'), 'aria-label': t('fixWish') });
    text.value = wish || '';
    return el('form', { onsubmit: e => { e.preventDefault(); act('POST', '', { wish: text.value, row: null, tag: p.tag }); } }, el('p', { class: 'lib-note', text: t('fixAbout') }), text, el('button', { type: 'submit', class: 'lib-key', text: t('fixSend') }));
  };
  const state = f && el('div', {}, el('b', { text: fixText(f) }), el('p', { dir: 'auto', text: f.status === 'failed' ? f.reason : f.status === 'done' ? f.answer : f.wish && `«${f.wish}»` })), drop = () => button(t('fixCancel'), () => act('DELETE', ''), 'lib-link'), read = () => el('p', { class: 'lib-note', text: t('fixRead') });
  box.append(...(!f ? [form()] : f.status === 'queued' ? [state, read(), drop()] : f.status === 'taken' ? [state, read()] : f.status === 'failed' ? [state, form(f.wish), drop()]
    : [state, f.back && button(t(f.undone ? 'fixAgain' : 'fixBack'), () => act('POST', '/swap', {}), 'lib-link'), el('details', {}, el('summary', { text: t('fixMore') }), form())]).filter(Boolean));
}

// ── the study book itself ──
export function courseView(sha) {
  const card = el('section', { class: 'lib-course-card', 'aria-live': 'polite' }), list = el('div', { class: 'lib-course-parts' }), title = el('h2', { dir: 'auto' }), marks = el('span', { class: 'lib-actions' });
  const view = el('div', { class: 'lib-course' }, el('div', { class: 'lib-page-head' }, el('a', { class: 'lib-back', href: '#', 'aria-label': t('back') }, icon(ICONS.back)), title, marks), card, list);
  // ★ and tags belong to the book, so they are the same here and in the list.
  function drawMarks() { marks.replaceChildren(...(c.here || c.status !== 'none' ? [tagsLine(c) || '', starButton(c), tagsButton(c)] : [])); }
  view.marked = m => { if (c && m.sha === sha) { c.star = m.star; c.tags = m.tags; drawMarks(); } };
  card.append(el('span', { text: t('loading') }));
  let c = null, kept = '', opened = null, note = '';
  const refresh = async () => { try { set((await get('/study/' + sha)).course); } catch (e) { if (!c) throw e; } };
  const again = follow(view, () => c?.status === 'active' || c?.fixing, refresh);
  function set(next) { next = { star: c?.star, tags: c?.tags, ...next }; const s = JSON.stringify(next); if (s !== kept || note) { kept = s; c = next; note = ''; draw(); } again(); }
  async function act(path, body) {
    view.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try { kept = ''; set((await send('POST', `/books/${sha}/order${path}`, body)).course); }
    catch (e) { draw(); note = say(e); card.append(el('p', { class: 'lib-note', role: 'status', text: note })); }
  }
  const pagesOf = p => p.from == null ? null : p.from === p.to || p.to == null ? t('onePage', { n: number(p.from) }) : t('pagesRange', { from: number(p.from), to: number(p.to) });
  function skipped(p) {
    const own = c.skipped.filter(s => s.orderId === p.orderId);
    if (!own.length) return null;
    return button(t('leftOut', { n: number(own.reduce((n, s) => n + s.lines, 0)) }), () => {
      const d = dialog(t('leftOutTitle'), el('div', { class: 'lib-chapters' }, own.map(s => el('div', { class: 'lib-left-out' }, el('p', {}, el('b', { text: s.reason }), el('small', { text: [pagesOf(s), t('linesCount', { n: number(s.lines) })].filter(Boolean).join(' · ') })),
        c.here && button(t('doAnyway'), () => { d.close(); act(`/parts/${p.orderId}/force`, { index: s.index }); }, 'lib-link')))));
    }, 'lib-link');
  }
  function partRow(p) {
    const state = { ready: p.progress >= 98 ? t('readDone') : p.progress ? p.progress + ' %' : t('readyPart'), empty: t('emptyPart'), taken: t('preparing'), queued: t('waitsDot'), failed: t('lessonFailed') }[p.status];
    const text = el('span', { class: 'lib-part-text' }, p.chapter && el('b', {}, el('bdi', { text: p.chapter })), el('small', { text: [pagesOf(p), p.rows && t('rowsCount', { n: number(p.rows) }), p.fixed && t('fixedCount', { n: number(p.fixed) })].filter(Boolean).join(' · ') }));
    const main = el(p.status === 'ready' ? 'a' : 'span', { class: 'lib-part-main', href: p.status === 'ready' ? partHref(p.orderId) : null }, el('span', { class: 'lib-part-n', text: number(p.number) }), text,
      el('span', { class: 'lib-tag lib-tag-' + (p.status === 'ready' ? 'ok' : p.status === 'failed' ? 'bad' : 'wait'), text: state }));
    const left = skipped(p);
    return el('div', { class: 'lib-part', 'data-part': p.orderId, 'data-status': p.status }, main, p.status === 'failed' && el('div', { class: 'lib-order-line' }, el('span', { text: p.reason }), c.here && button(t('retry'), () => act(`/parts/${p.orderId}/retry`), 'lib-link')),
      p.status === 'ready' && (p.canFix || p.fix) ? el('div', { class: 'lib-order-line lib-fix-line' }, left, button(t('fix'), () => fixDialog(p, refresh), 'lib-link'), p.fix && el('small', { text: fixText(p.fix) })) : left);
  }
  function draw() {
    const ready = c.parts.filter(p => p.status === 'ready'), working = c.parts.find(p => p.status === 'taken'), on = c.parts.find(p => p.orderId === c.reading?.orderId);
    const next = on?.progress >= 98 ? ready.find(p => p.number > on.number) || on : on || ready[0], book = c.scope === 'book';
    title.textContent = c.title || t('lessons'); drawMarks(); document.title = title.textContent + ' · LinguistPro';
    const line = (text, ...kids) => el('div', { class: 'lib-order-line' }, el('span', { text }), ...kids);
    const now = c.status === 'none' ? t('notOrdered') : c.status === 'stopped' ? t(c.here ? 'courseStopped' : 'fileGone') : c.status === 'done' ? t('courseDone') : working ? t('dotDoes', { pages: pagesOf(working) || t('partN', { n: number(working.number) }) }) : t(book ? 'bookOrdered' : 'pagesOrdered');
    const control = !c.here ? null : c.status === 'active' ? button(t('stop'), () => act('/stop'), 'lib-link') : c.status === 'stopped' ? button(t('goOn'), () => act('/resume'), 'lib-link') : null;
    card.replaceChildren(...[el('b', { text: readyText({ ready: ready.length, percent: c.percent }) }), c.percent != null && el('progress', { class: 'lib-bar', max: 100, value: c.percent, 'aria-label': t('lessons') }),
      next && el('a', { class: 'lib-key', href: partHref(next.orderId), text: t('readPart', { n: number(next.number) }) }), line(now, control),
      ...c.waiting.map(w => el('small', { text: t('waitsDot') + ': ' + pagesOf(w) })), c.days && el('small', { text: t('daysLeft', { n: number(c.days) }) }), c.lookAt && el('small', { text: t('look', { time: time(c.lookAt) }) }),
      c.here && el('a', { class: 'lib-link', href: '#b/' + sha, text: t('openBook') })].filter(Boolean));
    if (c.parts.length <= GROUP + 10) { list.replaceChildren(...c.parts.map(partRow)); return; }
    // A long book: one group of parts is open at a time, the others are single lines.
    const groups = Array.from({ length: Math.ceil(c.parts.length / GROUP) }, (_, i) => c.parts.slice(i * GROUP, i * GROUP + GROUP));
    if (opened === null) opened = Math.max(0, groups.findIndex(g => g.some(p => p === (next || working))));
    list.replaceChildren(...groups.map((g, i) => el('div', { class: 'lib-part-group' }, el('button', { type: 'button', class: 'lib-menu-item', 'aria-expanded': String(i === opened), onclick: e => {
      const top = e.currentTarget.getBoundingClientRect().top;
      opened = opened === i ? -1 : i; draw(); list.children[i].scrollIntoView({ block: 'start' }); scrollBy(0, -Math.max(0, top > 0 ? Math.min(top, 80) : 0)); list.children[i].firstChild.focus({ preventScroll: true });
    } }, el('span', { text: t('partsRange', { from: number(g[0].number), to: number(g.at(-1).number) }) }), el('small', { text: t('partsReady', { n: number(g.filter(p => p.status === 'ready').length) }) })), i === opened && g.map(partRow))));
  }
  view.ready = refresh();
  return view;
}

export function courseCard(b) {
  const tag = b.status === 'active' && !b.ready ? ['wait', t('waitsDot')] : ['ok', [t('cardParts', { n: number(b.ready) }), b.percent != null && b.percent + ' %'].filter(Boolean).join(' · ')];
  return el('a', { class: 'lib-book', href: courseHref(b.sha), 'data-course': b.sha }, cover(b), el('span', { class: 'lib-tag lib-tag-' + tag[0], text: tag[1] }), b.failed > 0 && el('span', { class: 'lib-tag lib-tag-bad', text: t('failedParts', { n: number(b.failed) }) }));
}
