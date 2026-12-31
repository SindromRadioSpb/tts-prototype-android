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
  const better = button(t('betterFound'), async () => { better.disabled = true; offset = 0; await load(true); better.disabled = false; }, 'lib-better');
  let offset = 0, going = false;
  better.hidden = true;
  const say = r => { status.textContent = r.total ? t(r.exact ? 'found' : going ? 'foundGoing' : 'foundMore', { n: number(r.total) }) : t(going ? 'loading' : 'nothing'); };
  const next = total => more.replaceChildren(...(offset < total ? [button(t('more'), () => load())] : []));
  async function load(anew = false) {
    more.replaceChildren();
    try {
      const r = await send('POST', '/search', { q, lang, offset, limit: 25 });
      if (anew) { list.replaceChildren(); better.hidden = true; }
      offset += r.hits.length;
      const start = !r.exact && offset === r.hits.length && !going && !anew;
      if (start) going = true;
      say(r);
      list.append(...r.hits.map(h => bookLine(h, { href: `#b/${h.sha}/${h.n}${h.start == null ? '' : `/${h.start}/${h.end}`}`, more: snippet(h) })));
      if (r.hits.length) next(r.total);
      if (anew) list.firstElementChild?.scrollIntoView({ block: 'center' });
      if (start) finish(r);
    } catch (e) {
      // Another device of the same person asked at this moment (the pause is uneven, so two of them do not stop each other for ever); a question replaced on this screen is already off it.
      if (e.code === 'SEARCH_SUPERSEDED') { setTimeout(() => { if (view.isConnected) load(anew); }, 200 + Math.random() * 1000); return; }
      status.textContent = t(e.code === 'OFFLINE' ? 'needNet' : 'failed');
      more.append(button(t('retry'), () => load(anew)));
    }
  }
  // The first answer comes in half a second; the rest of the pages are looked through while the person reads it. The list
  // under the finger does not move: what turned out better waits for a press.
  async function finish(last) {
    const wait = ms => new Promise(ok => setTimeout(ok, ms));
    for (let i = 0; i < 50 && !view.isConnected; i++) await wait(100);
    try {
      while (going && view.isConnected) {
        if (document.hidden) { await wait(1000); continue; }
        last = await send('POST', '/search', { q, lang, more: true }, { timeout: 30000 });
        if (last.done) going = false;
        say(last);
      }
      better.hidden = !(last.better > 0);
      if (!more.childElementCount && offset) next(last.total);
    } catch (_) { going = false; say(last); }   // the first answer stays, its number is honest
  }
  const view = el('div', { class: 'lib-search-page' }, el('div', { class: 'lib-page-head' }, el('a', { class: 'lib-back', href: '#', 'aria-label': t('back') }, icon(ICONS.back)), searchBox(q)), status, list, more, better);
  view.ready = load();
  return view;
}
