// «Сделать учебной»: one press, no windows. The button shows what happens to the lesson and refreshes itself.
import { el, button } from './dom.mjs';
import { t, lang } from './strings.mjs';
import { get, send } from './api.mjs';

const EVERY = 30000;
const ERRORS = { NO_HEBREW: 'noHebrew', BOOK_END: 'bookEnd', ORDER_TAKEN: 'taken', OFFLINE: 'needNet' };
export const lessonHref = key => '/library.html?open=' + encodeURIComponent(key);
export const waiting = s => ['queued', 'taken'].includes(s?.status) || ['queued', 'taken'].includes(s?.next);

export function orderButton({ sha, dot, state, before, onChange }) {
  const box = el('div', { class: 'lib-order', role: 'group', 'aria-live': 'polite' });
  let current = state, busy = false, note = '', timer;
  const word = (d, h) => dot ? d : h;
  const time = iso => new Intl.DateTimeFormat(lang === 'he' ? 'he-IL' : lang === 'en' ? 'en-GB' : 'ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  async function act(name) {
    if (busy) return;
    busy = true; note = '';
    box.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try { if (!name) await before?.(); set((await send('POST', `/books/${sha}/order${name}`)).order); }
    catch (e) {
      note = e.code === 'QUEUE_FULL' ? t(word('queueFull', 'queueFullHelper')) : t(ERRORS[e.code] || 'failed');
      if (e.code === 'NO_CONNECTION') note = 'connect';
      if (e.code === 'ORDER_TAKEN') await refresh();
    } finally { busy = false; draw(); }
  }
  async function refresh() {
    try { const { order } = await get(`/books/${sha}/order`); if (JSON.stringify(order) !== JSON.stringify(current)) set(order); } catch (_) {}
  }
  function schedule() {
    clearTimeout(timer);
    if (!waiting(current)) return;
    timer = setTimeout(async () => { if (!box.isConnected) return; if (!document.hidden) await refresh(); schedule(); }, EVERY);
  }
  const seen = () => { if (!document.hidden && box.isConnected && waiting(current)) refresh(); if (!box.isConnected) document.removeEventListener('visibilitychange', seen); };
  document.addEventListener('visibilitychange', seen);
  function set(s) { current = s; draw(); schedule(); onChange?.(s); }
  function draw() {
    const s = current || { status: 'none' }, parts = [];
    const line = (text, ...actions) => parts.push(el('div', { class: 'lib-order-line' }, el('span', { text }), ...actions));
    const look = s.lookAt && el('small', { text: t('look', { time: time(s.lookAt) }) });
    const cancel = () => button(t('cancel'), () => act('/cancel'), 'lib-link');
    if (s.status === 'none') parts.push(button(t(word('orderDot', 'orderHelper')), () => act(''), 'lib-key'));
    if (s.status === 'queued') { line(t(word('queuedDot', 'queuedHelper')), cancel()); if (look) parts.push(look); }
    if (s.status === 'taken') line(t(word('takenDot', 'takenHelper')));
    if (s.status === 'failed') line(t(word('failedDot', 'failedHelper'), { reason: s.reason }), button(t('retry'), () => act('/retry'), 'lib-link'));
    if (s.status === 'ready') {
      parts.push(el('a', { class: 'lib-key lib-done', href: lessonHref(s.textKey), text: t('openLesson') }));
      if (s.next === 'queued') { line(t(word('nextQueued', 'nextQueuedHelper')), cancel()); if (look) parts.push(look); }
      if (s.next === 'taken') line(t('nextTaken'));
      if (s.next === 'failed') line(t('nextFailed', { reason: s.reason }), button(t('retry'), () => act('/retry'), 'lib-link'));
      if (s.more) parts.push(button(t('orderNext'), () => act(''), 'lib-link'));
    }
    if (note === 'connect') line(t('noHelper'), el('a', { class: 'lib-link', href: '/assistant.html', text: t('connectHelper') }));
    else if (note) parts.push(el('p', { class: 'lib-note', role: 'status', text: note }));
    box.replaceChildren(...parts);
  }
  draw(); schedule();
  box.refresh = refresh;
  return box;
}
