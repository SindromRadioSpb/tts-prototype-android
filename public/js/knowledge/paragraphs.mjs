// A PDF gives the lines of the printed page, not sentences. Inside a paragraph the line break becomes a space:
// the length never changes, so places in the stored text stay true. Used by the reader and by the lesson portions.
const LIST = /^\s*(?:[•●▪◦*–—-]\s|(?:\d{1,3}|[א-ת]{1,2}|[a-zA-Zа-яА-Я])[.)]\s)/u;
const LETTERS = /\p{L}/u;
const MIN_WIDTH = 35;

export function joinLines(text) {
  const parts = String(text).split('\n');
  const lengths = parts.map(l => l.trim().length).filter(Boolean).sort((a, b) => a - b);
  const width = lengths[Math.floor(lengths.length * 0.75)] || 0;
  if (width < MIN_WIDTH) return String(text);
  let out = parts[0];
  for (let i = 1; i < parts.length; i++) {
    const before = parts[i - 1].trim(), after = parts[i].trim();
    // a short line ends its paragraph, a line without letters is a page number or an ornament
    const same = before.length >= width * 0.6 && after && !LIST.test(after) && LETTERS.test(before) && LETTERS.test(after);
    out += (same ? ' ' : '\n') + parts[i];
  }
  return out;
}
