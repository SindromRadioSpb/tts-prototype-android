// Ф1.1 докачка распознавания (spec 2026-12-15-transcribe-f1-studio-words-design.md §3.4): готовые окна
// длинной записи переживают отказ Google и перезагрузку страницы. Запись — по ключу
// {движок, sha256 файла, длительность, план окон}; 7 дней, не больше 5 незавершённых записей.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TranscribeResumeStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TTL_MS = 7 * 24 * 3600 * 1000;
  var MAX_ENTRIES = 5;

  function resumeKey(meta) {
    var plan = (meta.plan || []).map(function (w) { return Math.round(w.startSec * 1000) + '-' + Math.round(w.endSec * 1000); }).join(',');
    return [meta.engine, meta.sha256, Math.round(Number(meta.durationSec) * 1000), plan].join('|');
  }

  // backend: { get(key), put(entry), remove(key), all() } — Promise-based; entry.key is the key.
  function memoryBackend() {
    var map = new Map();
    return {
      get: async function (k) { return map.has(k) ? JSON.parse(JSON.stringify(map.get(k))) : null; },
      put: async function (e) { map.set(e.key, JSON.parse(JSON.stringify(e))); },
      remove: async function (k) { map.delete(k); },
      all: async function () { return Array.from(map.values()); },
    };
  }

  function idbBackend(idb) {
    var DB = 'linguistpro-transcribe-resume', STORE = 'entries';
    var opened = null;
    function open() {
      if (!opened) opened = new Promise(function (resolve, reject) {
        var req = (idb || indexedDB).open(DB, 1);
        req.onupgradeneeded = function () { req.result.createObjectStore(STORE, { keyPath: 'key' }); };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { opened = null; reject(req.error); };
      });
      return opened;
    }
    function run(mode, fn) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
          tx.oncomplete = function () { resolve(req && req.result); };
          tx.onerror = tx.onabort = function () { reject(tx.error); };
        });
      });
    }
    return {
      get: function (k) { return run('readonly', function (s) { return s.get(k); }).then(function (r) { return r || null; }); },
      put: function (e) { return run('readwrite', function (s) { return s.put(e); }); },
      remove: function (k) { return run('readwrite', function (s) { return s.delete(k); }); },
      all: function () { return run('readonly', function (s) { return s.getAll(); }).then(function (r) { return r || []; }); },
    };
  }

  function createStore(backend, opts) {
    var now = (opts && opts.now) || function () { return Date.now(); };
    async function fresh(entry) {
      if (!entry) return null;
      if (now() - entry.updatedAt > TTL_MS) { await backend.remove(entry.key); return null; }
      return entry;
    }
    return {
      get: async function (key) {
        var e = await fresh(await backend.get(key));
        if (!e) return null;
        var done = e.windows.filter(function (w) { return w && Array.isArray(w.words); }).length;
        return { key: e.key, name: e.name, windowCount: e.windows.length, done: done, windows: e.windows, updatedAt: e.updatedAt };
      },
      putWindow: async function (key, meta, index, win) {
        var e = await fresh(await backend.get(key));
        if (!e) e = { key: key, name: meta.name || '', windows: (meta.plan || []).map(function () { return null; }) };
        e.windows[index] = { words: win.words };
        e.updatedAt = now();
        await backend.put(e);
        var rest = (await backend.all()).filter(function (x) { return x.key !== key; })
          .sort(function (a, b) { return b.updatedAt - a.updatedAt; });
        for (var i = MAX_ENTRIES - 1; i < rest.length; i++) await backend.remove(rest[i].key);
      },
      // Незавершённые записи (для подсказки «можно продолжить» до хэширования файла).
      list: async function () {
        var out = [];
        var all = await backend.all();
        for (var i = 0; i < all.length; i++) {
          var e = await fresh(all[i]);
          if (e) out.push({ key: e.key, name: e.name, windowCount: e.windows.length, done: e.windows.filter(function (w) { return w && Array.isArray(w.words); }).length, updatedAt: e.updatedAt });
        }
        return out;
      },
      clear: function (key) { return backend.remove(key); },
    };
  }

  // Та же запись (имя + длительность) до того, как файл захэширован; окончательно решает resumeKey при запуске.
  function matchesFile(entry, name, durationSec) {
    var ms = String(Math.round(Number(durationSec) * 1000));
    return !!entry && entry.name === name && String(entry.key).split('|')[2] === ms;
  }

  return { matchesFile: matchesFile, resumeKey: resumeKey, createStore: createStore, memoryBackend: memoryBackend, idbBackend: idbBackend, TTL_MS: TTL_MS, MAX_ENTRIES: MAX_ENTRIES };
});
