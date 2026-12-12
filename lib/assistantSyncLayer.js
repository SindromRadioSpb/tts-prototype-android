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

module.exports = { onlyText, restoreMissing };
