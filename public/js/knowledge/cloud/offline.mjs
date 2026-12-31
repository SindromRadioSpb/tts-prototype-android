// The last five books and the home screen, kept on this device for one person only.
// The mark in localStorage names whose copy it is; app-nav.js and cloud-sync.js remove it when somebody else signs in.
const MARK = 'lp.library.user', KEEP = 5;
let db = null, owner = null;
const ask = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const safe = fn => async (...a) => { try { return db ? await fn(...a) : null; } catch (_) { return null; } };
export function marked() { try { return localStorage.getItem(MARK); } catch (_) { return null; } }
const drop = user => new Promise(ok => { const r = indexedDB.deleteDatabase('lp-library-' + user); r.onsuccess = r.onerror = r.onblocked = () => ok(); });

export async function wipe(except) {
  const user = marked();
  if (!user || user === except) return;
  db?.close(); db = null; owner = null;
  try { localStorage.removeItem(MARK); await drop(user); } catch (_) {}
}
export async function open(user) {
  if (owner === user && db) return;
  await wipe(user);
  try {
    localStorage.setItem(MARK, user);
    const r = indexedDB.open('lp-library-' + user, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('one'); r.result.createObjectStore('books'); r.result.createObjectStore('leaves'); r.result.createObjectStore('places'); };
    db = await ask(r); owner = user;
    db.onversionchange = () => { db?.close(); db = null; };
  } catch (_) { db = null; }
}
// Everything has been removed from the account: nothing of it stays here, and the folder is not looked at again.
export async function reset() { const user = owner; await wipe(); if (user) await open(user); }
const store = (name, mode = 'readonly') => db.transaction(name, mode).objectStore(name);
const range = sha => IDBKeyRange.bound([sha, 0], [sha, 1e9]);

export const home = safe(() => ask(store('one').get('home')));
export const keepHome = safe(value => ask(store('one', 'readwrite').put(value, 'home')));
// The folder chosen on this computer and small marks of the upload.
export const setting = safe(key => ask(store('one').get('set-' + key)));
export const keepSetting = safe((key, value) => ask(store('one', 'readwrite').put(value, 'set-' + key)));
export const book = safe(sha => ask(store('books').get(sha)));
export const leaf = safe((sha, i) => ask(store('leaves').get([sha, i])));
export const leafKeys = safe(sha => ask(store('leaves').getAllKeys(range(sha))));
export const keepBook = safe(async (sha, detail, version) => {
  const before = await book(sha);
  if (before && before.version !== version) await ask(store('leaves', 'readwrite').delete(range(sha)));
  await ask(store('books', 'readwrite').put({ detail, version, at: Date.now() }, sha));
  const keys = await ask(store('books').getAllKeys()), all = await Promise.all(keys.map(async k => [k, (await book(k))?.at || 0]));
  for (const [old] of all.sort((a, b) => b[1] - a[1]).slice(KEEP)) { await ask(store('books', 'readwrite').delete(old)); await ask(store('leaves', 'readwrite').delete(range(old))); }
});
export const dropBook = safe(async sha => { for (const name of ['books', 'places']) await ask(store(name, 'readwrite').delete(sha)); await ask(store('leaves', 'readwrite').delete(range(sha))); });
export const dropBooks = safe(async () => { for (const name of ['books', 'leaves']) await ask(store(name, 'readwrite').clear()); });
export const keepLeaves = safe((sha, leaves) => new Promise((ok, no) => {
  const tx = db.transaction('leaves', 'readwrite'), s = tx.objectStore('leaves');
  for (const l of leaves) s.put(l, [sha, l.i]);
  tx.oncomplete = () => ok(true); tx.onerror = tx.onabort = () => no(tx.error);
}));
// Places read without a network wait here with the time they were read.
export const keepPlace = safe((sha, place) => ask(store('places', 'readwrite').put(place, sha)));
export const place = safe(sha => ask(store('places').get(sha)));
export const placeSent = safe(async (sha, sent) => {
  const kept = await book(sha);   // without a network the book opens where it was read last
  if (kept && !(kept.detail.place.at > sent.at)) await ask(store('books', 'readwrite').put({ ...kept, detail: { ...kept.detail, place: sent } }, sha));
  if ((await place(sha))?.at === sent.at) await ask(store('places', 'readwrite').delete(sha));
});
export const places = safe(async () => { const keys = await ask(store('places').getAllKeys()); return Promise.all(keys.map(async k => [k, await place(k)])); });
