'use strict';
// YAEL trainer v2 (docs/planning/YAEL_TRAINER_V2.md): the exam model shared by the server, dot's authoring API and
// the operator import. An exam is authored in a compact form (normalizeExam) and stored in the internal form the
// client already renders (blocks → lines + items with review rows), so the r1 diagnostic and dot exams look alike.
const { createHash } = require('node:crypto');

const KINDS = Object.freeze({
  C: { ru: 'Завершение предложений', he: 'השלמת משפטים', en: 'Sentence completion', lesson: '01',
    skill: ['Связь между частями предложения', 'Определи, как связаны части: противопоставление, причина, следствие, уступка или условие.'] },
  R: { ru: 'Переформулирование', he: 'ניסוח מחדש', en: 'Restatements', lesson: '02',
    skill: ['Тот же смысл другими словами', 'Ответ сохраняет всё утверждение и его оттенок — не больше и не меньше.'] },
  G: { ru: 'Понимание прочитанного', he: 'הבנת הנקרא', en: 'Reading comprehension', lesson: '03',
    skill: ['Опора на текст', 'Найди в тексте одно-два предложения, на которые опирается вопрос, и сверь с ними каждый вариант.'] },
});
// Strategy hints (level 1) when the author gave none: what to look for, never which option.
const STRATEGY = Object.freeze({
  C: 'Прочитай всё предложение и найди слово-сигнал (אבל, לכן, למרות, כיוון ש…, אם). Какая связь нужна между частями: противопоставление, причина, следствие, уступка?',
  R: 'Выдели в исходной фразе главное утверждение и его оттенок: условие, причину, уступку, степень уверенности. Правильный вариант передаёт именно это — без добавлений и потерь.',
  G: 'Сначала найди в тексте место, о котором спрашивают. Ответ почти всегда держится на одном-двух предложениях; варианты с «всегда», «никогда», «только» проверь особенно строго.',
});
const EXAM_KINDS = ['diagnostic', 'section', 'mock'];
const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;
const BLOCK_ID = /^[A-Z][A-Z0-9]{0,3}$/;
const ITEM_ID = /^[A-Z][A-Z0-9]{1,7}$/;
const MAX_BLOCKS = 8, MAX_ITEMS = 40, MAX_TOTAL = 120;

function fail(status, code, detail) { throw Object.assign(new Error(code), { status, code, detail }); }
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 4000) => typeof v === 'string' && v.length <= max;
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['״׳’"־-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;
const { SKILLS, skillCode } = require('./skills.cjs');
const { COMMON } = require('./glossary-common.cjs');
// The material's own glossary over the shared one (function words, connectors).
const full = g => ({ ...COMMON, ...g });
const stripNiqqud = s => String(s || '').replace(/[֑-ׇ]/g, '');

function tokenize(text) {
  const out = []; let at = 0; const s = String(text || '');
  for (const m of s.matchAll(WORD)) {
    if (m.index > at) out.push({ text: s.slice(at, m.index), isWord: false });
    out.push({ text: m[0], isWord: true }); at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ text: s.slice(at), isWord: false });
  return out;
}
// A review row: tokens + per-word context gloss (from the exam glossary) + translation.
function row(he, ru, glossary) {
  const tokens = tokenize(he);
  return { he: String(he || ''), tokens, gloss: glossTokens(tokens, glossary), phrases: [], ru: String(ru || '') };
}
const CLITIC = /^[והבלמשכ]{1,2}$/;
/**
 * The context gloss of every word of a line. A glossary key of several words («אף על פי ש־», «יתרה מזאת») glosses
 * each of its words, so a tap on «אף» explains the whole expression; a final one-letter part («ש־») may be glued to
 * the next word («שהמבחן»), which then shows the expression and its own word.
 */
function glossTokens(tokens, glossary) {
  const words = tokens.filter(t => t.isWord).map(t => stripNiqqud(t.text));
  const out = words.map(w => glossFor(w, glossary));
  if (!glossary) return out;
  const phrases = Object.keys(glossary).filter(k => /\s/.test(k.trim()))
    .map(k => ({ k, parts: k.trim().split(/\s+/).map(x => x.replace(/[־-]+$/, '')) })).sort((a, b) => b.parts.length - a.parts.length);
  const taken = new Array(words.length).fill(false);
  for (const { k, parts } of phrases) {
    for (let i = 0; i + parts.length <= words.length; i++) {
      const tails = [];
      const ok = parts.every((x, j) => {
        const w = words[i + j], last = j === parts.length - 1;
        if (taken[i + j]) return false;
        if (w === x) return true;
        if (j === 0 && w.endsWith(x) && CLITIC.test(w.slice(0, w.length - x.length))) return true;
        // «שהמבחן» = ש + a word the glossary knows; «שבוע» after «לפני» is not «לפני ש».
        if (last && x.length === 1 && w.length > 2 && w.startsWith(x) && glossFor(w.slice(1), glossary)) { tails[j] = w.slice(1); return true; }
        return false;
      });
      if (!ok) continue;
      const label = '«' + k.trim() + '» — ' + glossary[k];
      parts.forEach((_, j) => {
        const own = tails[j] ? glossFor(tails[j], glossary) : '';
        out[i + j] = own ? label + ' · ' + tails[j] + ' — ' + own : label;
        taken[i + j] = true;
      });
    }
  }
  return out;
}
/** Words of a bank left without a context gloss: [{ item, where, word }] (stem, options and the item's text lines). */
function glossGaps(bank) {
  const gaps = [];
  for (const b of bank.blocks) for (const q of b.items) {
    const add = (where, r, gl) => r.tokens.filter(t => t.isWord).forEach((t, j) => { if (!gl[j] && /[א-ת]/.test(t.text)) gaps.push({ item: q.id, where, word: t.text }); });
    add('stem', q.review[0], q.review[0].gloss);
    q.review.slice(1).forEach((r, j) => add('options[' + j + ']', r, r.gloss));
    b.lines.forEach((l, li) => add('line ' + (li + 1), l, (q.lineGloss && q.lineGloss[l.id]) || l.gloss));
  }
  const seen = new Set();
  return gaps.filter(g => { const k = g.where.startsWith('line') ? g.where + '|' + g.word : g.item + '|' + g.where + '|' + g.word; if (seen.has(k)) return false; seen.add(k); return true; });
}
function glossFor(word, glossary) {
  if (!glossary) return '';
  const w = stripNiqqud(word);
  if (glossary[w]) return glossary[w];
  // Hebrew clitics: ו, ה, ב, ל, מ, ש, כ (one or two) before the dictionary form.
  for (let n = 1; n <= 2; n++) {
    const tail = w.slice(n);
    if (tail.length >= 2 && /^[והבלמשכ]+$/.test(w.slice(0, n)) && glossary[tail]) return glossary[tail];
  }
  return '';
}
const text = (v, lang = 'ru') => isObject(v) ? String(v[lang] || v.ru || v.en || v.he || '') : String(v || '');
const titles = v => isObject(v) ? { ru: text(v, 'ru'), en: text(v, 'en'), he: text(v, 'he') } : { ru: String(v || ''), en: '', he: '' };

/** Authoring form (dot, operator) → internal bank. Throws YAEL_EXAM_INVALID with a pointer to the field. */
function normalizeExam(input) {
  const bad = field => fail(400, 'YAEL_EXAM_INVALID', { field });
  if (!isObject(input)) bad('$');
  const slug = String(input.slug || '').trim().toLowerCase();
  if (!SLUG.test(slug) || slug === 'diagnostic') bad('slug');
  const kind = EXAM_KINDS.includes(input.kind) ? input.kind : bad('kind');
  const level = input.level == null ? 2 : Number(input.level);
  if (![1, 2, 3].includes(level)) bad('level');
  const minutes = input.minutes == null ? 0 : Number(input.minutes);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 240) bad('minutes');
  const title = titles(input.title);
  if (!title.ru || title.ru.length > 120) bad('title');
  const description = titles(input.description);
  // An essay set (Б5): no sections, only `writing` — one timed essay, its criteria and arguments shown after it.
  const sections = input.sections == null ? [] : input.sections;
  if (!Array.isArray(sections) || sections.length > MAX_BLOCKS || (!sections.length && input.writing == null)) bad('sections');
  const glossary = {};
  if (input.glossary != null) {
    if (!isObject(input.glossary)) bad('glossary');
    for (const [k, v] of Object.entries(input.glossary)) { if (!str(k, 60) || !str(v, 200)) bad('glossary.' + k); glossary[stripNiqqud(k)] = v; }
  }
  const blocks = [], specs = {}, aliases = {}, used = new Set(); let total = 0;
  sections.forEach((sec, si) => {
    const at = 'sections[' + si + ']';
    if (!isObject(sec)) bad(at);
    const k = String(sec.kind || '').toUpperCase();
    if (!KINDS[k]) bad(at + '.kind');
    let id = k, n = 2; while (used.has(id)) id = k + n++;
    used.add(id);
    const local = { ...glossary };
    if (sec.glossary != null) { if (!isObject(sec.glossary)) bad(at + '.glossary'); for (const [w, g] of Object.entries(sec.glossary)) if (str(w, 60) && str(g, 200)) local[stripNiqqud(w)] = g; }
    const passage = sec.passage == null ? [] : sec.passage;
    if (!Array.isArray(passage) || passage.length > 40) bad(at + '.passage');
    // numbering "lines": the passage is printed lines of the exam (questions say «שורה 7»), a line may break a
    // sentence; { para: true } starts a new paragraph. The default numbers whole sentences.
    if (sec.numbering != null && !['lines', 'sentences'].includes(sec.numbering)) bad(at + '.numbering');
    const byLines = sec.numbering === 'lines';
    if (byLines && !passage.length) bad(at + '.numbering');
    const lines = passage.map((p, li) => {
      const he = isObject(p) ? p.he : p, ru = isObject(p) ? p.ru : '';
      if (!str(he, 1200) || !he.trim() || (ru != null && !str(ru, 1600))) bad(at + '.passage[' + li + ']');
      return { id: 'L' + (li + 1), ...row(he, ru, full(local)), ...(byLines && li > 0 && isObject(p) && p.para === true ? { para: true } : {}) };
    });
    if (k === 'G' && !lines.length) bad(at + '.passage');
    if (!Array.isArray(sec.items) || !sec.items.length || sec.items.length > MAX_ITEMS) bad(at + '.items');
    const items = sec.items.map((q, qi) => {
      const qa = at + '.items[' + qi + ']';
      if (!isObject(q) || !str(q.stem, 1200) || !q.stem.trim()) bad(qa + '.stem');
      if (!Array.isArray(q.options) || q.options.length !== 4) bad(qa + '.options');
      const opts = q.options.map((o, oi) => {
        const he = isObject(o) ? o.he : o, ru = isObject(o) ? o.ru : (Array.isArray(q.options_ru) ? q.options_ru[oi] : '');
        if (!str(he, 600) || !he.trim()) bad(qa + '.options[' + oi + ']');
        return { he, ru: str(ru, 800) ? ru : '' };
      });
      if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3) bad(qa + '.correct');
      if (!Array.isArray(q.why) || q.why.length !== 4 || q.why.some(w => !str(w, 800) || !w.trim())) bad(qa + '.why');
      const hints = q.hints == null ? [] : q.hints;
      if (!Array.isArray(hints) || hints.length > 2 || hints.some(h => !str(h, 600))) bad(qa + '.hints');
      if (q.focus != null && (!str(q.focus, 200) || !(stripNiqqud(q.stem).includes(stripNiqqud(q.focus)) || lines.some(l => stripNiqqud(l.he).includes(stripNiqqud(q.focus)))))) bad(qa + '.focus');
      const qg = { ...local }, own = {};
      if (q.glossary != null) { if (!isObject(q.glossary)) bad(qa + '.glossary'); for (const [w, g] of Object.entries(q.glossary)) if (str(w, 60) && str(g, 200)) { qg[stripNiqqud(w)] = g; own[stripNiqqud(w)] = g; } }
      // A key is «in» a sentence as a word (or a word with a clitic), an expression as a substring.
      const hasKey = text => { const plain = stripNiqqud(text), ws = new Set(tokenize(plain).filter(t => t.isWord).map(t => t.text));
        return w => /\s/.test(w) ? plain.includes(w) : ws.has(w) || [...ws].some(x => x.endsWith(w) && CLITIC.test(x.slice(0, x.length - w.length))); };
      const inStem = hasKey(q.stem), inAll = hasKey(q.stem + ' ' + q.options.map(o => isObject(o) ? o.he : o).join(' '));
      const evidence = (q.evidence == null ? [] : q.evidence).map(e => {
        const li = Number(e) - 1;
        if (!Number.isInteger(li) || !lines[li]) bad(qa + '.evidence');
        return { line: lines[li].id, from: 0, to: 9999 };
      });
      let skill = k.toLowerCase() + ':base';
      // A registry code (skills.cjs) — "scope" or { code: "scope" } — names the skill without retyping its title.
      const byCode = typeof q.skill === 'string' || (isObject(q.skill) && q.skill.code != null);
      if (byCode && !skillCode(q.skill)) bad(qa + '.skill');
      const reg = byCode ? SKILLS[skillCode(q.skill)] : null;
      const sk = reg ? { title: reg.title, desc: isObject(q.skill) && str(q.skill.desc, 400) ? q.skill.desc : reg.desc } : q.skill;
      if (isObject(sk) && str(sk.title, 120)) {
        skill = k.toLowerCase() + ':' + createHash('sha1').update(sk.title).digest('hex').slice(0, 8);
        aliases[skill] = [sk.title, str(sk.desc, 400) ? sk.desc : KINDS[k].skill[1]];
      } else aliases[skill] = KINDS[k].skill.slice();
      total++;
      return {
        id: id + String(qi + 1).padStart(2, '0'), stem: q.stem, options: opts.map(o => o.he), correct: q.correct,
        why: q.why.slice(), skill, review: [row(q.stem, str(q.stem_ru, 1600) ? q.stem_ru : '', full(qg)), ...opts.map(o => row(o.he, o.ru, full(qg)))],
        evidence, ...(str(q.completed, 1200) && q.completed ? { completed: q.completed } : {}),
        hints: hints.filter(Boolean), ...(q.focus ? { focus: q.focus } : {}),
        // «Слова задания» (the list): the item's own key words, else the material's words of the stem — never
        // the options' words before the answer. Every word of the stem and of the text has its gloss (context()).
        glossary: Object.keys(own).length ? Object.fromEntries(Object.entries(own).filter(([w]) => inAll(w)).slice(0, 12))
          : Object.fromEntries(Object.entries(local).filter(([w]) => inStem(w)).slice(0, 6)),
        ...(lines.length ? { lineGloss: Object.fromEntries(lines.map(l => [l.id, glossTokens(l.tokens, full(qg))])) } : {}),
      };
    });
    const secTitle = str(sec.title, 120) && sec.title ? sec.title : KINDS[k].ru;
    specs[id] = { title: secTitle };
    if (sec.part != null && (!Number.isInteger(sec.part) || sec.part < 1 || sec.part > 3)) bad(at + '.part');
    blocks.push({ id, kind: k, title: secTitle, lines, items, ...(byLines ? { numbering: 'lines' } : {}), ...(sec.part != null ? { _part: sec.part } : {}) });
  });
  if (total > MAX_TOTAL) bad('sections');
  // Timed parts like the real exam (YAEL_EXAM_BLUEPRINT.md §1): sections carry part 1..3 in order; each part has its
  // own clock (part_minutes, 20 by default), the essay its own (writing.minutes, 15). Every section or none.
  let parts = null;
  const withPart = blocks.filter(b => b._part != null).length;
  if (withPart) {
    if (withPart !== blocks.length) bad('sections.part');
    const nums = blocks.map(b => b._part);
    if (nums[0] !== 1 || nums.some((n, i) => i && (n < nums[i - 1] || n > nums[i - 1] + 1))) bad('sections.part');
    const pm = input.part_minutes == null ? 20 : input.part_minutes;
    if (!Number.isInteger(pm) || pm < 5 || pm > 60) bad('part_minutes');
    parts = [...new Set(nums)].map(n => ({ id: 'P' + n, title: 'Раздел ' + n, minutes: pm, blocks: blocks.filter(b => b._part === n).map(b => b.id) }));
  }
  for (const b of blocks) delete b._part;
  let writing = null;
  if (input.writing != null) {
    const w = input.writing;
    if (!isObject(w) || !str(w.he, 2000) || !w.he.trim()) bad('writing');
    writing = { title: str(w.title, 120) && w.title ? w.title : 'Сочинение', he: w.he, ru: str(w.ru, 2000) ? w.ru : '',
      rubrics: Array.isArray(w.rubrics) ? w.rubrics.filter(r => isObject(r) && str(r.title, 120) && str(r.question, 400)).map(r => ({ title: r.title, question: r.question, example: str(r.example, 600) ? r.example : '' })) : [],
      angles: Array.isArray(w.angles) ? w.angles.filter(a => isObject(a) && str(a.he, 800)).map(a => ({ label: str(a.label, 80) ? a.label : '', he: a.he, ru: str(a.ru, 800) ? a.ru : '' })) : [] };
    if (w.minutes != null && (!Number.isInteger(w.minutes) || w.minutes < 5 || w.minutes > 60)) bad('writing.minutes');
    if (parts || !blocks.length) writing.minutes = w.minutes == null ? 15 : w.minutes;
  }
  const bank = { id: slug, blocks, specs, aliases, morph: {}, writing, ...(parts ? { parts } : {}) };
  validateBank(bank);
  // A parted exam lasts as long as its parts and the essay; «minutes» of the input is ignored then.
  const total_minutes = parts ? parts.reduce((n, p) => n + p.minutes, 0) + (writing ? writing.minutes : 0) : blocks.length ? minutes : writing.minutes;
  return {
    slug, kind, level, minutes: total_minutes, title, description, ord: Number.isInteger(input.ord) ? input.ord : 100, bank,
    sections: blocks.map(b => ({ id: b.id, kind: b.kind, title: b.title, count: b.items.length })), item_count: total,
  };
}

/** The internal bank (r1 diagnostic file or a normalized exam): any number of sections, 4 options per item. */
function validateBank(bank) {
  const no = () => fail(503, 'YAEL_BANK_INVALID');
  if (typeof bank?.id !== 'string' || !Array.isArray(bank.blocks) || bank.blocks.length > MAX_BLOCKS || !isObject(bank.specs)) no();
  if (bank.writing != null && (typeof bank.writing.he !== 'string' || typeof bank.writing.title !== 'string')) no();
  // No questions is allowed only for an essay set: an essay and nothing else.
  if (!bank.blocks.length && (bank.writing == null || bank.parts != null)) no();
  const ids = new Set(), blockIds = new Set(); let total = 0;
  for (const block of bank.blocks) {
    if (!BLOCK_ID.test(block?.id || '') || blockIds.has(block.id) || typeof bank.specs[block.id]?.title !== 'string'
      || typeof block.title !== 'string' || !Array.isArray(block.lines) || !Array.isArray(block.items) || !block.items.length || block.items.length > MAX_ITEMS) no();
    blockIds.add(block.id);
    for (const line of block.lines) if (typeof line?.id !== 'string' || typeof line.he !== 'string') no();
    for (const q of block.items) {
      if (!ITEM_ID.test(q?.id || '') || ids.has(q.id) || typeof q.stem !== 'string'
        || !Array.isArray(q.options) || q.options.length !== 4 || q.options.some(o => typeof o !== 'string')
        || !Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3
        || !Array.isArray(q.why) || q.why.length !== 4 || q.why.some(r => typeof r !== 'string')
        || typeof q.skill !== 'string' || !Array.isArray(q.review) || !Array.isArray(q.evidence)) no();
      ids.add(q.id); total++;
    }
  }
  if (total > MAX_TOTAL) no();
  if (bank.parts != null) {
    if (!Array.isArray(bank.parts) || !bank.parts.length) no();
    const seen = new Set();
    for (const p of bank.parts) {
      if (!/^P[1-3]$/.test(p?.id || '') || !Number.isInteger(p.minutes) || p.minutes < 1 || !Array.isArray(p.blocks) || !p.blocks.length) no();
      for (const b of p.blocks) { if (!blockIds.has(b) || seen.has(b)) no(); seen.add(b); }
    }
    if (seen.size !== blockIds.size) no();
  }
}
/**
 * The clock of a timed parted exam: parts in order, then the essay. A part starts when the previous one ends and
 * ends at its time limit or earlier when the learner finishes it (ends[id], ms). → [{ id, blocks, start, end, closed }].
 */
/** An essay set: no questions, only the essay — always written, on its own clock (writing.minutes, 15). */
const essayOnly = bank => Boolean(bank && Array.isArray(bank.blocks) && !bank.blocks.length && bank.writing);
function partPlan(bank, withWriting) {
  if (essayOnly(bank)) return [{ id: 'W', title: 'Сочинение', minutes: bank.writing.minutes || 15, blocks: [] }];
  if (!Array.isArray(bank?.parts) || !bank.parts.length) return null;
  const plan = bank.parts.map(p => ({ id: p.id, title: p.title, minutes: p.minutes, blocks: p.blocks.slice() }));
  if (withWriting && bank.writing) plan.push({ id: 'W', title: 'Сочинение', minutes: bank.writing.minutes || 15, blocks: [] });
  return plan;
}
function partSchedule(plan, startMs, ends, nowMs) {
  let at = startMs;
  return plan.map(p => {
    const natural = at + p.minutes * 60000, early = Number(ends?.[p.id]);
    const end = Number.isFinite(early) && early >= at && early < natural ? early : natural;
    const slot = { id: p.id, title: p.title, minutes: p.minutes, blocks: p.blocks, start: at, end, closed: nowMs >= end, early: end !== natural };
    at = end;
    return slot;
  });
}
const kindOf = block => KINDS[block?.kind] ? block.kind : (KINDS[String(block?.id || '')[0]] ? String(block.id)[0] : 'C');
const findItem = (bank, itemId) => {
  for (const block of bank.blocks) { const q = block.items.find(x => x.id === itemId); if (q) return { block, q }; }
  return null;
};
// Level 3 removes two wrong options; which two is stable per item so a reload shows the same.
function eliminate(q) {
  const wrong = [0, 1, 2, 3].filter(i => i !== q.correct);
  const h = createHash('sha1').update(q.id + ':' + q.stem).digest()[0];
  const keep = wrong[h % 3];
  return wrong.filter(i => i !== keep);
}
/** Hint `level` (1..3) for an item: strategy → where to look → two options removed. Never the key itself. */
function hint(bank, itemId, level) {
  const hit = findItem(bank, itemId);
  if (!hit) fail(404, 'YAEL_ITEM_NOT_FOUND');
  const { block, q } = hit, k = kindOf(block), authored = Array.isArray(q.hints) ? q.hints : [];
  if (level === 1) return { level, kind: 'strategy', text: authored[0] || STRATEGY[k] };
  if (level === 2) {
    const ev = (q.evidence || [])[0];
    const lineNo = ev ? block.lines.findIndex(l => l.id === ev.line) + 1 : 0;
    const where = authored[1] || (q.focus ? 'Обрати внимание на выделенное: «' + q.focus + '». Как это меняет смысл предложения?'
      : lineNo ? (block.numbering === 'lines' ? 'Опора в тексте — строка ' + lineNo + ' и её предложение. Перечитай и сравни с вариантами.' : 'Опора в тексте — предложение ' + lineNo + '. Перечитай его и сравни с вариантами.')
        : q.review?.[0]?.ru ? 'Смысл вопроса: «' + q.review[0].ru + '»' : STRATEGY[k]);
    return { level, kind: 'focus', text: where, ...(q.focus ? { focus: q.focus } : {}), ...(lineNo ? { line: lineNo } : {}) };
  }
  if (level === 3) return { level, kind: 'eliminate', text: 'Два варианта точно не подходят — они убраны. Выбери из оставшихся.', eliminate: eliminate(q) };
  fail(400, 'YAEL_INVALID_INPUT');
}
/** The context layer (practice / after the answer): translation of the stem and the words of the item. */
function context(bank, itemId) {
  const hit = findItem(bank, itemId);
  if (!hit) fail(404, 'YAEL_ITEM_NOT_FOUND');
  const { q } = hit;
  const words = isObject(q.glossary) && Object.keys(q.glossary).length ? q.glossary
    : Object.fromEntries((q.review?.[0]?.tokens || []).filter(t => t.isWord).map((t, j) => [t.text, q.review[0].gloss?.[j] || '']).filter(([, g]) => g).slice(0, 12));
  // stem / lineGloss: the gloss of each word in order, so a tap on any word (and on a word of an expression) explains it.
  return { translation: q.review?.[0]?.ru || '', words, stem: q.review?.[0]?.gloss || [], lineGloss: q.lineGloss || {} };
}
/** What the learner sees of an item after checking it: the key, reasons and the full review. */
function itemReview(bank, itemId) {
  const hit = findItem(bank, itemId);
  if (!hit) fail(404, 'YAEL_ITEM_NOT_FOUND');
  const { block, q } = hit;
  return { id: q.id, correct: q.correct, why: q.why, skill: q.skill, review: q.review, evidence: q.evidence, completed: q.completed || null,
    lines: block.lines.filter(l => (q.evidence || []).some(e => e.line === l.id)), alias: (bank.aliases || {})[q.skill] || KINDS[kindOf(block)].skill };
}
function draftBank(bank, withWriting) {
  return {
    id: bank.id,
    blocks: bank.blocks.map(b => ({
      id: b.id, title: b.title,
      lines: b.lines.map(l => ({ id: l.id, he: l.he, ...(l.para ? { para: true } : {}) })),
      items: b.items.map(q => ({ id: q.id, stem: q.stem, options: q.options })),
      ...(b.numbering ? { numbering: b.numbering } : {}),
    })),
    specs: Object.fromEntries(bank.blocks.map(b => [b.id, { title: bank.specs[b.id].title }])),
    writing: (withWriting || essayOnly(bank)) && bank.writing ? { title: bank.writing.title, he: bank.writing.he, ...(bank.writing.minutes ? { minutes: bank.writing.minutes } : {}) } : null,
    ...(bank.parts ? { parts: bank.parts.map(p => ({ id: p.id, title: p.title, minutes: p.minutes, blocks: p.blocks.slice() })) } : {}),
  };
}
// Block kinds for the client (kept outside the draft bank, whose shape is a tested contract).
const blockKinds = bank => Object.fromEntries(bank.blocks.map(b => [b.id, kindOf(b)]));
function score(bank, answers) {
  const counts = { total: 0, correct: 0, wrong: 0, blank: 0 };
  const items = [], groups = {};
  for (const block of bank.blocks) {
    const group = groups[block.id] = { total: block.items.length, correct: 0, wrong: 0, blank: 0, kind: kindOf(block) };
    for (const question of block.items) {
      const selected = answers[question.id] ?? null;
      const status = selected === null ? 'blank' : selected === question.correct ? 'correct' : 'wrong';
      counts[status]++; counts.total++; group[status]++;
      items.push({ id: question.id, block: block.id, status, selected, correct: question.correct });
    }
  }
  return { ...counts, groups, items };
}
const versionOf = bank => createHash('sha256').update(JSON.stringify(bank)).digest('hex');

module.exports = { essayOnly, partPlan, partSchedule, glossTokens, glossGaps, KINDS, STRATEGY, EXAM_KINDS, normalizeExam, validateBank, tokenize, hint, context, itemReview, draftBank, blockKinds, score, findItem, eliminate, versionOf, kindOf, stripNiqqud, text };
