'use strict';
// YAEL lessons v2 — «уроки-шпаргалки» (docs/planning/YAEL_LESSONS_V2.md). One data format for every lesson:
// a fixed rhythm (Зачем → Главное → Разбор → С подсказкой → Сам → Проверка → Итог), a cheat sheet, a worked
// example the learner first tries cold, and items in the exam item form (normalizeExam builds their review rows).
// Keys stay on the server until the learner answers; seeds come from lessons/v2/*.json, dot authors the rest.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const ex = require('./exams.cjs');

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
  if (!Array.isArray(skills) || skills.length > 8 || skills.some(s => !req(s, 120))) bad('skills');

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
    requires: requires.map(String), skills: skills.slice(), idea: { text: idea.text, question: idea.question, remember: remember.slice() },
    sheet: { groups, traps: traps.map(t => ({ title: t.title, text: t.text })) }, texts, items, worked: workedOut, pass: checkCount ? pass : 0, bank, writing,
  };
  lesson.version = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  return lesson;
}

const stageCount = (L, st) => L.items.filter(i => i.stage === st).length;
/** List entry: what the course map needs. */
function lessonMeta(L, status = 'live') {
  return { slug: L.slug, ord: L.ord, part: L.part, partTitle: PARTS[L.part], kind: L.kind, minutes: L.minutes, title: L.title, goal: L.goal,
    requires: L.requires, skills: L.skills, status, version: L.version,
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

function createLessons({ getDb, now = () => new Date().toISOString() }) {
  const db = () => { const d = getDb(); if (!d) fail(503, 'YAEL_DB_UNAVAILABLE'); return d; };
  const cache = new Map();
  const load = row => {
    const hit = cache.get(row.slug);
    if (hit && hit.version === row.version) return hit.L;
    const L = normalizeLesson(JSON.parse(row.data_json));
    cache.set(row.slug, { version: row.version, L });
    return L;
  };
  const missingTable = e => /no such table/.test(String(e && e.message));
  return {
    async list({ includeHidden = false } = {}) {
      const rows = await all(db(), `SELECT * FROM yael_lessons ${includeHidden ? '' : "WHERE status='live'"} ORDER BY ord, slug`).catch(e => { if (missingTable(e)) return []; throw e; });
      const out = [];
      for (const r of rows) { try { out.push(lessonMeta(load(r), r.status)); } catch { /* an invalid stored lesson stays out of the course */ } }
      return out;
    },
    async get(slug, { includeHidden = false, raw = false } = {}) {
      if (typeof slug !== 'string' || !SLUG.test(slug)) fail(404, 'YAEL_LESSON_NOT_FOUND');
      const row = await get(db(), 'SELECT * FROM yael_lessons WHERE slug=?', [slug]).catch(e => { if (missingTable(e)) return null; throw e; });
      if (!row || (row.status !== 'live' && !includeHidden)) fail(404, 'YAEL_LESSON_NOT_FOUND');
      return raw ? { status: row.status, created_by: row.created_by, updated_at: row.updated_at, data: JSON.parse(row.data_json) } : load(row);
    },
    /** dot / operator: create or replace. The author is recorded, so a later seed import leaves the edit alone. */
    async upsert(actor, input) {
      const L = normalizeLesson(input), t = now();
      await run(db(), `INSERT INTO yael_lessons(slug,ord,status,data_json,version,created_by,created_at,updated_at) VALUES (?,?,'live',?,?,?,?,?)
        ON CONFLICT(slug) DO UPDATE SET ord=excluded.ord, data_json=excluded.data_json, version=excluded.version, created_by=excluded.created_by, updated_at=excluded.updated_at
        WHERE yael_lessons.version <> excluded.version`, [L.slug, L.ord, JSON.stringify(input), L.version, String(actor), t, t]);
      return lessonMeta(L);
    },
    async setStatus(slug, status) {
      if (!['live', 'hidden'].includes(status)) fail(400, 'YAEL_INVALID_INPUT');
      const changed = await run(db(), 'UPDATE yael_lessons SET status=?, updated_at=? WHERE slug=?', [status, now(), String(slug)]);
      if (!changed) fail(404, 'YAEL_LESSON_NOT_FOUND');
      return lessonMeta(await this.get(slug, { includeHidden: true }), status);
    },
    /** Repo seeds: inserted when absent, refreshed while still the seed's own; a lesson someone edited is kept. */
    async seedDir(dir) {
      let names = [];
      try { names = fs.readdirSync(dir).filter(n => /^[a-z0-9-]+\.json$/.test(n)).sort(); } catch { return { seeded: 0, kept: 0, failed: [] }; }
      let seeded = 0, kept = 0; const failed = [];
      for (const name of names) {
        try {
          const input = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
          const L = normalizeLesson(input);
          const row = await get(db(), 'SELECT created_by,version FROM yael_lessons WHERE slug=?', [L.slug]);
          if (row && (row.created_by !== 'seed' || row.version === L.version)) { kept++; continue; }
          await this.upsert('seed', input); seeded++;
        } catch (e) { failed.push({ name, code: e.code || 'PARSE', detail: e.detail || null }); }
      }
      return { seeded, kept, failed };
    },
  };
}

// The old r1 lesson pages → their place in the v2 course (links in history, bookmarks, results).
const LEGACY = Object.freeze({ '01': 'logic-cause', '02': 'restate-scope', '03': 'reading-evidence', '04': 'writing-essay' });

module.exports = { PARTS, STAGES, normalizeLesson, lessonMeta, draftLesson, lessonHint, lessonContext, lessonCheck, lessonGrade, lessonWorked, createLessons, LEGACY };
