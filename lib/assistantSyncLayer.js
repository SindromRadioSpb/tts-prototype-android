'use strict';

const { rowGlossKey, rowGlossInput } = require('../publication/glossRowKey');
const schema = 'word-gloss-ai-layer-v1';

function onlyText(bundle) {
  const texts = bundle && (bundle.texts || bundle.library?.texts);
  return Array.isArray(texts) && texts.length === 1 ? texts[0] : null;
}

// Merge only missing, content-matched rows. A translation correction can carry an
// existing row to its new key; an acknowledged deletion must never resurrect it.
function restoreMissing(text, previous, layer, history = []) {
  if (!Array.isArray(text?.rows) || !Array.isArray(previous?.rows) ||
      layer?.schema !== schema || !Array.isArray(layer.rows)) return 0;
  const sourceRows = new Map(previous.rows.map(r => [r.order_index, r]));
  const currentRows = new Map(text.rows.map(r => [r.order_index, r]));
  const supplied = text.word_gloss_ai_layer?.rows;
  const entries = new Map((Array.isArray(supplied) ? supplied : []).filter(Boolean).map(e => [e.order_index, e]));
  const lastGloss = new Map(), translations = new Map();
  for (const change of history) {
    if (change.field === 'gloss') lastGloss.set(change.order_index, change.after_text);
    if (change.field === 'russian') translations.set(change.order_index, change);
  }
  let added = 0;
  for (const e of layer.rows) {
    if (!e || entries.has(e.order_index)) continue;
    const source = sourceRows.get(e.order_index), current = currentRows.get(e.order_index);
    const fromKey = rowGlossKey(source), toKey = rowGlossKey(current);
    if (!toKey || !fromKey || e.key !== fromKey || !Array.isArray(e.glosses) || e.glosses.length !== rowGlossInput(current).words.length) continue;
    if (lastGloss.has(e.order_index)) {
      const applied = lastGloss.get(e.order_index);
      if (!applied) continue;
      const { glossText } = require('./personalCorrections');
      if (glossText(JSON.parse(applied)) !== glossText(e)) continue;
    }
    if (fromKey !== toKey) {
      const tr = translations.get(e.order_index);
      if (!tr || source.russian !== tr.before_text || current.russian !== tr.after_text ||
          rowGlossInput(source).he !== rowGlossInput(current).he) continue;
    }
    entries.set(e.order_index, { ...e, key: toKey });
    added++;
  }
  if (added) text.word_gloss_ai_layer = { schema, rows: [...entries.values()].sort((a, b) => a.order_index - b.order_index) };
  return added;
}

// A second device can advance the lesson clock while it still has a partial
// transcript. Preserve a delivered field only with a matching journal transition
// and the same media revision, occurrence and Hebrew source.
function retainDelivered(text, previous, history) {
  const revision = previous?.source_meta?.source?.audio?.projection_sha256;
  if (!revision || revision !== text?.source_meta?.source?.audio?.projection_sha256 ||
      !Array.isArray(text.rows) || !Array.isArray(previous.rows)) return 0;
  const columns = new Map([['russian','ru'], ['hebrew_niqqud','he_niqqud'],
    ['translit','translit'], ['translit_ru','translit_ru']]);
  const latest = new Map();
  for (const c of history) if (columns.has(c.field)) latest.set(c.order_index + ':' + c.field, c);
  const byOrder = new Map(previous.rows.map(row => [row.order_index,row]));
  const supplied = text.word_gloss_ai_layer?.rows;
  const hints = new Map((Array.isArray(supplied) ? supplied : []).filter(Boolean).map(e => [e.order_index,e]));
  let kept = 0;
  for (const row of text.rows) {
    const old = byOrder.get(row.order_index);
    if (!old?.source_segment_id || old.source_segment_id !== row.source_segment_id ||
        !old.hebrew_plain || old.hebrew_plain !== row.hebrew_plain) continue;
    const hint = hints.get(row.order_index);
    const beforeKey = hint && rowGlossKey(row);
    const beforeCount = kept;
    for (const [field, col] of columns) {
      const change = latest.get(row.order_index + ':' + field);
      if (!change?.after_text || old[field] !== change.after_text || row[field] === old[field] ||
          (row[field] ?? '') !== (change.before_text ?? '')) continue;
      const meta = row.edit_meta || {};
      if (typeof meta !== 'object' || meta.edited?.[col] || row.translation_meta?.fields?.[col]?.locked ||
          (field === 'hebrew_niqqud' && row.niqqud_authority === 'user')) continue;
      if (field.startsWith('translit') && old.hebrew_niqqud !== row.hebrew_niqqud) continue;
      row[field] = old[field];
      if (old.edit_meta?.edited?.[col]) {
        row.edit_meta = { ...meta, edited:{...meta.edited,[col]:true},
          assistant_prior:{...meta.assistant_prior,[col]:!!old.edit_meta.assistant_prior?.[col]} };
      }
      kept++;
    }
    // An intermediate upload can already contain hints keyed to the blank
    // translation. Keep those hints (including manual ones) on this occurrence.
    if (kept !== beforeCount && hint && beforeKey && hint.key === beforeKey &&
        Array.isArray(hint.glosses) && hint.glosses.length === rowGlossInput(row)?.words.length &&
        rowGlossKey(row) === rowGlossKey(old)) hint.key = rowGlossKey(row);
  }
  return kept;
}

module.exports = { onlyText, restoreMissing, retainDelivered };
