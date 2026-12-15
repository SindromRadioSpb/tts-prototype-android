// Слой меток слов studio-word-timing-v1 — НЕОБЯЗАТЕЛЬНЫЙ и публикуемый, поверх дорожки строк.
// Спека: docs/superpowers/specs/2026-12-15-gemini-transcribe-design.md (§6.2, §7а.6, §8а).
// Запись строки привязана к её тексту (sha256 от NFC): правленая строка теряет слой и
// подсвечивается построчно, как раньше; остальные строки сохраняют пословную подсветку.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.WordTimingLayer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SCHEMA = 'studio-word-timing-v1';
  var VERSION = 1;
  var SENTENCE_END = /[.?!…]["'״”)]*$/;

  function cryptoObj() {
    if (typeof crypto !== 'undefined' && crypto.subtle) return crypto;
    return require('node:crypto').webcrypto;
  }

  async function textHash(text) {
    var bytes = new TextEncoder().encode(String(text == null ? '' : text).normalize('NFC'));
    var digest = await cryptoObj().subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  function linesFromWords(words, opts) {
    var pauseMs = (opts && opts.pauseMs) || 600;
    var maxMs = (opts && opts.maxMs) || 15000;
    var lines = [];
    var cur = null;
    function close() {
      if (!cur) return;
      cur.text = cur.words.map(function (w) { return w.text; }).join(' ');
      lines.push(cur);
      cur = null;
    }
    (words || []).forEach(function (w) {
      if (cur) {
        var last = cur.words[cur.words.length - 1];
        if (w.start_ms - last.end_ms >= pauseMs || w.end_ms - cur.start_ms > maxMs) close();
      }
      if (!cur) cur = { start_ms: w.start_ms, end_ms: w.end_ms, text: '', words: [] };
      cur.words.push(w);
      cur.end_ms = w.end_ms;
      if (SENTENCE_END.test(w.text)) close();
    });
    close();
    return lines;
  }

  async function buildLayer(segmentsWithWords) {
    var entries = [];
    for (var i = 0; i < (segmentsWithWords || []).length; i++) {
      var s = segmentsWithWords[i];
      if (!s || !s.caption_segment_id || !(s.words || []).length) continue;
      entries.push({
        caption_segment_id: s.caption_segment_id,
        text_sha256: await textHash(s.text),
        words: s.words.map(function (w) { return { t: w.text, s: w.start_ms, e: w.end_ms }; }),
      });
    }
    return { schema: SCHEMA, version: VERSION, entries: entries };
  }

  function mapWords(entry, fn) {
    return Object.assign({}, entry, { words: entry.words.map(function (w) { return { t: w.t, s: fn(w.s), e: fn(w.e) }; }) });
  }

  function applyOperation(layer, op) {
    var entries = (layer && layer.entries) || [];
    var type = op && op.type;
    var out;
    if (type === 'offset') {
      var d = Number(op.delta_ms) || 0;
      // media-package-core с confirm_clamp прижимает строки к 0 — метки слов тоже не уходят в минус.
      out = entries.map(function (e) { return mapWords(e, function (x) { return Math.max(0, x + d); }); });
    } else if (type === 'retime') {
      var scale = Number(op.scale), shift = Number(op.delta_ms) || 0;
      out = entries.map(function (e) { return mapWords(e, function (x) { return Math.round(x * scale) + shift; }); });
    } else if (type === 'replace_text_layout') {
      out = [];
    } else if (type === 'edit_text' || type === 'edit_timing' || type === 'split' || type === 'merge') {
      // Записанная операция split несёт tombstoned_caption_segment_id (ед. ч.), merge — массив.
      var drop = new Set([op.caption_segment_id, op.tombstoned_caption_segment_id].concat(op.tombstoned_caption_segment_ids || []).filter(Boolean));
      out = entries.filter(function (e) { return !drop.has(e.caption_segment_id); });
    } else {
      return layer;
    }
    return Object.assign({}, layer, { entries: out });
  }

  async function wordsForSegment(layer, segment) {
    if (!layer || !segment) return null;
    var entry = (layer.entries || []).find(function (e) { return e.caption_segment_id === segment.caption_segment_id; });
    if (!entry || entry.text_sha256 !== await textHash(segment.text)) return null;
    return entry.words.map(function (w) { return { text: w.t, start_ms: w.s, end_ms: w.e }; });
  }

  function validateLayer(json) {
    if (!json || typeof json !== 'object') return { ok: false, error: 'NOT_OBJECT' };
    if (json.schema !== SCHEMA) return { ok: false, error: 'SCHEMA' };
    if (json.version !== VERSION) return { ok: false, error: 'VERSION' };
    if (!Array.isArray(json.entries)) return { ok: false, error: 'ENTRIES' };
    for (var i = 0; i < json.entries.length; i++) {
      var e = json.entries[i];
      if (!e || typeof e.caption_segment_id !== 'string' || !/^[0-9a-f]{64}$/.test(String(e.text_sha256)) || !Array.isArray(e.words)) return { ok: false, error: 'ENTRY' };
      for (var j = 0; j < e.words.length; j++) {
        var w = e.words[j];
        if (!w || typeof w.t !== 'string' || !Number.isFinite(w.s) || !Number.isFinite(w.e) || w.s < 0 || w.s > w.e) return { ok: false, error: 'WORD' };
      }
    }
    return { ok: true };
  }

  return {
    SCHEMA: SCHEMA,
    VERSION: VERSION,
    linesFromWords: linesFromWords,
    buildLayer: buildLayer,
    applyOperation: applyOperation,
    wordsForSegment: wordsForSegment,
    validateLayer: validateLayer,
  };
});
