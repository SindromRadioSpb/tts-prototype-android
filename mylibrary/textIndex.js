'use strict';
// What the full-text index holds for a page and how a question is put to it.
const HE_MARKS = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/g;
const BIDI = /[\u00ad\u200c-\u200f\u202a-\u202e\u2066-\u2069]/g;
// The same words as projection() in tools/knowledge-local/catalog_db.py.
const projection = text => String(text).normalize('NFKC').replace(BIDI, '').replace(HE_MARKS, '')
  .toLowerCase().replaceAll('ё', 'е').replaceAll('־', ' ');

// A pointed word is indexed a second time with its vowels spelled as Latin letters (one FTS token), so a rare
// reading is found among thousands of pages with the same letters.
const POINTED = /[א-ת][א-ת\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]*/g;
const VOWEL = /[\u05b0-\u05bc\u05c1\u05c2\u05c7]/;
function pointedTokens(text) {
  const s = String(text);
  if (!VOWEL.test(s) && !/[\ufb1d-\ufb4e]/.test(s)) return [];
  const out = new Set();
  for (const [word] of s.normalize('NFKC').replace(BIDI, '').matchAll(POINTED)) {
    if (!VOWEL.test(word)) continue;
    const token = word.replace(/[\u0591-\u05af\u05bd\u05bf\u05c4\u05c5]/g, '')
      .replace(/[\u05b0-\u05bc\u05c1\u05c2\u05c7]/g, c => String.fromCharCode(97 + ((c.charCodeAt(0) - 0x5b0) % 24)));
    if (token.replace(/[a-z]/g, '').length > 1) out.add(token);
  }
  return [...out];
}
const indexText = text => [projection(text), ...pointedTokens(text)].join(' ');

// lexical_expression() of tools/knowledge-local/retrieval.py. Only dictionary tokens enter the FTS grammar.
const PREFIXES = [...new Set([...'בהוכלמש', ...['', 'ו'].flatMap(w => ['', 'ש'].flatMap(x => [...'בכלמה'].map(y => w + x + y)))])].sort();
function expression(groups) {
  const parts = [];
  for (const group of groups) {
    const forms = new Set();
    for (const token of group) {
      if (!/^[\p{L}\p{N}]{1,180}$/u.test(token)) continue;
      forms.add(`"${token}"${/^[а-я]+$/.test(token) ? '*' : ''}`);
      if (/^[א-ת]{2,}$/.test(token)) for (const p of PREFIXES) forms.add(`"${p}${token}"`);
    }
    if (forms.size) parts.push(`(${[...forms].join(' OR ')})`);
  }
  return parts.join(' AND ');
}

module.exports = { projection, pointedTokens, indexText, expression };
