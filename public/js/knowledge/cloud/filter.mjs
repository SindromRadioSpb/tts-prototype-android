// What is chosen in «Фильтр»: its address, its panel, the marks above the list.
import { el, button } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { send } from './api.mjs';

const LISTS = ['tags', 'section', 'shelf', 'size', 'read', 'study'];
const KEYS = { tags: 'tag', section: 'about', shelf: 'kind', size: 'size', read: 'read', study: 'study' };
const KNOWN = { size: ['s', 'm', 'l', 'x'], read: ['new', 'opened'], study: ['ordered', 'parts', 'whole'] };
const SORTS = ['title', 'author', 'new', 'old', 'added', 'opened', 'short'], WORD_SORTS = ['match', 'new', 'old'];
export const STAR = '★';
export const emptyFilter = () => ({ tags: [], section: [], shelf: [], size: [], read: [], study: [], from: null, to: null, author: '', text: false });
export const sortsOf = q => q ? WORD_SORTS : SORTS;
const plain = f => JSON.stringify(LISTS.map(g => [...f[g]].sort()).concat([f.from, f.to, f.author, f.text]));
export const same = (a, b) => plain(a) === plain(b);
export const chosen = f => LISTS.reduce((n, g) => n + f[g].length, 0) + (f.from != null || f.to != null ? 1 : 0) + (f.author ? 1 : 0) + (f.text ? 1 : 0);

export function toHash({ q = '', filter = emptyFilter(), sort, own = null }) {
  const p = new URLSearchParams();
  if (q) p.set('q', q);
  for (const g of LISTS) for (const v of filter[g]) p.append(KEYS[g], v);
  if (filter.from != null) p.set('from', filter.from);
  if (filter.to != null) p.set('to', filter.to);
  if (filter.author) p.set('by', filter.author);
  if (filter.text) p.set('text', '1');
  if (sort && sort !== sortsOf(q)[0]) p.set('sort', sort);
  if (own) p.set('own', own);
  return '#f/' + p;
}
// null when the address is not of a list. '#s/<shelf>' and '#q/<words>' are kept from the earlier version.
export function fromHash(hash) {
  const state = { q: '', filter: emptyFilter(), sort: 'title', own: null }, rest = hash.slice(3);
  const text = v => { try { return decodeURIComponent(v); } catch (_) { return ''; } };
  if (hash.startsWith('#s/')) { if (text(rest)) state.filter.shelf = [text(rest)]; return state; }
  if (hash.startsWith('#q/')) return { ...state, q: text(rest).trim().slice(0, 180), sort: 'match' };
  if (!hash.startsWith('#f/')) return null;
  const p = new URLSearchParams(rest), year = v => /^[12]\d{3}$/.test(v || '') ? Number(v) : null;
  state.q = (p.get('q') || '').trim().slice(0, 180);
  for (const g of LISTS) state.filter[g] = [...new Set(p.getAll(KEYS[g]))].filter(v => v && (!KNOWN[g] || KNOWN[g].includes(v))).slice(0, 40);
  Object.assign(state.filter, { from: year(p.get('from')), to: year(p.get('to')), author: (p.get('by') || '').slice(0, 120), text: p.get('text') === '1' });
  state.sort = sortsOf(state.q).includes(p.get('sort')) ? p.get('sort') : sortsOf(state.q)[0];
  state.own = /^[\w-]{4,64}$/.test(p.get('own') || '') ? p.get('own') : null;
  return state;
}

const TITLES = { tags: 'groupTags', section: 'groupSection', shelf: 'groupShelf', size: 'groupSize', read: 'groupRead', study: 'studyBooks' };
const WORDS = { s: 'sizeS', m: 'sizeM', l: 'sizeL', x: 'sizeX', new: 'readNew', opened: 'readOpened', ordered: 'studyOrdered', parts: 'studyParts', whole: 'studyWhole' };
// The words of a value: the server names subjects, kinds and tags; the rest is known here.
export function nameOfValue(group, value, facets) {
  if (value === STAR) return '★ ' + t('favourites');
  if (KNOWN[group]) return t(WORDS[value]);
  const x = facets?.[group].find(v => v.value === value);
  return x?.label || x?.title?.[lang] || value;
}
export const yearsText = f => f.from != null && f.to != null ? f.from === f.to ? String(f.from) : `${f.from}–${f.to}` : f.from != null ? t('yearsFrom', { n: f.from }) : t('yearsTo', { n: f.to });
const without = (f, g, v) => ({ ...f, [g]: f[g].filter(x => x !== v) });
// Everything chosen, each with the filter that is left without it.
export function choices(f, facets) {
  const out = LISTS.flatMap(g => f[g].map(v => ({ text: (g === 'tags' && v !== STAR ? '#' : '') + nameOfValue(g, v, facets), next: without(f, g, v) })));
  if (f.from != null || f.to != null) out.push({ text: yearsText(f), next: { ...f, from: null, to: null } });
  if (f.author) out.push({ text: f.author, next: { ...f, author: '' } });
  if (f.text) out.push({ text: t('onlyText'), next: { ...f, text: false } });
  return out;
}

const OPEN = ['tags', 'section', 'shelf', 'years'], YEAR = new Date().getFullYear();
// `change(filter)` is called with every press; `update` draws the numbers of the answer without moving the focus.
export function filterPanel(change) {
  let filter = emptyFilter(), facets = null, counted = true, typing;
  const group = (name, title, ...kids) => { const d = el('details', { class: 'lib-group', 'data-group': name, open: OPEN.includes(name) }, el('summary', { text: t(title) }), kids); d.hidden = true; return d; };
  const lists = Object.fromEntries(LISTS.map(g => [g, el('div', { class: 'lib-picks' })]));
  const year = key => el('input', { type: 'number', inputmode: 'numeric', min: 1500, max: 2099, 'aria-label': t(key), placeholder: t(key), onchange: years });
  const from = year('yearFrom'), to = year('yearTo'), quick = el('div', { class: 'lib-picks' });
  const author = el('input', { type: 'search', dir: 'auto', maxlength: 120, autocomplete: 'off', 'aria-label': t('author'), placeholder: t('authorType'), oninput: () => { clearTimeout(typing); typing = setTimeout(suggest, 250); } }), names = el('div', { class: 'lib-picks' });
  const text = el('div', { class: 'lib-picks' });
  const parts = { years: group('years', 'groupYears', el('div', { class: 'lib-years' }, from, to), quick), author: group('author', 'author', author, names), text: group('text', 'groupText', text) };
  for (const g of LISTS) parts[g] = group(g, TITLES[g], lists[g]);
  const view = el('div', { class: 'lib-filter' }, ['tags', 'section', 'shelf', 'years', 'author', 'size', 'read', 'study', 'text'].map(g => parts[g]));

  const pick = (key, label, n, on, press) => el('button', { type: 'button', class: 'lib-pick', 'data-key': key, 'aria-pressed': String(on), onclick: press }, el('bdi', { text: label }), n != null && counted && el('small', { text: number(n) }));
  function years() {
    const value = i => /^[12]\d{3}$/.test(i.value) ? Number(i.value) : null;
    let a = value(from), b = value(to);
    if (a != null && b != null && a > b) [a, b] = [b, a];
    if (a !== filter.from || b !== filter.to) change({ ...filter, from: a, to: b }); else fill();
  }
  async function suggest() {
    const typed = author.value.trim();
    if (!typed) return names.replaceChildren();
    try {
      const { authors } = await send('POST', '/authors', { text: typed, filter });
      if (author.value.trim() !== typed) return;
      names.replaceChildren(...(authors.length ? authors.map(a => pick('by-' + a.name, a.name, a.n, false, () => { author.value = ''; names.replaceChildren(); change({ ...filter, author: a.name }); })) : [el('small', { text: t('noAuthor') })]));
    } catch (_) {}
  }
  function fill() {
    if (document.activeElement !== from) from.value = filter.from ?? '';
    if (document.activeElement !== to) to.value = filter.to ?? '';
  }
  view.update = (next, answer, { numbers = true } = {}) => {
    filter = next; facets = answer || facets; counted = numbers;
    if (!facets) return;
    const focus = view.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    for (const g of LISTS) {
      const list = [...facets[g]];
      for (const v of filter[g]) if (!list.some(x => x.value === v)) list.push({ value: v, n: 0 });
      if (g === 'tags') list.sort((a, b) => (b.value === STAR) - (a.value === STAR));
      const shown = list.filter(x => x.n > 0 || filter[g].includes(x.value));
      parts[g].hidden = !filter[g].length && shown.length < (g === 'tags' || g === 'study' ? 1 : 2);
      lists[g].replaceChildren(...shown.map(x => { const on = filter[g].includes(x.value); return pick(g + '-' + x.value, nameOfValue(g, x.value, facets), x.n, on, () => change(on ? without(filter, g, x.value) : { ...filter, [g]: [...filter[g], x.value] })); }));
    }
    const y = facets.years, span = (key, from, n) => n > 0 && pick('years-' + from, t(key), n, filter.from === from && filter.to == null, () => change(filter.from === from && filter.to == null ? { ...filter, from: null } : { ...filter, from, to: null }));
    parts.years.hidden = filter.from == null && filter.to == null && (y.min == null || y.min === y.max);
    quick.replaceChildren(...[span('years3', YEAR - 2, y.recent3), span('years10', YEAR - 9, y.recent10)].filter(Boolean)); fill();
    parts.author.hidden = false;
    parts.text.hidden = !filter.text && !facets.scans;
    text.replaceChildren(pick('text', t('onlyText'), facets.text, filter.text, () => change({ ...filter, text: !filter.text })));
    if (focus) [...view.querySelectorAll('[data-key]')].find(b => b.dataset.key === focus)?.focus({ preventScroll: true });
  };
  return view;
}
