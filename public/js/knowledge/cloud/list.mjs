// One list for everything: a shelf, a filter, a search, an own shelf. The address is its whole state.
import { el, button, icon, ICONS } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { send } from './api.mjs';
import { cover } from './cover.mjs';
import { dialog } from './menu.mjs';
import { nameOf, authorOf, bookHref, searchBox } from './names.mjs';
import { toHash, sortsOf, choices, chosen, filterPanel, emptyFilter, same } from './filter.mjs';
import { starButton, tagsButton, tagsLine, allDialog, toast } from './tags.mjs';
import { saveButton } from './finds.mjs';
import { saveShelf, updateShelf, shelfMenu, shelfName } from './own.mjs';

const SORT = { match: 'byMatch', title: 'byTitle', author: 'byAuthor', new: 'byNew', old: 'byOld', added: 'byRecent', opened: 'byOpened', short: 'byShort' };
let wantPanel = false;
export const openWithFilter = () => { wantPanel = true; location.hash = '#f/'; };

function snippet(h) {
  if (!h.snippet) return null;
  const [a, b] = h.mark || [0, 0];
  return el('span', { class: 'lib-snippet', dir: 'auto' }, h.snippet.slice(0, a), el('mark', { text: h.snippet.slice(a, b) }), h.snippet.slice(b));
}
const placeHref = (sha, h) => h.start == null ? bookHref(sha) : `#b/${sha}/${h.n}/${h.start}/${h.end}`;

function item(b, q) {
  const tags = el('span'), draw = () => tags.replaceChildren(...[tagsLine(b)].filter(Boolean)), rest = b.places - (b.field === 'text' ? 1 : 0);
  draw();
  const line = el('a', { class: 'lib-line', href: placeHref(b.sha, b) }, cover(b, 'lib-cover-small'), el('span', { class: 'lib-line-text' }, el('b', { dir: 'auto', text: nameOf(b) }),
    el('small', {}, [authorOf(b), b.year].filter(Boolean).flatMap((x, i) => [i ? ' · ' : '', el('bdi', { text: x })])), tags, b.field === 'about' && el('small', { class: 'lib-from', text: t('fromAbout') }), snippet(b)));
  const star = starButton(b), box = el('div', { class: 'lib-item', 'data-sha': b.sha }, line, el('span', { class: 'lib-item-side' }, star, tagsButton(b), b.start != null && saveButton({ sha: b.sha, n: b.n, start: b.start, end: b.end, around: true })));
  box.marked = m => { b.star = m.star; b.tags = m.tags; star.draw(); draw(); };
  if (rest > 0) box.append(places(b, q, rest));
  return box;
}
// The other places of the same book, in the order of its pages.
function places(b, q, rest) {
  const list = el('div', { class: 'lib-places' }), title = t(b.field === 'text' ? 'morePlaces' : 'placesHere', { n: number(rest) });
  let offset = 0;
  const key = el('button', { type: 'button', class: 'lib-link', 'aria-expanded': 'false', text: title, onclick: () => { const open = key.getAttribute('aria-expanded') !== 'true'; key.setAttribute('aria-expanded', String(open)); list.hidden = !open; if (open && !offset) load(); } });
  async function load() {
    const wait = el('small', { text: t('loading') }); list.append(wait);
    try {
      const r = await send('POST', '/search/book', { q, lang, sha: b.sha, offset });
      offset += r.hits.length;
      list.append(...r.hits.filter(h => b.field !== 'text' || h.n !== b.n).map(h => el('div', { class: 'lib-place-row' }, el('a', { class: 'lib-place', href: placeHref(b.sha, h) }, b.pages && el('small', { text: t('onePage', { n: number(h.n + 1) }) }), snippet(h)), h.start != null && saveButton({ sha: b.sha, n: h.n, start: h.start, end: h.end, around: true }))));
      if (r.more) { const next = button(t('more'), () => { next.remove(); load(); }, 'lib-link'); list.append(next); }
    } catch (e) { const again = button(t('retry'), () => { again.remove(); load(); }, 'lib-link'); list.append(el('small', { text: t(e.code === 'OFFLINE' ? 'needNet' : 'failed') }), again); }
    wait.remove();
  }
  list.hidden = true;
  return el('div', { class: 'lib-more-places' }, key, list);
}

// own(): the row of own shelves as the home screen knows it; ownChanged(own) gives a new one back.
export function listView(first, { own, ownChanged }) {
  let state = first, turn = 0, offset = 0, total = 0, going = false, facets = null, sheet = null;
  const seen = new Map(), wide = matchMedia('(min-width: 900px)');
  const go = (next, replace) => { const hash = toHash({ ...state, own: null, ...next }); if (replace) location.replace(hash); else location.hash = hash; };
  const panel = filterPanel(filter => { const again = !!sheet?.pressed; if (sheet) sheet.pressed = true; go({ filter, own: state.own }, again); });   // one sheet is one step back
  const side = el('aside', { class: 'lib-side', 'aria-label': t('filter') }, panel), head = el('div', { class: 'lib-page-head' });
  const title = el('div', { class: 'lib-list-title' }), tools = el('div', { class: 'lib-list-tools' }), marks = el('div', { class: 'lib-chosen' });
  const status = el('p', { class: 'lib-status', role: 'status', text: t('loading') }), acts = el('div', { class: 'lib-list-acts' }), list = el('div', { class: 'lib-list' }), more = el('div', { class: 'lib-more' });
  const better = button(t('betterFound'), () => load(true), 'lib-better');
  better.hidden = true;
  const view = el('div', { class: 'lib-list-page' }, head, title, el('div', { class: 'lib-columns' }, side, el('div', { class: 'lib-found' }, tools, marks, el('div', { class: 'lib-found-head' }, status, acts), list, more)), better);
  const shelf = () => state.own && own().find(s => s.id === state.own);
  const known = s => s && s.query.q === state.q && s.query.sort === state.sort && same(s.query.filter, state.filter);

  // Only what has changed is drawn again: the words being typed and an open choice of the order stay.
  let asked = null, ordered = null;
  function drawHead() {
    const s = shelf(), n = chosen(state.filter), one = !s && !state.q && n === 1 && state.filter.shelf.length === 1;
    if (asked !== state.q) { asked = state.q; head.replaceChildren(el('a', { class: 'lib-back', href: '#', 'aria-label': t('back') }, icon(ICONS.back)), searchBox(state.q, q => go({ q, sort: !q === !state.q ? state.sort : undefined }))); }
    title.replaceChildren(...(s ? [el('h2', {}, el('bdi', { text: shelfName(s) })), s.id !== 'star' && el('button', { type: 'button', class: 'lib-icon lib-shelf-more', 'aria-label': t('changeShelf', { name: s.name }), onclick: () => shelfMenu(s, own(), (row, gone) => { ownChanged(row); if (gone) go({}, true); else drawHead(); }) }, icon(ICONS.menu))].filter(Boolean)
      : one ? [el('h2', { text: choices(state.filter, facets)[0].text })] : []));
    if (ordered !== [n, !state.q, state.sort].join()) { ordered = [n, !state.q, state.sort].join(); drawTools(n); }
    const list = choices(state.filter, facets);
    marks.replaceChildren(...list.map(c => el('button', { type: 'button', class: 'lib-chosen-one', 'aria-label': t('unchoose', { name: c.text }), onclick: () => go({ filter: c.next, own: state.own }) }, el('bdi', { text: c.text }), icon(ICONS.close, 15))),
      ...(list.length > 1 ? [button(t('resetFilter'), () => go({ filter: emptyFilter() }), 'lib-link')] : []));
    marks.hidden = !list.length;
  }
  function drawTools(n) {
    const focus = tools.contains(document.activeElement) && document.activeElement.tagName === 'SELECT', pick = el('select', { 'aria-label': t('sort'), onchange: () => go({ sort: pick.value, own: state.own }) }, sortsOf(state.q).map(k => el('option', { value: k, text: t(SORT[k]), selected: k === state.sort })));
    tools.replaceChildren(el('button', { type: 'button', class: 'lib-quiet lib-filter-key', 'aria-haspopup': 'dialog', onclick: openPanel }, icon(ICONS.filter, 18), n ? t('filterOn', { n: number(n) }) : t('filter')), pick);
    if (focus) pick.focus();
  }
  function drawStatus() {
    status.textContent = total ? [t(going ? 'foundGoing' : 'booksN', { n: number(total) }), state.q && places_ > 0 && t('placesN', { n: number(places_) })].filter(Boolean).join(' · ') : t(going ? 'loading' : chosen(state.filter) ? 'nothingFilter' : 'nothing');
    const s = shelf(), any = state.q || chosen(state.filter);
    acts.replaceChildren(...[s && s.id !== 'star' && !known(s) && button(t('updateShelf'), () => updateShelf(s.id, state, row => { ownChanged(row); drawStatus(); }), 'lib-link'),
      any && !known(s) && button(t('saveShelf'), () => saveShelf(state, facets, (row, id) => { ownChanged(row); go({ own: id }, true); }), 'lib-link'),
      total > 0 && any && el('button', { type: 'button', class: 'lib-link', disabled: going, text: t('markAll'), onclick: () => allDialog(state, total, () => { turn++; load(true); }) })].filter(Boolean));
    if (sheet) sheet.done.textContent = state.q ? t('show') : t('showBooks', { n: number(total) });
  }
  let places_ = 0;
  const next = () => more.replaceChildren(...(offset < total ? [button(t('more'), () => load())] : []));

  async function names(mine) {
    try { const r = await send('POST', '/books/list', { filter: state.filter, facets: true }); if (mine === turn) answered(r.facets); } catch (_) {}
  }
  function answered(f) { facets = f; panel.update(state.filter, facets, { numbers: !state.q }); drawHead(); }

  async function load(fresh) {
    const mine = fresh ? ++turn : turn, asked = state;
    more.replaceChildren(); list.setAttribute('aria-busy', 'true');
    try {
      const body = { filter: asked.filter, sort: asked.sort, offset: fresh ? 0 : offset };
      if (asked.q && fresh) names(mine);
      const r = await send('POST', asked.q ? '/search' : '/books/list', asked.q ? { ...body, q: asked.q, lang, limit: 25 } : { ...body, facets: !!fresh });
      if (mine !== turn) return;
      // Another device or new books have changed the list: it begins anew instead of losing lines in silence.
      const anew = !fresh && (r.anew || (!asked.q && r.total !== total));
      if (anew) toast(t('listAnew'));
      if (anew && !r.anew) return load(true);
      if (fresh || anew) { list.replaceChildren(); seen.clear(); offset = 0; better.hidden = true; going = false; }
      const rows = asked.q ? r.hits : r.books, start = asked.q && !r.exact && !offset;
      offset += rows.length; total = r.total; places_ = r.places || 0; going = !!start || (going && !fresh);
      for (const b of rows) if (!seen.has(b.sha)) { const line = item(b, asked.q); seen.set(b.sha, line); list.append(line); }
      if (r.facets) answered(r.facets);
      drawStatus();
      if (rows.length) next();
      if (start) finish(mine);
    } catch (e) {
      if (mine !== turn) return;
      // Another device of the same person asked at this moment (the pause is uneven, so two of them do not stop each other for ever).
      if (e.code === 'SEARCH_SUPERSEDED') { setTimeout(() => { if (view.isConnected && mine === turn) load(fresh); }, 200 + Math.random() * 1000); return; }
      if (fresh) { list.replaceChildren(); total = 0; acts.replaceChildren(); }
      status.textContent = t(e.code === 'OFFLINE' ? 'needNet' : 'failed');
      more.replaceChildren(button(t('retry'), () => load(fresh)));
    } finally { if (mine === turn) list.removeAttribute('aria-busy'); }
  }
  // The first answer comes in half a second; the rest of the pages are looked through while the person reads it. The list
  // under the finger does not move: what turned out better waits for a press.
  async function finish(mine) {
    const wait = ms => new Promise(ok => setTimeout(ok, ms)), asked = state;
    try {
      while (going && mine === turn) {
        if (document.hidden || !view.isConnected) { await wait(1000); if (closed) return; continue; }
        const r = await send('POST', '/search', { q: asked.q, lang, filter: asked.filter, sort: asked.sort, more: true }, { timeout: 30000 });
        if (mine !== turn) return;
        if (r.done) going = false;
        total = r.total; places_ = r.places; drawStatus();
        if (r.done) better.hidden = !(r.better > 0);
      }
      if (mine === turn && !more.childElementCount && offset) next();
    } catch (_) { if (mine === turn) { going = false; drawStatus(); } }   // the first answer stays, its number is honest
  }

  function openPanel() {
    if (wide.matches) return panel.querySelector('summary, button, input')?.focus();
    const done = button(t('show'), () => d.close(), 'lib-key'), d = dialog(t('filter'), panel, el('div', { class: 'lib-sheet-foot' }, done));
    d.classList.add('lib-sheet'); sheet = { d, done, pressed: false };
    d.addEventListener('close', () => { sheet = null; side.append(panel); });
    drawStatus();
  }
  let closed = false;
  view.update = next => {
    if (toHash(next) === toHash(state)) return;
    state = next; drawHead(); if (facets) panel.update(state.filter, null, { numbers: !state.q });
    if (scrollY > list.offsetTop) scrollTo(0, 0);
    load(true);
  };
  view.hash = () => toHash(state);
  view.marked = m => seen.get(m.sha)?.marked(m);
  view.again = () => load(true);
  view.close = () => { sheet?.d.close(); };
  view.drop = () => { closed = true; turn++; };   // left for good; a list behind an open book is kept
  drawHead();
  view.ready = load(true);
  if (wantPanel) { wantPanel = false; if (!wide.matches) requestAnimationFrame(openPanel); }
  return view;
}
