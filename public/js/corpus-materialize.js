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

  // Live corpora, phase 3 (plan docs/superpowers/plans/2026-12-02-live-corpora-p3-benyehuda.md): after a dot correction
  // the server names a work's current body. The card is opened with that body (same text_key, verified by the pointer's
  // hash); a failure or 2.5 s of silence keeps the last known pointer of this device, or the catalog card.
  var livePointers = Object.create(null), LIVE_KEY = "lp.byLive.";
  function storage() { try { return globalThis.localStorage || null; } catch (_) { return null; } }
  // wait=false (a copy is already on the device): answer at once with the last known pointer and ask the server in
  // the background, so opening a saved work never waits for the network; the next open sees a new correction.
  function knownPointer(id) {
    var hit = livePointers[id];
    if (hit) return hit.p;
    var st = storage();
    try { return st ? JSON.parse(st.getItem(LIVE_KEY + id) || "null") : null; } catch (_) { return null; }
  }
  async function livePointer(id, deps, wait) {
    var hit = livePointers[id];
    if (hit && Date.now() - hit.at < 60000) return hit.p;
    if (wait === false) { var known = knownPointer(id); fetchPointer(id, deps).catch(function () {}); return known; }
    return fetchPointer(id, deps);
  }
  async function fetchPointer(id, deps) {
    var st = storage(), p = null;
    try {
      var r = await Promise.race([Promise.resolve().then(function () { return deps.fetch("/api/live-editions/benyehuda/" + id, { cache: "no-cache", credentials: "same-origin" }); }),
        new Promise(function (_, reject) { setTimeout(function () { reject(new Error("LIVE_EDITION_TIMEOUT")); }, 2500); })]);
      if (r.status !== 404) { if (!r.ok) throw new Error("LIVE_EDITION_UNAVAILABLE"); var j = await r.json(); p = j && j.ok && j.live ? j.payload : null; }
      livePointers[id] = { p: p, at: Date.now() };
      try { if (st) { if (p) st.setItem(LIVE_KEY + id, JSON.stringify(p)); else st.removeItem(LIVE_KEY + id); } } catch (_) {}
    } catch (_) {
      try { p = st ? JSON.parse(st.getItem(LIVE_KEY + id) || "null") : null; } catch (_) { p = null; }
    }
    return p;
  }
  var HEX = /^[a-f0-9]{64}$/;
  async function liveCard(card, deps, wait) {
    if (!card || card.live_revision || !/^\d{1,8}$/.test(String(card.id || "")) || typeof deps.fetch !== "function") return card;
    var p = await livePointer(String(card.id), deps, wait);
    // Only corrections of this card's body (a newer catalog in code starts from its own body).
    if (!p || String(p.work_id) !== String(card.id) || p.text_key !== card.text_key || !HEX.test(p.bundle_sha256 || "")
      || !/^works\/\d{1,8}-[a-f0-9]{32}\.json$/.test(p.file || "") || (card.bundle_sha256 && p.basis !== card.bundle_sha256)) return card;
    var out = Object.assign({}, card, { file: p.file, bundle_sha256: p.bundle_sha256, live_revision: Number(p.revision) || 0, live_changes: Array.isArray(p.changes) ? p.changes : [] });
    if (p.preview_file) { out.preview_file = p.preview_file; out.preview_sha256 = p.preview_sha256; }
    if (p.word_gloss_ai) out.word_gloss_ai = p.word_gloss_ai;
    return out;
  }
  function correctionRevisionOf(text) {
    try { var m = JSON.parse((text && text.source_meta_json) || "{}"); return Number((m.public_learning && m.public_learning.correction_revision) || m.correction_revision || 0) || 0; }
    catch (_) { return 0; }
  }
  // The device's copy of an older revision: rows still carrying an earlier published translation take the corrected
  // one (same texts.id: marks, notes, progress stay); a row the learner changed keeps the learner's text.
  async function rebaseBenYehudaCopy(card, localId, deps) {
    var db = deps.db;
    if (typeof db.rebasePublicText !== "function") return null;
    var current = await db.getTextById(localId);
    if (correctionRevisionOf(current) >= card.live_revision) return null;
    var res = await deps.fetch("/data/benyehuda/" + card.file, { cache: "force-cache" });
    if (!res.ok) return null;
    var bundle = await deps.Edition.verifyBundle(card, await res.arrayBuffer());
    var text = bundle && bundle.library && bundle.library.texts && bundle.library.texts[0];
    if (!text) return null;
    var meta = {};
    try { meta = JSON.parse((current && current.source_meta_json) || "{}") || {}; } catch (_) { meta = {}; }
    if (meta.public_learning && typeof meta.public_learning === "object") meta.public_learning.correction_revision = card.live_revision;
    else meta.correction_revision = card.live_revision;
    var rows = card.live_changes.filter(function (c) { return c && c.field === "russian"; })
      .map(function (c) { return { order_index: c.order_index, field: "russian", from: c.from, to: c.to }; });
    var done = await db.rebasePublicText(localId, { fromTextKey: card.text_key, textKey: card.text_key, sourceMetaJson: JSON.stringify(meta), rowChanges: rows });
    var Gloss = deps.WordGlossAI || globalThis.WordGlossAI;
    var layer = text.word_gloss_ai_layer, layerRows = layer && Array.isArray(layer.rows) ? layer.rows : [];
    var removed = card.live_changes.filter(function (c) { return c && c.field === "gloss"; }).map(function (c) { return Number(c.order_index); })
      .filter(function (n) { return !layerRows.some(function (r) { return r && Number(r.order_index) === n; }); });
    if (Gloss && typeof db.getSentences === "function" && (layerRows.length || removed.length)) {
      try {
        var sentences = await db.getSentences(localId);
        if (layerRows.length && typeof Gloss.remember === "function") await Gloss.remember(layer, sentences);
        if (removed.length && typeof Gloss.forgetImported === "function") await Gloss.forgetImported(removed, sentences);
      } catch (_) {}
    }
    return done;
  }

  // → { localId, edition: 'published'|'previous', imported, wordGlossAi: { stored, rejected } | null }
  async function ensureBenYehudaWork(card, deps, opts) {
    deps = deps || {}; opts = opts || {};
    var db = deps.db, Edition = deps.Edition;
    if (!card || !card.text_key) throw new Error("BY_CARD_INCOMPLETE");
    var localId = await localIdByKey(db, card.text_key);
    // An incoming link may point at a correction made since the previous
    // visit. Check before the first paint. Ordinary in-app shelf opens keep
    // their fast local-first path with a background pointer refresh.
    var pin = opts.expectedSnapshot || '';
    if (pin && !HEX.test(pin)) throw new Error("PUBLIC_WORK_SNAPSHOT_MISMATCH");
    if (pin && livePointers[String(card.id)]?.p?.bundle_sha256 !== pin) delete livePointers[String(card.id)];
    card = await liveCard(card, deps, !localId || !!pin || !!opts.linked);
    if (pin && card.bundle_sha256 !== pin) throw new Error("PUBLIC_WORK_SNAPSHOT_MISMATCH");
    if ((pin || opts.linked) && opts.isCurrent && !opts.isCurrent()) return null;
    if (localId && card.learning_edition_id) {
      var current = await db.getTextById(localId);
      if (String(byehudaIdOf(current)) !== String(card.id)) throw new Error("Published local key belongs to another source work");
    }
    var previousIds = [];
    if (!localId && card.learning_edition_id && !opts.openPublished && !pin) {
      var keys = card.previous_text_keys || [];
      for (var i = 0; i < keys.length; i++) {
        var id = await localIdByKey(db, keys[i]);
        if (!id) continue;
        var previous = await db.getTextById(id);
        if (String(byehudaIdOf(previous)) === String(card.id)) previousIds.push(id);
      }
    }
    var choice = Edition.deviceChoice(card, localId, previousIds, !!opts.openPublished || !!pin);
    if (choice.id) {
      var rebased = null;
      if (choice.edition === 'published' && card.live_revision) {
        try { rebased = await rebaseBenYehudaCopy(card, choice.id, deps); }
        catch (error) { if (pin) throw error; rebased = null; }
        if (pin && !rebased && correctionRevisionOf(await db.getTextById(choice.id)) < card.live_revision) {
          throw new Error("PUBLIC_WORK_SNAPSHOT_MISMATCH");
        }
      }
      var refreshed = choice.edition === 'published' ? await restoreBenYehudaLayer(card, choice.id, deps, opts) : null;
      return { localId: choice.id, edition: choice.edition, imported: false, ...(rebased ? { rebased: rebased } : {}), ...(refreshed ? { wordGlossAi: refreshed } : {}) };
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
  // An editorial layer is a resource of its own, not a different work snapshot.
  // Exact work and snapshot identity protects progress, PDF anchors, and solution attachments.
  var physicsConditionContextUrl = "/data/physics-year1-condition-context-v1.json";
  var physicsConditionContextRequest = null;
  function getPhysicsConditionContext(fetcher) {
    if (physicsConditionContextRequest) return physicsConditionContextRequest;
    var ctl = new AbortController(), timer;
    var fetchContext = Promise.resolve().then(async function () {
      var response = await fetcher(physicsConditionContextUrl, {cache:"force-cache", signal:ctl.signal});
      if (!response.ok) return null;
      var document = await response.json();
      if (!document || document.schema !== "physics-year1-condition-context-v1" ||
          document.slug !== "physics-year1-problems" || !document.works ||
          typeof document.works !== "object" || Array.isArray(document.works)) return null;
      return document;
    });
    var deadline = new Promise(function (done) {
      timer = setTimeout(function () { ctl.abort(); done(null); }, 2500);
    });
    physicsConditionContextRequest = Promise.race([fetchContext, deadline]).catch(function () { return null; })
      .then(function (document) {
        clearTimeout(timer);
        if (!document) physicsConditionContextRequest = null;
        return document;
      });
    return physicsConditionContextRequest;
  }
  async function ensurePublicWork(slug, card, deps, opts) {
    var result = await materializePublicSnapshot(slug, card, deps, opts);
    if (!result || slug !== "physics-year1-problems" || !/^[a-f0-9]{64}$/.test(String(card.snapshot_sha256 || ""))) return result;
    var Gloss = deps.WordGlossAI || globalThis.WordGlossAI;
    if (!Gloss || typeof Gloss.remember !== "function" || typeof deps.db.getSentences !== "function") return result;
    if (opts && opts.isCurrent && !opts.isCurrent()) return null;
    try {
      var overlay = await getPhysicsConditionContext(deps.fetch);
      if (opts && opts.isCurrent && !opts.isCurrent()) return null;
      var work = overlay && Object.prototype.hasOwnProperty.call(overlay.works, card.public_work_id)
        ? overlay.works[card.public_work_id] : null;
      if (!work || work.snapshot_sha256 !== card.snapshot_sha256 || !work.layer ||
          work.layer.schema !== "word-gloss-ai-layer-v1" || !Array.isArray(work.layer.rows)) return result;
      var rows = await deps.db.getSentences(result.localId);
      if (opts && opts.isCurrent && !opts.isCurrent()) return null;
      var applied = await Gloss.remember(work.layer, rows);
      return Object.assign({}, result, {wordGlossAi:applied});
    } catch (_) {
      // Supplement offline/unavailable: leave the original reader and saved layer intact.
      return result;
    }
  }
  async function materializePublicSnapshot(slug, card, deps, opts) {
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
    var structuralCapable=typeof db.applyPublicStructuralRevision === "function";
    if (structuralCapable) {
      url += (url.indexOf("?") >= 0 ? "&" : "?") + "structural_rows_v1=1";
      if (!localId && typeof db.findPublicStructuralBase === "function") {
        const prior=await db.findPublicStructuralBase(slug,card.public_work_id).catch(()=>null);
        if (/^[a-f0-9]{64}$/.test(prior || '') && prior!==card.snapshot_sha256)url+='&structural_from='+prior;
      }
    }
    try { response = await deps.fetch(url, { cache: structuralCapable ? "no-store" : opts.restoreEvidence ? "no-cache" : "force-cache" }); }
    catch (error) { if (localId) return {localId:localId,imported:false}; throw error; }
    if (!response.ok && localId) return {localId:localId,imported:false};
    if (!response.ok) throw new Error("public work " + response.status);
    var payload = expectPublicSnapshot(await response.json(), card.snapshot_sha256);
    async function completeStructuralLayer(result, work){
      const layer=work?.word_gloss_ai_layer;
      const gloss=deps.WordGlossAI || (typeof window!=="undefined" ? window.WordGlossAI : null);
      let outcome;
      try{
        if(!layer||typeof gloss?.rememberStructural!=='function')throw Error('PUBLIC_STRUCTURAL_GLOSS_PENDING');
        const prior=typeof db.publicStructuralGlossPredecessors==='function'?await db.publicStructuralGlossPredecessors(result.localId):[];
        outcome=await gloss.rememberStructural(layer,await db.getSentences(result.localId),work.sentences||work.rows,prior);
        if(!outcome.rejected&&outcome.stored===layer.rows.length)restored.add(textKey);
        else outcome={...outcome,pending:true};
      }catch(_){outcome={stored:0,rejected:Math.max(1,layer?.rows?.length||0),pending:true};}
      return {...result,wordGlossAi:outcome};
    }
    async function checkStructuralTiming(work){
      const meta=work.source_meta||{}, rows=work.sentences||work.rows||[], audio=meta.source?.audio;
      const playback=deps.PlaybackSource||globalThis.PlaybackSource, timing=deps.RowWordTiming||globalThis.RowWordTiming,
        morph=deps.ReaderMorph||globalThis.ReaderMorph;
      if(!audio&&!meta.playback_source&&!meta.word_timing)return;
      const entries=playback?.safeEntries(audio,rows.length);
      const map=audio?.timingMap;
      if(!map||map.authority!=='studio-exact-binding'||!Array.isArray(map.row_caption_segment_ids)||
          map.row_caption_segment_ids.length!==rows.length||
          (audio.timing?.entries?.length&&!entries)||
          (entries||[]).some(e=>!e.blind&&!map.row_caption_segment_ids[e.o]))throw Error('PUBLIC_STRUCTURAL_TIMING_INVALID');
      if(meta.playback_source){
        const active=playback?.selected(meta.playback_source);
        if(!active||!await playback.basisMatches(audio,rows,active.timing.basis_sha256))throw Error('PUBLIC_STRUCTURAL_TIMING_INVALID');
      }
      if(meta.word_timing){
        const layer=timing?.validateLayer(meta.word_timing,rows.length), spans=new Map((entries||[]).map(e=>[e.o,e]));
        if(!layer||!morph||layer.rows.length!==meta.word_timing.rows.length)throw Error('PUBLIC_STRUCTURAL_TIMING_INVALID');
        for(const e of layer.rows){
          const row=rows[e.o], sp=spans.get(e.o), words=timing.rowWords(morph.words(row.he_plain||row.hebrew_plain||''),morph.words(row.he_niqqud||row.hebrew_niqqud||''));
          const times=timing.wordsFor(layer,e.o,words);
          if(!sp||!Number.isFinite(sp.end)||!times?.length||meta.word_timing_excluded_rows?.includes(e.o)||
            times.some(([s,t],i)=>t<=s||s<Math.round(sp.t*100)*10||t>Math.round(sp.end*100)*10||
              i&&(times[i-1][0]>s||times[i-1][1]>t)))throw Error('PUBLIC_STRUCTURAL_TIMING_INVALID');
        }
      }
    }
    var continuity = payload && payload.continuity;
    const structuralHead=payload?.snapshot?.library?.texts?.[0]?.source_meta?.structural_rows_v1===true;
    if (structuralHead || continuity && (Object.prototype.hasOwnProperty.call(continuity, 'structural_v1') ||
        continuity.schema === 'STRUCTURAL_ROWS_V1' || continuity.kind === 'STRUCTURAL_ROWS_V1')) {
      if (opts.isCurrent && !opts.isCurrent()) return null;
      if (localId) {
        const current=Adapter.prepareImportBundle(payload)?.library?.texts?.[0];
        return current?completeStructuralLayer({localId,imported:false},current):{localId,imported:false};
      }
      const delta=continuity?.structural_v1;
      if (!delta || delta.to_snapshot_sha256 !== card.snapshot_sha256 ||
          !/^[a-f0-9]{64}$/.test(delta.from_snapshot_sha256 || '') ||
          typeof db.applyPublicStructuralRevision !== 'function') {
        throw Object.assign(new Error('PUBLIC_STRUCTURAL_CONTINUITY_UNAVAILABLE'), {code:'PUBLIC_STRUCTURAL_CONTINUITY_UNAVAILABLE'});
      }
      const fromKey=Adapter.localTextKey(slug,card.public_work_id,delta.from_snapshot_sha256);
      const id=await localIdByKey(db,fromKey);
      const prepared=Adapter.prepareImportBundle(payload);
      const texts=prepared?.library?.texts || [];
      if(texts.length!==1) throw new Error('PUBLIC_STRUCTURAL_PROJECTION');
      const work=texts[0];
      await checkStructuralTiming(work);
      if (opts.isCurrent && !opts.isCurrent()) return null;
      // No generic import fallback on a refused or failed worker transaction.
      try {
        const revised=await db.applyPublicStructuralRevision({id,scope:'public:'+slug+':'+card.public_work_id+':',
          fromKey,toKey:textKey,delta,remoteRows:(work.sentences||work.rows||[]).map(r=>({
            he_plain:r.he_plain??r.hebrew_plain??'',he_niqqud:r.he_niqqud??r.hebrew_niqqud??'',
            ru:r.ru??r.russian??'',translit:r.translit??'',translit_ru:r.translit_ru??''
          })),nextMeta:work.source_meta,title:work.title});
        return completeStructuralLayer(revised,work);
      } catch (error) {
        const already=await localIdByKey(db,textKey);
        if(already&&(!id||already===id))return {localId:already,imported:false,rebased:!!id};
        throw error;
      }
    }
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

  return { forgetLivePointers: function () { livePointers = Object.create(null); }, ensureBenYehudaWork: ensureBenYehudaWork, ensurePublicWork: ensurePublicWork, publicWorkUrl: publicWorkUrl,
    expectPublicSnapshot: expectPublicSnapshot, materializeMany: materializeMany, searchCards: searchCards, stripMarks: stripMarks, localIdByKey: localIdByKey };
});
