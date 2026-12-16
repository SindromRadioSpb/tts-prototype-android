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
  var PIECE_CHARS = 30000;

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

  // A client for enrich(): every line is pointed up front, in pieces of at most PIECE_CHARS (the server
  // takes 100 000 characters and 10 requests a minute); enrich then asks it 16 lines at a time.
  // fetchNiqqud(text) → the pointed lines of that text (same count) or throws. A piece that fails or
  // answers another number of lines leaves its lines empty: those rows stay unpointed, and say so.
  async function dictaClient(lines, fetchNiqqud) {
    var answers = new Map(), failed = 0, piece = [], size = 0, pieces = [];
    (Array.isArray(lines) ? lines : []).forEach(function (line) {
      var l = String(line || "");
      if (piece.length && size + l.length + 1 > PIECE_CHARS) { pieces.push(piece); piece = []; size = 0; }
      piece.push(l); size += l.length + 1;
    });
    if (piece.length) pieces.push(piece);
    for (var i = 0; i < pieces.length; i++) {
      var p = pieces[i], got = null;
      try { got = await fetchNiqqud(p.join("\n")); } catch (_) { got = null; }
      if (!Array.isArray(got) || got.length !== p.length) { failed++; continue; }
      p.forEach(function (l, k) { if (!answers.has(l)) answers.set(l, String(got[k] || "")); });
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
      return o;
    });
  }

  return { rows: rows, dictaClient: dictaClient, fromDicta: fromDicta, PIECE_CHARS: PIECE_CHARS };
});
