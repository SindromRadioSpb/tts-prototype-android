// A PDF gives the lines of the printed page, not sentences. Inside a paragraph the line break becomes a space:
// the length never changes, so places in the stored text stay true. Used by the reader and by the lesson portions.
const LIST = /^\s*(?:[•●▪◦*–—-]\s|(?:\d{1,3}|[א-ת]{1,2}|[a-zA-Zа-яА-Я])[.)]\s)/u;
const LETTERS = /\p{L}/u;
const MIN_WIDTH = 35;

// Some PDFs put every word, or pieces of one printed line, on lines of their own. Where such pieces are frequent
// the text is a running one: it is joined whole and cut again after a sentence.
const NEAR = 10, FREQUENT = 0.25, PARAGRAPH = 300, SENTENCE_END = /[.?!׃…]["'”״׳)\]]*$/;
function looseLines(parts) {
  const full = [];
  parts.forEach((p, i) => { const s = p.trim(); if (s) full.push([i, /\s/.test(s) ? 0 : 1, s]); });
  const joined = new Uint8Array(parts.length);   // 1: this line continues the one before it
  let sum = 0, from = 0, to = 0, size = 0;
  for (let k = 0; k < full.length; k++) {
    while (to < full.length && to <= k + NEAR) sum += full[to++][1];
    while (from < k - NEAR) sum -= full[from++][1];
    const [i, , line] = full[k], before = k ? full[k - 1] : null;
    const loose = sum >= 6 && sum / (to - from) >= FREQUENT;
    if (before && loose && !(SENTENCE_END.test(before[2]) && size > PARAGRAPH && LETTERS.test(line))) { for (let x = before[0] + 1; x <= i; x++) joined[x] = 1; size += line.length + 1; } else size = line.length;
  }
  return joined;
}

export function joinLines(text) {
  const parts = String(text).split('\n'), loose = looseLines(parts);
  const lengths = parts.map(l => l.trim().length).filter(Boolean).sort((a, b) => a - b);
  const width = lengths[Math.floor(lengths.length * 0.75)] || 0;
  let out = parts[0];
  for (let i = 1; i < parts.length; i++) {
    const before = parts[i - 1].trim(), after = parts[i].trim();
    // a short line ends its paragraph, a line without letters is a page number or an ornament
    const same = loose[i] || (width >= MIN_WIDTH && before.length >= width * 0.6 && after && !LIST.test(after) && LETTERS.test(before) && LETTERS.test(after));
    out += (same ? ' ' : '\n') + parts[i];
  }
  return out;
}
