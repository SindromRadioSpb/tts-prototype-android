// Study books of «Моя библиотека»: the finished parts live on the server and open here as ordinary lessons.
// Reading place, notes and bookmarks go both ways; what was done without a network waits for the next time.
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StudyBooks = api.create();
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  var KEY = /^studybook:([\w-]{1,80})$/, STATE = 'lp.study.', LIST = 'lp.studybooks.list', BASE = '/api/me/library/study';

  function create(opts) {
    opts = opts || {};
    var wait = opts.wait == null ? 1500 : opts.wait, csrf = '', chains = new Map(), timers = new Map(), orders = new Map(), applying = new Set();
    var fetchIt = opts.fetch || function () { return root.fetch.apply(root, arguments); };
    var store = opts.storage || (function () { try { return root.localStorage; } catch (_) { return null; } })();
    // The page's own database, already opened by the page.
    var D = function () { return opts.db || root.__localDB || null; };
    var now = opts.now || function () { return new Date().toISOString(); };
    function get(k) { try { return JSON.parse(store.getItem(k)) || null; } catch (_) { return null; } }
    function set(k, v) { try { store.setItem(k, JSON.stringify(v)); } catch (_) {} }

    async function call(method, url, body) {
      for (var attempt = 0; ; attempt++) {
        if (method !== 'GET' && !csrf) csrf = ((await (await fetchIt('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })).json()) || {}).csrf || '';
        var r = await fetchIt(BASE + url, { method: method, credentials: 'same-origin', cache: 'no-store',
          headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-LP-CSRF': csrf }, body: body ? JSON.stringify(body) : undefined });
        if (r.status === 403 && method !== 'GET' && !attempt) { csrf = ''; continue; }
        var j = await r.json().catch(function () { return null; });
        if (r.ok && j) return j;
        throw Object.assign(new Error(j && j.error || 'HTTP_' + r.status), { status: r.status });
      }
    }

    // Without a network: the list as it was last seen here, and the parts already on this device.
    async function list() {
      try { var books = (await call('GET', '')).books; set(LIST, books); flush(); return { ok: true, books: books }; }
      catch (e) {
        if (e.status === 401 || e.status === 404) { set(LIST, []); return { ok: true, books: [] }; }
        return { ok: false, books: get(LIST) || [] };
      }
    }
    var remembered = function () { return get(LIST) || []; };
    async function contents(sha) {
      var here = new Set((await onDevice(sha)).map(function (p) { return p.orderId; }));
      try {
        var course = (await call('GET', '/' + sha)).course;
        course.parts.forEach(function (p) { p.here = here.has(p.orderId); });
        return Object.assign({ ok: true }, course);
      } catch (_) {
        var parts = await onDevice(sha), b = remembered().find(function (x) { return x.sha === sha; }) || {};
        return { ok: false, status: b.status || 'none', title: b.titleRu || b.title || '', author: b.authorRu || '', percent: b.percent, waiting: [], skipped: [], reading: b.reading || null, parts: parts };
      }
    }
    async function onDevice(sha) {
      if (!D()) return [];
      var rows = await D().dbQuery("SELECT t.title,t.text_key,json_extract(t.source_meta_json,'$.knowledge.physical') page,json_extract(t.source_meta_json,'$.study_book.chapter') chapter,"
        + "(SELECT COUNT(*) FROM sentences s WHERE s.text_id=t.id) n FROM texts t WHERE t.text_key LIKE 'studybook:%' AND json_extract(t.source_meta_json,'$.study_book.sha256')=? ORDER BY page,t.created_at", [sha]);
      return rows.map(function (r, i) { return { orderId: KEY.exec(r.text_key)[1], number: i + 1, status: 'ready', title: r.title, chapter: r.chapter, from: r.page, to: null, rows: r.n, progress: 0, here: true }; });
    }

    async function localIdOf(orderId) {
      var rows = await D().dbQuery('SELECT id,title FROM texts WHERE text_key=?', ['studybook:' + orderId]);
      return rows && rows[0] ? { localId: rows[0].id, title: rows[0].title } : null;
    }
    // A finished part never changes: what is on the device is not asked for again.
    function ensurePart(orderId) {
      return inTurn('part ' + orderId, async function () {
        var here = await localIdOf(orderId);
        if (here) return here;
        var bundle = await call('GET', '/parts/' + encodeURIComponent(orderId));
        await D().importBundle(bundle, { mode: 'skip' });
        here = await localIdOf(orderId);
        if (!here) throw new Error('STUDY_PART_NOT_SAVED');
        return here;
      });
    }
    // The next two finished parts come quietly, so that reading goes on without a network.
    async function ahead(sha, orderId) {
      try {
        var parts = (await call('GET', '/' + sha)).course.parts, at = parts.findIndex(function (p) { return p.orderId === orderId; });
        var next = parts.slice(at + 1).filter(function (p) { return p.status === 'ready'; }).slice(0, 2);
        for (var i = 0; at >= 0 && i < next.length; i++) await ensurePart(next[i].orderId);
      } catch (_) {}
    }

    // ---- place, notes and bookmarks ----
    async function marksHere(textId, rows) {
      var at = new Map(rows.map(function (r) { return [String(r.id), Number(r.order_index)]; })), out = {};
      (await D().listBookmarks(textId)).forEach(function (b) { if (at.has(String(b.sentence_id))) out[at.get(String(b.sentence_id)) + ':bookmark'] = ''; });
      (await D().listNotes(textId)).slice().reverse().forEach(function (n) { if (at.has(String(n.sentence_id))) out[at.get(String(n.sentence_id)) + ':note'] = n.note || ''; });
      return out;
    }
    function sync(orderId) {
      return inTurn('sync ' + orderId, async function () {
        var key = STATE + orderId, here = D() && await localIdOf(orderId);
        if (!here) return { ok: false };
        var id = here.localId, rows = await D().dbQuery('SELECT id,order_index,he_plain,ru FROM sentences WHERE text_id=? ORDER BY order_index', [id]);
        // A part loaded anew knows nothing yet: its emptiness is not a deletion.
        var known = get(key), base = known && known.text === id ? known.base : {}, mine = await marksHere(id, rows), at = now(), out = [];
        new Set(Object.keys(mine).concat(Object.keys(base))).forEach(function (k) {
          if (mine[k] === base[k]) return;
          var p = k.split(':'); out.push({ row: Number(p[0]), kind: p[1], body: mine[k] || '', at: at, deleted: !(k in mine) });
        });
        var url = '/parts/' + encodeURIComponent(orderId), place = known && known.text === id && known.place, got;
        try {
          for (var i = 0; i < out.length; i += 1000) await call('PUT', url + '/marks', { marks: out.slice(i, i + 1000) });
          if (place) await call('PUT', url + '/place', place);
          got = await call('GET', url + '/marks');
        } catch (e) {
          set(key, { text: id, base: base, place: place || null, waits: e.status !== 404 });
          return { ok: false };
        }
        var theirs = {}, after = await marksHere(id, rows), changed = false;
        got.marks.forEach(function (m) { if (!m.deleted) theirs[m.row + ':' + m.kind] = m.kind === 'note' ? m.body : ''; });
        applying.add(id);
        try {
          var keys = new Set(Object.keys(after).concat(Object.keys(theirs)));
          for (var k of keys) {
            if (after[k] === theirs[k] || after[k] !== mine[k]) continue;   // edited while the answer was on its way: goes out next time
            var p = k.split(':'), row = rows.find(function (r) { return Number(r.order_index) === Number(p[0]); });
            if (!row) continue;
            changed = true;
            if (p[1] === 'note') await (k in theirs ? D().upsertNote(id, row.id, theirs[k]) : D().deleteNote(id, row.id));
            else await (k in theirs ? D().addBookmark({ text_id: id, text_key: 'studybook:' + orderId, sentence_id: row.id, order_index: row.order_index, title: here.title,
              snippet: (row.he_plain + (row.ru ? ' · ' + row.ru : '')).slice(0, 200) }) : D().removeBookmark(id, row.id));
          }
          var last = (get(key) || {}).place, newer = last && (!place || last.at !== place.at) ? last : null;
          if (got.place && got.place.row > 0 && !newer) {
            var own = await D().getProgress(id);
            if (!own || !own.updated_at || own.updated_at < got.place.at) {
              await D().dbRun('INSERT INTO text_progress(text_id,last_row_idx,updated_at) VALUES(?,?,?) ON CONFLICT(text_id) DO UPDATE SET last_row_idx=excluded.last_row_idx,updated_at=excluded.updated_at',
                [id, got.place.row - 1, got.place.at]);
            }
          }
        } finally { applying.delete(id); }
        set(key, { text: id, base: theirs, place: newer, waits: !!newer });
        return { ok: true, changed: changed };
      });
    }
    function inTurn(name, work) {
      var run = (chains.get(name) || Promise.resolve()).catch(function () {}).then(work);
      chains.set(name, run);
      return run.finally(function () { if (chains.get(name) === run) chains.delete(name); });
    }
    // Called by the device database after a note, a bookmark or the reading place was written.
    async function touched(textId, idx) {
      try {
        var id = String(textId);
        if (!D() || applying.has(id)) return;
        if (!orders.has(id)) {
          var rows = await D().dbQuery("SELECT text_key,(SELECT COUNT(*) FROM sentences s WHERE s.text_id=t.id) n FROM texts t WHERE id=?", [id]), m = rows[0] && KEY.exec(rows[0].text_key || '');
          orders.set(id, m ? { order: m[1], rows: rows[0].n } : null);
        }
        var o = orders.get(id);
        if (!o) return;
        var key = STATE + o.order, s = get(key);
        if (!s || s.text !== id) s = { text: id, base: {}, place: null };
        if (Number.isInteger(idx) && idx >= 0) s.place = { row: Math.min(idx + 1, o.rows), rows: o.rows, at: now() };
        s.waits = true; set(key, s);
        clearTimeout(timers.get(o.order));
        timers.set(o.order, setTimeout(function () { timers.delete(o.order); sync(o.order).catch(function () {}); }, wait));
      } catch (_) {}
    }
    // What waited for the network goes out.
    async function flush() {
      if (!D() || !store) return;
      var keys = [];
      for (var i = 0; i < store.length; i++) if (String(store.key(i)).startsWith(STATE)) keys.push(store.key(i));
      for (var k of keys) if ((get(k) || {}).waits) await sync(k.slice(STATE.length)).catch(function () {});
    }
    if (root.addEventListener && !opts.fetch) root.addEventListener('online', flush);
    return { list: list, remembered: remembered, contents: contents, ensurePart: ensurePart, ahead: ahead, sync: sync, touched: touched, flush: flush,
      orderOf: function (key) { var m = KEY.exec(key || ''); return m ? m[1] : null; } };
  }
  return { create: create };
});
