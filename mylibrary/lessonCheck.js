'use strict';
// A part of a study book as dot hands it in: rows made from the page, each naming the source lines it comes from.
// Every source line is in a row or is left out with a reason; what differs from the file is shown to the reader.
const { hebrewMatchKey, unpointed } = require('../assistant/ordersRepo');
const { tableRow, glossRow } = require('../assistant/orderWork');
const { wordGlossLayerReport } = require('../publication/materialArchive');
const { rowGlossInput } = require('../publication/glossRowKey');
const KINDS = ['heading', 'text', 'note', 'caption'], ROW_MAX = 600, FIELD_MAX = 8000, PART_LINES = 40, PART_ROWS = 160, CHANGED = 0.15;
const HEBREW = /[א-ת]/, POINTS = /[\u05b0-\u05bc\u05c1\u05c2\u05c7]/;
const err = (error, detail) => ({ error, detail });
const letters = s => hebrewMatchKey(s).toLowerCase().match(/\p{L}/gu) || [];
const filled = v => typeof v === 'string' && v.trim() !== '';
const line = v => String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

// How much two texts differ in letters, whatever their order: a line a PDF gives backwards is the same line.
function change(was, is) {
  const count = new Map();
  for (const c of letters(was)) count.set(c, (count.get(c) || 0) + 1);
  let total = 0, added = 0;
  for (const n of count.values()) total += n;
  for (const c of letters(is)) { const n = count.get(c) || 0; if (n) count.set(c, n - 1); else added++; }
  let lost = 0;
  for (const n of count.values()) lost += n;
  return Math.max(lost, added) / Math.max(1, total);
}
// Spaces and punctuation are not a correction worth a mark.
const spoken = s => hebrewMatchKey(s).replace(/[^\p{L}\p{N}]+/gu, '');
const sameText = (was, is) => spoken(was) === spoken(is);
// Rows joined through common source lines are compared together.
function groups(rows) {
  const parent = new Map(), root = x => { while (parent.get(x) !== x) x = parent.get(x); return x; };
  for (const r of rows) for (const s of r.src) { if (!parent.has(s)) parent.set(s, s); parent.set(root(s), root(r.src[0])); }
  const out = new Map();
  for (const r of rows) { const k = root(r.src[0]); if (!out.has(k)) out.set(k, { src: new Set(), rows: [] }); const g = out.get(k); r.src.forEach(s => g.src.add(s)); g.rows.push(r); }
  return [...out.values()].map(g => ({ src: [...g.src].sort((a, b) => a - b), rows: g.rows }));
}

function checkPart(source, part, model = 'dot') {
  const { src_from: from, src_to: to, rows, skipped = [] } = part || {};
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= source.length || to - from >= PART_LINES
    || !Array.isArray(rows) || rows.length > PART_ROWS || !Array.isArray(skipped)) return err('PART_RANGE_INVALID', { lines: source.length });
  const pages = [source[0].page, source.at(-1).page], used = new Set(), out = [], context = [];
  const places = list => Array.isArray(list) && list.length && list.every(Number.isInteger) ? [...new Set(list)].sort((a, b) => a - b) : null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], src = places(r?.src);
    if (!src) return err('ROW_FIELD_MISSING', { row: i, field: 'src' });
    if (src[0] < from || src.at(-1) > to) return err('PART_BORDER', { row: i, src, from, to });
    const kind = r.kind ?? 'text', page = r.page ?? source[src[0]].page;
    if (!KINDS.includes(kind)) return err('KIND_INVALID', { row: i });
    if (!Number.isInteger(page) || page < pages[0] || page > pages[1]) return err('PAGE_INVALID', { row: i, from: pages[0], to: pages[1] });
    if (!filled(r.he_plain)) return err('ROW_FIELD_MISSING', { row: i, field: 'he_plain' });
    const he = line(unpointed(r.he_plain));
    if (he.length > ROW_MAX) return err('ROW_TOO_LONG', { row: i, max: ROW_MAX });
    const all = letters(he), hebrew = HEBREW.test(he) && !(r.lang && r.lang !== 'he');
    if (!hebrew && all.filter(c => HEBREW.test(c)).length > all.length / 2) return err('LANG_INVALID', { row: i });
    const row = { ...r, he_plain: he, ru: filled(r.ru) || all.length ? r.ru : he, ...(hebrew ? {} : { he_niqqud: '', translit: '', translit_ru: '' }) };
    for (const f of hebrew ? ['ru', 'he_niqqud', 'translit', 'translit_ru'] : ['ru']) {
      if (!filled(row[f])) return err('ROW_FIELD_MISSING', { row: i, field: f });
      if (row[f].length > FIELD_MAX) return err('ROW_FIELD_TOO_LONG', { row: i, field: f });
    }
    if (hebrew && (he.match(/[א-ת]{2,}/g) || []).length >= 3 && !POINTS.test(row.he_niqqud.normalize('NFKD'))) return err('ROW_FIELD_MISSING', { row: i, field: 'he_niqqud' });
    const table = tableRow(row, 0, he), g = hebrew ? glossRow(row, 0, table, model) : null, input = hebrew ? rowGlossInput(table) : null;
    const report = g && wordGlossLayerReport({ schema: 'word-gloss-ai-layer-v1', rows: [g] }, 1), gloss = report?.layer?.rows[0] || null;
    if (input?.words.length && !gloss) context.push({ row: i, src, reason: report?.rejected[0]?.reason || 'CONTEXT_MISSING', words: input.words.map(w => w.w) });
    src.forEach(s => used.add(s));
    out.push({ src, page, kind, table, gloss, noContext: !!input?.words.length && !gloss, ...(filled(r.fixed) ? { fixed: line(r.fixed).slice(0, 300) } : {}) });
  }
  const left = [];
  for (const s of skipped) {
    const src = places(s?.src);
    if (!src) return err('ROW_FIELD_MISSING', { field: 'skipped.src' });
    if (src[0] < from || src.at(-1) > to) return err('PART_BORDER', { src, from, to });
    const reason = line(s.reason ?? '');
    if (!/[а-яё]/i.test(reason) || reason.length < 5) return err('REASON_REQUIRED', { src });
    const twice = src.filter(x => used.has(x));
    if (twice.length) return err('SOURCE_TWICE', { src: twice });
    src.forEach(x => used.add(x));
    left.push({ src, reason: reason.slice(0, 200) });
  }
  const lost = [];
  for (let i = from; i <= to; i++) if (!used.has(i)) lost.push(i);
  if (lost.length) return err('SOURCE_LOST', { src: lost });
  for (const g of groups(out)) {
    if (g.src.some(s => source[s].text === null) || g.rows.some(r => r.fixed)) continue;
    if (change(g.src.map(s => source[s].text).join(' '), g.rows.map(r => r.table.hebrew_plain).join(' ')) > CHANGED) return err('TEXT_CHANGED', { row: out.indexOf(g.rows[0]), src: g.src });
  }
  return { ok: true, body: { rows: out, skipped: left }, context };
}

// The latest part wins for the lines it covers; a row that has lost one of its lines goes away whole.
function assemble(source, parts) {
  const owner = new Array(source.length).fill(-1);
  parts.forEach((p, k) => { for (let i = p.from; i <= p.to; i++) owner[i] = k; });
  const mine = (x, k) => x.src.every(s => owner[s] === k), covered = new Set(), rows = [], skipped = new Map();
  parts.forEach((p, k) => {
    for (const r of p.body.rows) if (mine(r, k)) { rows.push(r); r.src.forEach(s => covered.add(s)); }
    for (const s of p.body.skipped) if (mine(s, k)) { s.src.forEach(x => covered.add(x)); if (!skipped.has(s.reason)) skipped.set(s.reason, []); skipped.get(s.reason).push(...s.src); }
  });
  rows.sort((a, b) => a.src[0] - b.src[0]);
  const missing = [];
  for (let i = 0; i < source.length; i++) if (!covered.has(i)) { if (missing.at(-1)?.[1] === i - 1) missing.at(-1)[1] = i; else missing.push([i, i]); }
  const layers = new Map();
  for (const g of groups(rows)) {
    const unread = g.src.some(s => source[s].text === null), was = g.src.map(s => source[s].text).filter(Boolean).join('\n');
    const changed = !unread && !sameText(was, g.rows.map(r => r.table.hebrew_plain).join(''));
    for (const r of g.rows) layers.set(r, { page: r.page, kind: r.kind, was, unread, changed, ...(r.fixed ? { fixed: r.fixed } : {}) });
  }
  const list = rows.map(r => layers.get(r));
  return { src: rows.map(r => r.src), made: rows, rows: rows.map((r, i) => ({ ...r.table, order_index: i })), gloss: rows.flatMap((r, i) => r.gloss ? [{ ...r.gloss, order_index: i }] : []), layers: list,
    fixed: list.filter(l => l.changed || l.fixed).length, missing, withoutContext: [...new Set(rows.filter(r => r.noContext).flatMap(r => r.src))].sort((a, b) => a - b),
    skipped: [...skipped].map(([reason, src]) => ({ reason, lines: src.sort((a, b) => a - b).map(s => source[s]) })) };
}

module.exports = { checkPart, assemble, change };
