'use strict';

// YAEL practice beta. The payload is a frozen version per attempt. Only the explicitly projected
// diagnostic is sent before submission; source JSON must stay outside static roots.
const { createHash, randomUUID } = require('node:crypto');

const BASE = '/api/yael/attempts';
const MAX_ESSAY_BYTES = 16_384;
const MAX_BANK_BYTES = 524_288;
const MAX_ATTEMPTS = 100;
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

function validateBank(bank) {
  const ids = new Set();
  const blockIds = ['C', 'R', 'G'];
  if (typeof bank?.id !== 'string' || !Array.isArray(bank.blocks) || bank.blocks.length !== 3 || !isObject(bank.specs)
      || typeof bank.writing?.he !== 'string' || typeof bank.writing.title !== 'string') {
    fail(503, 'YAEL_BANK_INVALID');
  }
  for (const [index, block] of bank.blocks.entries()) {
    if (block?.id !== blockIds[index] || typeof bank.specs[block.id]?.title !== 'string'
        || typeof block.title !== 'string' || !Array.isArray(block.lines) || !Array.isArray(block.items) || block.items.length !== 4) {
      fail(503, 'YAEL_BANK_INVALID');
    }
    for (const line of block.lines) {
      if (typeof line?.id !== 'string' || typeof line.he !== 'string') fail(503, 'YAEL_BANK_INVALID');
    }
    for (const q of block.items) {
      if (!new RegExp(`^${block.id}0[1-4]$`).test(q?.id) || ids.has(q.id) || typeof q.stem !== 'string'
          || !Array.isArray(q.options) || q.options.length !== 4 || q.options.some(o => typeof o !== 'string')
          || !Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3
          || !Array.isArray(q.why) || q.why.length !== 4 || q.why.some(reason => typeof reason !== 'string')
          || typeof q.skill !== 'string' || !Array.isArray(q.review) || !Array.isArray(q.evidence)) {
        fail(503, 'YAEL_BANK_INVALID');
      }
      ids.add(q.id);
    }
  }
}

function draftBank(bank, withWriting) {
  return {
    id: bank.id,
    blocks: bank.blocks.map(b => ({
      id: b.id, title: b.title,
      lines: b.lines.map(l => ({ id: l.id, he: l.he })),
      items: b.items.map(q => ({ id: q.id, stem: q.stem, options: q.options })),
    })),
    specs: Object.fromEntries(bank.blocks.map(b => [b.id, { title: bank.specs[b.id].title }])),
    writing: withWriting ? { title: bank.writing.title, he: bank.writing.he } : null,
  };
}
function summary(row) {
  return {
    id: row.id, status: row.submitted_at ? 'submitted' : 'draft',
    version: row.version, revision: row.revision, withWriting: Boolean(row.with_writing),
    createdAt: row.created_at, updatedAt: row.updated_at, submittedAt: row.submitted_at,
  };
}
function score(bank, answers) {
  const counts = { total: 0, correct: 0, wrong: 0, blank: 0 };
  const items = [];
  const groups = {};
  for (const block of bank.blocks) {
    const group = groups[block.id] = { total: block.items.length, correct: 0, wrong: 0, blank: 0 };
    for (const question of block.items) {
      const selected = answers[question.id] ?? null;
      const status = selected === null ? 'blank' : selected === question.correct ? 'correct' : 'wrong';
      counts[status]++;
      counts.total++;
      group[status]++;
      items.push({ id: question.id, block: block.id, status, selected, correct: question.correct });
    }
  }
  return { ...counts, groups, items };
}
function view(row) {
  const bank = JSON.parse(row.bank_json);
  const answers = JSON.parse(row.answers_json);
  const withWriting = Boolean(row.with_writing);
  return {
    ...summary(row),
    answers, essay: row.essay,
    bank: row.submitted_at ? { ...bank, writing: withWriting ? bank.writing : null } : draftBank(bank, withWriting),
    result: row.submitted_at ? score(bank, answers) : null,
  };
}
function normalizeState(body, row) {
  if (!hasOnly(body, ['revision', 'answers', 'essay']) || !Number.isSafeInteger(body.revision)
      || body.revision < 0 || !isObject(body.answers) || typeof body.essay !== 'string') {
    fail(400, 'YAEL_INVALID_INPUT');
  }
  if (!row.with_writing && body.essay !== '') fail(400, 'YAEL_WRITING_DISABLED');
  if (Buffer.byteLength(body.essay, 'utf8') > MAX_ESSAY_BYTES) fail(413, 'YAEL_ESSAY_TOO_LONG');
  const ids = new Set(grouped(JSON.parse(row.bank_json)).map(q => q.id));
  const clean = {};
  for (const [id, answer] of Object.entries(body.answers)) {
    if (!ids.has(id) || !Number.isInteger(answer) || answer < 0 || answer > 3) {
      fail(400, 'YAEL_INVALID_ANSWER');
    }
    clean[id] = answer;
  }
  return { answers: JSON.stringify(clean), essay: body.essay, revision: body.revision };
}

function createYaelService({
  getDb,
  migrationsReady = () => true,
  loadBank = async () => fail(503,'YAEL_BANK_UNAVAILABLE'),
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

  return {
    async list(user) {
      checkUser(user);
      const db = await ready();
      const rows = await all(db, `SELECT id, version, revision, with_writing, created_at, updated_at, submitted_at
        FROM yael_attempts WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`, [user, MAX_ATTEMPTS]);
      return rows.map(summary);
    },
    async create(user, body) {
      checkUser(user);
      if (!hasOnly(body, ['withWriting']) || (own(body, 'withWriting') && typeof body.withWriting !== 'boolean')) {
        fail(400, 'YAEL_INVALID_INPUT');
      }
      const bankJson = JSON.stringify(await loadBank());
      const bank = bankJson && JSON.parse(bankJson);
      if (!bankJson || Buffer.byteLength(bankJson, 'utf8') > MAX_BANK_BYTES) fail(503, 'YAEL_BANK_INVALID');
      validateBank(bank);
      const version = createHash('sha256').update(bankJson).digest('hex');
      const db = await ready();
      const time = now();
      const id = randomUUID();
      // Idempotent and safe without sharing an explicit transaction with other services.
      // Every version row is static server content, never a learner artifact.
      await run(db, 'INSERT INTO yael_content_versions(version,bank_json) VALUES (?,?) ON CONFLICT(version) DO NOTHING',
        [version, bankJson]);
      const changed = await run(db, `INSERT INTO yael_attempts
        (id,user_id,version,with_writing,created_at,updated_at)
        SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM yael_attempts WHERE user_id=?) < ?`,
      [id, user, version, body.withWriting ? 1 : 0, time, time, user, MAX_ATTEMPTS]);
      if (!changed) fail(429, 'YAEL_ATTEMPT_LIMIT');
      return view(await owned(db, user, id));
    },
    async read(user, id) {
      return view(await owned(await ready(), user, id));
    },
    async write(user, id, body, submit = false) {
      const db = await ready();
      const row = await owned(db, user, id);
      if (row.submitted_at) {
        if (submit) return view(row);
        fail(409, 'YAEL_SUBMITTED');
      }
      const state = normalizeState(body, row);
      if (row.revision !== state.revision) fail(409, 'YAEL_STALE');
      const time = now();
      const changed = await run(db, `UPDATE yael_attempts
        SET revision = revision + 1, answers_json=?, essay=?, updated_at=?, submitted_at=?
        WHERE id=? AND user_id=? AND revision=? AND submitted_at IS NULL`,
      [state.answers, state.essay, time, submit ? time : null, id, user, state.revision]);
      const latest = await owned(db, user, id);
      if (!changed) {
        if (latest.submitted_at && submit) return view(latest);
        fail(409, latest.submitted_at ? 'YAEL_SUBMITTED' : 'YAEL_STALE');
      }
      return view(latest);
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
  app.get(BASE + '/:id', wrap(async (user, req) => ({ attempt: await service.read(user, req.params.id) })));
  app.patch(BASE + '/:id', wrap(async (user, req) => ({ attempt: await service.write(user, req.params.id, req.body) }),
    { mutation: true }));
  app.post(BASE + '/:id/submit', wrap(async (user, req) => ({ attempt: await service.write(user, req.params.id, req.body, true) }),
    { mutation: true }));
  return service;
}

module.exports = { createYaelService, registerYael, validateBank, MAX_BANK_BYTES };
