'use strict';
// Reading and filling a News draft and the day overview through the editor connector (plan
// docs/superpowers/plans/2026-12-11-editor-connector.md, Task 6). Pure functions over the objects; the tools read and
// write the files. What may be written follows news/harvest/dotTask.md, Part 1 and Part 2: the original's text,
// paragraphs, source, Hebrew titles, story key and photo files are never touched.
const MaterialArchive = require('../publication/materialArchive');
const { rowGlossKey, rowGlossInput } = require('../publication/glossRowKey');

const ROWS_MAX = 100;
const GLOSS_FILE = 'or.word-gloss-ai.json';
const ROW_FIELDS = new Set(['he_niqqud', 'ru', 'translit', 'translit_ru', 'en', 'field_meta']);
const ROW_TEXT = ['he_niqqud', 'ru', 'translit', 'translit_ru', 'en'];
const ARTICLE_FIELDS = new Set(['title_ru', 'subtitle_ru', 'summary_ru', 'sensitive', 'glossary', 'abbreviations', 'entities', 'questions', 'story_title_ru', 'tags']);
const PHOTO_FIELDS = new Set(['caption_ru', 'alt_ru']);
const OVERVIEW_FIELDS = ['title_ru', 'subtitle_ru', 'lead_ru'];
const str = v => typeof v === 'string' && v.trim().length > 0;
const clone = v => JSON.parse(JSON.stringify(v));

const original = draft => {
  const vs = (draft && draft.learning && draft.learning.versions) || [];
  return vs.find(v => v && v.level === 'OR') || vs[0] || null;
};

function readArticle(draft, glossLayer, { from = 0, to } = {}) {
  const l = draft.learning || {}, rows = (original(draft) || {}).rows || [];
  const a = Math.max(0, Number.isInteger(from) ? from : 0);
  const b = Math.min(rows.length - 1, Number.isInteger(to) ? to : a + ROWS_MAX - 1, a + ROWS_MAX - 1);
  const glossed = new Set(((glossLayer && glossLayer.rows) || []).map(g => g.order_index));
  const fields = { title_he: l.title_he || null, title_ru: l.title_ru || '', summary_ru: l.summary_ru || '', sensitive: l.sensitive || null };
  if (l.subtitle_he) Object.assign(fields, { subtitle_he: l.subtitle_he, subtitle_ru: l.subtitle_ru || '' });
  for (const k of ['glossary', 'abbreviations', 'entities', 'questions', 'story_title_ru', 'tags']) if (l[k] != null) fields[k] = l[k];
  return {
    fields,
    photos: (draft.images || []).map((im, index) => ({ index, file: im.file, role: im.role, ...(im.after_p != null ? { after_p: im.after_p } : {}),
      ...(im.caption_he ? { caption_he: im.caption_he, caption_ru: im.caption_ru || '' } : {}), alt_ru: im.alt_ru || '' })),
    row_count: rows.length,
    rows: rows.slice(a, b + 1).map((r, k) => ({ i: a + k, p: r.p, he_plain: r.he_plain, he_niqqud: r.he_niqqud || '', ru: r.ru || '',
      translit: r.translit || '', translit_ru: r.translit_ru || '', ...(r.en ? { en: r.en } : {}), has_gloss: glossed.has(a + k) })),
  };
}

// → { draft, glossLayer, problems }. Each row and each field is applied on its own: one refused does not stop the rest.
function applyArticle(draft0, glossLayer0, { fields, photos, rows } = {}, { label = 'assistant' } = {}) {
  const draft = clone(draft0), problems = [];
  const l = draft.learning = draft.learning || {};
  const or = original(draft);
  const layerRows = new Map((((glossLayer0 && glossLayer0.rows) || [])).map(g => [g.order_index, clone(g)]));

  for (const [k, v] of Object.entries(fields || {})) {
    if (!ARTICLE_FIELDS.has(k) || (k === 'subtitle_ru' && !str(l.subtitle_he))) { problems.push({ field: k, code: 'FIELD_FORBIDDEN' }); continue; }
    l[k] = v;
  }
  (photos || []).forEach(ph => {
    const im = Number.isInteger(ph && ph.index) ? (draft.images || [])[ph.index] : null;
    if (!im) { problems.push({ photo: ph && ph.index, code: 'PHOTO_NOT_FOUND' }); return; }
    for (const [k, v] of Object.entries(ph)) {
      if (k === 'index') continue;
      if (!PHOTO_FIELDS.has(k) || (k === 'caption_ru' && !str(im.caption_he))) { problems.push({ photo: ph.index, field: k, code: 'FIELD_FORBIDDEN' }); continue; }
      im[k] = String(v);
    }
  });

  if (rows) {
    const list = or ? or.rows : [];
    const { from, to, items } = rows;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= list.length || !Array.isArray(items) || items.length !== to - from + 1) {
      problems.push({ code: 'ROWS_RANGE_MISMATCH' });
    } else {
      items.forEach((item, k) => {
        const i = from + k, row = list[i];
        const bad = Object.keys(item || {}).find(f => !ROW_FIELDS.has(f) && f !== 'glosses' && f !== 'mwe');
        if (!item || typeof item !== 'object' || bad) { problems.push({ row: i, code: 'FIELD_FORBIDDEN', field: bad || null }); return; }
        // Who wrote a field is the server's to say: the connection's assistant, whatever field_meta the item carries.
        const meta = { ...(row.field_meta || {}) };
        for (const f of ROW_TEXT) if (item[f] != null) { row[f] = String(item[f]); meta[f] = { authority: 'provider', provider: label }; }
        row.field_meta = meta;
        if (Array.isArray(item.glosses)) {
          const g = { order_index: i, key: rowGlossKey(row), model: String(label).slice(0, 80), glosses: item.glosses.map(x => ({ gloss: String(x && x.gloss || ''), ...(x && x.wrong_hint ? { wrong_hint: true } : {}) })), mwe: Array.isArray(item.mwe) ? item.mwe : [] };
          const rep = MaterialArchive.wordGlossLayerReport({ schema: 'word-gloss-ai-layer-v1', rows: [g] }, list.length);
          if (rep.layer) layerRows.set(i, rep.layer.rows[0]);
          else { const input = rowGlossInput(row); problems.push({ row: i, code: rep.rejected[0] ? rep.rejected[0].reason : 'SCHEMA_INVALID', ...(input ? { words: input.words.map(w => w.w) } : {}) }); }
        } else if (layerRows.has(i)) {
          // The row changed under an existing gloss row: re-key it, or drop it when the words no longer match.
          const g = { ...layerRows.get(i), key: rowGlossKey(row) };
          if (MaterialArchive.layerRowProblem(g, list.length)) { layerRows.delete(i); problems.push({ row: i, code: 'GLOSS_STALE' }); }
          else layerRows.set(i, g);
        }
      });
    }
  }
  const glossLayer = layerRows.size || glossLayer0 ? { schema: 'word-gloss-ai-layer-v1', rows: [...layerRows.values()].sort((a, b) => a.order_index - b.order_index) } : null;
  if (glossLayer && or) or.word_gloss_ai = GLOSS_FILE;
  return { draft, glossLayer, problems };
}

const overviewItems = ov => (ov && Array.isArray(ov.stories) ? ov.stories : []).flatMap(st => ((st && st.items) || []).map(it => ({ st, it })));

function readOverview(ov) {
  return overviewItems(ov).filter(({ it }) => it.changed === true || OVERVIEW_FIELDS.some(f => str(it[f.replace('_ru', '_he')]) && !str(it[f])))
    .map(({ st, it }) => ({ item_key: it.item_key, title_he: it.title_he, ...(it.subtitle_he ? { subtitle_he: it.subtitle_he } : {}), ...(it.lead_he ? { lead_he: it.lead_he } : {}),
      title_ru: it.title_ru || '', ...(it.subtitle_he ? { subtitle_ru: it.subtitle_ru || '' } : {}), ...(it.lead_he ? { lead_ru: it.lead_ru || '' } : {}),
      ...(it.changed ? { changed: true } : {}), ...(st.context_title_ru ? { context_title_ru: st.context_title_ru } : {}) }));
}

// One page of the items still to translate: at most 100, with the total and the next offset.
function readOverviewPage(ov, { offset = 0, limit = 100 } = {}) {
  const all = readOverview(ov), from = Math.max(0, Number.isInteger(offset) ? offset : 0), n = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 100));
  const items = all.slice(from, from + n);
  return { items, total: all.length, ...(from + items.length < all.length ? { next_offset: from + items.length } : {}) };
}

function applyOverview(ov0, { items, excluded_items } = {}) {
  const ov = clone(ov0), problems = [];
  const byKey = new Map(overviewItems(ov).map(({ it }) => [it.item_key, it]));
  for (const x of items || []) {
    const it = x && byKey.get(x.item_key);
    if (!it) { problems.push({ item_key: x && x.item_key, code: 'OVERVIEW_ITEM_NOT_FOUND' }); continue; }
    for (const [k, v] of Object.entries(x)) {
      if (k === 'item_key') continue;
      if (!OVERVIEW_FIELDS.includes(k) || !str(it[k.replace('_ru', '_he')])) { problems.push({ item_key: x.item_key, field: k, code: 'FIELD_FORBIDDEN' }); continue; }
      it[k] = String(v);
    }
  }
  if (Array.isArray(excluded_items) && excluded_items.length) {
    const kept = excluded_items.filter(x => {
      if (x && byKey.has(x.item_key)) return true;
      problems.push({ item_key: x && x.item_key, code: 'OVERVIEW_ITEM_NOT_FOUND' }); return false;
    }).map(x => ({ item_key: x.item_key, reason: x.reason, note: x.note }));
    if (kept.length) { ov.schema_version = 3; ov.excluded_items = kept; }
  }
  return { ov, problems };
}

module.exports = { readArticle, applyArticle, readOverview, readOverviewPage, applyOverview, GLOSS_FILE, ROWS_MAX };
