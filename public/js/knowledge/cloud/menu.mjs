import { el, button, icon, ICONS } from './dom.mjs';
import { t, lang, number } from './strings.mjs';
import { get, send } from './api.mjs';

export function dialog(title, ...kids) {
  const d = el('dialog', { class: 'lib-dialog', 'aria-label': title }, el('div', { class: 'lib-dialog-head' }, el('h2', { text: title }), el('button', { type: 'button', class: 'lib-icon', 'aria-label': t('close'), onclick: () => d.close() }, icon(ICONS.close))), ...kids);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
  document.body.append(d); d.showModal();
  return d;
}
const WEEK = 7 * 24 * 3600 * 1000;
// What the program on the computer has brought: the files, when it was last heard, what its catalogue does not name.
function files(o) {
  if (!o?.total) return null;
  const at = o.seenAt && new Date(o.seenAt), line = (key, values) => el('p', { text: t(key, values) });
  return el('div', { class: 'lib-files' }, line('filesReady', { n: number(o.ready), all: number(o.total) }), o.ready < o.total && el('progress', { class: 'lib-bar', max: o.total, value: o.ready, 'aria-label': t('computers') }),
    at && line('filesSeen', { at: new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(at) }), at && Date.now() - at > WEEK && line('filesSilent'), o.unlisted > 0 && line('filesOutside', { n: number(o.unlisted) }));
}
async function computers() {
  const list = el('div'), d = dialog(t('computers'), list);
  async function load() {
    try {
      const [{ devices }, { originals }] = await Promise.all([get('/devices'), get('/home')]), state = files(originals);
      list.replaceChildren(...(state ? [state] : []), ...(devices.length ? devices.map(x => el('div', { class: 'lib-device' }, el('span', { dir: 'auto', text: x.label }), button(t('disconnect'), async e => { e.target.disabled = true; try { await send('DELETE', '/devices/' + x.id); } catch (_) {} load(); }))) : [el('p', { text: t('noComputers') })]));
    } catch (_) { list.replaceChildren(el('p', { text: t('failed') }), button(t('retry'), load)); }
  }
  await load();
  return d;
}
export function confirmRemoval(title, text, work) {
  const note = el('p', { class: 'lib-note', role: 'status' });
  const d = dialog(title, el('p', { text }), el('div', { class: 'lib-actions' }, button(t('cancel'), () => d.close()),
    button(t('remove'), async e => { e.target.disabled = true; try { await work(); d.close(); } catch (_) { e.target.disabled = false; note.textContent = t('failed'); } }, 'lib-danger')), note);
}
export function menu({ total, add, removed }) {
  const item = (label, fn) => button(label, () => { d.close(); fn(); }, 'lib-menu-item');
  const d = dialog(t('menu'), add && item(t('addBooks'), add), item(t('computers'), computers), el('a', { class: 'lib-menu-item', href: '/knowledge-classic.html' + location.search, text: t('classic') }), total > 0 && item(t('removeAll'), () => confirmRemoval(t('removeAll'), t('removeAsk'), async () => { await send('DELETE', '', { confirm: 'DELETE' }); await removed(); })));
}
export function connectView(params, home) {
  const name = (params.get('name') || '').slice(0, 60) || (lang === 'he' ? 'מחשב' : lang === 'en' ? 'PC' : 'ПК'), box = el('section', { class: 'lib-empty' });
  const press = button(t('connectButton'), async () => {
    press.disabled = true;
    try { await send('POST', '/devices', { challenge: params.get('connect'), label: name }); box.replaceChildren(el('h2', { text: t('connected') }), button(t('library'), home)); }
    catch (e) { box.replaceChildren(el('p', { text: t(e.code === 'OFFLINE' ? 'failed' : 'connectFailed') }), button(t('library'), home)); }
  }, 'lib-key');
  box.append(el('h2', { text: t('connectTitle') }), el('p', { text: t('connectText', { name }) }), el('div', { class: 'lib-actions' }, press, button(t('cancel'), home)));
  return box;
}
