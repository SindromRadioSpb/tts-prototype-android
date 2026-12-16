// public/js/personal-corrections.js — dot's corrections of the owner's personal materials reach the owner's device
// (live corpora phase 4, plan docs/superpowers/plans/2026-12-02-live-corpora-p4-personal.md; the layer: 3.11.944).
//
// The server only journals a change (status pending); this device applies it right after its regular cloud sync,
// when its copy is current, and the next sync carries the corrected text to the cloud and the owner's other devices.
// Rule (as for public corrections in the Room): a row still holding the expected text takes the replacement; a row
// the owner changed keeps the owner's text (verdict "changed"); a text not on this device waits for another device.
// A promoted Studio material changes only through a new table revision (as a Studio inline edit does).
//
// The «В контексте (ИИ)» layer lives on each device (WordGlossAI, keyed by the row's content), never in the cloud copy:
//  - a gloss change is written as the owner's own correction of those words (locked, the AI answer kept for undo);
//  - a translation change moves the row's layer to the corrected translation (else the paid glosses are orphaned);
//  - the owner's other devices replay applied changes from a cursor feed (applyFeed), idempotently.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PersonalCorrections = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  var ID = /^pcr_[a-f0-9]{24}$/;
  // Journal field → the row's column (the AI assistant also corrects niqqud and both transliterations).
  var COLUMN = { russian: "ru", hebrew_niqqud: "he_niqqud", hebrew_plain: "he_plain", translit: "translit", translit_ru: "translit_ru" };
  var FEED_KEY = "lp.personalCorrections.appliedSeq";
  function same(a, b) { return String(a == null ? "" : a) === String(b == null ? "" : b); }
  function verdict(current, c) { return same(current, c.replacement) ? "noop" : same(current, c.expected) ? "applied" : "changed"; }

  // Gloss values compared exactly as the server does (lib/personalCorrections.js glossText).
  function stable(v) {
    if (Array.isArray(v)) return v.map(stable);
    if (v && typeof v === "object") { var o = {}; Object.keys(v).sort().forEach(function (k) { o[k] = stable(v[k]); }); return o; }
    return v;
  }
  function glossValue(row) {
    return row ? { glosses: (row.glosses || []).map(function (g) { var o = { gloss: String(g && g.gloss || "") }; if (g && g.wrong_hint) o.wrong_hint = true; return o; }),
      mwe: (row.mwe || []).map(function (m) { return { from: m && m.from, to: m && m.to, gloss: String(m && m.gloss || "") }; }) } : null;
  }
  function glossText(v) { return v == null || v === "" ? null : JSON.stringify(stable(glossValue(v))); }
  function validGloss(v) { return !!(v && typeof v === "object" && Array.isArray(v.glosses) && v.glosses.length); }

  // The row as the Room binds it (reader-core mapSentenceRowToUiRow identity + content).
  function layerRow(s, ru) {
    return { _v3_sentenceId: String(s.id), he: String(s.he_plain || ""), he_niqqud: String(s.he_niqqud || ""), ru: String(ru == null ? s.ru || "" : ru),
      meta_json: s.meta_json || null, edit_meta_json: s.edit_meta_json || null };
  }
  // base: the device's entry for the row (or the server-verified expected value when this device has none yet).
  function mergeLayer(base, repl) {
    var glosses = repl.glosses.map(function (g, k) {
      var o = base.glosses[k] || { gloss: "" }, n = String(g.gloss), hint = !!g.wrong_hint;
      if (n === o.gloss && hint === !!o.wrong_hint) return o;
      var aiGloss = o.manual === true ? String(o.ai_gloss || "") : o.gloss, aiHint = o.manual === true ? !!o.ai_wrong_hint : !!o.wrong_hint;
      if (o.manual === true && n === aiGloss && hint === aiHint) return { gloss: aiGloss, wrong_hint: aiHint };
      return { gloss: n, wrong_hint: hint, manual: true, ai_gloss: aiGloss, ai_wrong_hint: aiHint, at: Date.now() };
    });
    return Object.assign({}, base, { glosses: glosses, mwe: (repl.mwe || []).map(function (m) { return { from: m.from, to: m.to, gloss: String(m.gloss) }; }) });
  }
  async function applyGloss(ai, row, c) {
    var cur = await ai.readData(row);
    var now = glossText(cur);
    // No replacement: an undo of a layer the change added takes the layer away (when the row still holds it).
    if (!validGloss(c.replacement)) {
      if (now == null) return "noop";
      if (now !== glossText(c.expected) || typeof ai.removeData !== "function") return "changed";
      await ai.removeData(row);
      return "applied";
    }
    if (now != null && now === glossText(c.replacement)) return "noop";
    if (now != null && now !== glossText(c.expected)) return "changed";
    // A row without a layer gets the new one as the assistant's own (owner 2026-12-11), not as the person's edit.
    if (!cur && !validGloss(c.expected)) { await ai.writeData(row, Object.assign(glossValue(c.replacement), { model: "assistant" })); return "applied"; }
    var base = cur || { glosses: glossValue(c.expected).glosses, mwe: glossValue(c.expected).mwe, model: "" };
    if (base.glosses.length !== c.replacement.glosses.length) return "changed";
    await ai.writeData(row, mergeLayer(base, c.replacement));
    return "applied";
  }
  // The row's layer follows its corrected translation (nothing to do when the new one already has a layer).
  async function carryLayer(ai, s, fromRu, toRu) {
    if (!ai || same(fromRu, toRu)) return false;
    return carryRows(ai, layerRow(s, fromRu), layerRow(s, toRu));
  }
  // The layer is keyed by the row's pointed words and translation: a niqqud change moves the entry to the new key.
  async function carryRows(ai, from, to) {
    if (await ai.readData(to)) return false;
    var src = await ai.readData(from);
    if (!src) return false;
    await ai.writeData(to, src);
    return true;
  }
  function carryNiqqud(ai, s, fromNiqqud, toNiqqud) {
    if (!ai || same(fromNiqqud, toNiqqud)) return Promise.resolve(false);
    return carryRows(ai, layerRow(Object.assign({}, s, { he_niqqud: fromNiqqud })), layerRow(Object.assign({}, s, { he_niqqud: toNiqqud })));
  }

  function accepted(c) {
    if (!c || !ID.test(String(c.correction_id))) return false;
    if (COLUMN[c.field]) return typeof c.replacement === "string";
    // expected null: the row had no layer (the change adds one); replacement null: an undo that removes an added layer.
    if (c.field === "gloss") return validGloss(c.replacement) ? (c.expected == null || validGloss(c.expected)) : (c.reverse === true && c.replacement == null && validGloss(c.expected));
    if (c.field === "title") return typeof c.replacement === "string" && typeof c.expected === "string";
    if (c.field === "tags") return tagArray(c.replacement) && tagArray(c.expected);
    return false;
  }
  function tagArray(v) { return Array.isArray(v) && v.every(function (x) { return typeof x === "string"; }); }
  function tagsOf(json) { try { var v = JSON.parse(json || "[]"); return tagArray(v) ? v : []; } catch (_) { return []; } }

  // The material's own fields (title, tags) live on the text record; a value the person changed since stays theirs.
  async function applyMeta(deps, textId, changes) {
    var t = await deps.ldb.dbQuery("SELECT title, tags_json FROM texts WHERE id = ?", [textId]);
    var cur = t && t[0] ? { title: String(t[0].title || ""), tags: tagsOf(t[0].tags_json) } : null, results = [];
    for (var i = 0; i < changes.length; i++) {
      var c = changes[i];
      if (!cur) { results.push({ c: c, textId: textId, result: "missing" }); continue; }
      var now = c.field === "title" ? cur.title : JSON.stringify(cur.tags);
      var want = c.field === "title" ? String(c.replacement) : JSON.stringify(c.replacement);
      var was = c.field === "title" ? String(c.expected) : JSON.stringify(c.expected);
      var v = now === want ? "noop" : now === was ? "applied" : "changed";
      if (v === "applied") {
        if (c.field === "title") { await deps.ldb.updateText(textId, { title: want }); cur.title = want; }
        else { await deps.ldb.updateText(textId, { tags_json: want }); cur.tags = c.replacement.slice(); }
      }
      results.push({ c: c, textId: textId, result: v });
    }
    return results;
  }

  // deps: { ldb (local-db module), jfetch(method, path, body) → { status, json }, repo: MaterialRevisionRepository
  //   instance or null, ai: { readData(row), writeData(row, entry) } or null, device: short label }
  // → { ok, applied, noop, changed, missing, waiting, withdrawn, failed }
  // The Studio and the Room tabs share one device database: they apply pending changes one at a time (Web Locks), so
  // the second reads the list after the first's receipts and never reports a change it found in place as «noop».
  function applyPending(deps) {
    var locks = deps.locks || (typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function" ? navigator.locks : null);
    return locks ? locks.request("lp-personal-corrections-apply", function () { return applyPendingNow(deps); }) : applyPendingNow(deps);
  }
  // A long assistant order is thousands of changes (768 rows × 4 fields): receipts go in batches of up to 200 (the
  // server limits requests a minute), and one pass reads every page of the waiting list (owner's live run 2026-12-16).
  var PAGE = 200, MAX_PAGES = 40;
  async function sendReceipts(deps, list) {
    var answers = new Map();
    for (var i = 0; i < list.length; i += PAGE) {
      var part = list.slice(i, i + PAGE);
      var res = await deps.jfetch("POST", "/api/personal-corrections/receipts",
        { items: part.map(function (r) { return { correction_id: r.c.correction_id, result: r.result }; }), device: deps.device || "" });
      if (res && res.status === 200 && res.json && Array.isArray(res.json.results)) {
        res.json.results.forEach(function (x) { if (x && x.correction_id) answers.set(x.correction_id, x); });
        continue;
      }
      // a refusal (rate limit, sign-out): these stay pending for the next pass
      if (res && res.status !== 404 && res.status !== 200) { part.forEach(function (r) { answers.set(r.c.correction_id, { ok: false }); }); continue; }
      // an older server (no batch route): one receipt at a time
      for (var k = 0; k < part.length; k++) {
        var one = await deps.jfetch("POST", "/api/personal-corrections/" + encodeURIComponent(part[k].c.correction_id) + "/receipt", { result: part[k].result, device: deps.device || "" });
        answers.set(part[k].c.correction_id, one && one.status === 200 && one.json ? one.json : { ok: false });
      }
    }
    return answers;
  }
  async function applyPendingNow(deps) {
    var out = { ok: true, applied: 0, noop: 0, changed: 0, missing: 0, waiting: 0, withdrawn: 0, failed: 0, layer: 0, texts: [] };
    var touch = function (k) { if (out.texts.indexOf(k) < 0) out.texts.push(k); };
    var seenWaiting = new Set();
    for (var page = 0; page < MAX_PAGES; page++) {
      var res = await deps.jfetch("GET", "/api/personal-corrections/pending" + (page ? "?limit=" + PAGE : ""));
      if (!res || res.status !== 200 || !res.json || !Array.isArray(res.json.pending)) return page ? out : { ok: false, skipped: res ? res.status : 0 };
      var list = res.json.pending, progressed = 0;
      var byText = new Map();
      list.forEach(function (c) {
        if (!accepted(c) || seenWaiting.has(c.correction_id)) return;
        if (!byText.has(c.text_key)) byText.set(c.text_key, []);
        byText.get(c.text_key).push(c);
      });
      var settled = [];
      for (var entry of byText) {
        var key = entry[0], changes = entry[1], results;
        try {
          var t = await deps.ldb.dbQuery("SELECT id FROM texts WHERE text_key = ?", [key]);
          if (!t || !t.length) { out.waiting += changes.length; changes.forEach(function (c) { seenWaiting.add(c.correction_id); }); continue; }
          results = await applyToText(deps, String(t[0].id), changes);
        } catch (e) {
          out.failed += changes.length;
          changes.forEach(function (c) { seenWaiting.add(c.correction_id); });
          try { console.warn("[personal-corrections] apply failed:", key, e && e.message); } catch (_) {}
          continue;
        }
        results.forEach(function (r) {
          if (r.result === "waiting") { out.waiting++; seenWaiting.add(r.c.correction_id); return; }
          settled.push({ r: r, key: key });
        });
      }
      var answers = settled.length ? await sendReceipts(deps, settled.map(function (x) { return x.r; })) : new Map();
      for (var i = 0; i < settled.length; i++) {
        var r = settled[i].r, key2 = settled[i].key, a = answers.get(r.c.correction_id);
        if (!a || a.ok === false) { out.failed++; seenWaiting.add(r.c.correction_id); continue; }
        progressed++;
        // Withdrawn while this device applied it: put the row back if it still holds the replacement.
        if (a.withdrawn && r.result === "applied") {
          try { await applyToText(deps, r.textId, [{ correction_id: r.c.correction_id, order_index: r.c.order_index, row_id: r.c.row_id, field: r.c.field, expected: r.c.replacement, replacement: r.c.expected }]); } catch (_) {}
          out.withdrawn++;
          touch(key2);
          continue;
        }
        if (r.c.field === "gloss" && r.result === "applied") out.layer++;
        if (r.result === "applied") touch(key2);
        out[r.result]++;
      }
      // the last page, or nothing more this device can settle now
      if (list.length < (page ? PAGE : 200) || !progressed) break;
    }
    return out;
  }

  function findRow(rows, c, idOf, indexOf) {
    var byId = c.row_id ? rows.find(function (x) { return same(idOf(x), c.row_id); }) : null;
    return byId || rows.find(function (x) { return Number(indexOf(x)) === Number(c.order_index); }) || null;
  }
  function sentencesOf(ldb, textId) {
    return ldb.dbQuery("SELECT id, order_index, he_plain, he_niqqud, translit, translit_ru, ru, meta_json, edit_meta_json FROM sentences WHERE text_id = ?", [textId]);
  }

  async function applyTranslations(deps, textId, changes) {
    var ldb = deps.ldb, results = [];
    var material = deps.repo ? await deps.repo.getMaterialByText(textId) : null;
    if (material) {
      var base = await deps.repo.getCurrentRevision(material.material_id);
      var rows = JSON.parse(JSON.stringify(base.rows || [])), touched = [], fieldsTouched = [];
      changes.forEach(function (c) {
        var row = findRow(rows, c, function (x) { return x.stable_row_id; }, function (x) { return rows.indexOf(x); });
        if (!row) { results.push({ c: c, textId: textId, result: "missing" }); return; }
        var col = COLUMN[c.field], v = verdict(row[col], c);
        if (v === "applied") {
          row[col] = c.replacement;
          row.field_meta = Object.assign({}, row.field_meta || {});
          // The first assistant change keeps the field's own state; undoing it gives that state back.
          var prior = Object.assign({}, row.assistant_prior || {});
          if (c.reverse) {
            if (Object.prototype.hasOwnProperty.call(prior, col)) { if (prior[col]) row.field_meta[col] = prior[col]; else delete row.field_meta[col]; delete prior[col]; }
          } else {
            if (!Object.prototype.hasOwnProperty.call(prior, col)) prior[col] = row.field_meta[col] || null;
            row.field_meta[col] = { authority: "user", locked: true, status: "current" };
          }
          if (Object.keys(prior).length) row.assistant_prior = prior; else delete row.assistant_prior;
          touched.push(String(row.stable_row_id));
          if (fieldsTouched.indexOf(col) < 0) fieldsTouched.push(col);
        }
        results.push({ c: c, textId: textId, result: v });
      });
      if (touched.length) {
        await deps.repo.commitRevision({ material_id: material.material_id, base_table_revision_id: base.table_revision_id, rows: rows,
          impact: { kind: "dot_correction", stable_row_ids: touched, field: fieldsTouched.length === 1 ? fieldsTouched[0] : fieldsTouched.join(","), zero_provider_calls: true } });
      }
      return results;
    }
    var sentences = await sentencesOf(ldb, textId);
    for (var i = 0; i < changes.length; i++) {
      var c = changes[i];
      var s = findRow(sentences, c, function (x) { return x.id; }, function (x) { return x.order_index; });
      if (!s) { results.push({ c: c, textId: textId, result: "missing" }); continue; }
      var col2 = COLUMN[c.field], v2 = verdict(s[col2], c), patch = {};
      if (v2 === "applied") {
        // The field is the person's now, like a hand edit in the Studio: the table shows it as stored instead of
        // deriving the transliteration from the niqqud (translit-display.js, edit_meta_json.edited).
        var em = null; try { em = s.edit_meta_json ? (typeof s.edit_meta_json === "string" ? JSON.parse(s.edit_meta_json) : s.edit_meta_json) : null; } catch (_) { em = null; }
        em = em && typeof em === "object" ? em : {};
        var edited = Object.assign({}, em.edited && typeof em.edited === "object" ? em.edited : {});
        // The first assistant change keeps whether the field was the person's; undoing it gives that back.
        var was = Object.assign({}, em.assistant_prior && typeof em.assistant_prior === "object" ? em.assistant_prior : {});
        if (c.reverse) {
          if (Object.prototype.hasOwnProperty.call(was, col2)) { if (was[col2]) edited[col2] = true; else delete edited[col2]; delete was[col2]; }
        } else {
          if (!Object.prototype.hasOwnProperty.call(was, col2)) was[col2] = !!edited[col2];
          edited[col2] = true;
        }
        patch[col2] = c.replacement;
        var next = Object.assign({}, em, { edited: edited });
        if (Object.keys(was).length) next.assistant_prior = was; else delete next.assistant_prior;
        patch.edit_meta_json = JSON.stringify(next);
        await ldb.updateSentence(textId, s.id, patch);
        s[col2] = c.replacement; s.edit_meta_json = patch.edit_meta_json;
      }
      results.push({ c: c, textId: textId, result: v2 });
    }
    return results;
  }

  // Translations first (their layer moves with them), then the layer changes.
  async function applyToText(deps, textId, changes) {
    var isMeta = function (c) { return c.field === "title" || c.field === "tags"; };
    var meta = changes.filter(isMeta);
    var ru = changes.filter(function (c) { return c.field !== "gloss" && !isMeta(c); }), gl = changes.filter(function (c) { return c.field === "gloss"; });
    var results = meta.length ? await applyMeta(deps, textId, meta) : [];
    if (ru.length) results = results.concat(await applyTranslations(deps, textId, ru));
    if (!deps.ai) return results.concat(gl.map(function (c) { return { c: c, textId: textId, result: "waiting" }; }));
    var sentences = await sentencesOf(deps.ldb, textId);
    for (var i = 0; i < results.length; i++) {
      var rc = results[i].c;
      if ((results[i].result !== "applied" && results[i].result !== "noop") || (rc.field !== "russian" && rc.field !== "hebrew_niqqud")) continue;
      var s0 = findRow(sentences, rc, function (x) { return x.id; }, function (x) { return x.order_index; });
      if (!s0) continue;
      try {
        if (rc.field === "russian") await carryLayer(deps.ai, s0, rc.expected, rc.replacement);
        else await carryNiqqud(deps.ai, s0, rc.expected, rc.replacement);
      } catch (_) {}
    }
    for (var j = 0; j < gl.length; j++) {
      var c = gl[j], s = findRow(sentences, c, function (x) { return x.id; }, function (x) { return x.order_index; });
      results.push({ c: c, textId: textId, result: s ? await applyGloss(deps.ai, layerRow(s), c) : "missing" });
    }
    return results;
  }

  // The owner's other devices: replay applied changes after the stored cursor. A gloss change goes by the same rule as
  // a pending one (the owner's own later correction stays); a translation change moves the row's layer (the text itself
  // arrives through the sync). deps: { ldb, jfetch, ai, store: { get(k), set(k, v) } }.
  async function applyFeed(deps) {
    var out = { ok: true, layer: 0, carried: 0, seen: 0 };
    if (!deps.ai || !deps.store) return { ok: true, skipped: "no_layer" };
    var cursor = Number(deps.store.get(FEED_KEY)) || 0;
    for (var page = 0; page < 10; page++) {
      var res = await deps.jfetch("GET", "/api/personal-corrections/applied?after=" + cursor + "&limit=200");
      if (!res || res.status !== 200 || !res.json || !Array.isArray(res.json.applied)) return Object.assign(out, { ok: false, skipped: res ? res.status : 0 });
      var list = res.json.applied;
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (!(Number(c.seq) > cursor)) continue;
        try {
          if (accepted(c)) {
            var t = await deps.ldb.dbQuery("SELECT id FROM texts WHERE text_key = ?", [c.text_key]);
            if (t && t.length) {
              var sentences = await sentencesOf(deps.ldb, String(t[0].id));
              var s = findRow(sentences, c, function (x) { return x.id; }, function (x) { return x.order_index; });
              if (s && c.field === "gloss" && (await applyGloss(deps.ai, layerRow(s), c)) === "applied") out.layer++;
              if (s && c.field === "russian" && (await carryLayer(deps.ai, s, c.expected, c.replacement))) out.carried++;
              if (s && c.field === "hebrew_niqqud" && (await carryNiqqud(deps.ai, s, c.expected, c.replacement))) out.carried++;
            }
          }
        } catch (e) {
          try { console.warn("[personal-corrections] feed replay failed:", c && c.correction_id, e && e.message); } catch (_) {}
          deps.store.set(FEED_KEY, String(cursor));
          return Object.assign(out, { ok: false });
        }
        cursor = Number(c.seq); out.seen++;
      }
      deps.store.set(FEED_KEY, String(cursor));
      if (list.length < 200) break;
    }
    return out;
  }

  return { applyPending: applyPending, applyToText: applyToText, applyFeed: applyFeed, glossText: glossText, mergeLayer: mergeLayer, accepted: accepted, FEED_KEY: FEED_KEY };
});
