// «Находки»: saving a place of a book, coming back to it, copying it with its source.
import { el, button, icon, ICONS } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { get, send } from './api.mjs';
import { dialog } from './menu.mjs';
import { nameOf, authorOf } from './names.mjs';
import { toast } from './tags.mjs';

const ERRORS = { OFFLINE: 'needNet', FINDS_FULL: 'findsFull', BOOK_NOT_FOUND: 'gone' };
const say = e => t(ERRORS[e.code] || 'failed');
const QUOTES = { ru: '«»', en: '“”', he: '""' };
const pageOf = f => f.format === 'pdf' ? t('onePage', { n: f.printed || f.n + 1 }) : f.chapter;
export const findHref = f => '#n/' + f.id;
// A source is named in its own language, so that it can be found again.
export function sourceText(f) {
  const from = [f.author || f.authorRu, f.title || f.titleRu, f.year, pageOf(f)].filter(Boolean).join(', ');
  return f.quote ? QUOTES[lang][0] + f.quote + QUOTES[lang][1] + '\n' + from : from;
}

// What is selected on the page: its page in the book and the borders in the stored text. A selection that runs into the next
// page of the book keeps its first page.
export function selectionPlace(page, selection) {
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(page)) return null;
  const inside = (span, node, at, edge) => { if (!span.contains(node)) return edge; const r = document.createRange(); r.selectNodeContents(span); r.setEnd(node, at); return r.toString().length; };
  const parts = [];
  for (const span of page.querySelectorAll('.lib-s')) {
    if (!range.intersectsNode(span)) { if (parts.length) break; continue; }
    const from = inside(span, range.startContainer, range.startOffset, 0), to = inside(span, range.endContainer, range.endOffset, span.textContent.length);
    if (to > from && span.textContent.slice(from, to).trim()) parts.push({ n: Number(span.dataset.n), start: Number(span.dataset.at) + from, end: Number(span.dataset.at) + to });
  }
  const mine = parts.filter(p => p.n === parts[0].n);
  return mine.length ? { n: mine[0].n, start: mine[0].start, end: mine.at(-1).end } : null;
}

export async function saveFind(place) {
  try {
    const { find, already, cut } = await send('POST', '/finds', place);
    if (!already) document.dispatchEvent(new CustomEvent('lib-find-saved'));
    toast({ text: t(already ? 'findAlready' : cut ? 'findCut' : 'findSaved'), ms: 7000, action: { label: t('note'), run: () => noteDialog(find) } });
    return true;
  } catch (e) { toast(say(e)); return false; }
}
export const saveButton = place => el('button', { type: 'button', class: 'lib-icon lib-save', 'aria-label': t('saveFind'), title: t('saveFind'), onclick: async e => { const b = e.currentTarget; b.disabled = true; if (await saveFind(place)) b.setAttribute('aria-pressed', 'true'); b.disabled = false; } }, icon(ICONS.keep));

function noteDialog(find, done) {
  const input = el('textarea', { dir: 'auto', maxlength: 2000, rows: 5, 'aria-label': t('note') }), note = el('p', { class: 'lib-note', role: 'status' }), go = el('button', { type: 'submit', class: 'lib-key', text: t('save') });
  input.value = find.note;
  const d = dialog(t('note'), find.quote && el('p', { class: 'lib-kept-quote', dir: 'auto', text: find.quote }), el('form', { class: 'lib-note-form', onsubmit: async e => { e.preventDefault(); go.disabled = true; try { const r = await send('PUT', '/finds/' + find.id, { note: input.value }); d.close(); done?.(r.find); } catch (err) { note.textContent = say(err); go.disabled = false; } } }, input, go), note);
  input.focus();
}
// The text goes to the clipboard at the press itself: Safari allows nothing later.
async function copy(find) { try { await navigator.clipboard.writeText(sourceText(find)); toast(t('copied')); } catch (_) { const d = dialog(t('copySource'), el('textarea', { class: 'lib-copy', dir: 'auto', rows: 6, readonly: true })); const x = d.querySelector('textarea'); x.value = sourceText(find); x.select(); } }

// One find as a link to its place.
export function findLine(f) {
  return el('a', { class: 'lib-kept', href: findHref(f) }, f.quote ? el('span', { class: 'lib-kept-quote', dir: 'auto', text: f.quote }) : el('span', { class: 'lib-kept-page', text: t('wholePage') }), f.note && el('span', { class: 'lib-kept-note', dir: 'auto', text: f.note }),
    el('small', {}, [nameOf(f), authorOf(f), pageOf(f)].filter(Boolean).flatMap((x, i) => [i ? ' · ' : '', el('bdi', { text: x })]), !f.here && ' · ' + t('bookAway')));
}
export function homeFinds({ total, last }) {
  return el('section', { class: 'lib-shelf lib-finds' }, el('div', { class: 'lib-shelf-head' }, el('h2', {}, el('a', { href: '#finds' }, t('finds'), el('small', { text: number(total) }))), el('a', { href: '#finds', 'aria-label': t('allOf', { shelf: t('finds') }), text: t('all') })), el('div', { class: 'lib-kept-row' }, last.map(findLine)));
}

// Opens the book at the place; says honestly when the place has moved or is gone.
export async function openFind(id) {
  const p = await get(`/finds/${encodeURIComponent(id)}/place`);
  if (location.hash !== '#n/' + id) return;   // the person has gone elsewhere meanwhile
  if (!p.here) { toast(t('gone')); location.replace('#finds'); return; }
  if (p.lost) toast(t('placeLost')); else if (p.moved) toast(t('placeMoved'));
  location.replace(`#b/${p.sha}/${p.n}${p.start == null ? '' : `/${p.start}/${p.end}`}`);
}

export function findsView() {
  let text = '', sha = null, sort = 'new', offset = 0, total = 0, turn = 0, typing;
  const input = el('input', { type: 'search', dir: 'auto', maxlength: 180, autocomplete: 'off', placeholder: t('findsSearch'), 'aria-label': t('findsSearch'), oninput: () => { clearTimeout(typing); typing = setTimeout(ask, 300); } });
  const ask = () => { clearTimeout(typing); if (input.value.trim() !== text) { text = input.value.trim(); load(true); } };
  const books = el('select', { 'aria-label': t('findsBook'), onchange: () => { sha = books.value || null; load(true); } }), order = el('select', { 'aria-label': t('sort'), onchange: () => { sort = order.value; load(true); } }, [['new', 'byNew'], ['book', 'byBooks']].map(([v, k]) => el('option', { value: v, text: t(k) })));
  const status = el('p', { class: 'lib-status', role: 'status', text: t('loading') }), list = el('div', { class: 'lib-kept-list' }), more = el('div', { class: 'lib-more' });
  const view = el('div', { class: 'lib-finds-page' }, el('div', { class: 'lib-page-head' }, el('a', { class: 'lib-back', href: '#', 'aria-label': t('back') }, icon(ICONS.back)), el('h2', { text: t('finds') })),
    el('form', { class: 'lib-search', role: 'search', onsubmit: e => { e.preventDefault(); input.blur(); ask(); } }, icon(ICONS.search), input), el('div', { class: 'lib-list-tools' }, books, order), status, list, more);
  const say_ = () => { status.textContent = total ? t('findsN', { n: number(total) }) : t(text || sha ? 'nothingFinds' : 'noFinds'); };
  async function load(fresh) {
    const mine = fresh ? ++turn : turn;
    more.replaceChildren();
    try {
      const r = await send('POST', '/finds/list', { text, sha, sort, offset: fresh ? 0 : offset });
      if (mine !== turn) return;
      if (fresh) { list.replaceChildren(); offset = 0; books.replaceChildren(el('option', { value: '', text: t('allBooks') }), ...r.books.map(b => el('option', { value: b.sha, text: `${nameOf(b)} (${number(b.n)})`, selected: b.sha === sha }))); }
      offset += r.finds.length; total = r.total; say_();
      list.append(...r.finds.map(row));
      if (offset < total) more.append(button(t('more'), () => load()));
    } catch (e) { if (mine === turn) { status.textContent = say(e); more.replaceChildren(button(t('retry'), () => load(fresh))); } }
  }
  function row(f) {
    const box = el('div', { class: 'lib-kept-box' }), draw = () => box.replaceChildren(findLine(f), el('button', { type: 'button', class: 'lib-icon', 'aria-label': t('findMenu'), onclick: menu }, icon(ICONS.menu)));
    function menu() {
      const item = (label, work) => el('button', { type: 'button', class: 'lib-menu-item', text: t(label), onclick: () => { d.close(); work(); } });
      const d = dialog(t('find1'), item('note', () => noteDialog(f, next => { f = next; draw(); })), item('copySource', () => copy(f)), item('removeFind', async () => {
        try {
          const { find } = await send('DELETE', '/finds/' + f.id, {});
          box.remove(); offset--; total--; say_();
          toast({ text: t('findRemoved'), ms: 10000, action: { label: t('undo'), run: async () => { try { await send('POST', '/finds/back', { find: { id: find.id } }); load(true); } catch (e) { toast(say(e)); } } } });
        } catch (e) { toast(say(e)); }
      }));
    }
    draw();
    return box;
  }
  load(true);
  return view;
}
