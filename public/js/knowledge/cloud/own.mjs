// «Мои полки»: saving a question under a name, the rows on the home screen, changes of a shelf.
import { el, button, icon, ICONS } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { send } from './api.mjs';
import { dialog } from './menu.mjs';
import { toHash, choices } from './filter.mjs';
import { toast } from './tags.mjs';

const ERRORS = { OFFLINE: 'needNet', SHELVES_FULL: 'shelvesFull', SHELF_INVALID: 'shelfBad' };
const say = e => t(ERRORS[e.code] || 'failed');
export const shelfName = s => s.id === 'star' ? '★ ' + t('favourites') : s.name;
export const shelfHash = s => toHash({ ...s.query, own: s.id });
const queryOf = ({ q, filter, sort }) => ({ q, filter, sort });

function nameDialog(title, value, save) {
  const input = el('input', { type: 'text', dir: 'auto', maxlength: 80, value, required: true, 'aria-label': t('shelfName') }), note = el('p', { class: 'lib-note', role: 'status' }), go = el('button', { type: 'submit', class: 'lib-key', text: t('save') });
  const d = dialog(title, el('form', { class: 'lib-goto', onsubmit: async e => { e.preventDefault(); go.disabled = true; try { await save(input.value); d.close(); } catch (err) { note.textContent = say(err); go.disabled = false; } } }, input, go), note);
  input.select();
}
// done(own, id): the new row of shelves and the number of the shelf saved.
export function saveShelf(state, facets, done) {
  const words = [state.q && `«${state.q}»`, ...choices(state.filter, facets).map(c => c.text)].filter(Boolean).join(' · '), cut = [...words], id = crypto.randomUUID();
  nameDialog(t('saveShelf'), cut.length > 60 ? cut.slice(0, 59).join('') + '…' : words, async name => { const { own } = await send('POST', '/own-shelves', { id, name, query: queryOf(state) }); done(own, id); toast(t('shelfSaved')); });
}
export async function updateShelf(id, state, done) {
  try { done((await send('PUT', '/own-shelves/' + id, { query: queryOf(state) })).own, id); toast(t('shelfUpdated')); } catch (e) { toast(say(e)); }
}
// done(own, gone): `gone` when the shelf has been removed.
export function shelfMenu(shelf, own, done) {
  const at = own.filter(s => s.id !== 'star').findIndex(s => s.id === shelf.id), last = own.filter(s => s.id !== 'star').length - 1, change = body => send('PUT', '/own-shelves/' + shelf.id, body);
  const item = (label, work, off) => el('button', { type: 'button', class: 'lib-menu-item', text: t(label), disabled: off, onclick: async () => { d.close(); try { await work(); } catch (e) { toast(say(e)); } } });
  const d = dialog(shelfName(shelf), item('rename', async () => nameDialog(t('rename'), shelf.name, async name => done((await change({ name })).own))),
    item('up', async () => done((await change({ move: -1 })).own), at <= 0), item('down', async () => done((await change({ move: 1 })).own), at >= last),
    item('removeShelf', async () => {
      const r = await send('DELETE', '/own-shelves/' + shelf.id, {});
      done(r.own, true);
      toast({ text: t('shelfRemoved'), ms: 10000, action: { label: t('undo'), run: async () => { try { done((await send('POST', '/own-shelves', r.shelf)).own); } catch (e) { toast(say(e)); } } } });
    }));
}

const FIRST = 6;
// The rows of own shelves for the home screen: [key, data, make].
export function ownRows(own, book, done) {
  const head = s => el('div', { class: 'lib-shelf-head' }, el('h2', {}, el('a', { href: shelfHash(s) }, el('bdi', { text: shelfName(s) }), s.count != null && el('small', { text: number(s.count) }), s.fresh > 0 && el('span', { class: 'lib-tag lib-tag-ok', text: '+' + number(s.fresh), 'aria-label': t('freshN', { n: number(s.fresh) }) }))),
    s.id !== 'star' && el('button', { type: 'button', class: 'lib-icon lib-shelf-more', 'aria-label': t('changeShelf', { name: s.name }), onclick: () => shelfMenu(s, own, done) }, icon(ICONS.menu)));
  const row = s => s.words ? el('section', { class: 'lib-shelf lib-shelf-words' }, icon(ICONS.search), head(s))
    : el('section', { class: 'lib-shelf' }, head(s), s.books.length ? el('div', { class: 'lib-row' }, s.books.map(book)) : el('p', { class: 'lib-note', text: t('shelfEmpty') }));
  const rows = own.slice(0, FIRST).map(s => ['own-' + s.id, [s, own.length], () => row(s)]), rest = own.slice(FIRST);
  if (rest.length) rows.push(['own-rest', rest, () => el('details', { class: 'lib-rest' }, el('summary', { text: t('moreShelves', { n: number(rest.length) }) }), rest.map(row))]);
  return rows;
}
