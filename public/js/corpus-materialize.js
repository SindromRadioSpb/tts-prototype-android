// public/js/corpus-materialize.js — one way to put a public work on this device (Ф4 · Д6, spec
// docs/planning/word-layer/F4_D6_CATALOG_SETS_SPEC_2026_10_14.md). The Room (openCorpusWork / openPublicCorpusWork)
// and «Мой словарь» (a set of texts from the server's catalogs) download through these functions — the same
// verification, the same device-edition choice, the same import. Dependencies come as arguments (Node-testable):
//   db: { dbQuery(sql, params), getTextById(id), importBundle(bundle, { mode }) }, fetch,
//   Edition: BenYehudaLearningEdition, Adapter: PublicCorpusAdapter, catalogVersion: CORPUS_CATALOG_VERSION.
// A downloaded work is an ordinary text of the device; no learner state is written here.
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CorpusMaterialize = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  async function localIdByKey(db, textKey) {
    try { var rows = await db.dbQuery("SELECT id FROM texts WHERE text_key = ?", [textKey]); return rows && rows[0] ? rows[0].id : null; }
    catch (_) { return null; }
  }
  function byehudaIdOf(text) {
    try { var m = JSON.parse((text && text.source_meta_json) || "{}"); return m && m.corpus ? m.corpus.byehuda_id : null; } catch (_) { return null; }
  }

  // A Ben-Yehuda work («ready» card of corpus-index): the device's copy if there is one; for a learning edition an
  // earlier edition carrying my marks wins unless openPublished; otherwise the verified publication is imported.
  // The device's verdict on the AI word layer of an import: null when the work had none.
  function glossOutcome(result) {
    var g = result && result.wordGlossAi;
    return g && g.texts ? { stored: g.stored, rejected: g.rejected } : null;
  }

  // A layer-only refresh keeps the existing edition and learner rows. The signed
  // sidecar is bound to the publisher key; remember rechecks every local row and
  // preserves occurrence-level manual corrections. An unavailable layer must not
  // prevent an offline copy from opening. Only successful refreshes are memoized.
  var benYehudaLayers = new WeakMap();
  async function restoreBenYehudaLayer(card, localId, deps, opts) {
    var layer = card.word_gloss_ai, AI = deps.WordGlossAI || globalThis.WordGlossAI;
    if (!layer || !/^works\/\d{1,8}-[a-f0-9]{32}\.json$/.test(layer.file || '')
      || !/^[a-f0-9]{64}$/.test(layer.sha256 || '') || !AI || !deps.db.getSentences) return null;
    var restored = benYehudaLayers.get(deps.db);
    if (!restored) { restored = new Set(); benYehudaLayers.set(deps.db, restored); }
    var identity = localId + ':' + layer.sha256;
    if (restored.has(identity)) return null;
    try {
      var response = await deps.fetch('/data/benyehuda/' + layer.file + '?__context_layer=1', { cache: 'force-cache' });
      if (!response.ok) return null;
      var bundle = await deps.Edition.verifyBytes(await response.arrayBuffer(), layer.sha256);
      var text = bundle && bundle.library && bundle.library.texts && bundle.library.texts[0];
      if (!text || text.text_key !== card.text_key || String(text.corpus && text.corpus.byehuda_id) !== String(card.id)) return null;
      var rows = await deps.db.getSentences(localId);
      if (opts.isCurrent && !opts.isCurrent()) return null;
      var result = await AI.remember(text.word_gloss_ai_layer, rows);
      if (!result.rejected) restored.add(identity);
      return result;
    } catch (_) { return null; }
  }

  // → { localId, edition: 'published'|'previous', imported, wordGlossAi: { stored, rejected } | null }
  async function ensureBenYehudaWork(card, deps, opts) {
    deps = deps || {}; opts = opts || {};
    var db = deps.db, Edition = deps.Edition;
    if (!card || !card.text_key) throw new Error("BY_CARD_INCOMPLETE");
    var localId = await localIdByKey(db, card.text_key);
    if (localId && card.learning_edition_id) {
      var current = await db.getTextById(localId);
      if (String(byehudaIdOf(current)) !== String(card.id)) throw new Error("Published local key belongs to another source work");
    }
    var previousIds = [];
    if (!localId && card.learning_edition_id && !opts.openPublished) {
      var keys = card.previous_text_keys || [];
      for (var i = 0; i < keys.length; i++) {
        var id = await localIdByKey(db, keys[i]);
        if (!id) continue;
        var previous = await db.getTextById(id);
        if (String(byehudaIdOf(previous)) === String(card.id)) previousIds.push(id);
      }
    }
    var choice = Edition.deviceChoice(card, localId, previousIds, !!opts.openPublished);
    if (choice.id) {
      var refreshed = choice.edition === 'published' ? await restoreBenYehudaLayer(card, choice.id, deps, opts) : null;
      return { localId: choice.id, edition: choice.edition, imported: false, ...(refreshed ? { wordGlossAi: refreshed } : {}) };
    }
    if (!card.file) throw new Error("BY_CARD_INCOMPLETE");   // a copy on the device opens without it; a download needs it
    var res = await deps.fetch("/data/benyehuda/" + card.file + "?v=" + deps.catalogVersion, { cache: "force-cache" });
    if (!res.ok) throw new Error("fetch " + res.status);
    var bundle = await Edition.verifyBundle(card, await res.arrayBuffer());
    if (!bundle || !bundle.library) throw new Error("malformed work payload");
    if (opts.isCurrent && !opts.isCurrent()) return null;
    var imported = await db.importBundle(bundle, { mode: "skip" });
    localId = await localIdByKey(db, card.text_key);
    if (!localId) throw new Error("work not resolvable after import");
    return { localId: localId, edition: choice.edition, imported: true, wordGlossAi: glossOutcome(imported) };
  }

  // Под одним workId публикуются новые снимки (правка карточки, повторный импорт того же архива). Неизменяем только
  // адрес конкретного снимка; пришедший снимок обязан совпасть.
  function publicWorkUrl(slug, workId, snapshot) {
    var base = "/api/public-corpora/" + encodeURIComponent(slug) + "/works/" + encodeURIComponent(workId);
    return /^[a-f0-9]{64}$/.test(String(snapshot || "")) ? base + "?snapshot=" + snapshot : base;
  }
  function expectPublicSnapshot(payload, snapshot) {
    var got = payload && payload.item && payload.item.snapshot_sha256;
    if (/^[a-f0-9]{64}$/.test(String(snapshot || "")) && got !== snapshot) throw new Error("PUBLIC_WORK_SNAPSHOT_MISMATCH");
    return payload;
  }
  // A corrected lesson (dot-editor corrections, spec 2026-12-01 §6.3): the server lists the lesson's older snapshots
  // that differ only in row texts. A learner's copy of one of them is updated in place (same local id, so progress,
  // notes and statuses stay) instead of importing a second copy. → { localId, imported:false, rebased:true } | null
  async function rebaseOlderCopy(slug, card, payload, bundle, deps) {
    var db = deps.db, Adapter = deps.Adapter;
    var preds = payload && payload.continuity && Array.isArray(payload.continuity.predecessors) ? payload.continuity.predecessors : [];
    if (!preds.length || typeof db.rebasePublicText !== "function") return null;
    var text = bundle && bundle.library && bundle.library.texts && bundle.library.texts[0];
    if (!text) return null;
    for (var i = 0; i < preds.length; i++) {
      var p = preds[i], oldKey;
      try { oldKey = Adapter.localTextKey(slug, card.public_work_id, p.snapshot_sha256); } catch (_) { continue; }
      var oldId = await localIdByKey(db, oldKey);
      if (!oldId) continue;
      var meta = text.source_meta && typeof text.source_meta === "object" ? JSON.stringify(text.source_meta) : (text.source_meta_json || null);
      var newKey = Adapter.localTextKey(slug, card.public_work_id, card.snapshot_sha256);
      var tags = Array.isArray(text.tags) ? JSON.stringify(text.tags) : (text.tags_json != null ? String(text.tags_json) : null);
      try {
        await db.rebasePublicText(oldId, { fromTextKey: oldKey, textKey: newKey, title: text.title || null, topic: text.topic != null ? text.topic : null,
          tagsJson: tags, sourceMetaJson: meta, rowChanges: p.changes || [] });
      } catch (error) {
        // Another open of the same lesson rebased it a moment ago: that copy is the answer.
        var already = await localIdByKey(db, newKey);
        if (already) return { localId: already, imported: false, rebased: true };
        throw error;
      }
      var Gloss = deps.WordGlossAI || (typeof window !== "undefined" ? window.WordGlossAI : null);
      var layerRows = text.word_gloss_ai_layer && Array.isArray(text.word_gloss_ai_layer.rows) ? text.word_gloss_ai_layer.rows : [];
      // «В контексте (ИИ)» rows dot changed: a row the publication still has is rewritten by remember(); a row it no
      // longer has (an added row rolled back) is dropped from this device unless the learner corrected it by hand.
      var glossRows = (p.changes || []).filter(function (c) { return c && c.field === "gloss"; }).map(function (c) { return Number(c.order_index); });
      var removed = glossRows.filter(function (n) { return !layerRows.some(function (r) { return r && Number(r.order_index) === n; }); });
      if (Gloss && typeof db.getSentences === "function" && (layerRows.length || removed.length)) {
        try {
          var sentences = await db.getSentences(oldId);
          if (layerRows.length && typeof Gloss.remember === "function") await Gloss.remember(text.word_gloss_ai_layer, sentences);
          if (removed.length && typeof Gloss.forgetImported === "function") await Gloss.forgetImported(removed, sentences);
        } catch (_) {}
      }
      return { localId: oldId, imported: false, rebased: true };
    }
    return null;
  }
  // A work of a public corpus (any corpus listed by /api/public-corpora). → { localId, imported }
  var evidenceRestored = new WeakMap();
  async function ensurePublicWork(slug, card, deps, opts) {
    deps = deps || {}; opts = opts || {};
    var db = deps.db, Adapter = deps.Adapter;
    if (!card || !card.public_work_id) throw new Error("PUBLIC_CARD_INCOMPLETE");
    var textKey = Adapter.localTextKey(slug, card.public_work_id, card.snapshot_sha256);
    var localId = await localIdByKey(db, textKey);
    var restored = evidenceRestored.get(db);
    if (!restored) { restored = new Set(); evidenceRestored.set(db, restored); }
    if (localId && (!opts.restoreEvidence || restored.has(textKey))) return { localId: localId, imported: false };
    var response;
    var url = publicWorkUrl(slug, card.public_work_id, card.snapshot_sha256);
    if (opts.restoreEvidence) url += (url.indexOf("?") >= 0 ? "&" : "?") + "evidence=1";
    try { response = await deps.fetch(url, { cache: opts.restoreEvidence ? "no-cache" : "force-cache" }); }
    catch (error) { if (localId) return {localId:localId,imported:false}; throw error; }
    if (!response.ok && localId) return {localId:localId,imported:false};
    if (!response.ok) throw new Error("public work " + response.status);
    var payload = expectPublicSnapshot(await response.json(), card.snapshot_sha256);
    var bundle = Adapter.prepareImportBundle(payload);
    if (opts.isCurrent && !opts.isCurrent()) return null;
    if (!localId) {
      var rebased = await rebaseOlderCopy(slug, card, payload, bundle, deps);
      if (rebased) { restored.add(textKey); return rebased; }
    }
    var importedPublic = await db.importBundle(bundle, { mode: "skip" });
    restored.add(textKey);
    var alreadyLocal = !!localId;
    localId = await localIdByKey(db, textKey);
    if (!localId) throw new Error("public work not resolvable after import");
    return { localId: localId, imported: !alreadyLocal, wordGlossAi: glossOutcome(importedPublic) };
  }

  // Many works, one at a time (no parallel load on the server), never stopping at a failure.
  // fn(item) → { localId, … }; onProgress(done, total, item). → { ok: [{ item, localId, imported }], failed: [{ item, reason }] }
  async function materializeMany(items, fn, opts) {
    opts = opts || {};
    var ok = [], failed = [], list = items || [];
    for (var i = 0; i < list.length; i++) {
      if (opts.isCurrent && !opts.isCurrent()) break;
      if (opts.onProgress) { try { opts.onProgress(i, list.length, list[i]); } catch (_) {} }
      try {
        var r = await fn(list[i]);
        if (r && r.localId) ok.push({ item: list[i], localId: r.localId, imported: !!r.imported });
        else if (r !== null) failed.push({ item: list[i], reason: "not resolvable" });
      } catch (e) { failed.push({ item: list[i], reason: String((e && e.message) || e) }); }
    }
    if (opts.onProgress) { try { opts.onProgress(list.length, list.length, null); } catch (_) {} }
    return { ok: ok, failed: failed };
  }

  // Search a catalog by title (and author) without niqqud / cantillation; the first `limit` of `total` matches.
  function stripMarks(s) { return String(s == null ? "" : s).normalize("NFKC").replace(/[֑-ׇ]/g, "").toLocaleLowerCase(); }
  function searchCards(cards, q, fields, limit) {
    var needle = stripMarks(q).trim(), max = limit || 100, out = [], total = 0, words = needle.split(/\s+/).filter(Boolean);
    for (var i = 0; i < (cards || []).length; i++) {
      var c = cards[i];
      if (words.length) {
        var hay = (fields || ["title"]).map(function (f) { return stripMarks(c[f]); }).join(" ");
        if (!words.every(function (w) { return hay.indexOf(w) >= 0; })) continue;
      }
      total++;
      if (out.length < max) out.push(c);
    }
    return { items: out, total: total };
  }

  return { ensureBenYehudaWork: ensureBenYehudaWork, ensurePublicWork: ensurePublicWork, publicWorkUrl: publicWorkUrl,
    expectPublicSnapshot: expectPublicSnapshot, materializeMany: materializeMany, searchCards: searchCards, stripMarks: stripMarks, localIdByKey: localIdByKey };
});
