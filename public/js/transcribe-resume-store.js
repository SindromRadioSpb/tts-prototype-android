// Ф1.1 докачка распознавания (spec 2026-12-15-transcribe-f1-studio-words-design.md §3.4): готовые окна
// длинной записи переживают отказ Google и перезагрузку страницы. Запись — по ключу
// {движок, sha256 файла, длительность, план окон}; 7 дней, не больше 5 записей, включая недавно завершённые.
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

  // update(key, fn) reads and replaces/removes an entry in a single transaction.
  function memoryBackend() {
    var map = new Map();
    function copy(e) { return e == null ? null : JSON.parse(JSON.stringify(e)); }
    return {
      update: async function (k, fn) {
        var next = fn(copy(map.get(k)));
        if (next == null) map.delete(k); else map.set(k, copy(next));
        return copy(next);
      },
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
      update: function (k, fn) {
        return open().then(function (db) {
          return new Promise(function (resolve, reject) {
            var tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE);
            var req = store.get(k), next, error;
            req.onsuccess = function () {
              try {
                next = fn(req.result || null);
                if (next == null) store.delete(k); else store.put(next);
              } catch (e) { error = e; tx.abort(); }
            };
            tx.oncomplete = function () { resolve(next); };
            tx.onerror = tx.onabort = function () { reject(error || tx.error); };
          });
        });
      },
      get: function (k) { return run('readonly', function (s) { return s.get(k); }).then(function (r) { return r || null; }); },
      put: function (e) { return run('readwrite', function (s) { return s.put(e); }); },
      remove: function (k) { return run('readwrite', function (s) { return s.delete(k); }); },
      all: function () { return run('readonly', function (s) { return s.getAll(); }).then(function (r) { return r || []; }); },
    };
  }

  function createStore(backend, opts) {
    var now = (opts && opts.now) || function () { return Date.now(); };
    function fresh(entry) {
      return entry && now() - entry.updatedAt <= TTL_MS ? entry : null;
    }
    function count(entry) {
      return entry.windows.filter(function (w) { return w && Array.isArray(w.words); }).length;
    }
    return {
      get: async function (key) {
        var e = fresh(await backend.get(key));
        if (!e) return null;
        var done = count(e);
        return { key: e.key, name: e.name, windowCount: e.windows.length, done: done, windows: e.windows, updatedAt: e.updatedAt };
      },
      putWindow: async function (key, meta, index, win) {
        var e = await backend.update(key, function (prev) {
          var entry = fresh(prev) || { key: key, name: meta.name || '', windows: (meta.plan || []).map(function () { return null; }) };
          entry.windows[index] = { words: win.words };
          entry.updatedAt = now();
          return entry;
        });
        // Pruning is best effort: its failure cannot turn an already committed window into a false failure.
        try {
          var rest = (await backend.all()).filter(function (x) { return x.key !== key; })
            .sort(function (a, b) { return b.updatedAt - a.updatedAt; });
          for (var i = 0; i < rest.length; i++) {
            var old = rest[i];
            if (i >= MAX_ENTRIES - 1 || !fresh(old)) {
              await backend.update(old.key, function (current) {
                return current && current.updatedAt === old.updatedAt ? null : current;
              });
            }
          }
        } catch (_) {}
        return count(e);
      },
      // Кеш для подсказки о докачке или повторном использовании до хэширования файла.
      list: async function () {
        var out = [];
        var all = await backend.all();
        for (var i = 0; i < all.length; i++) {
          var e = fresh(all[i]);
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
