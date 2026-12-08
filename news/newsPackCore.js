'use strict';
// News pack format v1 core (docs/planning/NEWS_PACK_FORMAT_V1_2026_11_12.md): URL identity,
// verbatim-overlap fingerprints (§6) and static article validation (§5, §9). Shared by the
// packer script and the server, so both compute the same fingerprints by construction.
const crypto = require('node:crypto');
const Outlets = require('../public/js/news-outlets');

const SECTIONS = ['news', 'politics', 'security', 'world', 'economy', 'consumer', 'sport', 'culture', 'tech', 'health', 'science', 'local', 'opinion', 'lifestyle', 'other'];
const CONTENT_TYPES = ['news', 'analysis', 'opinion', 'interview', 'live', 'feature'];
// 'OR' = the original article text one-to-one (owner decision 2026-11-14); the others are learning paraphrases.
const LEVELS = ['OR', 'A2', 'B1', 'B2', 'C1'];
const ORIGINAL = 'OR';
const SENSITIVE_KINDS = ['war', 'terror', 'violence', 'death', 'abuse', 'disaster'];
const IMAGE_MODES = ['source_link', 'licensed', 'none'];
const KNOWN_FIELDS = ['revision', 'source', 'image', 'images', 'learning', 'check', 'prepared', 'quality'];
const IMAGE_ROLES = ['hero', 'inline'];
const IMAGE_FILE = /^img-\d{1,2}\.(jpg|jpeg|png|webp)$/;
const MAX_IMAGES = 12, MAX_IMAGE_TEXT = 400;
const ROWS = { paraphrase: [3, 120], original: [1, 400] };
const SHINGLE = 5, MAX_QUOTE_WORDS = 15, FUTURE_SKEW_MS = 10 * 60 * 1000;
const ISO_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const HEBREW = /[א-ת]/;
const QUOTE_CHARS = '"״”“„«»';
const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

function normalizeWord(w) {
  return String(w)
    .replace(/[״”“„«»]/g, '"').replace(/[׳‘’`]/g, "'")
    .replace(/[֑-ׇ]/g, '')
    .replace(/[^\p{L}\p{N}"']/gu, '')
    .replace(/^["']+|["']+$/g, '')
    .replace(/[ךםןףץ]/g, ch => FINALS[ch]);
}
function normalizeHebrewText(s) {
  return String(s == null ? '' : s).normalize('NFC')
    .replace(/[־‐-―-]/g, ' ')
    .split(/\s+/).map(normalizeWord).filter(Boolean).join(' ');
}

// Quoted spans [start, end] in the raw text. A quote mark opens at a word start and closes at a
// word end; gershayim inside a word (רה"מ) do neither. Unclosed quotes and quotes longer than
// MAX_QUOTE_WORDS are not spans: a stray mark must not hide copied text.
function isLetter(ch) { return !!ch && /[\p{L}\p{N}]/u.test(ch); }
function quotedSpans(text) {
  const s = String(text || ''), spans = [];
  let open = -1;
  for (let i = 0; i < s.length; i++) {
    if (QUOTE_CHARS.indexOf(s[i]) < 0) continue;
    const prev = s[i - 1], next = s[i + 1];
    const opening = (i === 0 || /[\s(\[]/.test(prev)) && isLetter(next);
    const closing = (isLetter(prev) || /[.,!?;:]/.test(prev || '')) && (next === undefined || /[\s.,!?;:)\]]/.test(next));
    if (open < 0 && opening) open = i;
    else if (open >= 0 && closing) {
      if (s.slice(open, i).trim().split(/\s+/).length <= MAX_QUOTE_WORDS) spans.push([open, i]);
      open = -1;
    }
  }
  return spans;
}
function words(text, skipQuoted) {
  const s = String(text || '').normalize('NFC').replace(/[־‐-―]/g, ' ');
  const spans = skipQuoted ? quotedSpans(s) : [], out = [];
  for (const m of s.matchAll(/\S+/g)) {
    const w = normalizeWord(m[0]);
    if (!w) continue;
    const quoted = spans.some(([a, b]) => m.index >= a && m.index <= b);
    out.push({ w, quoted });
  }
  return out;
}
function windows(text, skipQuoted) {
  const ws = words(text, skipQuoted), out = [];
  for (let i = 0; i + SHINGLE <= ws.length; i++) {
    const win = ws.slice(i, i + SHINGLE);
    if (skipQuoted && win.some(x => x.quoted)) continue;
    out.push(sha256(win.map(x => x.w).join(' ')).slice(0, 16));
  }
  return out;
}
function shingles(text) { return [...new Set(windows(text, false))]; }
function overlapRatio(paraphraseTexts, sourceShingles) {
  const src = new Set(sourceShingles || []);
  let total = 0, hit = 0;
  for (const t of paraphraseTexts || []) for (const h of windows(t, true)) { total++; if (src.has(h)) hit++; }
  return total ? hit / total : 0;
}
const isOriginal = v => !!v && v.level === ORIGINAL;
// Verbatim overlap applies to paraphrase versions only: the 'OR' version is the original by design.
function articleOverlap(article) {
  const versions = ((article && article.learning && article.learning.versions) || []).filter(v => !isOriginal(v));
  const src = (article && article.check && article.check.source_shingles) || [];
  return versions.reduce((max, v) => Math.max(max, overlapRatio([(v.rows || []).map(r => r.he_plain).join(' ')], src)), 0);
}
// The inverse check for the 'OR' version: the share of its 5-word windows found in the source
// (quotes included). Low fidelity means the "original" was edited, shortened or is another article.
// → ratio 0..1, or null when the article has no 'OR' version.
function articleFidelity(article) {
  const v = ((article && article.learning && article.learning.versions) || []).find(isOriginal);
  if (!v) return null;
  const src = new Set((article.check && article.check.source_shingles) || []);
  const win = windows((v.rows || []).map(r => r.he_plain).join(' '), false);
  if (!win.length) return 1;
  return win.filter(h => src.has(h)).length / win.length;
}
// images[]: photos from the article itself, shipped as files in the article folder and stored by
// the server (the Reading Room runs under COEP require-corp, so outlet CDNs cannot be hotlinked).
function validateImages(list) {
  if (list == null) return true;
  if (!Array.isArray(list) || list.length > MAX_IMAGES) return false;
  const names = new Set();
  let heroes = 0;
  for (const im of list) {
    if (!obj(im) || !IMAGE_FILE.test(String(im.file || '')) || names.has(im.file) || !IMAGE_ROLES.includes(im.role) || !httpsUrl(im.source_url)) return false;
    names.add(im.file);
    if (im.role === 'hero') heroes++;
    if (im.after_p != null && !(Number.isInteger(im.after_p) && im.after_p >= 0)) return false;
    for (const k of ['caption_he', 'caption_ru', 'caption_en', 'credit_he', 'alt_he', 'alt_ru'])
      if (im[k] != null && (typeof im[k] !== 'string' || im[k].length > MAX_IMAGE_TEXT)) return false;
  }
  return heroes <= 1;
}

function canonicalizeUrl(url) {
  const u = new URL(String(url));
  u.protocol = 'https:'; u.hash = '';
  for (const key of [...u.searchParams.keys()]) if (/^utm_/i.test(key) || /^(fbclid|gclid)$/i.test(key)) u.searchParams.delete(key);
  let path = u.pathname.replace(/\/+$/, '') || '/';
  const query = u.searchParams.toString();
  return 'https://' + u.hostname.toLowerCase() + (path === '/' ? '' : path) + (query ? '?' + query : '');
}
function articleKey(outletId, canonicalUrl) {
  return 'na_' + sha256(String(outletId) + '\n' + String(canonicalUrl)).slice(0, 24);
}

const str = v => typeof v === 'string' && v.trim().length > 0;
const obj = v => !!v && typeof v === 'object' && !Array.isArray(v);
function httpsUrl(v) { try { return new URL(String(v)).protocol === 'https:'; } catch (_) { return false; } }

function validateArticle(a, { now = Date.now() } = {}) {
  const fail = code => ({ ok: false, code, warnings: [] });
  if (!obj(a) || !Number.isInteger(a.revision) || a.revision < 1 || !obj(a.source) || !obj(a.learning) || !obj(a.image) || !obj(a.prepared)) return fail('SCHEMA_INVALID');
  const s = a.source, l = a.learning;
  if (!str(s.url) || !str(s.canonical_url) || !str(s.section_original_he) || !SECTIONS.includes(s.section) || !CONTENT_TYPES.includes(s.content_type)
    || !str(s.original_title_he) || s.original_title_he.length > 300 || s.language !== 'he'
    || !Array.isArray(l.versions) || !obj(l.sensitive) || typeof l.sensitive.heavy !== 'boolean'
    || !(l.sensitive.kinds || []).every(k => SENSITIVE_KINDS.includes(k))) return fail('SCHEMA_INVALID');
  if (!Outlets.byId(s.outlet_id)) return fail('OUTLET_UNKNOWN');
  let canonical;
  try { canonical = canonicalizeUrl(s.canonical_url); } catch (_) { return fail('URL_DOMAIN_MISMATCH'); }
  if (Outlets.outletForUrl(canonical) !== s.outlet_id || Outlets.outletForUrl(s.url) !== s.outlet_id) return fail('URL_DOMAIN_MISMATCH');
  if (!ISO_TZ.test(String(s.published_at || '')) || !ISO_TZ.test(String(s.retrieved_at || ''))
    || !isFinite(Date.parse(s.published_at)) || !isFinite(Date.parse(s.retrieved_at))) return fail('DATE_MISSING');
  if (Date.parse(s.published_at) > now + FUTURE_SKEW_MS) return fail('DATE_IN_FUTURE');
  const rows = l.versions.flatMap(v => (obj(v) && Array.isArray(v.rows)) ? v.rows : []);
  if (!HEBREW.test(String(l.title_he || '')) || !rows.every(r => obj(r) && HEBREW.test(String(r.he_plain || '')))) return fail('HEBREW_MISSING');
  if (!str(l.title_ru) || !str(l.summary_ru) || !rows.every(r => str(r.ru))) return fail('TRANSLATION_MISSING');
  const levels = new Set();
  const rowRange = v => ROWS[isOriginal(v) ? 'original' : 'paraphrase'];
  if (!l.versions.length || !l.versions.every(v => obj(v) && LEVELS.includes(v.level) && !levels.has(v.level) && levels.add(v.level)
    && Array.isArray(v.rows) && v.rows.length >= rowRange(v)[0] && v.rows.length <= rowRange(v)[1])) return fail('ROWS_OUT_OF_RANGE');
  const c = a.check;
  if (!obj(c) || !Array.isArray(c.source_shingles) || !c.source_shingles.length || !c.source_shingles.every(h => /^[0-9a-f]{16}$/.test(h))
    || !Number.isInteger(c.source_word_count) || c.source_word_count < 1) return fail('CHECK_MISSING');
  // A paraphrase-only article needs its own title; an article carrying the original may keep the original title.
  if (!l.versions.some(isOriginal) && normalizeHebrewText(l.title_he) === normalizeHebrewText(s.original_title_he)) return fail('TITLE_COPIES_ORIGINAL');
  for (const k of ['subtitle_he', 'subtitle_ru', 'subtitle_en']) if (l[k] != null && (typeof l[k] !== 'string' || l[k].length > 600)) return fail('SCHEMA_INVALID');
  const img = a.image;
  if (!IMAGE_MODES.includes(img.mode)) return fail('IMAGE_INVALID');
  if (img.mode === 'source_link' && !httpsUrl(img.url)) return fail('IMAGE_INVALID');
  if (img.mode === 'licensed') {
    if (!/^image\.(jpg|jpeg|png|webp)$/.test(String(img.file || ''))) return fail('IMAGE_INVALID');
    if (!str(img.license) || !str(img.author)) return fail('IMAGE_LICENSE_MISSING');
  }
  if (!validateImages(a.images)) return fail('IMAGE_INVALID');
  const warnings = Object.keys(a).filter(k => !KNOWN_FIELDS.includes(k)).map(k => 'UNKNOWN_FIELD:' + k);
  return { ok: true, warnings };
}

// «Обзор дня» (§17): every article of the day as title / subtitle / first paragraph, grouped by story.
// Not a reprint: short quotes with a link to each original. → { ok, code?, warnings, stories, items }
const OVERVIEW_LIMITS = { stories: 1500, items: 4000, title: 400, subtitle: 700, lead: 900, ru: 1500 };
function validateOverview(o) {
  const bad = code => ({ ok: false, code, warnings: [], stories: 0, items: 0 });
  if (!obj(o) || o.schema !== 'linguistpro-news-overview' || ![1, 2, 3].includes(o.schema_version) || !/^\d{4}-\d{2}-\d{2}$/.test(String(o.day || ''))
    || !Array.isArray(o.stories) || o.stories.length > OVERVIEW_LIMITS.stories) return bad('OVERVIEW_INVALID');
  // v2 — one edition's rows (docs/superpowers/specs/2026-11-15-news-editions-design.md §5.4); a restore pack has no edition.
  const exclusions = o.schema_version === 3;
  const edition = o.schema_version >= 2;
  if (edition && !(o.schema_version === 2 && o.edition_id === null && o.restore === true) && (!/^ne_[0-9a-f]{18}$/.test(String(o.edition_id || '')) || !['morning', 'midday', 'evening', 'late', 'extra'].includes(o.slot))) return bad('OVERVIEW_INVALID');
  // Version 3 fails closed on old servers. Keep the original item in the package
  // for audit, but never upsert it or mark its harvest row as published.
  const omitted = new Map(), seen = new Set();
  if (exclusions) {
    if (o.restore || !Array.isArray(o.excluded_items) || !o.excluded_items.length || o.excluded_items.length > OVERVIEW_LIMITS.items) return bad('OVERVIEW_EXCLUSIONS_INVALID');
    for (const x of o.excluded_items) {
      if (!obj(x) || !/^na_[0-9a-f]{24}$/.test(String(x.item_key || '')) || omitted.has(x.item_key)
        || !['SOURCE_MISMATCH', 'SOURCE_DAMAGED'].includes(x.reason)
        || typeof x.note !== 'string' || !x.note.trim() || x.note.length > 300) return bad('OVERVIEW_EXCLUSIONS_INVALID');
      omitted.set(x.item_key, { item_key: x.item_key, reason: x.reason, note: x.note.trim() });
    }
  } else if (o.excluded_items != null) return bad('OVERVIEW_EXCLUSIONS_INVALID');
  let items = 0, missing = 0, total = 0;
  const publishableStories = [];
  const textOk = (v, max) => v == null || (typeof v === 'string' && v.length <= max);
  for (const s of o.stories) {
    if (!obj(s) || typeof s.story_key !== 'string' || s.story_key.length > 64 || !Array.isArray(s.items) || !s.items.length) return bad('OVERVIEW_INVALID');
    const publishableItems = [];
    for (const it of s.items) {
      total++;
      if (total > OVERVIEW_LIMITS.items || !obj(it) || !Outlets.byId(it.outlet_id) || !httpsUrl(it.url) || Outlets.outletForUrl(it.url) !== it.outlet_id) return bad('OVERVIEW_ITEM_INVALID');
      if (it.item_key != null || exclusions) {
        let k = null;
        try { k = articleKey(it.outlet_id, canonicalizeUrl(it.url)); } catch (_) {}
        if (!k || it.item_key !== k || (exclusions && seen.has(k))) return bad('OVERVIEW_ITEM_INVALID');
        if (exclusions) seen.add(k);
        if (omitted.has(k)) continue;
      }
      items++;
      if (exclusions) publishableItems.push(it);
      if (!HEBREW.test(String(it.title_he || '')) || !textOk(it.title_he, OVERVIEW_LIMITS.title) || !textOk(it.subtitle_he, OVERVIEW_LIMITS.subtitle) || !textOk(it.lead_he, OVERVIEW_LIMITS.lead)
        || !['title_ru', 'subtitle_ru', 'lead_ru'].every(k => textOk(it[k], OVERVIEW_LIMITS.ru))
        || (it.section != null && !SECTIONS.includes(it.section)) || (it.published_at != null && !ISO_TZ.test(String(it.published_at)) && !isFinite(Date.parse(it.published_at)))) return bad('OVERVIEW_ITEM_INVALID');
      if (!str(it.title_ru) || (it.subtitle_he && !str(it.subtitle_ru)) || (it.lead_he && !str(it.lead_ru))) missing++;
    }
    if (publishableItems.length) publishableStories.push({ ...s, items: publishableItems });
  }
  if (exclusions) {
    if ([...omitted.keys()].some(k => !seen.has(k))) return bad('OVERVIEW_EXCLUSIONS_INVALID');
    if (!items) return bad('OVERVIEW_EMPTY_AFTER_EXCLUSIONS');
    if (missing) return bad('OVERVIEW_TRANSLATION_MISSING');
    return { ok: true, warnings: [], stories: publishableStories.length, items, excluded: [...omitted.values()], publishableStories };
  }
  return { ok: true, warnings: missing ? ['OVERVIEW_TRANSLATION_MISSING:' + missing] : [], stories: o.stories.length, items };
}

// The study layers of the original (OR) version are filled (docs/superpowers/specs/2026-11-15-news-editions-design.md §5.8):
// translation and transliteration in every row, the vowelled row has the same words as the plain one
// (helper letters may differ — Dicta style; a Latin word of the original stays the same word at the same
// place), and «в контексте (ИИ)» covers at least 90% of the rows.
// glossLayer: the parsed word-gloss-ai layer (or null). → codes, empty when all is well.
const NIQQUD_MARKS = /[֑-ׇ]/g;
// Words of a row (vowels removed), and the Latin/Cyrillic part of each: a word the original writes in Latin
// (ynet, X, Pew) stays as it is in the vowelled row — at the same place, letter for letter.
const rowWords = s => String(s || '').replace(NIQQUD_MARKS, '').split(/[\s־]+/).filter(w => /[\p{L}\p{N}]/u.test(w));
const foreignPart = w => (w.match(/[A-Za-zЀ-ӿ]+/g) || []).join(' ');
function niqqudWordsOk(plain, niqqud) {
  const a = rowWords(plain), b = rowWords(niqqud);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (foreignPart(a[i]) !== foreignPart(b[i])) return false;
  return true;
}
function checkStudyLayers(article, { glossLayer = null } = {}) {
  const v = ((article && article.learning && article.learning.versions) || []).find(isOriginal);
  if (!v) return [];
  const rows = v.rows || [], out = [];
  const ru = rows.filter(r => !str(r.ru)).length, tr = rows.filter(r => !str(r.translit) || !str(r.translit_ru)).length;
  const nq = rows.filter(r => !str(r.he_niqqud) || !niqqudWordsOk(r.he_plain, r.he_niqqud)).length;
  if (ru) out.push('RU_MISSING:' + ru);
  if (tr) out.push('TRANSLIT_MISSING:' + tr);
  if (nq) out.push('NIQQUD_WORDS:' + nq);
  if (!v.word_gloss_ai || !glossLayer) out.push('GLOSS_MISSING');
  else {
    const covered = new Set(((glossLayer && glossLayer.rows) || []).map(r => r && r.order_index).filter(i => Number.isInteger(i) && i >= 0 && i < rows.length)).size;
    const pct = rows.length ? Math.floor(covered * 100 / rows.length) : 100;
    if (pct < 90) out.push('GLOSS_COVERAGE:' + pct);
  }
  return out;
}

module.exports = {
  validateOverview, OVERVIEW_LIMITS, checkStudyLayers,
  SECTIONS, CONTENT_TYPES, LEVELS, ORIGINAL, SENSITIVE_KINDS, IMAGE_MODES, IMAGE_FILE, MAX_IMAGES,
  normalizeHebrewText, quotedSpans, shingles, overlapRatio, articleOverlap, articleFidelity, isOriginal, validateImages,
  canonicalizeUrl, articleKey, validateArticle, sha256,
};
