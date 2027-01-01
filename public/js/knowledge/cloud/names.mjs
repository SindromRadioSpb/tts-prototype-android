// What every screen needs to name a book and to lead to it.
import { el, icon, ICONS } from './dom.mjs';
import { t, lang } from './strings.mjs';
import { toHash } from './filter.mjs';

export const phone = () => matchMedia('(pointer: coarse)').matches && !('showDirectoryPicker' in window);
export const nameOf = b => (lang === 'he' ? b.title : b.titleRu) || b.title || b.titleRu;
export const authorOf = b => (lang === 'he' ? b.author : b.authorRu) || b.author || b.authorRu;
export const bookHref = sha => '#b/' + sha;
export const place = { back: '#' };   // where «Назад» of a book leads: the list it was opened from

export function searchBox(value = '', go = q => { location.hash = q ? toHash({ q }) : ''; }) {
  const input = el('input', { type: 'search', dir: 'auto', maxlength: 180, autocomplete: 'off', enterkeyhint: 'search', placeholder: t('search'), 'aria-label': t('search'), value });
  return el('form', { class: 'lib-search', role: 'search', onsubmit: e => { e.preventDefault(); input.blur(); go(input.value.trim()); } },
    icon(ICONS.search), input, el('button', { class: 'lib-find', type: 'submit', text: t('find') }));
}
