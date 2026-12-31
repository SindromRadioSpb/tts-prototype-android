// ★ and tags: at one book, at everything found, and the list of all tags.
import { el, button, icon, ICONS } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { get, send } from './api.mjs';
import { dialog, confirmRemoval } from './menu.mjs';
import { STAR } from './filter.mjs';

const ERRORS = { OFFLINE: 'needNet', TAGS_FULL: 'tagsFull', TAG_INVALID: 'tagBad' };
export const toast = detail => document.dispatchEvent(new CustomEvent('lib-toast', { detail }));
export const sorry = e => toast(t(ERRORS[e.code] || 'failed'));
// Every place that shows this book learns of the change: the list behind an open book too.
async function setTag(book, label, on) {
  const { star, tags } = await send('PUT', `/books/${book.sha}/tags`, { label, on });
  Object.assign(book, { star, tags });
  document.dispatchEvent(new CustomEvent('lib-marked', { detail: { sha: book.sha, star, tags } }));
}

// The star answers at once and goes back if the server did not hear it.
export function starButton(book) {
  let busy = false;
  const b = el('button', { type: 'button', class: 'lib-icon lib-star', onclick: async () => {
    if (busy) return;
    busy = true; book.star = !book.star; draw();
    try { await setTag(book, STAR, book.star); } catch (e) { book.star = !book.star; sorry(e); }
    busy = false; draw();
  } }, icon(ICONS.star));
  function draw() { b.setAttribute('aria-pressed', String(!!book.star)); b.setAttribute('aria-label', t(book.star ? 'starOff' : 'starOn')); b.title = t(book.star ? 'starOff' : 'starOn'); }
  draw(); b.draw = draw;
  return b;
}
export const tagsLine = book => !!book.tags?.length && el('span', { class: 'lib-tags', dir: 'auto' }, book.tags.slice(0, 4).map(x => el('bdi', { text: '#' + x })), book.tags.length > 4 && '+' + number(book.tags.length - 4));
export const tagsButton = book => el('button', { type: 'button', class: 'lib-icon lib-tag-key', 'aria-label': t('tags'), title: t('tags'), onclick: () => tagsDialog(book) }, icon(ICONS.tag));

const field = (add, label = 'tagNew') => {
  const input = el('input', { type: 'text', dir: 'auto', maxlength: 60, autocomplete: 'off', enterkeyhint: 'done', 'aria-label': t(label), placeholder: t(label) });
  return [input, el('form', { class: 'lib-goto', onsubmit: e => { e.preventDefault(); if (input.value.trim()) add(input.value); } }, input, el('button', { type: 'submit', class: 'lib-key', text: t('addTag') }))];
};
const pill = (label, on, press) => el('button', { type: 'button', class: 'lib-pick', 'aria-pressed': String(on), onclick: press }, el('bdi', { text: label }));

export async function tagsDialog(book) {
  const list = el('div', { class: 'lib-picks' }), note = el('p', { class: 'lib-note', role: 'status' });
  const [input, form] = field(label => put(label, true));
  const d = dialog(t('tags'), form, list, note, button(t('manageTags'), () => { d.close(); manage(); }, 'lib-link'));
  let all = [];
  async function put(label, on) {
    note.textContent = '';
    try { await setTag(book, label, on); if (on) input.value = ''; await load(); } catch (e) { note.textContent = t(ERRORS[e.code] || 'failed'); }
  }
  async function load() { try { all = (await get('/tags')).tags.map(x => x.label); } catch (_) {} draw(); }
  function draw() { list.replaceChildren(...[...new Set([...book.tags, ...all])].map(label => { const on = book.tags.includes(label); return pill(label, on, () => put(label, !on)); })); }
  draw(); await load();
}

// Everything found by this question gets one mark, or loses it; the press can be taken back for ten seconds.
export async function allDialog(state, total, changed) {
  let label = STAR, tags = [];
  const list = el('div', { class: 'lib-picks' }), note = el('p', { class: 'lib-note', role: 'status' }), [input, form] = field(v => { label = v.trim().replace(/^#+/, ''); if (!tags.includes(label)) tags.unshift(label); input.value = ''; draw(); });
  const go = on => button(t(on ? 'mark' : 'unmark'), async () => {
    keys.forEach(k => { k.disabled = true; }); note.textContent = t('loading');
    try {
      const r = await send('POST', '/marks/all', { q: state.q, lang, filter: state.filter, label, on }, { timeout: 100000, tries: 1 });
      d.close(); changed();
      toast({ text: t(on ? 'marked' : 'unmarked', { n: number(r.changed) }), ms: 10000, action: r.changed ? { label: t('undo'), run: async () => { try { await send('POST', '/marks/undo', { act: r.act }); toast(t('undone')); changed(); } catch (e) { sorry(e); } } } : null });
    } catch (e) { keys.forEach(k => { k.disabled = false; }); note.textContent = t(ERRORS[e.code] || 'failed'); }
  }, on ? 'lib-key' : 'lib-quiet');
  const keys = [go(true), go(false)];
  const draw = () => list.replaceChildren(...[STAR, ...tags].map(x => pill(x === STAR ? '★ ' + t('favourites') : '#' + x, x === label, () => { label = x; draw(); })));
  const d = dialog(t('markAllTitle', { n: number(total) }), list, form, note, el('div', { class: 'lib-actions' }, keys));
  draw();
  try { tags = [...tags, ...(await get('/tags')).tags.map(x => x.label).filter(x => !tags.includes(x))]; draw(); } catch (_) {}
}

async function manage() {
  const changed = () => document.dispatchEvent(new CustomEvent('lib-tags-changed'));
  const list = el('div'), d = dialog(t('manageTags'), list);
  async function load() {
    try {
      const { tags } = await get('/tags');
      list.replaceChildren(...(tags.length ? tags.map(row) : [el('p', { text: t('noTags') })]));
    } catch (_) { list.replaceChildren(el('p', { text: t('failed') }), button(t('retry'), load)); }
  }
  function row(x) {
    const input = el('input', { type: 'text', dir: 'auto', maxlength: 60, value: x.label, 'aria-label': t('tagName') }), note = el('small', { role: 'status', text: t('booksN', { n: number(x.n) }) });
    return el('form', { class: 'lib-tag-row', onsubmit: async e => {
      e.preventDefault(); input.blur();
      try { await send('POST', '/tags/rename', { tag: x.tag, label: input.value }); await load(); changed(); } catch (err) { note.textContent = t(ERRORS[err.code] || 'failed'); }
    } }, input, el('button', { type: 'submit', class: 'lib-quiet', text: t('save') }), el('button', { type: 'button', class: 'lib-icon', 'aria-label': t('removeTag'), onclick: () => confirmRemoval(t('removeTag') + ' «' + x.label + '»', t('removeTagAsk', { n: number(x.n) }), async () => { await send('POST', '/tags/remove', { tag: x.tag }); await load(); changed(); }) }, icon(ICONS.close)), note);
  }
  await load();
  return d;
}
