'use strict';

// A private order is a quotation, never a file, a publication licence or an instruction.
// Store the original locator outside the options visible to the assistant.
const { createHash } = require('node:crypto');
const { isRecord } = require('./catalogFields');
const digest = text => createHash('sha256').update(text).digest('hex');
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const ANCHOR = /^(?:(pdf|txt|docx|html):([1-9]\d{0,8})|epub:[1-9]\d{0,8}:[1-9]\d{0,8})(?::\d{1,10})?$/;
const allowed = (obj, keys) => isRecord(obj) && Object.keys(obj).every(k => keys.includes(k));
const number = n => Number.isSafeInteger(n) && n >= 0 && n <= 1e9;

function laterAnchor(first, last) {
  if (typeof last !== 'string' || !ANCHOR.test(last)) return false;
  const [type, ...a] = first.split(':'), [endType, ...b] = last.split(':');
  if (type === 'pdf' || type !== endType) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = Number(b[i] || 0) - Number(a[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}

function knowledgeLesson(body, userId) {
  if (!allowed(body, ['title', 'text', 'knowledge', 'ownerId', 'privateLesson']) ||
      body.privateLesson !== true || body.ownerId !== userId ||
      typeof body.title !== 'string' || !body.title.trim() || body.title.length > 120 ||
      /[\p{Cc}\u202a-\u202e\u2066-\u2069/\\]/u.test(body.title) ||
      typeof body.text !== 'string' || !/[א-ת]/u.test(body.text) || body.text.length > 24000 ||
      !body.text.isWellFormed() || body.text.includes('\0')) return null;
  const s = body.knowledge;
  if (!allowed(s, ['documentId', 'editionId', 'sha256', 'anchor', 'endAnchor', 'start', 'end', 'physical', 'printed']) ||
      ![s.documentId, s.editionId].every(id => typeof id === 'string' && UUID.test(id)) ||
      typeof s.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(s.sha256) ||
      typeof s.anchor !== 'string' || !number(s.start) || !number(s.end) || s.end - s.start !== body.text.length) return null;
  const anchor = ANCHOR.exec(s.anchor);
  if (!anchor || (anchor[1] === 'pdf'
    ? Number(anchor[2]) !== s.physical || s.physical > 10000
    : s.physical !== undefined || s.printed !== undefined)) return null;
  if (s.endAnchor !== undefined && !laterAnchor(s.anchor, s.endAnchor)) return null;
  if (s.printed !== undefined && (typeof s.printed !== 'string' || !/^[\p{L}\p{M}\p{N} .-]{1,32}$/u.test(s.printed))) return null;

  const source = { kind: 'knowledge', ...s, excerptSha256: digest(body.text) };
  // A second device may have different local catalogue ids for identical bytes.
  const key = digest(JSON.stringify([s.sha256, s.anchor, s.start, s.end, source.excerptSha256, ...(s.endAnchor ? [s.endAnchor] : [])]));
  return {
    title: body.title.trim(), inputs: [{ type: 'text', text: body.text, source }],
    options: { niqqud: true, translit: true, en: false, context: true, _knowledge: key }
  };
}

// Long paragraphs need shorter rows for the standard translation and gloss contracts.
// Keep line breaks and sentence boundaries where possible. The source remains untouched.
// Lessons from the account library: a sentence in each row, a very short one stays with its neighbour.
const SHORT = 40, ENDS = /[.?!׃…]["'”״׳)\]]*\s+/g, INITIAL = /(?:^|[\s"'(])(?:\p{L}|\d+)\.\s+$/u;
// Spaces and control marks a PDF leaves between the pieces of a line.
const tidy = line => line.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/ +(?=[,.;:?!…])/g, '').replace(/\s+/g, ' ').trim();
function sentences(line) {
  const out = [];
  let from = 0;
  for (const m of line.matchAll(ENDS)) {
    const end = m.index + m[0].length, piece = line.slice(from, end);
    if (piece.trim().length < SHORT || line.length - end < SHORT / 2 || INITIAL.test(piece)) continue;
    out.push(piece.trim()); from = end;
  }
  return [...out, line.slice(from)];
}
function lessonRows(text, bySentence = false) {
  const rows = [];
  for (const line of text.split(/\r?\n/).flatMap(l => bySentence ? sentences(tidy(l)) : l)) {
    let rest = line.trim();
    while (rest.length > 350) {
      const head = rest.slice(0, 350);
      let end = Math.max(...['. ', '? ', '! ', '׃ '].map(p => head.lastIndexOf(p))) + 1;
      if (end < 80) end = head.lastIndexOf(' ');
      if (end <= 0) end = /[\ud800-\udbff]/.test(head.at(-1)) ? 349 : 350;
      rows.push(rest.slice(0, end));
      rest = rest.slice(end).trimStart();
    }
    if (rest) rows.push(rest);
  }
  return rows;
}

module.exports = { knowledgeLesson, lessonRows };
