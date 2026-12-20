'use strict';
// Inverted index over the current public Mediatheque. Only the displayed fields
// are packed in memory. Never persist audio, private material or source passports.
// Look up the current edition and its read/stream permissions on every request.
const { deflateRawSync, inflateRawSync } = require('node:zlib');
const CHUNK = 32;
const Morph = require('../public/js/reader-morph');
const { rowGlossKey } = require('../publication/glossRowKey');
const Clock = require('../public/js/playback-source');
const Timing = require('../public/js/row-word-timing');
const { createHash } = require('node:crypto');
const WordKeys = require('./spokenWordKeys');
const plain = s => String(s || '').normalize('NFC').replace(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/gu, '')
  .replace(/['’]/g,'׳').replace(/"/g,'״').toLowerCase().replace(/ё/g, 'е');
const russian = s => plain(s).match(/[а-я]+/gu) || [];
const content = row => ({ he: String(row.hebrew_plain || row.he || row.hebrew_niqqud || ''),
  pointed: String(row.hebrew_niqqud || row.he_niqqud || ''), ru: String(row.russian || row.ru || '') });
const keyOf = item => [item.slug, item.public_work_id, item.snapshot_sha256].join(':');
const anchorKey = item => createHash('sha256').update(keyOf(item)).digest('hex').slice(0, 18);
const anchor = (item, row) => anchorKey(item) + row.toString(16).padStart(6,'0');

const queryTerms = WordKeys.lookup;

async function projection(text, item) {
  const rows = text.rows || [];
  let spans = [], layer = null, videoId = null;
  try {
    const raw = text.source_meta || text.source_meta_json;
    const meta = typeof raw === 'string' ? Clock.parseMeta(raw) : raw;
    const audio = meta.source?.audio || meta.source?.captions || meta.audio;
    const binding = Object.hasOwn(meta,'playback_source') ? Clock.validate(meta.playback_source) : Clock.fromLegacy(audio);
    const view = await Clock.youtubeView(audio, rows, binding);
    if (item.media.videoId && item.media.videoId === view.video?.videoId && view.entries && !audio?.timingDropReason) {
      videoId = view.video.videoId;
      spans = Timing.spansFromEntries(view.entries, rows.length);
      layer = Timing.shiftWordTiming(meta.word_timing, view.offset_ms || 0, rows.length);
    }
  } catch (_) { /* Unusable clock or source. Text search still works. */ }
  const words = new Map((layer?.rows || []).map(r => [r.o, r]));
  const layerRows = text.word_gloss_ai_layer;
  const glosses = new Map();
  if (layerRows?.schema === 'word-gloss-ai-layer-v1' && Array.isArray(layerRows.rows)) {
    for (const entry of layerRows.rows) if (Number.isInteger(entry?.order_index))
      glosses.set(entry.order_index,glosses.has(entry.order_index) ? null : entry);
  }
  function at(i) {
    const row = content(rows[i]);
    const p = Morph.words(row.he), n = Morph.words(row.pointed);
    // Pointing may remove vowel letters. Never attach a changed word to an
    // unrelated token simply because both versions have the same length.
    const aligned = n.length === p.length && n.length > 0 && n.every((w,k) =>
      plain(w).replace(/[יו]/g,'') === plain(p[k]).replace(/[יו]/g,''));
    const tokens = aligned ? n : p;
    const span = spans[i];
    const range = span && Number.isFinite(span[1]) && span[1] > span[0] && span[0] >= 0 &&
      (!item.media.durationSeconds || span[1] <= item.media.durationSeconds * 1000 + 250) ? span : null;
    const timing = words.get(i);
    const pairs = range && timing && (!n.length || aligned)
      ? Timing.wordsFor({ rows: [timing] }, i, tokens) : null;
    const safe = pairs?.every(([a,b], j) => a >= range[0] - 10 && b <= range[1] + 10 &&
      b > a && (!j || pairs[j-1][1] <= a)) ? pairs : null;
    // Accept only the published occurrence layer bound to this exact row.
    // Never use a flagged word or part of a multi-word expression as a key.
    const g=glosses.get(rows[i].order_index ?? i);
    let meanings=null,expressions=null;
    if ((aligned || !n.length) && Array.isArray(g?.glosses) && g.glosses.length===tokens.length &&
        g.key===rowGlossKey(rows[i]) && Array.isArray(g.mwe || [])) {
      // Expressions belong to the whole span. Keep them out of standalone
      // word meanings, the Russian inverted index and the word skill key.
      if(g.mwe?.length) {
        const ranges=g.mwe;
        const safeSpan=m=>m && Number.isInteger(m.from) && Number.isInteger(m.to) &&
          m.from>=0 && m.to>m.from && m.to<tokens.length && m.to-m.from<12 &&
          typeof m.gloss==='string' && m.gloss.length<=120 && /[а-яё]/iu.test(m.gloss) &&
          !m.uncertain && !m.wrong_hint && !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(m.gloss);
        if(ranges.length<=tokens.length && ranges.every(safeSpan)){
          const ordered=ranges.slice().sort((a,b)=>a.from-b.from);
          if(ordered.every((m,j)=>!j||m.from>ordered[j-1].to))expressions=ordered.map(m=>[m.from,m.to,m.gloss.trim()]);
        }
      }
      meanings=g.glosses.map((x,k)=>{
        if (!x || (x.wrong_hint && !x.manual) || typeof x.gloss!=='string' ||
            (g.mwe || []).some(m=>!m || (m.from<=k && k<=m.to))) return null;
        const meaning=x.gloss.trim();
        return meaning.length<=120 && /[а-яё]/iu.test(meaning) ? meaning : null;
      });
    }
    return { text: aligned ? row.pointed : row.he, plain: row.he, ru: row.ru, p, tokens, range, pairs: safe, meanings, expressions };
  }
  return { at, count: rows.length, videoId };
}

// One posting per term and row, even when the same word occurs twice or
// vocalization omits a mater lectionis. The player exposes each occurrence.
async function indexOfRows(view, {pack=true,layerOnly=false} = {}) {
  const chunks = [], batch = [];
  const postings = new Map(), rank = new Uint16Array(view.count);
  for (let i = 0; i < view.count; i++) {
    const { p, tokens, text, plain:surface, ru, range, pairs, meanings, expressions } = view.at(i);
    if (pack) batch.push([text,surface,ru,range,pairs,meanings,expressions]);
    if (pack && (batch.length === CHUNK || i === view.count-1)) {
      chunks.push(deflateRawSync(JSON.stringify(batch),{level:1}));
      batch.length = 0;
      await new Promise(resolve => setImmediate(resolve));
    }
    const terms = layerOnly ? new Set() : new Set([...p.map(plain), ...tokens.map(plain), ...russian(ru)]);
    WordKeys.add(terms,tokens,p,meanings);
    rank[i] = (pairs ? 0 : range ? 1000 : 2000) + (ru ? 0 : 100) + Math.min(99, Math.abs(p.length - 6));
    for (const term of terms) {
      const prior = postings.get(term);
      if (prior == null) postings.set(term, i);
      else if (typeof prior === 'number') postings.set(term, [prior, i]);
      else prior.push(i);
    }
  }
  return { postings, rank, videoId:view.videoId, chunks };
}

function example(item, view, i, terms) {
  let unpacked;
  if (view.at) {
    const row = view.at(i);
    unpacked = [row.text,row.plain,row.ru,row.range,row.pairs,row.meanings,row.expressions];
  } else {
    const chunk = JSON.parse(inflateRawSync(view.chunks[Math.floor(i/CHUNK)]).toString());
    unpacked = chunk[i % CHUNK];
  }
  const [text,surface,ru,range,pairs,meanings,expressions] = unpacked;
  const r = { text, plain:surface, p:Morph.words(surface), ru, range, pairs };
  const matches = [];
  const canPlay = item.public_stream_allowed === 1 && !!r.range;
  const all = Morph.tokenize(r.text).filter(t => t.isWord);
  all.forEach(({text,start,end}, k) => {
    if (!WordKeys.matched(terms,text,r.p[k],meanings?.[k])) return;
    const pairs = canPlay && r.pairs;
    const clip = pairs && pairs[k];
    const context = pairs && [pairs[Math.max(0,k-2)][0], pairs[Math.min(pairs.length-1,k+2)][1]];
    const span=expressions?.find(([a,b])=>a<=k && k<=b);
    let expression;
    if(span && all.length===r.p.length){
      const [a,b,meaning]=span;
      const he=r.text.slice(all[a].start,all[b].end);
      const raw=r.p.slice(a,b+1).join(' ');
      if(he.length<=180 && Morph.words(he).length===b-a+1 && raw.length<=150)
        expression={he,meaning,plain:raw,start:all[a].start,end:all[b].end,clip:pairs ? [pairs[a][0],pairs[b][1]] : null};
    }
    matches.push({start, end, clip: clip || null, context: context || null,...(expression?{expression}:{}),
      form: r.p[k] || text, meaning: meanings?.[k] || null,
      alternatives: meanings ? meanings.filter((m,j) => m && j!==k && plain(r.p[j])!==plain(r.p[k])).slice(0,8) : []});
  });
  return { id: anchor(item, i), ref: item.ref, title: item.title, source: item.creator, line: i + 1,
    he: r.text, plain: r.plain, ru: r.ru, matches, videoId: canPlay ? view.videoId : null,
    range: canPlay ? r.range : null };
}

// Both the in-memory implementation and the file-backed worker rank the
// same occurrences and keep existing #focus links stable.
function selectRows(list, terms, indexFor, {focus,offset,limit}) {
  const groups = [];
  let total = 0, coverage = 0;
  for (const item of list) {
    const idx = indexFor(item);
    if (!idx) continue;
    coverage++;
    const hits = new Map();
    for (const term of terms) {
      const posting = idx.postings.get(term);
      if (posting == null) continue;
      const weight=WordKeys.prioritize(terms,term);
      for (const row of typeof posting === 'number' ? [posting] : posting) {
        const score=(item.public_stream_allowed===1 ? idx.rank[row] : 2000)+weight;
        if(!hits.has(row)||score<hits.get(row))hits.set(row,score);
      }
    }
    if (!hits.size) continue;
    const rows = [...hits.keys()].sort((a,b) => hits.get(a)-hits.get(b) || a-b);
    const split=terms[1]?.[0]==='G'?rows.findIndex(i=>hits.get(i)>=WordKeys.TRANSLATION_PENALTY):-1;
    groups.push({item, rows, split, rank:hits.get(rows[0]),
      target:focus && anchorKey(item)===focus.slice(0,18) ? parseInt(focus.slice(18),16) : -1});
    total += rows.length;
  }
  groups.sort((a,b) => a.rank-b.rank || b.item.published_at.localeCompare(a.item.published_at));
  // Rotate sources before repeating a programme. A saved or assistant link
  // resolves the exact snapshot and row, never the nearest surviving result.
  const page = [];
  let count = 0, found = false;
  // Rotate within each evidence class. A mere match in the whole Russian
  // sentence must never displace a linked word, even on later pages.
  const pools=terms[1]?.[0]==='G' ? [
    groups.map(g=>({...g,rows:g.split<0?g.rows:g.rows.slice(0,g.split)})).filter(g=>g.rows.length),
    groups.filter(g=>g.split>=0).map(g=>({...g,rows:g.rows.slice(g.split)}))
  ] : [groups];
  for(const pool of pools) {
    for (let k = 0, active = pool; active.length && (count < offset+limit || (focus && !found)); k++) {
      const next = [];
      for (const group of active) {
        const {item,rows} = group, i = rows[k];
        if (count >= offset && count < offset+limit) page.push({item,i});
        if (focus && !found && group.target === i) {
          found = true;
          if (count < offset || count >= offset+limit) page.unshift({item,i});
        }
        count++;
        if (rows.length > k+1) next.push(group);
      }
      active = next;
    }
  }
  return { page, total, sources:groups.length, coverage };
}

function createSpokenExamples({ catalog, read, maxSnapshots = 1024 }) {
  const cache = new Map();
  let running, warmed = false, lastFailure = 0;
  async function sync() {
    const list = await catalog();
    const current = new Set(list.map(keyOf));
    for (const key of cache.keys()) if (!current.has(key)) cache.delete(key);
    const indexed = new Map(cache);
    // Search useful recent material during the first fill.
    for (const item of list.slice().sort((a,b) => String(b.published_at).localeCompare(String(a.published_at)))) {
      const key = keyOf(item);
      let entry = indexed.get(key);
      if (!entry) {
        const live = await read(item);
        if (!live) continue;
        entry = await indexOfRows(await projection(live.text, item));
        cache.set(key, entry);
        if (cache.size > maxSnapshots) cache.delete(cache.keys().next().value);
        // Yield between immutable snapshots even when using an in-memory reader.
        await new Promise(resolve => setImmediate(resolve));
      }
      indexed.set(key, entry);
    }
    return indexed;
  }
  function prepare() {
    if (!running) running = sync().then(index => {
      warmed = true;
      return index;
    }, err => {
      lastFailure = Date.now();
      throw err;
    }).finally(() => { running = null; });
    return running;
  }
  async function search({query, prefixes = false, reading='', offset = 0, limit = 10, focus = '', progressive = false} = {}) {
    const terms = queryTerms(query, prefixes, reading);
    if (!terms.length || !Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 12 ||
        typeof prefixes !== 'boolean' || typeof focus !== 'string' || (focus && !/^[0-9a-f]{24}$/.test(focus)))
      return {ok:false, error:'BAD_WORD_QUERY'};
    // Interactive clients can start with the first indexed material while
    // the full index warms. MCP and ordinary API calls still await completion.
    if (progressive && !warmed && !running) {
      if (Date.now()-lastFailure < 5000) return {ok:false,error:'INDEX_UNAVAILABLE'};
      prepare().catch(() => {});
    }
    if (progressive && running && !cache.size)
      return {ok:true, building:true, coverage:0, available:null, examples:[]};
    const building = !!(progressive && running && !warmed);
    // Never reuse a past reader's grant, even for early results.
    let list = await catalog(), indexed = cache;
    if (!building && list.some(item => !cache.has(keyOf(item)))) {
      indexed = await prepare();
      list = await catalog();
    }
    const {page,total,sources,coverage} = selectRows(list, terms, item => indexed.get(keyOf(item)), {focus,offset,limit});
    const examples = page.map(({item,i}) => example(item,indexed.get(keyOf(item)),i,terms));
    return { ok:true, building, query:WordKeys.queryOf(terms), total, sources, coverage, available:list.length,
      next:offset+limit < total ? offset+limit : null, examples };
  }
  search.forms=async queries=>{
    if(!Array.isArray(queries)||!queries.length||queries.length>56 ||
        queries.some(q=>typeof q!=='string'||!WordKeys.word.test(q)))return [];
    const list=await catalog();
    const entries=list.every(x=>cache.has(keyOf(x)))?cache:await prepare();
    const latest=await catalog();
    const allowed=new Set(queries), counts=new Map();
    for (const item of latest) {
      const idx=entries.get(keyOf(item));
      if(!idx)continue;
      for(const [term,hits] of idx.postings) {
        const pair=WordKeys.split(term);
        if(!pair||!allowed.has(pair.form))continue;
        const row=counts.get(term)||{...pair,lines:0,sources:0};
        row.lines+=typeof hits==='number'?1:hits.length;
        row.sources++;
        counts.set(term,row);
      }
    }
    return Array.from(counts.values()).sort((a,b)=>b.lines-a.lines||a.reading.localeCompare(b.reading,'he'));
  };
  search.prepare = async () => (await prepare()).size;
  return search;
}
module.exports = {createSpokenExamples, queryTerms, projection, indexOfRows, example, selectRows, keyOf};
