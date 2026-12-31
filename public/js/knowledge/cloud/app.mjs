// «Моя библиотека»: who is here, what the address asks for, one screen at a time.
import { el, button, icon, ICONS } from './dom.mjs';
import { t, setLang } from './strings.mjs';
import { me, raw, site } from './api.mjs';
import * as offline from './offline.mjs';
import { homeView, shelfView, phone } from './home.mjs';
import { searchView } from './search.mjs';
import { readerView, flushPlaces } from './reader.mjs';
import { courseView } from './course.mjs';
import { menu, connectView, dialog } from './menu.mjs';
import { createUpload } from './upload.mjs';

setLang(document.documentElement.lang);
const $ = id => document.getElementById(id), main = $('lib'), head = $('libHead'), banner = $('libBanner');
let user = null, home = null, etag = null, current = null, shown = '', homeTimer;
$('libTitle').textContent = t('library');
const choose = () => { const d = dialog(t('addBooks'), el('p', { text: t(phone() ? 'emptyPhone' : 'emptyPc') }), el('div', { class: 'lib-actions' }, upload.buttons(phone())), el('small', { text: t('formats') })); d.addEventListener('click', e => { if (e.target.closest('.lib-actions button')) d.close(); }); };
const add = el('button', { type: 'button', class: 'lib-quiet lib-add', hidden: true, onclick: choose }, icon(ICONS.plus, 18), t('addBooks'));
const more = el('button', { type: 'button', class: 'lib-icon', 'aria-label': t('menu'), hidden: true, onclick: () => menu({ total: home?.total || 0, add: home?.consent ? choose : null, removed: async () => { upload.forget(); await offline.reset(); etag = null; location.hash = ''; await refresh(); } }) }, icon(ICONS.menu, 26));
$('libTools').append(add, more);

const upload = createUpload({ changed: () => refresh() });
const say = text => { banner.textContent = text || ''; banner.hidden = !text; };
let toastTimer;
document.addEventListener('lib-toast', e => { const x = $('libToast'); x.textContent = e.detail; x.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { x.hidden = true; }, 4000); });

function put(view, { reading = false, name = '' } = {}) {
  current?.close?.();
  current = view; shown = name;
  document.body.classList.toggle('room-reading', reading);
  document.documentElement.classList.toggle('lib-open-book', reading);
  document.body.classList.toggle('lib-inner', ['shelf', 'search', 'course'].includes(name));
  main.replaceChildren(view); main.removeAttribute('aria-busy');
  if (!reading) document.title = t('library') + ' · LinguistPro';
}
const message = (title, text, ...actions) => el('section', { class: 'lib-empty' }, el('h2', { text: title }), text && el('p', { text }), el('div', { class: 'lib-actions' }, actions));

// ── home ──
async function askHome() {
  const r = await raw('/home', { headers: etag ? { 'If-None-Match': etag } : {} });
  if (r.status === 304) return home;
  etag = r.headers.get('etag');
  return r.data;
}
async function refresh() {
  clearTimeout(homeTimer);
  try {
    const before = JSON.stringify(home);
    home = await askHome(); say('');
    offline.keepHome({ etag, home });
    if (home.consent && !home.total) offline.dropBooks();   // removed on another device
    tools();
    if (shown === 'home' && JSON.stringify(home) !== before) drawHome();
  } catch (e) { if (e.code === 'OFFLINE') say(t('offline')); }
  // Books arriving from another device, a lesson on its way: the shelves follow by themselves.
  if (user && (home?.upload || home?.study?.some(b => b.status === 'active') || home?.lessons.some(l => ['queued', 'taken'].includes(l.status) || l.next))) homeTimer = setTimeout(() => { if (!document.hidden && shown === 'home') refresh(); }, home.upload ? 10000 : 30000);
}
function tools() { more.hidden = !user; add.hidden = !user || !home?.consent || !home.total || matchMedia('(max-width: 599px)').matches; }
function drawHome() {
  const y = scrollY;
  if (!home.consent) put(message(t('consentTitle'), t('consentText'), button(t('consentButton'), turnOn, 'lib-key')), { name: 'home' });
  else { upload.elsewhere(home.upload); if (shown === 'home' && current?.update) current.update(home); else put(homeView(home, { upload }), { name: 'home' }); }
  scrollTo(0, y);
}
async function turnOn(e) {
  e.target.disabled = true;
  try { await site('POST', '/api/auth/consent', { key: 'cloud_texts', granted: true, version: home.consentVersion }); await refresh(); drawHome(); }
  catch (_) { e.target.disabled = false; document.dispatchEvent(new CustomEvent('lib-toast', { detail: t('failed') })); }
}

// ── addresses: #b/<book>[/<page>[/<from>/<to>]]  #c/<study book>  #s/<shelf>  #q/<words>  #connect=…  and links from earlier lessons ──
const HEX = /^[a-f0-9]{64}$/, whole = v => /^\d{1,9}$/.test(v || '') ? Number(v) : null;
function parse() {
  const h = location.hash.slice(1), p = h.split('/').map(x => { try { return decodeURIComponent(x); } catch (_) { return ''; } });
  if (/^connect=[a-f0-9]{64}(&|$)/.test(h)) return { kind: 'connect', params: new URLSearchParams(h) };
  if (p[0] === 'b' && HEX.test(p[1])) return { kind: 'book', book: { sha: p[1], n: whole(p[2]), start: whole(p[3]), end: whole(p[4]) } };
  if (p[0] === 'c' && HEX.test(p[1])) return { kind: 'course', sha: p[1] };
  if (p[0] === 's' && p[1]) return { kind: 'shelf', id: p[1] };
  if (p[0] === 'q' && p[1]) return { kind: 'search', q: p.slice(1).join('/').slice(0, 180) };
  if (HEX.test(p[0]) && /^(pdf|docx|epub|txt|html)(:\d{1,10}){1,3}$/.test(p[1] || '')) return { kind: 'book', book: { sha: p[0], n: null, anchor: p[1], start: whole(p[2]), end: whole(p[3]) } };
  return { kind: 'home' };
}
function show() {
  if (!user) return;
  const r = parse();
  if (r.kind === 'connect') return put(connectView(r.params, () => { location.hash = ''; }), { name: 'connect' });
  if (home && !home.consent) return drawHome();
  if (r.kind === 'book') put(readerView(r.book), { reading: true, name: 'book' });
  else if (r.kind === 'shelf' || r.kind === 'course') {
    put(r.kind === 'shelf' ? shelfView(r.id) : courseView(r.sha), { name: r.kind });
    current.ready.catch(e => put(message(t(e.code === 'OFFLINE' ? 'needNet' : 'failed'), '', button(t('retry'), show)), { name: r.kind })); scrollTo(0, 0);
  }
  else if (r.kind === 'search') { put(searchView(r.q), { name: 'search' }); scrollTo(0, 0); }
  else { drawHome(); refresh(); }
}

// ── who is here ──
function signedOut() {
  // A computer that asked to be connected waits through the sign-in: Google's answer drops the address fragment.
  if (parse().kind === 'connect') try { sessionStorage.setItem('lib.connect', location.hash); } catch (_) {}
  user = null; home = null; etag = null; upload.stop(); offline.wipe(); tools();
  put(message(t('signIn'), '', el('a', { class: 'lib-key', href: '/api/auth/google/start?return=' + encodeURIComponent('/knowledge.html') + '&mode=login', text: t('signInButton') })), { name: 'gate' });
}
async function boot() {
  // Nothing kept on the device is shown before the account has been checked: another person may have signed in.
  const mark = offline.marked();
  if (mark) await offline.open(mark);
  const kept = mark ? await offline.home() : null;
  etag = kept?.etag || null;
  const asking = askHome().catch(e => e);
  let who;
  try { who = await me(); } catch (e) {
    // The server is restarting: it cannot say who is here, so nothing kept is shown, and the page asks again by itself.
    if (e.code === 'AWAY') { put(message(t('loading')), { name: 'gate' }); setTimeout(boot, 3000); return; }
    if (!mark || !kept) { put(message(t('needNet'), '', button(t('retry'), boot)), { name: 'gate' }); return; }
    user = mark; home = kept.home; say(t('offline')); tools(); show();
    return;
  }
  if (!who) return signedOut();
  if (who.id !== mark) { etag = null; await offline.open(who.id); }
  user = who.id;
  let answer = await asking;
  if (who.id === mark && kept && (answer === null || answer instanceof Error)) answer = answer === null ? kept.home : answer.code === 'OFFLINE' ? kept.home : answer;
  if (answer instanceof Error || !answer) {
    try { answer = await askHome(); } catch (_) { put(message(t('failed'), '', button(t('retry'), boot)), { name: 'gate' }); return; }
  }
  home = answer; tools(); offline.keepHome({ etag, home });
  if (home.consent && !home.total) offline.dropBooks();
  try { const asked = sessionStorage.getItem('lib.connect'); if (asked) { sessionStorage.removeItem('lib.connect'); history.replaceState(null, '', asked); } } catch (_) {}
  show(); flushPlaces(); upload.resume(user, { empty: !home.total });
}
// A new version waits until the reader asks for it, as in the Room and the Studio; an open book is not covered by the offer.
const sw = navigator.serviceWorker;
let version = null, moving = false;
const again = () => { if (!moving) { moving = true; location.reload(); } };
function offer() {
  if (!version?.waiting || !sw.controller) return;
  $('libUpdate').replaceChildren(el('span', { text: t('newVersion') }), button(t('update'), () => {
    if (!version.waiting) return again();
    version.waiting.postMessage({ type: 'SKIP_WAITING' }); setTimeout(again, 4000);
  }, 'lib-key'));
  $('libUpdate').hidden = false;
}
async function versions() {
  version = await sw?.getRegistration('/').catch(() => null);
  if (!version) return;
  offer();
  sw.addEventListener('controllerchange', () => { if (!$('libUpdate').hidden) again(); });
  version.addEventListener('updatefound', () => { const next = version.installing; next?.addEventListener('statechange', offer); });
}
document.addEventListener('lib-signed-out', signedOut);
addEventListener('hashchange', show);
addEventListener('online', () => { if (user) { refresh(); flushPlaces(); } });
addEventListener('offline', () => { if (user) say(t('offline')); });
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  version?.update().catch(() => {});
  if (!user) return;
  try { const who = await me(); if (who?.id !== user) location.reload(); else if (shown === 'home') refresh(); } catch (_) {}
});
addEventListener('pageshow', e => { if (e.persisted) { main.replaceChildren(); location.reload(); } });
boot(); versions();
