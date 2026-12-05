'use strict';

// YAEL attempts. The payload is a frozen version per attempt. Only the explicitly projected draft is sent before an
// answer is given; source JSON stays outside static roots. v2 (migration 113): an attempt belongs to an exam of the
// catalog and runs in a mode — `exam` (no help, optional time limit) or `practice` (hint ladder, context layer, each
// answer checked at once and then locked). The support the learner used is recorded and shown in the result.
const { createHash, randomUUID } = require('node:crypto');
const ex = require('./exams.cjs');

const BASE = '/api/yael/attempts';
const MAX_ESSAY_BYTES = 16_384;
const MAX_BANK_BYTES = 524_288;
const MAX_ATTEMPTS = 300;
const ATTEMPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function fail(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

const run = (db, sql, args) => new Promise((resolve, reject) =>
  db.run(sql, args, function (error) { if (error) reject(error); else resolve(this.changes); }));
const get = (db, sql, args) => new Promise((resolve, reject) =>
  db.get(sql, args, (error, row) => error ? reject(error) : resolve(row)));
const all = (db, sql, args) => new Promise((resolve, reject) =>
  db.all(sql, args, (error, rows) => error ? reject(error) : resolve(rows)));
const own = Object.hasOwn;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOnly = (object, keys) => isObject(object) && Object.keys(object).every(k => keys.includes(k));
const grouped = bank => bank.blocks.flatMap(block => block.items);
const validateBank = ex.validateBank;

function summary(row) {
  let result = null;
  try { result = row.result_json ? JSON.parse(row.result_json) : null; } catch (_) { result = null; }
  return {
    id: row.id, status: row.submitted_at ? 'submitted' : 'draft',
    version: row.version, revision: row.revision, withWriting: Boolean(row.with_writing),
    createdAt: row.created_at, updatedAt: row.updated_at, submittedAt: row.submitted_at,
    exam: row.exam_slug || 'diagnostic', mode: row.mode || 'exam', timeLimit: row.time_limit_s || null, score: result,
  };
}
const parseSupport = row => { try { const s = JSON.parse(row.support_json || '{}'); return isObject(s) ? s : {}; } catch (_) { return {}; } };
// Revealed help, re-sent on every read so a reload shows exactly what the learner had opened.
function revealed(bank, answers, support) {
  const out = {};
  for (const [id, s] of Object.entries(support)) {
    if (!isObject(s) || !ex.findItem(bank, id)) continue;
    const item = {};
    if (s.hint) item.hints = [1, 2, 3].slice(0, s.hint).map(level => ex.hint(bank, id, level));
    if (s.context) item.context = ex.context(bank, id);
    if (s.checked) item.review = { ...ex.itemReview(bank, id), selected: answers[id] ?? null };
    out[id] = item;
  }
  return out;
}
function supportTotals(bank, support) {
  const t = { hinted: 0, context: 0, independent: 0 };
  for (const q of grouped(bank)) {
    const s = support[q.id] || {};
    if (s.hint) t.hinted++; if (s.context) t.context++;
    if (!s.hint && !s.context) t.independent++;
  }
  return t;
}
// A timed exam in parts: the schedule of its parts (and essay) from the start and the early finishes. null otherwise.
const parseEnds = row => { try { const e = JSON.parse(row.parts_json || '{}'); return isObject(e) ? e : {}; } catch (_) { return {}; } };
function scheduleOf(row, bank, nowMs) {
  if ((row.mode || 'exam') !== 'exam' || !row.time_limit_s) return null;
  const plan = ex.partPlan(bank, Boolean(row.with_writing));
  return plan ? ex.partSchedule(plan, Date.parse(row.created_at), parseEnds(row), nowMs) : null;
}
// Answers sent up to this long after a part closed still count (a save in flight when the clock ran out).
const PART_GRACE_MS = 30_000;
function view(row, nowMs = Date.now()) {
  const bank = JSON.parse(row.bank_json);
  const answers = JSON.parse(row.answers_json);
  const support = parseSupport(row);
  const withWriting = Boolean(row.with_writing);
  const submitted = Boolean(row.submitted_at);
  const result = submitted ? { ...ex.score(bank, answers), support: supportTotals(bank, support) } : null;
  if (result && row.time_limit_s) {
    const spent = (Date.parse(row.submitted_at) - Date.parse(row.created_at)) / 1000;
    result.overtime = Number.isFinite(spent) && spent > row.time_limit_s + 30;
  }
  return {
    ...summary(row),
    answers, essay: row.essay,
    bank: submitted ? { ...bank, writing: withWriting ? bank.writing : null } : ex.draftBank(bank, withWriting),
    kinds: ex.blockKinds(bank),
    help: submitted ? {} : revealed(bank, answers, support),
    parts: submitted ? null : (scheduleOf(row, bank, nowMs) || []).map(p => ({ id: p.id, title: p.title, minutes: p.minutes, blocks: p.blocks,
      start: new Date(p.start).toISOString(), end: new Date(p.end).toISOString(), closed: p.closed })),
    serverNow: new Date(nowMs).toISOString(),
    support: Object.fromEntries(Object.entries(support).map(([id, s]) => [id, { hint: s.hint || 0, context: Boolean(s.context), checked: Boolean(s.checked) }])),
    result,
  };
}
function normalizeState(body, row, nowMs = Date.now()) {
  if (!hasOnly(body, ['revision', 'answers', 'essay']) || !Number.isSafeInteger(body.revision)
      || body.revision < 0 || !isObject(body.answers) || typeof body.essay !== 'string') {
    fail(400, 'YAEL_INVALID_INPUT');
  }
  if (!row.with_writing && body.essay !== '') fail(400, 'YAEL_WRITING_DISABLED');
  if (Buffer.byteLength(body.essay, 'utf8') > MAX_ESSAY_BYTES) fail(413, 'YAEL_ESSAY_TOO_LONG');
  const ids = new Set(grouped(JSON.parse(row.bank_json)).map(q => q.id));
  const support = parseSupport(row), stored = JSON.parse(row.answers_json);
  const clean = {};
  for (const [id, answer] of Object.entries(body.answers)) {
    if (!ids.has(id) || !Number.isInteger(answer) || answer < 0 || answer > 3) {
      fail(400, 'YAEL_INVALID_ANSWER');
    }
    clean[id] = answer;
  }
  // A checked practice answer is locked: the client may not rewrite it after seeing the key.
  for (const [id, s] of Object.entries(support)) {
    if (s && s.checked && own(stored, id)) clean[id] = stored[id];
  }
  // A closed part of a timed exam is locked like the real one: its answers and a closed essay stay as they were.
  let essay = body.essay;
  const bank = JSON.parse(row.bank_json), sched = scheduleOf(row, bank, nowMs);
  if (sched) {
    for (const slot of sched) {
      // The grace covers a save in flight when the clock ran out; a part the learner finished closes at once.
      if (nowMs < slot.end + (slot.early ? 0 : PART_GRACE_MS)) continue;
      if (slot.id === 'W') { essay = row.essay || ''; continue; }
      for (const b of bank.blocks.filter(x => slot.blocks.includes(x.id))) for (const q of b.items) {
        if (own(stored, q.id)) clean[q.id] = stored[q.id]; else delete clean[q.id];
      }
    }
  }
  return { answers: JSON.stringify(clean), essay, revision: body.revision };
}
function compactScore(bank, answers, support) {
  const s = ex.score(bank, answers);
  return { correct: s.correct, total: s.total, wrong: s.wrong, blank: s.blank,
    groups: Object.fromEntries(Object.entries(s.groups).map(([id, g]) => [id, { kind: g.kind, correct: g.correct, total: g.total }])),
    support: supportTotals(bank, support),
    misses: s.items.filter(i => i.status !== 'correct').map(i => i.id) };
}

function createYaelService({
  getDb,
  migrationsReady = () => true,
  loadBank = async () => fail(503, 'YAEL_BANK_UNAVAILABLE'),
  catalog = null,
  now = () => new Date().toISOString(),
}) {
  const ready = () => {
    const db = getDb();
    if (!db || !migrationsReady()) fail(503, 'YAEL_DB_UNAVAILABLE');
    return db;
  };
  const owned = async (db, user, id) => {
    if (typeof user !== 'string' || !user || typeof id !== 'string' || !ATTEMPT_ID.test(id)) {
      fail(404, 'YAEL_NOT_FOUND');
    }
    const row = await get(db, `SELECT a.*, v.bank_json FROM yael_attempts a
      JOIN yael_content_versions v ON v.version=a.version WHERE a.id=? AND a.user_id=?`, [id, user]);
    if (!row) fail(404, 'YAEL_NOT_FOUND');
    return row;
  };
  function checkUser(user) {
    if (typeof user !== 'string' || !user) fail(401, 'UNAUTHENTICATED');
  }
  async function examBank(slug) {
    if (slug === 'diagnostic' || !catalog) {
      if (slug !== 'diagnostic') fail(404, 'YAEL_EXAM_NOT_FOUND');
      return { bank: await loadBank(), minutes: 0 };
    }
    const { bank, meta } = await catalog.get(slug);
    return { bank, minutes: meta.minutes || 0 };
  }
  async function supportWrite(db, row, user, mutate) {
    const support = parseSupport(row), answers = JSON.parse(row.answers_json);
    const out = mutate(support, answers);
    const changed = await run(db, `UPDATE yael_attempts SET support_json=?, answers_json=?, revision=revision+1, updated_at=?
      WHERE id=? AND user_id=? AND revision=? AND submitted_at IS NULL`,
    [JSON.stringify(support), JSON.stringify(answers), now(), row.id, user, row.revision]);
    if (!changed) fail(409, 'YAEL_STALE');
    return { out, attempt: view(await owned(db, user, row.id), Date.parse(now())) };
  }
  async function practiceRow(user, id, item) {
    const db = await ready();
    const row = await owned(db, user, id);
    if (row.submitted_at) fail(409, 'YAEL_SUBMITTED');
    if ((row.mode || 'exam') !== 'practice') fail(409, 'YAEL_MODE');
    if (typeof item !== 'string' || !ex.findItem(JSON.parse(row.bank_json), item)) fail(400, 'YAEL_INVALID_INPUT');
    return { db, row, bank: JSON.parse(row.bank_json) };
  }

  // «Работа над ошибками»: every item the learner got wrong in a submitted attempt and has not answered correctly since.
  // The identity of an item is its text (stem + options), so the same question matches across exams, versions and
  // earlier mistake sets. Reading items keep their own passage: one block per passage.
  const itemKey = q => createHash('sha1').update(q.stem + '\n' + q.options.join('\n')).digest('hex');
  async function openMistakes(db, user) {
    const rows = await all(db, `SELECT a.answers_json, v.bank_json FROM yael_attempts a JOIN yael_content_versions v ON v.version=a.version
      WHERE a.user_id=? AND a.submitted_at IS NOT NULL ORDER BY a.submitted_at DESC LIMIT 80`, [user]);
    const open = new Map();
    for (const row of rows.reverse()) {
      let bank, answers; try { bank = JSON.parse(row.bank_json); answers = JSON.parse(row.answers_json); } catch (_) { continue; }
      for (const block of bank.blocks || []) for (const q of block.items || []) {
        const a = answers[q.id], key = itemKey(q);
        if (a === undefined || a === null) continue;
        if (a === q.correct) open.delete(key);
        else { open.delete(key); open.set(key, { q, block, aliases: bank.aliases || {} }); }
      }
    }
    return [...open.values()].reverse();
  }
  async function mistakesBank(db, user) {
    const list = (await openMistakes(db, user)).slice(0, 15);
    if (!list.length) fail(409, 'YAEL_NO_MISTAKES');
    const blocks = [], specs = {}, aliases = {}, used = new Set(), byPassage = new Map();
    const blockFor = (kind, lines) => {
      const pk = kind === 'G' ? 'G:' + lines.map(l => l.he).join('|') : kind;
      if (byPassage.has(pk)) return byPassage.get(pk);
      let id = kind, n = 2; while (used.has(id)) id = kind + n++;
      used.add(id);
      const b = { id, kind, title: { C: 'Завершение предложений', R: 'Переформулирование', G: 'Понимание прочитанного' }[kind] || 'Задания', lines: kind === 'G' ? lines : [], items: [] };
      byPassage.set(pk, b); blocks.push(b); specs[id] = { title: b.title }; return b;
    };
    for (const { q, block, aliases: al } of list) {
      const kind = ex.kindOf(block);
      if (blocks.length >= 8 && !byPassage.has(kind === 'G' ? 'G:' + block.lines.map(l => l.he).join('|') : kind)) continue;
      const b = blockFor(kind, block.lines);
      const item = { ...q, id: b.id + String(b.items.length + 1).padStart(2, '0') };
      if (kind !== 'G') item.evidence = [];
      b.items.push(item);
      if (al[q.skill]) aliases[q.skill] = al[q.skill];
    }
    return { id: 'mistakes', blocks, specs, aliases, morph: {}, writing: null };
  }

  return {
    async list(user) {
      checkUser(user);
      const db = await ready();
      const rows = await all(db, `SELECT id, version, revision, with_writing, created_at, updated_at, submitted_at,
        exam_slug, mode, time_limit_s, result_json
        FROM yael_attempts WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`, [user, MAX_ATTEMPTS]);
      return rows.map(summary);
    },
    async create(user, body) {
      checkUser(user);
      if (!hasOnly(body, ['withWriting', 'exam', 'mode', 'timed']) || (own(body, 'withWriting') && typeof body.withWriting !== 'boolean')
        || (own(body, 'exam') && typeof body.exam !== 'string') || (own(body, 'mode') && !['exam', 'practice'].includes(body.mode))
        || (own(body, 'timed') && typeof body.timed !== 'boolean')) {
        fail(400, 'YAEL_INVALID_INPUT');
      }
      const slug = body.exam || 'diagnostic', mode = body.mode || (slug === 'mistakes' ? 'practice' : 'exam');
      const { bank: loaded, minutes } = slug === 'mistakes' ? { bank: await mistakesBank(await ready(), user), minutes: 0 } : await examBank(slug);
      const bankJson = JSON.stringify(loaded);
      const bank = bankJson && JSON.parse(bankJson);
      if (!bankJson || Buffer.byteLength(bankJson, 'utf8') > MAX_BANK_BYTES) fail(503, 'YAEL_BANK_INVALID');
      validateBank(bank);
      // An essay set is the essay: it is always on, whatever the client asked.
      const withWriting = Boolean((body.withWriting || ex.essayOnly(bank)) && bank.writing);
      const plan = ex.partPlan(bank, withWriting);
      const limit = mode === 'exam' && body.timed !== false && (plan || minutes > 0) ? (plan ? plan.reduce((n, p) => n + p.minutes, 0) : minutes) * 60 : null;
      const version = createHash('sha256').update(bankJson).digest('hex');
      const db = await ready();
      const time = now();
      const id = randomUUID();
      // Idempotent and safe without sharing an explicit transaction with other services.
      // Every version row is static server content, never a learner artifact.
      await run(db, 'INSERT INTO yael_content_versions(version,bank_json) VALUES (?,?) ON CONFLICT(version) DO NOTHING',
        [version, bankJson]);
      const changed = await run(db, `INSERT INTO yael_attempts
        (id,user_id,version,with_writing,created_at,updated_at,exam_slug,mode,time_limit_s)
        SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM yael_attempts WHERE user_id=?) < ?`,
      [id, user, version, withWriting ? 1 : 0, time, time, slug, mode, limit, user, MAX_ATTEMPTS]);
      if (!changed) fail(429, 'YAEL_ATTEMPT_LIMIT');
      return view(await owned(db, user, id), Date.parse(now()));
    },
    async mistakes(user) {
      checkUser(user);
      const list = await openMistakes(await ready(), user);
      const kinds = {};
      for (const { block } of list) { const k = ex.kindOf(block); kinds[k] = (kinds[k] || 0) + 1; }
      return { count: list.length, kinds };
    },
    async read(user, id) {
      return view(await owned(await ready(), user, id), Date.parse(now()));
    },
    async write(user, id, body, submit = false) {
      const db = await ready();
      const row = await owned(db, user, id);
      if (row.submitted_at) {
        if (submit) return view(row, Date.parse(now()));
        fail(409, 'YAEL_SUBMITTED');
      }
      const state = normalizeState(body, row, Date.parse(now()));
      if (row.revision !== state.revision) fail(409, 'YAEL_STALE');
      const time = now();
      const result = submit ? JSON.stringify(compactScore(JSON.parse(row.bank_json), JSON.parse(state.answers), parseSupport(row))) : null;
      const changed = await run(db, `UPDATE yael_attempts
        SET revision = revision + 1, answers_json=?, essay=?, updated_at=?, submitted_at=?, result_json=?
        WHERE id=? AND user_id=? AND revision=? AND submitted_at IS NULL`,
      [state.answers, state.essay, time, submit ? time : null, result, id, user, state.revision]);
      const latest = await owned(db, user, id);
      if (!changed) {
        if (latest.submitted_at && submit) return view(latest, Date.parse(now()));
        fail(409, latest.submitted_at ? 'YAEL_SUBMITTED' : 'YAEL_STALE');
      }
      return view(latest, Date.parse(now()));
    },
    /** A timed exam in parts: finish the current part now; the next one (or the essay) starts at once. */
    async nextPart(user, id) {
      const db = await ready();
      const row = await owned(db, user, id), nowMs = Date.parse(now());
      if (row.submitted_at) fail(409, 'YAEL_SUBMITTED');
      const sched = scheduleOf(row, JSON.parse(row.bank_json), nowMs);
      if (!sched) fail(409, 'YAEL_MODE');
      const current = sched.find(p => !p.closed);
      if (current) {
        const ends = { ...parseEnds(row), [current.id]: nowMs };
        await run(db, 'UPDATE yael_attempts SET parts_json=?, updated_at=? WHERE id=? AND user_id=? AND submitted_at IS NULL', [JSON.stringify(ends), now(), id, user]);
      }
      return view(await owned(db, user, id), nowMs);
    },
    /** Practice: the next rung of the hint ladder for one item (1 strategy → 2 where to look → 3 two options removed). */
    async hint(user, id, item) {
      const { db, row, bank } = await practiceRow(user, id, item);
      const { out, attempt } = await supportWrite(db, row, user, support => {
        const s = support[item] = isObject(support[item]) ? support[item] : {};
        if (s.checked) return null;
        s.hint = Math.min(3, (s.hint || 0) + 1);
        return ex.hint(bank, item, s.hint);
      });
      return { hint: out, attempt };
    },
    /** Practice: the context layer of an item (translation + words). Recorded as support, not as a mistake. */
    async context(user, id, item) {
      const { db, row, bank } = await practiceRow(user, id, item);
      const { attempt } = await supportWrite(db, row, user, support => {
        const s = support[item] = isObject(support[item]) ? support[item] : {};
        s.context = true;
      });
      return { context: ex.context(bank, item), attempt };
    },
    /** Practice: check one answer; it is then locked and its full review is returned. */
    async check(user, id, item, answer) {
      if (!Number.isInteger(answer) || answer < 0 || answer > 3) fail(400, 'YAEL_INVALID_ANSWER');
      const { db, row, bank } = await practiceRow(user, id, item);
      const { attempt } = await supportWrite(db, row, user, (support, answers) => {
        const s = support[item] = isObject(support[item]) ? support[item] : {};
        if (s.checked) return;
        s.checked = true; answers[item] = answer;
      });
      return { review: attempt.help[item]?.review || null, attempt };
    },
  };
}

function registerYael(app, { requireUser, requireCsrf, ...deps }) {
  const service = createYaelService({
    migrationsReady: () => require('../db/migrate').getMigrationsHealth().ok,
    ...deps,
  });
  const wrap = (callback, { mutation = false, status = 200 } = {}) => async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie');
    res.set('X-Robots-Tag','noindex, nofollow');
    try {
      const auth = await requireUser(req, res);
      if (!auth || (mutation && !requireCsrf(req, res, auth))) return;
      res.status(status).json(await callback(auth.user.id, req));
    } catch (error) {
      const known = /^YAEL_|^UNAUTHENTICATED$/.test(error.code || '') && Number.isInteger(error.status);
      const code = known ? error.code : 'YAEL_SERVICE_ERROR';
      // Never emit attempt, essay, or SQLite payload into logs or HTTP errors.
      res.status(known ? error.status : 500).json({ ok: false, code, error: code });
    }
  };
  app.get(BASE, wrap(async user => ({ attempts: await service.list(user) })));
  app.post(BASE, wrap(async (user, req) => ({ attempt: await service.create(user, req.body ?? {}) }),
    { mutation: true, status: 201 }));
  app.get('/api/yael/mistakes', wrap(async user => service.mistakes(user)));
  app.get(BASE + '/:id', wrap(async (user, req) => ({ attempt: await service.read(user, req.params.id) })));
  app.patch(BASE + '/:id', wrap(async (user, req) => ({ attempt: await service.write(user, req.params.id, req.body) }),
    { mutation: true }));
  app.post(BASE + '/:id/submit', wrap(async (user, req) => ({ attempt: await service.write(user, req.params.id, req.body, true) }),
    { mutation: true }));
  app.post(BASE + '/:id/next-part', wrap(async (user, req) => ({ attempt: await service.nextPart(user, req.params.id) }), { mutation: true }));
  app.post(BASE + '/:id/hint', wrap(async (user, req) => service.hint(user, req.params.id, req.body?.item), { mutation: true }));
  app.post(BASE + '/:id/context', wrap(async (user, req) => service.context(user, req.params.id, req.body?.item), { mutation: true }));
  app.post(BASE + '/:id/check', wrap(async (user, req) => service.check(user, req.params.id, req.body?.item, req.body?.answer), { mutation: true }));
  return service;
}

module.exports = { createYaelService, registerYael, validateBank, MAX_BANK_BYTES };
