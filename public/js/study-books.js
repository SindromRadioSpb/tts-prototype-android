// Study books of «Моя библиотека»: the finished parts live on the server and open here as ordinary lessons.
// Reading place, notes and bookmarks go both ways; what was done without a network waits for the next time.
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StudyBooks = api.create();
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  var KEY = /^studybook:([\w-]{1,80})$/, STATE = 'lp.study.', LIST = 'lp.studybooks.list', WHO = 'lp.studybooks.who', HOME = '/api/me/library', BASE = HOME + '/study';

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

    async function call(method, url, body, base, limit) {
      for (var attempt = 0; ; attempt++) {
        if (method !== 'GET' && !csrf) csrf = ((await (await fetchIt('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })).json()) || {}).csrf || '';
        var r = await fetchIt((base || BASE) + url, { method: method, credentials: 'same-origin', cache: 'no-store', signal: limit && root.AbortSignal && root.AbortSignal.timeout ? root.AbortSignal.timeout(limit) : undefined,
          headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-LP-CSRF': csrf }, body: body ? JSON.stringify(body) : undefined });
        if (r.status === 403 && method !== 'GET' && !attempt) { csrf = ''; continue; }
        var j = await r.json().catch(function () { return null; });
        if (r.ok && j) return j;
        throw Object.assign(new Error(j && j.error || 'HTTP_' + r.status), { status: r.status });
      }
    }

    // Whose books these are: the last person the server has named here. Parts of anybody else stay closed.
    var who = function () { return get(WHO); };
    var mine = function (study) { return !!study && !!study.owner && study.owner === who(); };
    function forget() { try { store.removeItem(LIST); store.removeItem(WHO); } catch (_) {} }
    var refused = function (e) { return e.status === 401 || e.status === 403 || e.status === 404; };

    // Without a network: the list as it was last seen here, and the parts already on this device.
    async function list() {
      try { var got = await call('GET', ''); set(WHO, got.owner); set(LIST, got.books); flush(); return { ok: true, books: got.books }; }
      catch (e) {
        if (refused(e)) { forget(); return { ok: true, books: [] }; }
        return { ok: false, books: get(LIST) || [] };
      }
    }
    var remembered = function () { return get(LIST) || []; };
    // ★ and tags: the same marks as in «Моя библиотека». Only the server sets them; the remembered list follows its answer.
    async function setTag(sha, label, on) {
      var r = await call('PUT', '/books/' + sha + '/tags', { label: label, on: !!on }, HOME), books = remembered();
      books.forEach(function (b) { if (b.sha === sha) { b.star = r.star; b.tags = r.tags; } });
      set(LIST, books);
      return books;
    }
    async function allTags() { return (await call('GET', '/tags', null, HOME)).tags.map(function (x) { return x.label; }); }
    async function contents(sha) {
      var here = new Set((await onDevice(sha)).map(function (p) { return p.orderId; }));
      try {
        var course = (await call('GET', '/' + sha)).course;
        course.parts.forEach(function (p) { p.here = here.has(p.orderId); });
        return Object.assign({ ok: true }, course);
      } catch (e) {
        var parts = refused(e) ? [] : await onDevice(sha), b = remembered().find(function (x) { return x.sha === sha; }) || {};
        return { ok: false, status: b.status || 'none', title: b.titleRu || b.title || '', author: b.authorRu || '', percent: b.percent, waiting: [], skipped: [], reading: b.reading || null, star: b.star, tags: b.tags, parts: parts };
      }
    }
    async function onDevice(sha) {
      if (!D()) return [];
      var rows = await D().dbQuery("SELECT t.title,t.text_key,json_extract(t.source_meta_json,'$.knowledge.physical') page,json_extract(t.source_meta_json,'$.study_book.chapter') chapter,"
        + "(SELECT COUNT(*) FROM sentences s WHERE s.text_id=t.id) n FROM texts t WHERE t.text_key LIKE 'studybook:%' AND json_extract(t.source_meta_json,'$.study_book.sha256')=? AND json_extract(t.source_meta_json,'$.study_book.owner')=? ORDER BY page,t.created_at", [sha, who()]);
      return rows.map(function (r, i) { return { orderId: KEY.exec(r.text_key)[1], number: i + 1, status: 'ready', title: r.title, chapter: r.chapter, from: r.page, to: null, rows: r.n, progress: 0, here: true }; });
    }

    async function localIdOf(orderId) {
      var rows = await D().dbQuery("SELECT id,title,json_extract(source_meta_json,'$.study_book.owner') owner,json_extract(source_meta_json,'$.study_book.tag') tag FROM texts WHERE text_key=?", ['studybook:' + orderId]);
      return rows && rows[0] ? { localId: rows[0].id, title: rows[0].title, owner: rows[0].owner, tag: rows[0].tag } : null;
    }
    // The parts on this device that belong to another person.
    async function others() {
      if (!D()) return [];
      return (await D().dbQuery("SELECT id FROM texts WHERE text_key LIKE 'studybook:%' AND json_extract(source_meta_json,'$.study_book.owner') IS NOT ?", [who()])).map(function (r) { return String(r.id); });
    }
    // What is on the device opens at once; a corrected edition comes through sync() and renew().
    function ensurePart(orderId) {
      return inTurn('part ' + orderId, async function () {
        var here = await localIdOf(orderId), give = function (p) { return { localId: p.localId, title: p.title }; };
        if (mine(here)) return give(here);
        var bundle = await call('GET', '/parts/' + encodeURIComponent(orderId));
        set(WHO, bundle.library.texts[0].source_meta.study_book.owner);
        if (!here) await D().importBundle(bundle, { mode: 'skip' });
        here = await localIdOf(orderId);
        if (!here) throw new Error('STUDY_PART_NOT_SAVED');
        return give(here);
      });
    }
    // The next two finished parts come quietly, so that reading goes on without a network.
    async function ahead(sha, orderId) {
      try {
        var parts = (await call('GET', '/' + sha)).course.parts, at = parts.findIndex(function (p) { return p.orderId === orderId; });
        var next = parts.slice(at + 1).filter(function (p) { return p.status === 'ready'; }).slice(0, 2);
        for (var i = 0; at >= 0 && i < next.length; i++) {
          await ensurePart(next[i].orderId);
          var has = await localIdOf(next[i].orderId);
          if (has && has.tag && next[i].tag && has.tag !== next[i].tag && (await sync(next[i].orderId)).stale) await renew(next[i].orderId);
        }
      } catch (_) {}
    }

    // ---- place, notes and bookmarks ----
    // One note of a row goes to the server: the one that already does, else the newest. The others stay on the device.
    async function marksHere(textId, rows, ids) {
      var at = new Map(rows.map(function (r) { return [String(r.id), Number(r.order_index)]; })), out = {}, when = {}, notes = {};
      (await D().listBookmarks(textId)).forEach(function (b) { if (at.has(String(b.sentence_id))) { var k = at.get(String(b.sentence_id)) + ':bookmark'; out[k] = ''; when[k] = b.created_at; } });
      (await D().listNotes(textId)).forEach(function (n) {
        if (!at.has(String(n.sentence_id))) return;
        var k = at.get(String(n.sentence_id)) + ':note';
        if (!(k in out) || n.id === ids[k]) { out[k] = n.note || ''; when[k] = n.updated_at; notes[k] = n.id; }
      });
      return { out: out, when: when, notes: notes };
    }
    // Each mark by itself: what changed here goes out unless it was changed later elsewhere.
    function toSend(mine, when, base, gone, marks) {
      var there = new Map(marks.map(function (m) { return [m.row + ':' + m.kind, m]; })), out = [];
      new Set(Object.keys(mine).concat(Object.keys(base))).forEach(function (k) {
        var m = there.get(k), theirs = m && !m.deleted ? m.body : undefined, p = k.split(':'), at = (k in mine ? when[k] : gone[k]) || now();
        if (mine[k] === base[k] || mine[k] === theirs) return;
        if (m && !(Date.parse(m.at) < Date.parse(at))) {
          if (theirs !== base[k]) return;
          at = new Date(Date.parse(m.at) + 1).toISOString();   // untouched there: this change follows it whatever the clocks say
        }
        out.push({ row: Number(p[0]), kind: p[1], body: mine[k] || '', at: at, deleted: !(k in mine) });
      });
      return out;
    }
    function sync(orderId) {
      return inTurn('sync ' + orderId, async function () {
        var key = STATE + orderId, here = D() && await localIdOf(orderId);
        if (!mine(here)) return { ok: false };
        var id = here.localId, rows = await D().dbQuery('SELECT id,order_index,he_plain,ru FROM sentences WHERE text_id=? ORDER BY order_index', [id]);
        // A part loaded anew knows nothing yet: its emptiness is not a deletion.
        var known = get(key);
        if (!known || known.text !== id) known = { base: {} };
        var base = known.base, ids = known.ids || {}, seen = await marksHere(id, rows, ids), own = seen.out, gone = {};
        // The moment of a deletion is kept from the first time it is noticed, with or without a network.
        Object.keys(base).forEach(function (k) { if (!(k in own)) gone[k] = known.gone && known.gone[k] || known.touched || now(); });
        var url = '/parts/' + encodeURIComponent(orderId), place = known.place, got;
        try {
          got = await call('GET', url + '/marks');
          var stale = !!here.tag && !!got.tag && got.tag !== here.tag, out = toSend(own, seen.when, base, gone, stale ? [] : got.marks);
          for (var i = 0; i < out.length; i += 1000) await call('PUT', url + '/marks', { tag: here.tag, marks: out.slice(i, i + 1000) });
          if (place) await call('PUT', url + '/place', Object.assign({ tag: here.tag }, place));
          if (stale) {
            // Rows are counted differently there: what was done here has gone with the mark of this edition, the rest waits for renew().
            var more = (get(key) || {}).place, later = more && (!place || more.at !== place.at) ? more : null;
            set(key, { text: id, base: own, ids: seen.notes, place: later, waits: !!later });
            if (root.dispatchEvent && root.CustomEvent) root.dispatchEvent(new root.CustomEvent('study-part-corrected', { detail: { orderId: orderId } }));
            return { ok: true, stale: true };
          }
          if (out.length || place) got = await call('GET', url + '/marks');
        } catch (e) {
          var latest = get(key) || {};
          set(key, { text: id, base: base, ids: ids, gone: gone, place: latest.text === id && latest.place || place || null, waits: e.status !== 404 });
          return { ok: false };
        }
        var theirs = {}, fresh = await marksHere(id, rows, ids), after = fresh.out, notes = fresh.notes, changed = false;
        got.marks.forEach(function (m) { if (!m.deleted) theirs[m.row + ':' + m.kind] = m.kind === 'note' ? m.body : ''; });
        applying.add(id);
        try {
          var keys = new Set(Object.keys(after).concat(Object.keys(theirs)));
          for (var k of keys) {
            if (after[k] === theirs[k] || after[k] !== own[k]) continue;   // edited while the answer was on its way: goes out next time
            var p = k.split(':'), row = rows.find(function (r) { return Number(r.order_index) === Number(p[0]); });
            if (!row) continue;
            changed = true;
            if (p[1] === 'note') {
              if (!(k in theirs)) { await D().deleteNoteById(notes[k]); delete notes[k]; }
              else if (notes[k]) await D().updateNote(notes[k], { body: theirs[k] });
              else notes[k] = (await D().createNote({ target_kind: 'sentence', target_id: row.id, text_id: id, note_type: 'free', body: theirs[k] })).id;
            }
            else await (k in theirs ? D().addBookmark({ text_id: id, text_key: 'studybook:' + orderId, sentence_id: row.id, order_index: row.order_index, title: here.title,
              snippet: (row.he_plain + (row.ru ? ' · ' + row.ru : '')).slice(0, 200) }) : D().removeBookmark(id, row.id));
          }
          var last = (get(key) || {}).place, newer = last && (!place || last.at !== place.at) ? last : null;
          if (got.place && got.place.row > 0 && !newer) {
            var read = await D().getProgress(id);
            if (!read || !read.updated_at || read.updated_at < got.place.at) {
              await D().dbRun('INSERT INTO text_progress(text_id,last_row_idx,updated_at) VALUES(?,?,?) ON CONFLICT(text_id) DO UPDATE SET last_row_idx=excluded.last_row_idx,updated_at=excluded.updated_at',
                [id, got.place.row - 1, got.place.at]);
            }
          }
        } finally { applying.delete(id); }
        ids = {};
        Object.keys(theirs).forEach(function (k) { if (notes[k]) ids[k] = notes[k]; });
        set(key, { text: id, base: theirs, ids: ids, place: newer, waits: !!newer });
        return { ok: true, changed: changed };
      });
    }
    // The corrected edition takes the place of the copy here: never under a reader that is open.
    function renew(orderId) {
      return inTurn('sync ' + orderId, async function () {
        var key = STATE + orderId, here = await localIdOf(orderId);
        if (!mine(here) || !here.tag) return false;
        var id = here.localId, bundle = await call('GET', '/parts/' + encodeURIComponent(orderId) + '?from=' + here.tag, null, null, 8000), map = bundle.map;
        if (!map) return false;
        var known = get(key), base = {}, ids = {};
        applying.add(id);
        try {
          await D().reviseStudyText(id, bundle, map);
          if (known && known.text === id) {
            for (var k of Object.keys(known.base)) {
              var p = k.split(':'), to = map[Number(p[0])] + ':' + p[1], note = (known.ids || {})[k];
              // Notes of rows that are one now: the server has them joined, one note here takes the whole.
              if (to in base) { if (note) await D().deleteNoteById(note); continue; }
              base[to] = known.base[k]; if (note) ids[to] = note;
            }
            var at = known.place;
            set(key, { text: id, base: base, ids: ids, place: at && at.row > 0 ? { row: map[Math.min(at.row, map.length) - 1] + 1, rows: bundle.library.texts[0].rows.length, at: at.at } : null, waits: !!at });
          }
          orders.delete(id);
        } finally { applying.delete(id); }
        return true;
      });
    }
    // «Исправить урок»: what is wrong goes to dot; the part stays as it is until the answer.
    async function fix(method, orderId, tail, body) { return call(method, '/parts/' + encodeURIComponent(orderId) + '/fix' + tail, body); }
    async function askFix(orderId, about) { var here = D() && await localIdOf(orderId); return fix('POST', orderId, '', Object.assign({}, about, here && here.tag ? { tag: here.tag } : {})); }
    // The part as it should be opened: with the marks of other devices and in its newest edition, but never late.
    async function fresh(orderId, limit) {
      var part = await ensurePart(orderId), got = await Promise.race([sync(orderId).catch(function () { return null; }), new Promise(function (r) { setTimeout(r, limit || 2500); })]);
      if (got && got.stale) try { if (await renew(orderId)) { await sync(orderId); part = await ensurePart(orderId); } } catch (e) { console.warn('[study-books] the corrected edition has not come:', e && e.message); }
      return part;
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
        s.touched = now(); s.waits = true; set(key, s);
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
    return { list: list, remembered: remembered, setTag: setTag, allTags: allTags, contents: contents, ensurePart: ensurePart, ahead: ahead, fresh: fresh, renew: renew, askFix: askFix, dropFix: function (o) { return fix('DELETE', o, ''); }, swapFix: function (o) { return fix('POST', o, '/swap'); }, sync: sync, touched: touched, flush: flush,
      mine: mine, others: others, known: function () { return !!who(); }, forget: forget,
      orderOf: function (key) { var m = KEY.exec(key || ''); return m ? m[1] : null; } };
  }
  return { create: create };
});
