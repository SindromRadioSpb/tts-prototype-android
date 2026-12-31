// Pure local retrieval. The index contains one key per spelling/stem, and
// occasional aliases for bound prepositions. Optional dictionaries expand
// queries, never the persisted index, so offline indexes remain compatible.
import '../atlas-search.js';
import { domains } from './search-lexicon.mjs';

const { stemRu } = globalThis.AtlasSearch;
const words = /[\p{L}\p{N}][\p{L}\p{N}\p{M}\u00ad\u200c-\u200f\u202a-\u202e\u2066-\u2069]*/gu;
const hebrew = /^[א-ת]+$/;
const russian = /^[а-я]{3,}$/;
const strip = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/g;
const marks = /[\u05b0-\u05bc\u05c1\u05c2\u05c7]/;
const noPrefix = new Set(["מספר","מספרים","לספר","לשיר","משיר","משנה","מכתב"]);
const stop = new Set(('в на у и о об из к по про для с от а во за при как что где найти расскажи известно ' +
  'של על את עם או איך מה a the and in to for of about on').split(' '));

function token(raw) {
  const reading = raw.normalize('NFKC').toLowerCase().replace(/ё/g, 'е')
    .replace(/[\u00ad\u200c-\u200f\u202a-\u202e\u2066-\u2069\u0591-\u05af\u05bd\u05bf\u05c4\u05c5]/g, '');
  const bare = reading.replace(strip, '');
  const key = russian.test(bare) ? stemRu(bare) : bare;
  return { reading, bare, key };
}

// Domains are curated. Restrict stripping to supported stems so e.g. the
// initial mem in מסב cannot become a preposition. Keep exact keys either way.
const local = new Map();
function register(table, row) {
  for (const key of new Set(row.map(t => t.key))) {
    if (!table.has(key)) table.set(key, []);
    table.get(key).push(row);
  }
}
for (const row of domains) register(local, row.split(' ').map(token));

function baseOf(t) {
  if (t.bare.length < 4 || !hebrew.test(t.bare) || local.has(t.key) || noPrefix.has(t.key)) return;
  const prefix = t.bare.match(/^(?:ו?ש?[בכלמה]|ו|ש)/)?.[0];
  if (!prefix) return;
  for (const n of [prefix.length, 1]) {
    const key = t.bare.slice(n);
    if (key.length >= 3 && local.has(key)) {
      const reading = t.reading.replace(new RegExp('^(?:[א-ת]\\p{M}*){' + n + '}', 'u'), '').replace(/^([א-ת][\u05b0-\u05bb]?)\u05bc/, '$1');
      return { key, bare:key, reading };
    }
  }
}

// In a page of a book any word may carry a prefix. The rest of the word must be what the person asked for.
const bound = /^(?:ו?ש?[בכלמה]|ו?ש|ו)/;
function unprefixed(part, t) {
  if (t.bare.length < 4 || !hebrew.test(t.bare) || noPrefix.has(t.key)) return;
  const prefix = t.bare.match(bound)?.[0];
  if (!prefix) return;
  for (let n = prefix.length; n > 0; n--) {
    const key = t.bare.slice(n);
    if (key.length < 3 || !part.has(key)) continue;
    const reading = t.reading.replace(new RegExp('^(?:[א-ת]\\p{M}*){' + n + '}', 'u'), '').replace(/^([א-ת][\u05b0-\u05bb\u05c1\u05c2]*)\u05bc/, '$1');
    const hit = match(part, { key, bare:key, reading }, false);
    if (hit) return { points:hit.points - 2, mode:hit.mode === 'literal' ? 'form' : hit.mode };
  }
}

export function terms(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(words)) {
    const t = token(m[0]);
    if (t.key) out.add(t.key);
    const base = baseOf(t);
    if (base) out.add(base.key);
  }
  return [...out];
}

// Every key through which evaluate() can find a word of this text: the word, its base, the rest after a prefix.
// Whoever has no key of some part of a question cannot match it, so long lists of names are read once.
export function reach(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(words)) {
    const t = token(m[0]);
    out.add(t.key);
    const base = baseOf(t);
    if (base) out.add(base.key);
    if (t.bare.length < 4 || !hebrew.test(t.bare) || noPrefix.has(t.key)) continue;
    const prefix = t.bare.match(bound)?.[0];
    for (let n = prefix ? prefix.length : 0; n > 0; n--) if (t.bare.length - n >= 3) out.add(t.bare.slice(n));
  }
  return out;
}

let expanded, ready;

// Parse only the paradigm objects from the versioned dictionary. Avoid
// holding a second 28 MB JSON string, the complete UI cells and the search
// table in memory simultaneously on phones. Parse each object with JSON.parse.
async function* paradigms(stream) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '', depth = 0, quote = false, escaped = false, begun = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw Error('truncated-dictionary');
      let chunk = value;
      if (!begun) {
        pending += chunk;
        const m = /"paradigms"\s*:\s*\[/.exec(pending);
        if (!m) {
          if (pending.length > 1024) throw Error('unknown-dictionary');
          continue;
        }
        chunk = pending.slice(m.index + m[0].length);
        pending = '';
        begun = true;
      }
      let start = 0;
      for (let i = 0; i < chunk.length; i++) {
        const c = chunk[i];
        if (escaped) escaped = false;
        else if (quote && c === '\\') escaped = true;
        else if (c === '"') quote = !quote;
        else if (!quote && c === '{') {
          if (depth++ === 0) start = i;
        } else if (!quote && c === '}' && --depth === 0) {
          yield JSON.parse(pending + chunk.slice(start, i+1));
          pending = '';
        } else if (!quote && depth === 0 && c === ']') return;
      }
      if (depth > 0) pending += chunk.slice(start);
      if (pending.length > 1024 * 1024) throw Error('oversized-entry');
    }
  } finally {
    await reader.cancel();
  }
}

// Only a fixed public asset is fetched. No titles, lookup terms, document
// contents, or user identifiers are sent. Drop all paradigm HTML and retain
// only forms useful to retrieval. Qualified/multiword glosses are not split
// into unrelated "synonyms". Homographs do not become synonyms of one another.
export function prepareSearch() {
  if (!ready) ready = (async () => {
    const res = await fetch('/data/inflection/pealim-infl-v12.json.gz', { signal:AbortSignal.timeout(8000) });
    if (!res.ok) return false;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const stream = new Blob([bytes]).stream();
    const body = bytes[0] === 31 && bytes[1] === 139
      ? stream.pipeThrough(new DecompressionStream('gzip'))
      : stream;
    const table = new Map();
    for await (const item of paradigms(body)) {
      if (!['verb', 'noun', 'adj', 'adjective'].includes(item.pos)) continue;
      const forms = new Set([item.lemma_niqqud || item.lemma]);
      for (const [id, cell] of Object.entries(item.cells || {})) {
        if (!/-P-|^passive-/.test(id) && cell.he) forms.add(cell.he.replace(/־$/, ''));
      }
      const row = [...forms].filter(v => v && /^[א-ת\p{M}]+$/u.test(v)).map(token);
      if (!row.length) continue;
      const lemma = token(item.lemma || '');
      if (hebrew.test(lemma.bare) && !row.some(t => t.bare === lemma.bare)) row.push(lemma);
      for (const gloss of String(item.meaning || '').toLowerCase().split(/[,;]/)) {
        const word = gloss.replace(/^[\p{Extended_Pictographic}\ufe0f\s]+/u, '').trim();
        if (/^[а-яё]{3,}$/.test(word)) row.push(token(word));
      }
      register(table, row);
    }
    expanded = table;
    return table.size > 0;
  })().catch(() => false);
  return ready;
}

function compatible(a, b) {
  return !marks.test(a) || !marks.test(b) || a === b;
}

// Surface match > inflected lemma > dictionary equivalent. Reject contradictory
// vocalizations, and mark an unvocalized reading as uncertain instead of making
// a claim about its sense.
function variants(t, exact) {
  const matches = new Map();
  function add(v, points, mode) {
    if (!matches.has(v.key)) matches.set(v.key, []);
    matches.get(v.key).push({ ...v, points, mode });
  }
  add(t, 10, 'literal');
  if (exact) return matches;
  const base = baseOf(t) || t;
  if (base !== t) add(base, 8, 'form');
  const curated = local.get(base.key);
  const rows = curated || expanded?.get(base.key);
  if (!rows) return matches;
  let possible = rows.filter(row => row.some(v => v.key === base.key && compatible(base.reading, v.reading)));
  if (possible.length > 1 && !curated) {
    const primary = possible.filter(row => hebrew.test(base.key)
      ? row[0].key === base.key : row.find(v => russian.test(v.bare))?.bare === base.bare);
    if (primary.length) possible = primary;
  }
  if (possible.length > 1 && hebrew.test(base.key)) return matches;
  if (possible.length > 3) return matches;
  for (const row of possible) {
    for (const v of row) {
      if (v.key === base.key || v.bare.length < 3) continue;
      const cross = hebrew.test(v.key) !== hebrew.test(base.key);
      if (!curated && !cross && !hebrew.test(v.key)) continue;
      add(v, cross ? 6 : 7, cross || curated ? 'dictionary' : 'form');
    }
  }
  return matches;
}

export function plan(query, language = 'ru') {
  const raw = String(query ?? '').trim();
  const exact = /^("[\s\S]+"|«[\s\S]+»|“[\s\S]+”|״[\s\S]+״)$/u.test(raw);
  let tokens = Array.from(raw.matchAll(words), m => token(m[0]));
  if (!exact && tokens.some(t => !stop.has(t.bare))) {
    tokens = tokens.filter(t => !stop.has(t.bare));
    tokens = [...new Map(tokens.map(t => [t.reading, t])).values()];
  }
  const parts = tokens.map(t => variants(t, exact));
  const groups = parts.map(p => [...p.keys()]);
  return { exact, language, parts, groups, keys:[...new Set(groups.flat())] };
}

const fields = ['title','titleRu','titleEn','titleHe','originalTitle','author','translator',
  'publisher','isbn','topic','genre','annotation','summary','year','keywords','subject'];
export function metadataText(metadata = {}) {
  return fields.map(key => metadata[key]).filter(Boolean).join('\n');
}
const labels = {
  ru: { literal:'Совпадение', form:'Форма слова', dictionary:'По словарю', unsure:'Возможное чтение', exact:'Точная фраза', meta:'В карточке' },
  en: { literal:'Matched', form:'Word form', dictionary:'Dictionary match', unsure:'Possible reading', exact:'Exact phrase', meta:'In record' },
  he: { literal:'התאמה', form:'נטייה', dictionary:'לפי המילון', unsure:'קריאה אפשרית', exact:'ביטוי מדויק', meta:'בכרטיס' },
};

function match(part, t, exact) {
  let best;
  for (const candidate of part.get(t.key) || []) {
    if (exact && (candidate.bare !== t.bare || (marks.test(candidate.reading) && candidate.reading !== t.reading))) continue;
    if (!compatible(candidate.reading, t.reading)) continue;
    let { points, mode } = candidate;
    if (candidate.bare !== t.bare) {
      points--;
      if (mode === 'literal') mode = 'form';
    }
    if (marks.test(candidate.reading) && !marks.test(t.reading)) {
      points -= 4;
      mode = 'unsure';
    }
    if (!best || points > best.points) best = { points, mode };
  }
  return best;
}

function preview(text, start, end) {
  let a = Math.max(0, start - 75), b = Math.min(text.length, end + 95);
  if (a && /[\uDC00-\uDFFF]/.test(text[a])) a--;
  if (b < text.length && /[\uDC00-\uDFFF]/.test(text[b])) b--;
  return (a ? '…' : '') + text.slice(a,b) + (b < text.length ? '…' : '');
}

// Ordered adjacency for quoted searches. For natural searches require every
// term in a small window. This prevents unrelated mentions across a long page
// being presented as corroborating evidence.
function evaluate(q, text, field, lang) {
  const n = q.parts.length;
  const latest = Array(n);
  // Most words of a page fit no part of the question, and they repeat from page to page: such a word is examined once.
  // Short ones only: V8 keeps the whole page alive for a piece of it of 13 characters and more.
  const miss = q.miss ||= new Set();
  let best, count = 0, i = -1;
  for (const m of text.matchAll(words)) {
    i++;
    if (miss.has(m[0])) continue;
    let any = false;
    const t = token(m[0]);
    const base = !q.exact && baseOf(t);
    if (q.exact) {
      latest.shift();
      latest.push({ t, i, start:m.index, end:m.index + m[0].length });
      if (!latest.includes(undefined) && latest.every((v,j) => match(q.parts[j],v.t,true))) {
        best ||= { score:12, start:latest[0].start, end:latest[n-1].end, mode:'exact' };
        count++;
      }
      continue;
    }
    for (let j = n-1; j >= 0; --j) {
      let hit = match(q.parts[j], t, q.exact);
      if (!hit && base) {
        hit = match(q.parts[j], base, false);
        if (hit) {
          hit.points--;
          if (hit.mode === 'literal') hit.mode = 'form';
        }
      }
      if (!hit) hit = unprefixed(q.parts[j], t);
      if (!hit) continue;
      any = true;
      latest[j] = { ...hit, i, start:m.index, end:m.index + m[0].length };
      if (latest.includes(undefined)) continue;
      const ordered = [...latest].sort((a,b) => a.i-b.i);
      const first = ordered[0], last = ordered[n-1];
      const extra = last.i - first.i + 1 - n;
      if (extra > 24 || ordered.some((h,k) => k && h.i === ordered[k-1].i)) continue;
      const score = ordered.reduce((s,h) => s+h.points,0) / n + 2/(1+extra)
        + (n > 1 && latest.every((h,k) => h === ordered[k]) ? 0.5 : 0);
      count++;
      if (!best || score > best.score) {
        const weakest = ordered.reduce((a,b) => a.points <= b.points ? a : b);
        best = { score, start:first.start, end:last.end, mode:weakest.mode };
      }
    }
    if (!any && m[0].length < 13 && miss.size < 50000) miss.add(m[0]);
  }
  if (!best) return null;
  const { start, end, mode } = best;
  const meta = field !== 'text';
  const reason = (meta ? lang.meta + ' · ' : '') + lang[mode];
  const score = best.score + Math.min(1,Math.log2(count)/3) + (meta ? 0.25 : 0);
  return { score, snippet:preview(text,start,end), reason, start:meta?0:start, end:meta?0:end, field };
}

export function rank(q, page, metadata = {}) {
  if (!q.parts.length) return null;
  const lang = labels[q.language] || labels.ru;
  let best = evaluate(q, String(page?.text ?? ''), 'text', lang);
  for (const key of fields) {
    if (!metadata[key]) continue;
    const hit = evaluate(q, String(metadata[key]), key, lang);
    if (hit && (!best || hit.score > best.score)) best = hit;
  }
  return best;
}
