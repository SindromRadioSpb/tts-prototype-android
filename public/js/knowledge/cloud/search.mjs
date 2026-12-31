import { el, button, icon, ICONS } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { send } from './api.mjs';
import { searchBox, bookLine } from './home.mjs';

function snippet(h) {
  if (!h.snippet) return null;
  const [a, b] = h.mark || [0, 0];
  return el('span', { class: 'lib-snippet', dir: 'auto' }, h.snippet.slice(0, a), el('mark', { text: h.snippet.slice(a, b) }), h.snippet.slice(b));
}
export function searchView(q) {
  const status = el('p', { class: 'lib-status', role: 'status', text: t('loading') }), list = el('div', { class: 'lib-list' }), more = el('div', { class: 'lib-more' });
  let offset = 0;
  async function load() {
    more.replaceChildren();
    try {
      const r = await send('POST', '/search', { q, lang, offset, limit: 25 });
      offset += r.hits.length;
      status.textContent = r.total ? t(r.exact ? 'found' : 'foundMore', { n: number(r.total) }) : t('nothing');
      list.append(...r.hits.map(h => bookLine(h, { href: `#b/${h.sha}/${h.n}${h.start == null ? '' : `/${h.start}/${h.end}`}`, more: snippet(h) })));
      if (offset < r.total && r.hits.length) more.append(button(t('more'), load));
    } catch (e) {
      // Another device of the same person asked at this moment (the pause is uneven, so two of them do not stop each other for ever); a question replaced on this screen is already off it.
      if (e.code === 'SEARCH_SUPERSEDED') { setTimeout(() => { if (view.isConnected) load(); }, 200 + Math.random() * 1000); return; }
      status.textContent = t(e.code === 'OFFLINE' ? 'needNet' : 'failed');
      more.append(button(t('retry'), load));
    }
  }
  const view = el('div', { class: 'lib-search-page' }, el('div', { class: 'lib-page-head' }, el('a', { class: 'lib-back', href: '#', 'aria-label': t('back') }, icon(ICONS.back)), searchBox(q)), status, list, more);
  view.ready = load();
  return view;
}
