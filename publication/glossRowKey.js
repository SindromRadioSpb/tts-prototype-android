'use strict';
// The content key of a table row in the «В контексте (ИИ)» layer, computed on the server exactly like the browser's
// word-gloss-ai.js (rowPayloadFromData → payloadOf → keyOf): "r2" + fnv(he + "\u0001" + ru) + ":" + wordCount,
// where he = the row's vocalized words joined by one space and ru = the translation with whitespace collapsed.
// tests/glossRowKey.test.js runs the browser file itself and proves both give the same key.
const ReaderMorph = require('../public/js/reader-morph.js');

function fnv(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; }
  return h1.toString(16) + h2.toString(16);
}
const normText = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
function parseObj(v) { if (v && typeof v === 'object') return v; try { const o = JSON.parse(v); return o && typeof o === 'object' ? o : null; } catch (_) { return null; } }

// row: a snapshot row ({hebrew_niqqud, hebrew_plain, russian, meta?}) or a local sentence ({he_niqqud, he_plain, ru}).
// The row's words and translation exactly as the device sends them to /api/word-gloss-ctx: { he, ru, words:[{ w }] }.
function rowGlossInput(row) {
  if (!row) return null;
  let niq = String(row.he_niqqud || row.hebrew_niqqud || '').trim();
  if (!niq) { const m = parseObj(row.meta_json) || parseObj(row.meta); niq = String(m && m.niqqud_derived && m.niqqud_derived.value || '').trim(); }
  const words = niq ? ReaderMorph.words(niq) : ReaderMorph.words(String(row.he || row.he_plain || row.hebrew_plain || ''));
  if (!words.length) return null;
  return { he: words.join(' '), ru: normText(row.ru != null ? row.ru : row.russian), words: words.map(w => ({ w })) };
}

function rowGlossKey(row) {
  if (!row) return null;
  let niq = String(row.he_niqqud || row.hebrew_niqqud || '').trim();
  if (!niq) { const m = parseObj(row.meta_json) || parseObj(row.meta); niq = String(m && m.niqqud_derived && m.niqqud_derived.value || '').trim(); }
  const words = niq ? ReaderMorph.words(niq) : ReaderMorph.words(String(row.he || row.he_plain || row.hebrew_plain || ''));
  if (!words.length) return null;
  const ru = normText(row.ru != null ? row.ru : row.russian);
  return 'r2' + fnv(words.join(' ') + '\u0001' + ru) + ':' + words.length;
}

module.exports = { rowGlossKey, rowGlossInput, fnv, normText };
