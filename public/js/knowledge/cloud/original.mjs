// The page of the original as a picture. Three pictures at most are held: a phone closes a site that keeps more.
import { el, button } from './dom.mjs';
import { t, number } from './strings.mjs';
const BASE = '/api/me/library/books/', MAX = 4, STEP = 1.4, SLOW_MS = 400, WAIT_MS = 60000;
const wait = ms => new Promise(ok => setTimeout(ok, ms));
export const fileLink = sha => el('a', { class: 'lib-menu-item lib-file', href: `${BASE}${sha}/original`, download: true, text: t('openFile') });

export function originalView({ sha, pages, scroll, view }) {
  const img = el('img', { hidden: true, draggable: 'false' }), note = el('div', { class: 'lib-scan-note', role: 'status', dir: 'auto' });
  const box = el('div', { class: 'lib-scan', dir: 'ltr' }, img, note);   // a picture wider than the screen can be moved only to the right
  const held = new Map();   // page → { ahead, stop, url, done }
  let now = null, zoom = 1, slow = null;

  function drop(n) {
    const h = held.get(n);
    if (!h) return;
    held.delete(n); h.stop.abort(); if (h.url) URL.revokeObjectURL(h.url);
    view.dataset.held = held.size;
  }
  async function load(h, n) {
    for (let i = 1; ; i++) {
      let r;
      try { r = await fetch(`${BASE}${sha}/image/${n}${h.ahead ? '?ahead=1' : ''}`, { credentials: 'same-origin', referrerPolicy: 'no-referrer', signal: h.stop.signal }); }
      catch (e) { if (h.stop.signal.aborted) throw e; throw Object.assign(new Error('OFFLINE'), { code: 'OFFLINE' }); }
      if (r.ok) { h.url = URL.createObjectURL(await r.blob()); if (h.stop.signal.aborted) URL.revokeObjectURL(h.url); return h.url; }
      const code = (await r.json().catch(() => null))?.error;
      if (r.status === 401) document.dispatchEvent(new CustomEvent('lib-signed-out'));
      if (!code && r.status >= 500 && i < 4) { await wait(700 * i); continue; }   // the site is restarting
      throw Object.assign(new Error('page'), { code: code || 'FAILED' });
    }
  }
  function ask(n, ahead) {
    const old = held.get(n);
    if (old && (old.url || old.ahead === ahead || ahead)) return old;
    drop(n);   // what was prepared for later is needed now
    const h = { ahead, stop: new AbortController(), url: null }, timer = setTimeout(() => h.stop.abort(), WAIT_MS);
    h.done = load(h, n).finally(() => clearTimeout(timer));
    h.done.catch(() => {});
    held.set(n, h); view.dataset.held = held.size;
    return h;
  }
  const say = (...kids) => { note.hidden = !kids.length; note.replaceChildren(...kids); };
  const problem = (n, code) => {
    img.hidden = true;
    if (code === 'PAGE_UNREADABLE') return say(el('p', { text: t('pageBad') }), el('a', { class: 'lib-quiet', href: `${BASE}${sha}/original`, download: true, text: t('openFile') }));
    say(el('p', { text: t(code === 'OFFLINE' ? 'needNet' : 'fileAway') }), button(t('retry'), () => { drop(n); show(n); }));
  };

  async function show(n) {
    now = n; delete view.dataset.ahead;
    for (const k of [...held.keys()]) if (Math.abs(k - n) > 1) drop(k);
    const h = ask(n, false);
    clearTimeout(slow);
    if (!h.url) { img.hidden = true; say(); slow = setTimeout(() => { if (now === n) say(el('p', { text: t('loading') })); }, SLOW_MS); }
    let url;
    try { url = await h.done; }
    catch (e) { if (now === n && held.get(n) === h) { clearTimeout(slow); problem(n, e.code); held.delete(n); view.dataset.held = held.size; } return; }
    if (now !== n) return;
    clearTimeout(slow); say();
    img.src = url; img.alt = t('pageAlt', { n: number(n + 1) }); img.hidden = false;
    await Promise.allSettled([n + 1, n - 1].filter(k => k >= 0 && k < pages).map(k => ask(k, true).done));
    if (now === n) view.dataset.ahead = '1';
  }

  // ── larger and smaller: only the picture, and the point under the fingers stays where it is ──
  function scale(next, x = scroll.clientWidth / 2, y = scroll.clientHeight / 2) {
    const before = zoom; zoom = Math.min(MAX, Math.max(1, next));
    if (zoom === before) return;
    const r = img.getBoundingClientRect(), s = scroll.getBoundingClientRect(), fx = (s.left + x - r.left) / r.width, fy = (s.top + y - r.top) / r.height;
    box.style.setProperty('--zoom', zoom);
    const q = img.getBoundingClientRect();
    scroll.scrollLeft += q.left + fx * q.width - s.left - x; scroll.scrollTop += q.top + fy * q.height - s.top - y;
  }
  let pinch = null;
  const spread = e => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  const middle = e => { const s = scroll.getBoundingClientRect(); return [(e.touches[0].clientX + e.touches[1].clientX) / 2 - s.left, (e.touches[0].clientY + e.touches[1].clientY) / 2 - s.top]; };
  box.addEventListener('touchstart', e => { pinch = e.touches.length === 2 ? { from: spread(e), zoom } : null; }, { passive: true });
  box.addEventListener('touchmove', e => { if (pinch && e.touches.length === 2) { e.preventDefault(); scale(pinch.zoom * spread(e) / pinch.from, ...middle(e)); } }, { passive: false });
  box.addEventListener('touchend', () => { pinch = null; });
  box.addEventListener('dblclick', e => { const s = scroll.getBoundingClientRect(); scale(zoom > 1 ? 1 : 2, e.clientX - s.left, e.clientY - s.top); });

  const rest = () => { now = null; clearTimeout(slow); for (const n of [...held.keys()]) drop(n); img.hidden = true; img.removeAttribute('src'); delete view.dataset.ahead; };
  return { el: box, show, rest, close: rest, larger: d => scale(d > 0 ? zoom * STEP : zoom / STEP), enlarged: () => zoom > 1.01 };
}
