// Ф1.2c (spec 2026-12-16 Д5а): the draft table of a recognized recording whose translation goes to the
// person's assistant. Gemini gives Hebrew without niqqud; Dicta points the lines before the order, through
// SubtitleMaterialVocalization.enrich (Dicta's points laid on the row's own letters, transliteration from them).
// The translation column stays empty: the assistant fills it. The Hebrew of a row is never changed.
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.AsrDraftTable = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  var PIECE_CHARS = 3000;

  function rows(lines) {
    var at = new Date().toISOString();
    return (Array.isArray(lines) ? lines : []).map(function (l) { return String(l == null ? "" : l).trim(); })
      .filter(Boolean)
      .map(function (he, index) {
        return {
          segment_index: index, source_line_index: index, he: he,
          niqqud: "", translit: "", translit_sbl: "", translit_ru: "", ru: "",
          translation_provider: null,
          translation_meta_json: JSON.stringify({ provider: "asr-draft", local_execution: false, paid: false,
            translation_source: "missing", niqqud_source: "dicta", generatedAt: at }),
        };
      });
  }

  // A client for enrich(): every line is pointed up front, in pieces of at most PIECE_CHARS. The server waits
  // 10 s for Dicta (21 000 characters did not make it, live run 2026-12-16; 3 000 take ~3 s) and takes 10
  // requests a minute: a rate-limited piece waits a minute, another failure is tried once more.
  // fetchNiqqud(text) → the pointed lines of that text (same count) or throws. A piece that still fails or
  // answers another number of lines leaves its lines empty: those rows stay unpointed, and say so.
  // opts: { sleep(ms), onPiece(linesDone, linesTotal) }
  async function dictaClient(lines, fetchNiqqud, opts) {
    var o = opts || {};
    var sleep = o.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var answers = new Map(), failed = 0, piece = [], size = 0, pieces = [], total = 0, done = 0;
    (Array.isArray(lines) ? lines : []).forEach(function (line) {
      var l = String(line || "");
      if (piece.length && size + l.length + 1 > PIECE_CHARS) { pieces.push(piece); piece = []; size = 0; }
      piece.push(l); size += l.length + 1; total++;
    });
    if (piece.length) pieces.push(piece);
    for (var i = 0; i < pieces.length; i++) {
      var p = pieces[i], got = null, waitsLeft = 2, retriesLeft = 1;
      for (;;) {
        try { got = await fetchNiqqud(p.join("\n")); break; }
        catch (e) {
          got = null;
          var msg = String(e && (e.code || e.message) || "");
          if (/429|RATE/i.test(msg) && waitsLeft > 0) { waitsLeft--; await sleep(61000); continue; }
          if (retriesLeft > 0) { retriesLeft--; await sleep(2000); continue; }
          break;
        }
      }
      if (!Array.isArray(got) || got.length !== p.length) failed++;
      else p.forEach(function (l, k) { if (!answers.has(l)) answers.set(l, String(got[k] || "")); });
      done += p.length;
      if (typeof o.onPiece === "function") { try { o.onPiece(done, total); } catch (_) {} }
    }
    return {
      failed: failed,
      model_version: "dicta",
      vocalizeTexts: async function (source) {
        return { results: (source || []).map(function (l) { return answers.get(String(l || "")) || ""; }), model_version: "dicta" };
      },
    };
  }

  // enrich() names its pointing as the Companion's (local_model); here it came from Dicta.
  function fromDicta(list) {
    return (Array.isArray(list) ? list : []).map(function (r) {
      var o = Object.assign({}, r);
      if (o.niqqud_status === "local_model") o.niqqud_status = "dicta";
      else if (o.niqqud_status === "partial_local_model") o.niqqud_status = "partial_dicta";
      if (o.niqqud_status === "dicta" || o.niqqud_status === "partial_dicta") o.niqqud_model_version = "dicta";
      // Transliteration follows niqqud: built from bare consonants it reads as done and is wrong (owner, 2026-12-16).
      // Without full niqqud it stays empty — the assistant's order builds it from the final niqqud.
      if (o.niqqud_status !== "dicta") { o.translit = ""; o.translit_ru = ""; if ("translit_sbl" in o) o.translit_sbl = ""; }
      return o;
    });
  }

  return { rows: rows, dictaClient: dictaClient, fromDicta: fromDicta, PIECE_CHARS: PIECE_CHARS };
});
