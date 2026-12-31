// A cover drawn from the title and the author: cloth of one of eight colours, no pictures to load.
import { el } from './dom.mjs';
export function cloth(text) {
  let h = 2166136261;
  for (const c of String(text)) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
  return h % 8;
}
const short = (s, n) => { const c = [...String(s || '').trim()]; return c.length > n ? c.slice(0, n - 1).join('').trimEnd() + '…' : c.join(''); };
export function cover(book, cls = '') {
  return el('span', { class: `lib-cover lib-cloth-${cloth(book.title || book.sha)} ${cls}`, 'aria-hidden': 'true' },
    el('span', { class: 'lib-cover-title', dir: 'auto', text: short(book.title || book.titleRu, 46) }), el('span', { class: 'lib-cover-author', dir: 'auto', text: short(book.author || book.authorRu, 28) }));
}
