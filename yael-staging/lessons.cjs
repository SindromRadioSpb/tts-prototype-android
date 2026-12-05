'use strict';
// YAEL lessons v2 — «уроки-шпаргалки» (docs/planning/YAEL_LESSONS_V2.md). One data format for every lesson:
// a fixed rhythm (Зачем → Главное → Разбор → С подсказкой → Сам → Проверка → Итог), a cheat sheet, a worked
// example the learner first tries cold, and items in the exam item form (normalizeExam builds their review rows).
// Keys stay on the server until the learner answers; seeds come from lessons/v2/*.json, dot authors the rest.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const ex = require('./exams.cjs');
const { SKILLS, skillCode, publicSkills } = require('./skills.cjs');

const PARTS = Object.freeze({ start: 'Старт', logic: 'Логика предложения', restate: 'Тот же смысл', reading: 'Чтение', writing: 'Письмо' });
const LESSON_KINDS = ['C', 'R', 'G', 'W', 'X'];
const STAGES = ['worked', 'guided', 'practice', 'check'];
const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;
const TEXT_KEY = /^[A-Z][A-Z0-9]?$/;

const fail = (status, code, detail) => { throw Object.assign(new Error(code), { status, code, detail }); };
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => typeof v === 'string' && v.length <= max;
const req = (v, max) => str(v, max) && v.trim().length > 0;
const strip = ex.stripNiqqud;

/** Authoring form → normalized lesson. Throws YAEL_LESSON_INVALID { field } at the first bad field. */
function normalizeLesson(input) {
  const bad = field => fail(400, 'YAEL_LESSON_INVALID', { field });
  if (!isObject(input)) bad('$');
  const slug = String(input.slug || '').trim().toLowerCase();
  if (!SLUG.test(slug)) bad('slug');
  const ord = input.ord == null ? 100 : Number(input.ord);
  if (!Number.isInteger(ord) || ord < 0 || ord > 10000) bad('ord');
  if (!Object.hasOwn(PARTS, input.part)) bad('part');
  const kind = LESSON_KINDS.includes(input.kind) ? input.kind : bad('kind');
  const minutes = input.minutes == null ? 15 : Number(input.minutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 90) bad('minutes');
  const title = isObject(input.title) ? input.title : bad('title');
  if (!req(title.ru, 120) || (title.he != null && !str(title.he, 120))) bad('title');
  if (!req(input.goal, 400)) bad('goal');
  if (!req(input.intro, 1200)) bad('intro');
  const requires = input.requires == null ? [] : input.requires;
  if (!Array.isArray(requires) || requires.length > 6 || requires.some(s => !SLUG.test(String(s)))) bad('requires');
  const skills = input.skills == null ? [] : input.skills;
  if (!Array.isArray(skills) || skills.length > 8) bad('skills');
  // Skills are registry codes (skills.cjs); a registry title is accepted and stored as its code.
  const skillCodes = skills.map((s, i) => skillCode(s) || bad('skills[' + i + ']'));

  const idea = isObject(input.idea) ? input.idea : bad('idea');
  if (!req(idea.text, 400)) bad('idea.text');
  if (!req(idea.question, 240)) bad('idea.question');
  const remember = idea.remember == null ? [] : idea.remember;
  if (!Array.isArray(remember) || remember.length > 6 || remember.some(r => !req(r, 240))) bad('idea.remember');

  const sheet = isObject(input.sheet) ? input.sheet : bad('sheet');
  if (!Array.isArray(sheet.groups) || !sheet.groups.length || sheet.groups.length > 6) bad('sheet.groups');
  const groups = sheet.groups.map((g, gi) => {
    const at = 'sheet.groups[' + gi + ']';
    if (!isObject(g) || !req(g.title, 80) || (g.note != null && !str(g.note, 200))) bad(at);
    if (!Array.isArray(g.rows) || !g.rows.length || g.rows.length > 12) bad(at + '.rows');
    return { title: g.title, note: g.note || '', rows: g.rows.map((r, ri) => {
      const ra = at + '.rows[' + ri + ']';
      if (!isObject(r) || !req(r.ru, 160) || (r.he != null && !str(r.he, 160)) || (r.use != null && !str(r.use, 400))) bad(ra);
      if (r.example != null && (!isObject(r.example) || !req(r.example.he, 300) || !str(r.example.ru || '', 400))) bad(ra + '.example');
      return { he: r.he || '', ru: r.ru, use: r.use || '', ...(r.example ? { example: { he: r.example.he, ru: r.example.ru || '' } } : {}) };
    }) };
  });
  const traps = sheet.traps == null ? [] : sheet.traps;
  if (!Array.isArray(traps) || traps.length > 8 || traps.some(t => !isObject(t) || !req(t.title, 80) || !req(t.text, 600))) bad('sheet.traps');
  const topics = new Set(groups.map(g => g.title));

  const texts = {};
  if (input.texts != null) {
    if (!isObject(input.texts) || Object.keys(input.texts).length > 6) bad('texts');
    for (const [k, t] of Object.entries(input.texts)) {
      if (!TEXT_KEY.test(k) || !isObject(t) || !req(t.title, 120) || !Array.isArray(t.lines) || !t.lines.length || t.lines.length > 30) bad('texts.' + k);
      t.lines.forEach((l, li) => { if (!isObject(l) || !req(l.he, 1200) || !str(l.ru || '', 1600)) bad('texts.' + k + '.lines[' + li + ']'); });
      texts[k] = { title: t.title, lines: t.lines.map(l => ({ he: l.he, ru: l.ru || '' })) };
    }
  }

  // Items of the four stages, in learning order → one synthetic exam per lesson (consecutive items of one kind and
  // one text form a section), so hints, context, review rows and checking are the trainer's own.
  const flat = [];
  const worked = input.worked;
  if (kind !== 'W') {
    if (!isObject(worked) || !isObject(worked.item)) bad('worked.item');
    flat.push({ stage: 'worked', at: 'worked.item', q: worked.item });
    for (const st of ['guided', 'practice', 'check']) {
      const list = input[st] == null ? [] : input[st];
      if (!Array.isArray(list) || list.length > 8) bad(st);
      list.forEach((q, i) => flat.push({ stage: st, at: st + '[' + i + ']', q }));
    }
    if (!flat.some(f => f.stage === 'guided' || f.stage === 'practice')) bad('guided');
  }
  let bank = null; const items = [];
  if (flat.length) {
    const sections = [], where = [];
    for (const f of flat) {
      if (!isObject(f.q)) bad(f.at);
      const k = kind === 'X' || f.q.kind ? String(f.q.kind || '').toUpperCase() : kind;
      if (!ex.KINDS[k]) bad(f.at + '.kind');
      const tk = f.q.text == null ? '' : String(f.q.text);
      if (tk && !texts[tk]) bad(f.at + '.text');
      if (k === 'G' && !tk) bad(f.at + '.text');
      if (f.q.topic != null && !topics.has(f.q.topic)) bad(f.at + '.topic');
      const last = sections[sections.length - 1];
      if (!last || last.kind !== k || last._text !== tk) {
        sections.push({ kind: k, _text: tk, ...(tk ? { passage: texts[tk].lines } : {}), items: [] });
        where.push([]);
      }
      const { kind: _k, text: _t, topic: _p, ...item } = f.q;
      sections[sections.length - 1].items.push(item);
      where[where.length - 1].push(f);
    }
    if (sections.length > 8) bad('sections');
    let norm;
    try {
      norm = ex.normalizeExam({ slug: 'lesson-' + slug, kind: 'section', title: { ru: title.ru }, glossary: isObject(input.glossary) ? input.glossary : undefined,
        sections: sections.map(({ _text, ...s }) => s) });
    } catch (e) {
      const m = /^sections\[(\d+)\](?:\.items\[(\d+)\])?(.*)$/.exec(e.detail?.field || '');
      if (m && m[2] != null) bad(where[+m[1]][+m[2]].at + m[3]);
      bad(e.detail?.field ? 'items:' + e.detail.field : 'items');
    }
    bank = norm.bank;
    bank.blocks.forEach((b, bi) => b.items.forEach((q, qi) => {
      const f = where[bi][qi];
      items.push({ id: q.id, stage: f.stage, block: b.id, text: sections[bi]._text, topic: f.q.topic || '' });
    }));
  }

  let workedOut = null;
  if (kind !== 'W') {
    if (!Array.isArray(worked.steps) || worked.steps.length < 2 || worked.steps.length > 6) bad('worked.steps');
    const w = items.find(i => i.stage === 'worked');
    const hay = strip([worked.item.stem, ...(worked.item.options || []).map(o => isObject(o) ? o.he : o), ...(worked.item.text ? texts[worked.item.text].lines.map(l => l.he) : [])].join(' '));
    const steps = worked.steps.map((s, si) => {
      const at = 'worked.steps[' + si + ']';
      if (!isObject(s) || !req(s.title, 80) || !req(s.text, 700)) bad(at);
      if (s.mark != null && (!req(s.mark, 120) || !hay.includes(strip(s.mark)))) bad(at + '.mark');
      return { title: s.title, text: s.text, ...(s.mark ? { mark: s.mark } : {}) };
    });
    if (worked.takeaway != null && !str(worked.takeaway, 500)) bad('worked.takeaway');
    workedOut = { id: w.id, steps, takeaway: worked.takeaway || '' };
  }
  const checkCount = items.filter(i => i.stage === 'check').length;
  const pass = input.pass == null ? Math.max(1, checkCount - 1) : Number(input.pass);
  if (checkCount && (!Number.isInteger(pass) || pass < 1 || pass > checkCount)) bad('pass');

  let writing = null;
  if (kind === 'W') {
    const m = input.model;
    if (!isObject(m) || !req(m.title, 120) || !isObject(m.prompt) || !req(m.prompt.he, 2000) || !Array.isArray(m.lines) || !m.lines.length || m.lines.length > 30) bad('model');
    const lines = m.lines.map((l, li) => {
      if (!isObject(l) || !req(l.he, 1200) || !str(l.ru || '', 1600) || !req(l.role, 40) || !str(l.comment || '', 600) || !Number.isInteger(l.paragraph ?? 0)) bad('model.lines[' + li + ']');
      return { he: l.he, ru: l.ru || '', role: l.role, comment: l.comment || '', paragraph: l.paragraph || 0 };
    });
    if (!Array.isArray(input.tasks) || !input.tasks.length || input.tasks.length > 3) bad('tasks');
    const tasks = input.tasks.map((t, ti) => {
      const at = 'tasks[' + ti + ']';
      if (!isObject(t) || !['practice', 'check'].includes(t.stage) || !req(t.title, 120) || !req(t.he, 2000) || !str(t.ru || '', 2000)) bad(at);
      const hints = t.hints == null ? [] : t.hints;
      if (!Array.isArray(hints) || hints.length > 6 || hints.some(h => !req(h, 400))) bad(at + '.hints');
      const mins = t.minutes == null ? 0 : Number(t.minutes);
      if (!Number.isInteger(mins) || mins < 0 || mins > 60) bad(at + '.minutes');
      return { stage: t.stage, title: t.title, he: t.he, ru: t.ru || '', hints, minutes: mins };
    });
    const rubric = input.rubric == null ? [] : input.rubric;
    if (!Array.isArray(rubric) || rubric.length > 8 || rubric.some(r => !isObject(r) || !req(r.title, 80) || !req(r.question, 400) || !str(r.example || '', 600))) bad('rubric');
    writing = { model: { title: m.title, prompt: { he: m.prompt.he, ru: m.prompt.ru || '' }, lines }, tasks, rubric: rubric.map(r => ({ title: r.title, question: r.question, example: r.example || '' })) };
  }

  const lesson = {
    slug, ord, part: input.part, kind, minutes, title: { ru: title.ru, he: title.he || '' }, goal: input.goal, intro: input.intro,
    requires: requires.map(String), skills: [...new Set(skillCodes)], idea: { text: idea.text, question: idea.question, remember: remember.slice() },
    sheet: { groups, traps: traps.map(t => ({ title: t.title, text: t.text })) }, texts, items, worked: workedOut, pass: checkCount ? pass : 0, bank, writing,
  };
  lesson.version = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  // What the learner's answers depend on: the items (stems, options, keys) and texts. A typo fixed in an
  // explanation or the sheet keeps this, so progress survives; a changed item resets the lesson's answers.
  const hashItems = bank ? bank.blocks.flatMap(b => b.items.map(q => [q.id, q.stem, q.options, q.correct])) : [];
  lesson.items_version = createHash('sha256').update(JSON.stringify([hashItems, Object.values(texts).map(t => t.lines.map(l => l.he)), writing ? writing.tasks.map(t => t.he) : []])).digest('hex').slice(0, 16);
  return lesson;
}

// ---------- quality lint (docs/planning/YAEL_LESSONS_V2.md §6): errors block publishing, warnings are advice ----------
const normStem = t => strip(String(t || '')).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/**
 * input: the authoring form; L: normalizeLesson(input); otherStems: Map(normalized stem → where) of every other
 * lesson's and exam's items, so a check item cannot be a copy of something the learner (or an exam) already has.
 */
function lintLesson(input, L, { otherStems = new Map() } = {}) {
  const errors = [], warnings = [];
  const E = (field, text) => errors.push({ field, text }), W = (field, text) => warnings.push({ field, text });
  const stages = ['guided', 'practice', 'check'];
  const all = L.kind === 'W' ? [] : [{ at: 'worked.item', st: 'worked', q: input.worked.item }, ...stages.flatMap(st => (input[st] || []).map((q, i) => ({ at: st + '[' + i + ']', st, q })))];
  const keyOf = id => ex.findItem(L.bank, id).q.correct;
  if (L.kind !== 'W') {
    const n = st => (input[st] || []).length;
    if (L.kind !== 'X') {
      if (n('guided') < 2 || n('guided') > 4) E('guided', 'На этапе «С подсказкой» нужно 2–4 задания.');
      if (n('practice') < 2 || n('practice') > 4) E('practice', 'На этапе «Сам» нужно 2–4 задания.');
      if (n('check') < 2 || n('check') > 4) E('check', 'В проверке нужно 2–4 задания.');
      if (input.worked.steps.length < 3 || input.worked.steps.length > 5) E('worked.steps', 'В разборе 3–5 шагов.');
    }
    const seen = new Map();
    all.forEach(({ at, st, q }) => {
      if (!req(q.stem_ru, 1600)) E(at + '.stem_ru', 'Нет перевода вопроса (stem_ru).');
      (q.options || []).forEach((o, j) => { if (!isObject(o) || !req(o.ru, 1600)) E(at + '.options[' + j + '].ru', 'Нет перевода варианта.'); });
      (q.why || []).forEach((w, j) => { if (String(w || '').trim().length < 12) E(at + '.why[' + j + ']', 'Объяснение варианта слишком короткое: скажите, чем он неверен или верен.'); });
      if (!q.topic) W(at + '.topic', 'Задание без группы шпаргалки — кнопка «Шпаргалка» в нём не появится.');
      if (L.kind !== 'X' && q.skill == null && st === 'check') W(at + '.skill', 'Задание проверки без навыка: ошибку не к чему привязать.');
      if (q.skill != null && !skillCode(q.skill)) W(at + '.skill', 'Навык не из справочника — укажите код (skills.cjs).');
      const k = normStem(q.stem) + (q.text ? '#' + q.text : '');
      if (seen.has(k)) E(at + '.stem', 'Повторяет задание ' + seen.get(k) + '.');
      seen.set(k, at);
      if (st === 'check' && !q.text && otherStems.has(normStem(q.stem))) E(at + '.stem', 'Задание проверки уже есть в ' + otherStems.get(normStem(q.stem)) + ': в проверке — только новые предложения.');
    });
    // A check item that offers the very same four options as a worked or guided item tests recognition of a set
    // the learner has just seen, not the skill on a new sentence.
    const optSet = q => (q.options || []).map(o => normStem(isObject(o) ? o.he : o)).sort().join('|');
    const taught = new Map(all.filter(x => x.st === 'worked' || x.st === 'guided').map(x => [optSet(x.q), x.at]));
    all.filter(x => x.st === 'check').forEach(({ at, q }) => { if (taught.has(optSet(q))) W(at + '.options', 'Те же четыре варианта, что в ' + taught.get(optSet(q)) + ': в проверке дайте другой набор (другие связки или формы).'); });
    const ruBlank = all.filter(({ q }) => /___/.test(q.stem || '') && !/___/.test(q.stem_ru || ''));
    ruBlank.forEach(({ at }) => W(at + '.stem_ru', 'В вопросе есть пропуск ___, а в переводе нет: перевод должен показывать пропуск в том же месте.'));
    const keys = L.items.map(i => keyOf(i.id)), cnt = [0, 1, 2, 3].map(p => keys.filter(x => x === p).length);
    if (keys.length >= 4 && Math.max(...cnt) > Math.ceil(keys.length / 2)) E('correct', 'Верные ответы скопились на одной позиции (' + cnt.join('/') + ' по א–ד): разнесите их.');
    else if (keys.length >= 8 && cnt.includes(0)) W('correct', 'Одна из позиций א–ד ни разу не верная (' + cnt.join('/') + ').');
    const checkKeys = L.items.filter(i => i.stage === 'check').map(i => keyOf(i.id));
    if (checkKeys.length >= 3 && new Set(checkKeys).size === 1) E('check', 'Все ответы проверки на одной позиции — её проходят, не читая.');
  }
  // Every Hebrew word of a question, its options and its text explains itself on a tap (the context layer).
  if (L.bank) {
    const gaps = ex.glossGaps(L.bank), words = [...new Set(gaps.map(g => ex.stripNiqqud(g.word)))];
    if (words.length) E('glossary', 'Нет перевода в контексте для ' + words.length + ' ' + (words.length % 10 === 1 && words.length % 100 !== 11 ? 'слова' : 'слов') + ': ' + words.slice(0, 40).join(', ') + (words.length > 40 ? ' …' : '') + '. Добавьте их в glossary урока (выражение из нескольких слов — одним ключом, например «אף על פי ש»).');
  }
  if (L.sheet.traps.length < 2) W('sheet.traps', 'Ловушек меньше двух.');
  if (L.kind !== 'W') L.sheet.groups.forEach((g, gi) => g.rows.forEach((r, ri) => { if (r.he && !r.example) W('sheet.groups[' + gi + '].rows[' + ri + ']', 'Строка шпаргалки без примера.'); }));
  if (L.idea.remember.length < 3) W('idea.remember', 'В итоге меньше трёх пунктов «что запомнить».');
  if (!/^После урока вы /.test(L.goal)) W('goal', 'Цель лучше начинать «После урока вы …» и глаголом действия.');
  if (!L.skills.length && L.kind !== 'X') W('skills', 'Урок без навыков: тренажёр не сможет на него сослаться.');
  return { errors, warnings, ok: !errors.length };
}

const stageCount = (L, st) => L.items.filter(i => i.stage === st).length;
/** List entry: what the course map needs. */
function lessonMeta(L, status = 'live') {
  return { slug: L.slug, ord: L.ord, part: L.part, partTitle: PARTS[L.part], kind: L.kind, minutes: L.minutes, title: L.title, goal: L.goal,
    requires: L.requires, skills: L.skills, status, version: L.version, items_version: L.items_version,
    counts: { guided: stageCount(L, 'guided'), practice: stageCount(L, 'practice'), check: stageCount(L, 'check'), pass: L.pass, writing: Boolean(L.writing) } };
}
/** What the learner receives before answering: everything but keys, reasons, translations and worked steps. */
function draftLesson(L) {
  const find = id => ex.findItem(L.bank, id).q;
  const pub = i => { const q = find(i.id); return { id: i.id, stage: i.stage, text: i.text || null, topic: i.topic || null, stem: q.stem, options: q.options.slice() }; };
  return {
    ...lessonMeta(L), intro: L.intro, idea: L.idea, sheet: L.sheet,
    texts: Object.fromEntries(Object.entries(L.texts).map(([k, t]) => [k, { title: t.title, lines: t.lines.map(l => ({ he: l.he })) }])),
    worked: L.worked ? { ...pub(L.items.find(i => i.id === L.worked.id)), steps: L.worked.steps.length } : null,
    items: L.items.filter(i => i.stage !== 'worked').map(pub), pass: L.pass, writing: L.writing,
  };
}
const itemOf = (L, id, stages) => {
  const i = L.items.find(x => x.id === id);
  if (!i) fail(404, 'YAEL_ITEM_NOT_FOUND');
  if (!stages.includes(i.stage)) fail(409, 'YAEL_MODE');
  return i;
};
function lessonHint(L, id, level) { itemOf(L, id, ['guided']); return ex.hint(L.bank, id, level); }
function lessonContext(L, id) {
  const i = itemOf(L, id, ['worked', 'guided', 'practice']);
  const c = ex.context(L.bank, id);
  return { ...c, lines: i.text ? L.texts[i.text].lines.map((l, n) => ({ no: n + 1, ru: l.ru })) : [] };
}
// The trainer's review, plus the 1-based number of each evidence line in the lesson text (the client shows numbers).
function reviewOf(L, id) {
  const r = ex.itemReview(L.bank, id), { block } = ex.findItem(L.bank, id);
  return { ...r, lines: r.lines.map(l => ({ ...l, no: block.lines.indexOf(l) + 1 })) };
}
/** The worked example's steps and full review — before or after the learner tried it. */
function lessonWorked(L) {
  if (!L.worked) fail(409, 'YAEL_MODE');
  return { review: reviewOf(L, L.worked.id), steps: L.worked.steps, takeaway: L.worked.takeaway };
}
/** Checking one item of the worked example, guided or practice stage → its review (and the worked steps). */
function lessonCheck(L, id, answer) {
  const i = itemOf(L, id, ['worked', 'guided', 'practice']);
  const review = { ...reviewOf(L, id), selected: answer };
  return { review, ok: answer === review.correct, ...(i.stage === 'worked' ? { worked: { steps: L.worked.steps, takeaway: L.worked.takeaway } } : {}) };
}
/** The check stage is graded at once: no feedback item by item, so the score means something. */
function lessonGrade(L, raw) {
  const ids = L.items.filter(i => i.stage === 'check').map(i => i.id);
  if (!ids.length) fail(409, 'YAEL_MODE');
  const answers = {};
  for (const id of ids) { const v = raw?.[id]; if (Number.isInteger(v) && v >= 0 && v <= 3) answers[id] = v; }
  const reviews = {}; let correct = 0;
  for (const id of ids) { const r = reviewOf(L, id); reviews[id] = { ...r, selected: answers[id] ?? null }; if (answers[id] === r.correct) correct++; }
  return { correct, total: ids.length, pass: L.pass, passed: correct >= L.pass, reviews };
}

const run = (db, sql, args = []) => new Promise((res, rej) => db.run(sql, args, function (e) { e ? rej(e) : res(this.changes); }));
const all = (db, sql, args = []) => new Promise((res, rej) => db.all(sql, args, (e, r) => e ? rej(e) : res(r)));
const get = (db, sql, args = []) => new Promise((res, rej) => db.get(sql, args, (e, r) => e ? rej(e) : res(r)));

function createLessons({ getDb, examStems = async () => new Map(), now = () => new Date().toISOString() }) {
  const db = () => { const d = getDb(); if (!d) fail(503, 'YAEL_DB_UNAVAILABLE'); return d; };
  const cache = new Map();
  const load = (json, version) => {
    const hit = cache.get(version);
    if (hit) return hit;
    const L = normalizeLesson(JSON.parse(json));
    if (cache.size > 64) cache.clear();
    cache.set(version, L);
    return L;
  };
  const missingTable = e => /no such table|no such column/.test(String(e && e.message));
  const row = slug => get(db(), 'SELECT * FROM yael_lessons WHERE slug=?', [slug]).catch(e => { if (missingTable(e)) return null; throw e; });
  const reviewOf = r => r.review_json ? JSON.parse(r.review_json) : null;
  const draftInfo = r => r.draft_json ? { version: r.draft_version, by: r.draft_by, at: r.draft_at, review: reviewOf(r)?.version === r.draft_version ? reviewOf(r) : null } : null;
  /** Map(normalized stem → where) of every exam item and every other lesson's items (live and draft). */
  async function otherStems(slug) {
    const out = new Map(await examStems().catch(() => new Map()));
    const rows = await all(db(), 'SELECT slug,data_json,version,draft_json,draft_version FROM yael_lessons WHERE slug<>?', [slug]).catch(e => { if (missingTable(e)) return []; throw e; });
    for (const r of rows) for (const [json, v] of [[r.data_json, r.version], [r.draft_json, r.draft_version]]) {
      if (!json) continue;
      try { const L = load(json, v); if (L.bank) for (const b of L.bank.blocks) for (const q of b.items) out.set(normStem(q.stem), 'уроке «' + L.title.ru + '»'); } catch { /* an invalid row adds nothing */ }
    }
    return out;
  }
  async function check(input, slug) {
    const L = normalizeLesson(input);
    return { L, lint: lintLesson(input, L, { otherStems: await otherStems(slug || L.slug) }) };
  }
  return {
    otherStems,
    async list({ includeHidden = false, editor = false } = {}) {
      const where = editor ? '' : includeHidden ? 'WHERE published=1' : "WHERE status='live' AND published=1";
      const rows = await all(db(), `SELECT * FROM yael_lessons ${where} ORDER BY ord, slug`).catch(e => { if (missingTable(e)) return []; throw e; });
      const out = [];
      for (const r of rows) {
        try {
          const meta = r.published ? lessonMeta(load(r.data_json, r.version), r.status) : lessonMeta(load(r.draft_json || r.data_json, r.draft_version || r.version), 'draft');
          if (editor) Object.assign(meta, { published: Boolean(r.published), author: r.created_by, draft: draftInfo(r) });
          out.push(meta);
        } catch { /* an invalid stored lesson stays out of the course */ }
      }
      return out;
    },
    /** The live lesson (draft: true → its pending draft, for the author, reviewers and the owner). */
    async get(slug, { includeHidden = false, raw = false, draft = false } = {}) {
      if (typeof slug !== 'string' || !SLUG.test(slug)) fail(404, 'YAEL_LESSON_NOT_FOUND');
      const r = await row(slug);
      if (!r) fail(404, 'YAEL_LESSON_NOT_FOUND');
      if (draft) {
        if (!r.draft_json) fail(404, 'YAEL_DRAFT_NOT_FOUND');
        if (raw) return { status: r.status, published: Boolean(r.published), data: JSON.parse(r.draft_json), draft: draftInfo(r) };
        const L = load(r.draft_json, r.draft_version);
        return Object.assign(Object.create(L), { draftInfo: draftInfo(r) });
      }
      if (!r.published || (r.status !== 'live' && !includeHidden)) fail(404, 'YAEL_LESSON_NOT_FOUND');
      return raw ? { status: r.status, created_by: r.created_by, updated_at: r.updated_at, data: JSON.parse(r.data_json), draft: draftInfo(r) } : load(r.data_json, r.version);
    },
    /** Dry run: form + quality lint, nothing stored. */
    async validate(input) { const { L, lint } = await check(input); return { lesson: lessonMeta(L, 'draft'), lint }; },
    /** An author's edit becomes the lesson's draft; the live lesson (if any) is untouched until publish. */
    async saveDraft(actor, input) {
      const { L, lint } = await check(input), t = now(), json = JSON.stringify(input), r = await row(L.slug);
      if (!r) {
        await run(db(), `INSERT INTO yael_lessons(slug,ord,status,data_json,version,created_by,created_at,updated_at,published,draft_json,draft_version,draft_by,draft_at,review_json)
          VALUES (?,?,'hidden',?,?,?,?,?,0,?,?,?,?,NULL)`, [L.slug, L.ord, json, L.version, String(actor), t, t, json, L.version, String(actor), t]);
      } else {
        await run(db(), `UPDATE yael_lessons SET draft_json=?, draft_version=?, draft_by=?, draft_at=?, review_json=CASE WHEN draft_version=? THEN review_json ELSE NULL END,
          data_json=CASE WHEN published=0 THEN ? ELSE data_json END, version=CASE WHEN published=0 THEN ? ELSE version END, updated_at=? WHERE slug=?`,
        [json, L.version, String(actor), t, L.version, json, L.version, t, L.slug]);
      }
      return { lesson: lessonMeta(L, 'draft'), lint };
    },
    /** An independent review of the current draft: someone other than its author (the owner may review any). */
    async review(actor, slug, { version, verdict, notes = '', items = {} } = {}, { owner = false } = {}) {
      const r = await row(String(slug));
      if (!r || !r.draft_json) fail(404, 'YAEL_DRAFT_NOT_FOUND');
      if (version !== r.draft_version) fail(409, 'YAEL_DRAFT_CHANGED', { version: r.draft_version });
      if (!owner && String(actor) === r.draft_by) fail(403, 'YAEL_REVIEW_NOT_INDEPENDENT');
      if (!['approve', 'changes'].includes(verdict)) fail(400, 'YAEL_INVALID_INPUT', { field: 'verdict' });
      if (!str(notes, 4000) || (verdict === 'changes' && !notes.trim())) fail(400, 'YAEL_INVALID_INPUT', { field: 'notes' });
      if (!isObject(items) || Object.keys(items).length > 40) fail(400, 'YAEL_INVALID_INPUT', { field: 'items' });
      const clean = {};
      for (const [id, v] of Object.entries(items)) if (/^[A-Z0-9]{2,8}$/.test(id) && str(v, 1000)) clean[id] = v;
      const rec = { by: String(actor), owner, at: now(), version, verdict, notes: notes.trim(), items: clean };
      await run(db(), 'UPDATE yael_lessons SET review_json=?, updated_at=? WHERE slug=?', [JSON.stringify(rec), rec.at, r.slug]);
      return rec;
    },
    /** Publish the draft: no lint errors and an approving independent review of exactly this version. */
    async publish(actor, slug, { owner = false } = {}) {
      const r = await row(String(slug));
      if (!r || !r.draft_json) fail(404, 'YAEL_DRAFT_NOT_FOUND');
      const input = JSON.parse(r.draft_json), { L, lint } = await check(input, r.slug);
      if (!lint.ok) fail(409, 'YAEL_LESSON_LINT', { errors: lint.errors });
      const rev = reviewOf(r);
      if (!rev || rev.version !== r.draft_version || rev.verdict !== 'approve') fail(409, 'YAEL_REVIEW_REQUIRED');
      if (!owner && !rev.owner && String(actor) === r.draft_by && rev.by === r.draft_by) fail(403, 'YAEL_REVIEW_NOT_INDEPENDENT');
      const t = now();
      await run(db(), `UPDATE yael_lessons SET data_json=draft_json, version=draft_version, ord=?, created_by=draft_by, status=CASE WHEN published=0 THEN 'live' ELSE status END,
        published=1, draft_json=NULL, draft_version=NULL, draft_by=NULL, draft_at=NULL, updated_at=? WHERE slug=?`, [L.ord, t, r.slug]);
      return lessonMeta(L, r.published ? r.status : 'live');
    },
    async discardDraft(slug) {
      const r = await row(String(slug));
      if (!r || !r.draft_json) fail(404, 'YAEL_DRAFT_NOT_FOUND');
      if (!r.published) await run(db(), 'DELETE FROM yael_lessons WHERE slug=? AND published=0', [r.slug]);
      else await run(db(), 'UPDATE yael_lessons SET draft_json=NULL, draft_version=NULL, draft_by=NULL, draft_at=NULL, review_json=NULL, updated_at=? WHERE slug=?', [now(), r.slug]);
      return { slug: r.slug, removed: !r.published };
    },
    /** Repo seeds and operator imports go live directly (reviewed in git). */
    async upsert(actor, input) {
      const L = normalizeLesson(input), t = now();
      await run(db(), `INSERT INTO yael_lessons(slug,ord,status,data_json,version,created_by,created_at,updated_at) VALUES (?,?,'live',?,?,?,?,?)
        ON CONFLICT(slug) DO UPDATE SET ord=excluded.ord, data_json=excluded.data_json, version=excluded.version, created_by=excluded.created_by, updated_at=excluded.updated_at, published=1
        WHERE yael_lessons.version <> excluded.version OR yael_lessons.published = 0`, [L.slug, L.ord, JSON.stringify(input), L.version, String(actor), t, t]);
      return lessonMeta(L);
    },
    async setStatus(slug, status) {
      if (!['live', 'hidden'].includes(status)) fail(400, 'YAEL_INVALID_INPUT');
      const changed = await run(db(), 'UPDATE yael_lessons SET status=?, updated_at=? WHERE slug=? AND published=1', [status, now(), String(slug)]);
      if (!changed) fail(404, 'YAEL_LESSON_NOT_FOUND');
      return lessonMeta(await this.get(slug, { includeHidden: true }), status);
    },
    /** Repo seeds: inserted when absent, refreshed while still the seed's own; a lesson someone else published is kept. */
    async seedDir(dir) {
      let names = [];
      try { names = fs.readdirSync(dir).filter(n => /^[a-z0-9-]+\.json$/.test(n)).sort(); } catch { return { seeded: 0, kept: 0, failed: [] }; }
      let seeded = 0, kept = 0; const failed = [];
      for (const name of names) {
        try {
          const input = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
          const L = normalizeLesson(input);
          const r = await get(db(), 'SELECT created_by,version,published FROM yael_lessons WHERE slug=?', [L.slug]);
          if (r && r.published && (r.created_by !== 'seed' || r.version === L.version)) { kept++; continue; }
          if (r && !r.published) { kept++; continue; }   // someone's unpublished draft holds the slug
          await this.upsert('seed', input); seeded++;
        } catch (e) { failed.push({ name, code: e.code || 'PARSE', detail: e.detail || null }); }
      }
      return { seeded, kept, failed };
    },
    // ---- an account's lesson progress (the device keeps its own copy; the newer one wins on both sides) ----
    async progress(userId) {
      const rows = await all(db(), 'SELECT slug,data_json,updated_at FROM yael_lesson_progress WHERE user_id=?', [String(userId)]).catch(e => { if (missingTable(e)) return []; throw e; });
      return Object.fromEntries(rows.map(r => [r.slug, JSON.parse(r.data_json)]));
    },
    async saveProgress(userId, slug, data) {
      if (typeof slug !== 'string' || !SLUG.test(slug) || !isObject(data)) fail(400, 'YAEL_INVALID_INPUT');
      const json = JSON.stringify(data);
      if (json.length > 60000) fail(413, 'YAEL_REQUEST_TOO_LARGE');
      const at = Number.isFinite(data.at) ? data.at : Date.now();
      // An older copy (a second tab or device that was offline) never overwrites a newer one.
      await run(db(), `INSERT INTO yael_lesson_progress(user_id,slug,data_json,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(user_id,slug) DO UPDATE SET data_json=excluded.data_json, updated_at=excluded.updated_at
        WHERE COALESCE(json_extract(yael_lesson_progress.data_json,'$.at'),0) <= ?`, [String(userId), slug, json, now(), at]);
      return { slug, at };
    },
  };
}

// The old r1 lesson pages → their place in the v2 course (links in history, bookmarks, results).
const LEGACY = Object.freeze({ '01': 'logic-cause', '02': 'restate-scope', '03': 'reading-evidence', '04': 'writing-essay' });

module.exports = { PARTS, STAGES, SKILLS, publicSkills, lintLesson, normStem, normalizeLesson, lessonMeta, draftLesson, lessonHint, lessonContext, lessonCheck, lessonGrade, lessonWorked, createLessons, LEGACY };
