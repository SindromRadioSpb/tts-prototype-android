'use strict';
// «Исправить урок»: the order of a finished part is opened again with everything dot has handed in, so only the changed
// lines are sent; the result is a new edition of the same part. Until then, and whatever happens, the part is read as it is.
const { createHash } = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { withTxnLock } = require('../db/txnLock');
const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
const fail = code => Object.assign(new Error(code), { code });
const digest = s => createHash('sha256').update(s).digest('hex');
const WISH = 500, ANSWER = 1000;
const line = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
const pack = value => gzip(JSON.stringify(value)), unpack = async data => JSON.parse(await gunzip(data));

// Where each row of one edition stands in another: through the lines of the book both are made from. A row that was
// split goes to its first piece, joined rows meet in one, and what was left out goes to the row after it.
function mapRows(old, next) {
  const at = new Map();
  next.forEach((src, i) => src.forEach(s => { if (!at.has(s)) at.set(s, []); at.get(s).push(i); }));
  const found = old.map(src => [...new Set(src.flatMap(s => at.get(s) || []))].sort((a, b) => a - b)), same = new Map();
  found.forEach((f, i) => { const k = f.join(); if (!same.has(k)) same.set(k, []); same.get(k).push(i); });
  return old.map((src, i) => {
    const f = found[i];
    if (!f.length) { const after = next.findIndex(s => s[0] > src[0]); return after < 0 ? next.length - 1 : after; }
    const group = same.get(f.join());
    return f[Math.floor(group.indexOf(i) * f.length / group.length)];
  });
}
// Joined notes are kept one after another; the later moment stands for both.
function moveMarks(marks, map) {
  const out = new Map();
  for (const m of [...marks].sort((a, b) => a.row - b.row)) {
    const row = map[m.row], key = row + m.kind, was = out.get(key);
    if (row == null || row < 0) continue;
    out.set(key, !was ? { ...m, row } : { ...was, at: was.at > m.at ? was.at : m.at, body: was.body === m.body ? was.body : [was.body, m.body].filter(Boolean).join('\n\n') });
  }
  return [...out.values()];
}

function createLessonFixes({ db, repo, now }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const whole = work => withTxnLock(async () => {
    await run('BEGIN IMMEDIATE');
    try { const r = await work(); await run('COMMIT'); return r; } catch (e) { await run('ROLLBACK').catch(() => {}); throw e; }
  });
  const fixOf = async orderId => (await all('SELECT * FROM library_lesson_fixes WHERE order_id=?', [orderId]))[0] || null;
  const lessonOf = async (user, orderId) => (await all('SELECT * FROM library_lessons WHERE user_id=? AND order_id=?', [user, orderId]))[0] || null;
  // The source lines of the rows of an edition, by its tag.
  async function srcOf(user, orderId, tag) {
    const [v] = await all(`SELECT work FROM library_lessons WHERE user_id=? AND order_id=? AND payload_sha256=?
      UNION ALL SELECT v.work FROM library_lesson_versions v JOIN library_lessons l ON l.order_id=v.order_id WHERE l.user_id=? AND v.order_id=? AND v.payload_sha256=?`, [user, orderId, tag, user, orderId, tag]);
    return v?.work ? (await unpack(v.work)).src : null;
  }
  // null: the same edition, nothing moves.
  async function mapFrom(user, orderId, tag) {
    const l = tag && await lessonOf(user, orderId);
    if (!l || l.payload_sha256 === tag) return null;
    const from = await srcOf(user, orderId, tag);
    if (!from) throw fail('LESSON_CHANGED');
    return mapRows(from, (await unpack(l.work)).src);
  }

  // Opening and closing the order; `r` is its row in the plan, `held`: dot is at it right now.
  async function ask(user, r, held, { wish, row, tag } = {}) {
    const l = await lessonOf(user, r.order_id);
    if (!l?.work) throw fail('LESSON_NOT_FOUND');
    if (held) throw fail('ORDER_TAKEN');
    const map = await mapFrom(user, r.order_id, tag), at = Number.isInteger(row) && map ? map[row] ?? -1 : row ?? null;
    if (at !== null && (!Number.isInteger(at) || at < 0 || at >= r.rows)) throw fail('PLACE_INVALID');
    const { source, parts } = await unpack(l.work);
    await whole(async () => {
      await run(`INSERT INTO library_lesson_fixes(order_id,user_id,wish,row,asked_at) VALUES(?,?,?,?,?)
        ON CONFLICT(order_id) DO UPDATE SET wish=excluded.wish,row=excluded.row,asked_at=excluded.asked_at`, [r.order_id, user, line(wish, WISH), at, now()]);
      if (['QUEUED', 'TAKEN'].includes(r.status)) return;
      // What dot had sent for a correction that failed stays: it goes on from there.
      const fresh = ['READY', 'RECEIVED'].includes(r.status);
      if (!await repo.setStatus(user, r.order_id, [r.status], 'QUEUED', { attempts: 0, last_error: null, lease_until: null, ...(fresh ? { inputs_json: JSON.stringify([{ type: 'text', text: '', source }]) } : {}) })) throw fail('ORDER_STATE');
      if (!fresh) return;
      await repo.dropParts(user, r.order_id);
      for (const p of parts) await repo.putPart(user, r.order_id, p);
    });
    await repo.event(r.order_id, user, 'fix_asked', {});
  }
  // A correction nobody has begun, or that did not come out, is taken back: what dot answered before it stays.
  async function drop(user, r) {
    if (!await repo.setStatus(user, r.order_id, [r.status], 'READY', { inputs_json: null, last_error: null, lease_until: null })) throw fail('ORDER_TAKEN');
    await repo.dropParts(user, r.order_id);
    await run('DELETE FROM library_lesson_fixes WHERE order_id=? AND answer IS NULL', [r.order_id]);
    await run("UPDATE library_lesson_fixes SET wish='',row=NULL,asked_at=answered_at WHERE order_id=?", [r.order_id]);
  }

  const shelve = l => run(`INSERT INTO library_lesson_versions(order_id,version,payload,payload_sha256,work,rows,fixed,skipped_json,created_at)
    SELECT l.order_id,l.version,l.payload,l.payload_sha256,l.work,p.rows,p.fixed,p.skipped_json,l.created_at FROM library_lessons l JOIN library_portions p ON p.order_id=l.order_id WHERE l.order_id=?`, [l.order_id]);
  async function put(l, v, from, to) {
    await run('UPDATE library_lessons SET payload=?,payload_sha256=?,work=?,version=?,created_at=? WHERE order_id=?', [v.payload, v.payload_sha256, v.work, v.version, v.created_at, l.order_id]);
    const map = mapRows(from, to), [p] = await all('SELECT place_row FROM library_portions WHERE order_id=?', [l.order_id]);
    await run('UPDATE library_portions SET rows=?,fixed=?,skipped_json=?,place_row=? WHERE order_id=?', [v.rows, v.fixed, v.skipped_json, p.place_row > 0 ? map[Math.min(p.place_row, map.length) - 1] + 1 : p.place_row, l.order_id]);
    const marks = moveMarks(await all('SELECT row,kind,body,at FROM library_lesson_marks WHERE order_id=? AND deleted=0', [l.order_id]), map);
    await run('DELETE FROM library_lesson_marks WHERE order_id=?', [l.order_id]);
    for (const m of marks) await run('INSERT INTO library_lesson_marks(order_id,user_id,row,kind,body,at,deleted) VALUES(?,?,?,?,?,?,0)', [l.order_id, l.user_id, m.row, m.kind, m.body, m.at]);
  }
  // The new edition. What was already ordered from the lines left out stays ordered.
  async function publish(user, orderId, { payload, work, rows, fixed, skipped, answer, changed }) {
    const l = await lessonOf(user, orderId), f = await fixOf(orderId);
    if (!l || !f) throw fail('ORDER_NOT_FOUND');
    if (f.answered_at && f.answered_at >= f.asked_at) return;   // stopped between the edition and the status
    const at = now() > f.asked_at ? now() : f.asked_at, reply = [line(answer, ANSWER), changed, at];
    if (!changed) { await run('UPDATE library_lesson_fixes SET answer=?,changed=?,answered_at=? WHERE order_id=?', [...reply, orderId]); return; }
    const data = await pack(payload), { src } = await unpack(l.work), kept = await pack(work);
    await whole(async () => {
      const [p] = await all('SELECT skipped_json FROM library_portions WHERE order_id=?', [orderId]), same = s => JSON.stringify([s.reason, s.lines]);
      const forced = new Map((p.skipped_json ? JSON.parse(p.skipped_json) : []).filter(s => s.forced).map(s => [same(s), s.forced]));
      const [{ n }] = await all('SELECT MAX(version) n FROM (SELECT version FROM library_lessons WHERE order_id=? UNION ALL SELECT version FROM library_lesson_versions WHERE order_id=?)', [orderId, orderId]);
      const list = skipped.map(s => forced.has(same(s)) ? { ...s, forced: forced.get(same(s)) } : s);
      await shelve(l);
      await put(l, { payload: data, payload_sha256: digest(data), work: kept, version: n + 1, created_at: at, rows, fixed, skipped_json: list.length ? JSON.stringify(list) : null }, src, work.src);
      await run('UPDATE library_lesson_fixes SET answer=?,changed=?,answered_at=?,back=?,undone=0 WHERE order_id=?', [...reply, l.version, orderId]);
    });
  }
  // The earlier edition back, and the corrected one again by the same press.
  async function swap(user, r) {
    const l = await lessonOf(user, r.order_id), f = await fixOf(r.order_id);
    if (!l || !f || f.back === null || !['READY', 'RECEIVED'].includes(r.status)) throw fail('ORDER_STATE');
    const [v] = await all('SELECT * FROM library_lesson_versions WHERE order_id=? AND version=?', [r.order_id, f.back]);
    const from = (await unpack(l.work)).src, to = (await unpack(v.work)).src;
    await whole(async () => {
      await shelve(l); await put(l, v, from, to);
      await run('DELETE FROM library_lesson_versions WHERE order_id=? AND version=?', [r.order_id, v.version]);
      await run('UPDATE library_lesson_fixes SET back=?,undone=1-undone WHERE order_id=?', [l.version, r.order_id]);
    });
  }
  const forget = async orderId => { for (const name of ['library_lesson_fixes', 'library_lesson_versions']) await run(`DELETE FROM ${name} WHERE order_id=?`, [orderId]); };
  return { ask, drop, publish, swap, forget, fixOf, mapFrom };
}

module.exports = { createLessonFixes, mapRows, moveMarks, pack };
