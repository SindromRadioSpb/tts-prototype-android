// «Полки»: what I am reading, lessons, then the shelves.
import { el, button, icon, ICONS } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { cover } from './cover.mjs';
import { get } from './api.mjs';
import { lessonHref } from './order.mjs';

export const phone = () => matchMedia('(pointer: coarse)').matches && !('showDirectoryPicker' in window);
export const nameOf = b => (lang === 'he' ? b.title : b.titleRu) || b.title || b.titleRu;
export const authorOf = b => (lang === 'he' ? b.author : b.authorRu) || b.author || b.authorRu;
export const bookHref = sha => '#b/' + sha;

export function searchBox(value = '') {
  const input = el('input', { type: 'search', dir: 'auto', maxlength: 180, autocomplete: 'off', enterkeyhint: 'search', placeholder: t('search'), 'aria-label': t('search'), value });
  return el('form', { class: 'lib-search', role: 'search', onsubmit: e => { e.preventDefault(); input.blur(); location.hash = input.value.trim() ? '#q/' + encodeURIComponent(input.value.trim()) : ''; } },
    icon(ICONS.search), input, el('button', { class: 'lib-find', type: 'submit', text: t('find') }));
}
const shelfBook = b => el('a', { class: 'lib-book', href: bookHref(b.sha) }, cover(b), el('span', { class: 'lib-book-name', dir: 'auto', text: nameOf(b) }));

function lessonCard(l, dot) {
  const tag = l.status === 'ready' ? ['lessonReady', 'ok'] : l.status === 'queued' ? [dot ? 'waitsDot' : 'waitsHelper', 'wait'] : l.status === 'taken' ? ['preparing', 'wait'] : ['lessonFailed', 'bad'];
  const href = l.status === 'ready' ? lessonHref(l.textKey) : l.here ? bookHref(l.sha) : null;
  return el(href ? 'a' : 'span', { class: 'lib-book', href, title: l.reason }, cover({ sha: l.sha, title: l.title, author: l.author }),
    el('span', { class: 'lib-tag lib-tag-' + tag[1], text: t(tag[0]) }));
}
const row = (title, items, all) => el('section', { class: 'lib-shelf' },
  el('div', { class: 'lib-shelf-head' }, el('h2', { text: title }), all && el('a', { href: all.href, 'aria-label': all.label, text: t('all') })), el('div', { class: 'lib-row' }, items));

export function homeView(home, { upload }) {
  const view = el('div', { class: 'lib-home' }), r = home.reading;
  if (!home.total && !home.lessons.length) {
    const small = phone();
    view.append(upload.panel(), el('section', { class: 'lib-empty' }, el('h2', { text: t('emptyTitle') }), el('p', { text: t(small ? 'emptyPhone' : 'emptyPc') }), el('div', { class: 'lib-actions' }, upload.buttons(small)), el('small', { text: t('formats') })));
    return view;
  }
  if (r) view.append(el('a', { class: 'lib-now', href: bookHref(r.sha) }, cover(r), el('span', { class: 'lib-now-text' }, el('small', { text: t('reading') }),
    el('b', { dir: 'auto', text: nameOf(r) }), authorOf(r) && el('small', { dir: 'auto', text: authorOf(r) }),
    el('progress', { class: 'lib-bar', max: 100, value: r.percent, 'aria-label': t('percent', { n: r.percent }) }),
    el('small', { dir: 'auto', text: r.chapter || (r.format === 'pdf' ? t('page', { n: number(r.page), all: number(r.pages) }) : t('percent', { n: r.percent })) }), el('span', { class: 'lib-key', text: t('continue') }))));
  view.append(searchBox(), upload.panel());
  if (home.lessons.length) view.append(row(t('lessons'), home.lessons.map(l => lessonCard(l, home.dot))));
  for (const s of home.shelves) view.append(row(s.title[lang], s.books.map(shelfBook), s.count > s.books.length && { href: '#s/' + s.id, label: t('allOf', { shelf: s.title[lang] }) }));
  return view;
}

export function bookLine(b, extra) {
  return el('a', { class: 'lib-line', href: extra?.href || bookHref(b.sha) }, cover(b, 'lib-cover-small'), el('span', { class: 'lib-line-text' }, el('b', { dir: 'auto', text: nameOf(b) }),
    authorOf(b) && el('small', { dir: 'auto', text: authorOf(b) }), extra?.more));
}
export function shelfView(id) {
  const list = el('div', { class: 'lib-list' }), title = el('h2'), more = el('div', { class: 'lib-more' });
  let sort = 'title', loaded = 0;
  async function load(fresh) {
    if (fresh) loaded = 0;
    const wanted = sort, r = await get(`/shelves/${encodeURIComponent(id)}?sort=${sort}&offset=${loaded}`);
    if (wanted !== sort) return;
    title.textContent = r.title[lang]; loaded += r.books.length;
    if (fresh) list.replaceChildren();
    list.append(...r.books.map(b => bookLine(b)));
    more.replaceChildren(...(loaded < r.count ? [button(t('more'), () => load())] : []));
  }
  const pick = el('select', { 'aria-label': t('sort'), onchange: () => { sort = pick.value; load(true); } }, ['title', 'author', 'recent'].map((k, i) => el('option', { value: k, text: t(['byTitle', 'byAuthor', 'byRecent'][i]) })));
  const view = el('div', { class: 'lib-shelf-page' }, el('div', { class: 'lib-page-head' }, el('a', { class: 'lib-back', href: '#', 'aria-label': t('back') }, icon(ICONS.back)), title, pick), list, more);
  view.ready = load(true);
  return view;
}
