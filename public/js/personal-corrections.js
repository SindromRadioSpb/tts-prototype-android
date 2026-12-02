// public/js/personal-corrections.js — dot's corrections of the owner's personal materials reach the owner's device
// (live corpora phase 4, plan docs/superpowers/plans/2026-12-02-live-corpora-p4-personal.md).
//
// The server only journals a change (status pending); this device applies it right after its regular cloud sync,
// when its copy is current, and the next sync carries the corrected text to the cloud and the owner's other devices.
// Rule (as for public corrections in the Room): a row still holding the expected text takes the replacement; a row
// the owner changed keeps the owner's text (verdict "changed"); a text not on this device waits for another device.
// A promoted Studio material changes only through a new table revision (as a Studio inline edit does).
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PersonalCorrections = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  var ID = /^pcr_[a-f0-9]{24}$/;
  function same(a, b) { return String(a == null ? "" : a) === String(b == null ? "" : b); }
  function verdict(current, c) { return same(current, c.replacement) ? "noop" : same(current, c.expected) ? "applied" : "changed"; }

  // deps: { ldb (local-db module), jfetch(method, path, body) → { status, json }, repo: MaterialRevisionRepository
  //   instance or null, device: short label }
  // → { ok, applied, noop, changed, missing, waiting, withdrawn, failed }
  async function applyPending(deps) {
    var out = { ok: true, applied: 0, noop: 0, changed: 0, missing: 0, waiting: 0, withdrawn: 0, failed: 0 };
    var res = await deps.jfetch("GET", "/api/personal-corrections/pending");
    if (!res || res.status !== 200 || !res.json || !Array.isArray(res.json.pending)) return { ok: false, skipped: res ? res.status : 0 };
    var byText = new Map();
    res.json.pending.forEach(function (c) {
      if (!c || !ID.test(String(c.correction_id)) || c.field !== "russian" || typeof c.replacement !== "string") return;
      if (!byText.has(c.text_key)) byText.set(c.text_key, []);
      byText.get(c.text_key).push(c);
    });
    for (var entry of byText) {
      var key = entry[0], changes = entry[1], results;
      try {
        var t = await deps.ldb.dbQuery("SELECT id FROM texts WHERE text_key = ?", [key]);
        if (!t || !t.length) { out.waiting += changes.length; continue; }
        results = await applyToText(deps, String(t[0].id), changes);
      } catch (e) {
        out.failed += changes.length;
        try { console.warn("[personal-corrections] apply failed:", key, e && e.message); } catch (_) {}
        continue;
      }
      for (var i = 0; i < results.length; i++) {
        var r = results[i];
        var sent = await deps.jfetch("POST", "/api/personal-corrections/" + encodeURIComponent(r.c.correction_id) + "/receipt", { result: r.result, device: deps.device || "" });
        if (!sent || sent.status !== 200) { out.failed++; continue; }
        // Withdrawn while this device applied it: put the row back if it still holds the replacement.
        if (sent.json && sent.json.withdrawn && r.result === "applied") {
          try { await applyToText(deps, r.textId, [{ correction_id: r.c.correction_id, order_index: r.c.order_index, row_id: r.c.row_id, field: "russian", expected: r.c.replacement, replacement: r.c.expected }]); } catch (_) {}
          out.withdrawn++;
          continue;
        }
        out[r.result]++;
      }
    }
    return out;
  }

  function findRow(rows, c, idOf, indexOf) {
    var byId = c.row_id ? rows.find(function (x) { return same(idOf(x), c.row_id); }) : null;
    return byId || rows.find(function (x) { return Number(indexOf(x)) === Number(c.order_index); }) || null;
  }

  async function applyToText(deps, textId, changes) {
    var ldb = deps.ldb, results = [];
    var material = deps.repo ? await deps.repo.getMaterialByText(textId) : null;
    if (material) {
      var base = await deps.repo.getCurrentRevision(material.material_id);
      var rows = JSON.parse(JSON.stringify(base.rows || [])), touched = [];
      changes.forEach(function (c) {
        var row = findRow(rows, c, function (x) { return x.stable_row_id; }, function (x) { return rows.indexOf(x); });
        if (!row) { results.push({ c: c, textId: textId, result: "missing" }); return; }
        var v = verdict(row.ru, c);
        if (v === "applied") {
          row.ru = c.replacement;
          row.field_meta = Object.assign({}, row.field_meta || {});
          row.field_meta.ru = { authority: "user", locked: true, status: "current" };
          touched.push(String(row.stable_row_id));
        }
        results.push({ c: c, textId: textId, result: v });
      });
      if (touched.length) {
        await deps.repo.commitRevision({ material_id: material.material_id, base_table_revision_id: base.table_revision_id, rows: rows,
          impact: { kind: "dot_correction", stable_row_ids: touched, field: "ru", zero_provider_calls: true } });
      }
      return results;
    }
    var sentences = await ldb.dbQuery("SELECT id, order_index, ru FROM sentences WHERE text_id = ?", [textId]);
    for (var i = 0; i < changes.length; i++) {
      var c = changes[i];
      var s = findRow(sentences, c, function (x) { return x.id; }, function (x) { return x.order_index; });
      if (!s) { results.push({ c: c, textId: textId, result: "missing" }); continue; }
      var v2 = verdict(s.ru, c);
      if (v2 === "applied") { await ldb.updateSentence(textId, s.id, { ru: c.replacement }); s.ru = c.replacement; }
      results.push({ c: c, textId: textId, result: v2 });
    }
    return results;
  }

  return { applyPending: applyPending, applyToText: applyToText };
});
