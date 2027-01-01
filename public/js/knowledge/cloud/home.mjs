// «Полки»: what I am reading, lessons, then the shelves.
import { el, icon, ICONS } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { cover } from './cover.mjs';
import { lessonHref } from './order.mjs';
import { courseCard } from './course.mjs';
import { phone, nameOf, authorOf, bookHref, searchBox } from './names.mjs';
import { toHash, emptyFilter } from './filter.mjs';
import { openWithFilter } from './list.mjs';
import { ownRows } from './own.mjs';
import { homeFinds } from './finds.mjs';

const shelfBook = b => el('a', { class: 'lib-book', href: bookHref(b.sha) }, cover(b), el('span', { class: 'lib-book-name', dir: 'auto', text: nameOf(b) }));

function lessonCard(l, dot) {
  const tag = l.status === 'ready' ? ['lessonReady', 'ok'] : l.status === 'queued' ? [dot ? 'waitsDot' : 'waitsHelper', 'wait'] : l.status === 'taken' ? ['preparing', 'wait'] : ['lessonFailed', 'bad'];
  const href = l.status === 'ready' ? lessonHref(l.textKey) : l.here ? bookHref(l.sha) : null;
  return el(href ? 'a' : 'span', { class: 'lib-book', href, title: l.reason }, cover({ sha: l.sha, title: l.title, author: l.author }),
    el('span', { class: 'lib-tag lib-tag-' + tag[1], text: t(tag[0]) }));
}
const row = (title, items, all) => el('section', { class: 'lib-shelf' },
  el('div', { class: 'lib-shelf-head' }, el('h2', { text: title }), all && el('a', { href: all.href, 'aria-label': all.label, text: t('all') })), el('div', { class: 'lib-row' }, items));

// Drawn again while books arrive: a part that has not changed keeps its place on the screen, its scroll and the text being typed.
export function homeView(home, { upload, ownChanged }) {
  const view = el('div', { class: 'lib-home' }), kept = new Map();
  view.update = home => {
    const parts = [], part = (key, data, make) => parts.push([key, JSON.stringify(data), make]), r = home.reading;
    const study = home.study || [];
    if (!home.total && !home.lessons.length && !study.length) {
      const small = phone();
      part('upload', 0, () => upload.panel());
      part('empty', small, () => el('section', { class: 'lib-empty' }, el('h2', { text: t('emptyTitle') }), el('p', { text: t(small ? 'emptyPhone' : 'emptyPc') }), el('div', { class: 'lib-actions' }, upload.buttons(small)), el('small', { text: t('formats') })));
    } else {
      if (r) part('now', r, () => el('a', { class: 'lib-now', href: bookHref(r.sha) }, cover(r), el('span', { class: 'lib-now-text' }, el('small', { text: t('reading') }),
        el('b', { dir: 'auto', text: nameOf(r) }), authorOf(r) && el('small', { dir: 'auto', text: authorOf(r) }),
        el('progress', { class: 'lib-bar', max: 100, value: r.percent, 'aria-label': t('percent', { n: r.percent }) }),
        el('small', { dir: 'auto', text: r.chapter || (r.format === 'pdf' ? t('page', { n: number(r.page), all: number(r.pages) }) : t('percent', { n: r.percent })) }), el('span', { class: 'lib-key', text: t('continue') }))));
      part('search', 0, () => el('div', { class: 'lib-ask' }, searchBox(), el('button', { type: 'button', class: 'lib-quiet lib-filter-key', onclick: openWithFilter }, icon(ICONS.filter, 18), t('filter'))));
      part('upload', 0, () => upload.panel());
      for (const x of ownRows(home.own || [], shelfBook, ownChanged)) part(...x);
      if (home.finds?.total) part('finds', home.finds, () => homeFinds(home.finds));
      if (home.lessons.length + study.length) part('lessons', [study, home.lessons, home.dot], () => row(t(home.dot ? 'studyBooks' : 'lessons'), [...study.map(courseCard), ...home.lessons.map(l => lessonCard(l, home.dot))]));
      for (const s of home.shelves) part('s-' + s.id, s, () => row(s.title[lang], s.books.map(shelfBook), s.count > s.books.length && { href: toHash({ filter: { ...emptyFilter(), shelf: [s.id] } }), label: t('allOf', { shelf: s.title[lang] }) }));
    }
    const names = new Set(parts.map(p => p[0])), scrolled = [];
    for (const [key, old] of kept) if (!names.has(key)) { old.node.remove(); kept.delete(key); }
    let at = view.firstChild;
    for (const [key, data, make] of parts) {
      const old = kept.get(key);
      let node = old?.node;
      if (!old || old.data !== data) {
        node = make(); kept.set(key, { data, node });
        if (old) { const left = old.node.querySelector('.lib-row')?.scrollLeft; if (left) scrolled.push([node, left]); if (old.node === at) at = at.nextSibling; old.node.replaceWith(node); }
        else view.insertBefore(node, at);
      } else if (node === at) at = at.nextSibling;
      else view.insertBefore(node, at);
    }
    for (const [node, left] of scrolled) node.querySelector('.lib-row').scrollLeft = left;
  };
  view.update(home);
  return view;
}
