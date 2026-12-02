'use strict';
// The per-row server cache of the «В контексте (ИИ)» layer (route /api/word-gloss-ctx in ingest/routes.js). One file
// per row content: the route writes it, and readers that must see the same paid answer as the learner's device (dot's
// corrections of the owner's personal texts) read it here, through the same file name.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const wordGlossCtx = require('./wordGlossCtx');
const { getGeminiScenario, buildGeminiCacheKey, cacheMatchesScenario } = require('./geminiPolicy');

// row: { he, ru, words:[{ w }] } — the input the device sends for that row.
function cacheFileFor(cacheDir, row, scenario = getGeminiScenario('word-gloss-ctx')) {
  const contentSha256 = crypto.createHash('sha256').update(wordGlossCtx.rowCacheKeyInput(row)).digest('hex');
  return path.join(cacheDir, `word-gloss-ctx-v1-${buildGeminiCacheKey({ ...scenario, contentSha256 })}.json`);
}

// → { glosses, mwe } of the cached answer for this row, or null.
function readCachedRow(cacheDir, row) {
  if (!cacheDir || !row || !Array.isArray(row.words) || !row.words.length) return null;
  const scenario = getGeminiScenario('word-gloss-ctx');
  const f = cacheFileFor(cacheDir, row, scenario);
  if (!fs.existsSync(f)) return null;
  try {
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!cacheMatchesScenario(c, scenario) || !c.row || !Array.isArray(c.row.glosses) || c.row.glosses.length !== row.words.length) return null;
    return { glosses: c.row.glosses, mwe: Array.isArray(c.row.mwe) ? c.row.mwe : [] };
  } catch (_) { return null; }
}

module.exports = { cacheFileFor, readCachedRow };
