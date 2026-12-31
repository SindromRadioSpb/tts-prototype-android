'use strict';
// The files themselves of the owner's books. A file comes in parts, lies in the box under the person's and its own
// hash, and is seen only after its SHA-256 has been read back from there. app.db knows what has arrived.
const { createHash } = require('node:crypto');
const PART_BYTES = 8 * 1024 * 1024, FILE_MAX = 1024 ** 3, LIST_MAX = 1000, KEPT_DAYS = 30, SAMPLE = 50;
const SHA = /^[a-f0-9]{64}$/, OURS = /^[a-f0-9]{16}\/[a-f0-9]{2}\/[a-f0-9]{64}(\.part)?$/;
const FORMATS = ['pdf', 'epub', 'docx', 'html', 'txt'];
const fail = (code, detail) => Object.assign(new Error(code), { code, ...(detail ? { detail } : {}) });
const whole = (v, max) => Number.isSafeInteger(v) && v >= 0 && v <= max;

function createOriginals({ db, store, box, now = () => new Date().toISOString(), partBytes = PART_BYTES }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));
  const nameOf = (userId, sha) => createHash('sha256').update(String(userId)).digest('hex').slice(0, 16) + '/' + sha.slice(0, 2) + '/' + sha;
  const rowOf = async (userId, sha) => (await all('SELECT * FROM library_originals WHERE user_id=? AND sha=?', [userId, sha]))[0];

  // Whatever touches one file goes one after another.
  const queues = new Map(), clearing = new Set();
  let tidied = 0;   // when the box was last searched for files nobody owns
  function alone(key, work) {
    const next = (queues.get(key) || Promise.resolve()).then(work), kept = next.catch(() => {});
    queues.set(key, kept);
    kept.then(() => { if (queues.get(key) === kept) queues.delete(key); });
    return next;
  }
  const allowed = async userId => (await all('SELECT role FROM users WHERE id=?', [userId]))[0]?.role === 'owner';
  async function shelf(userId) {
    if (!await allowed(userId)) throw fail('BOOK_NOT_FOUND');
    return await store.has(userId) ? store.open(userId) : null;
  }
  async function onShelf(userId, sha) {
    const lib = await shelf(userId);
    if (!lib || !SHA.test(String(sha)) || !await lib.book(sha)) throw fail('BOOK_NOT_FOUND');
  }
  async function digest(name) {
    const h = createHash('sha256');
    for await (const chunk of await box.read(name)) h.update(chunk);
    return h.digest('hex');
  }

  async function wanted(userId, files) {
    const lib = await shelf(userId);
    if (!Array.isArray(files) || !files.length || files.length > LIST_MAX ||
      files.some(f => !f || !SHA.test(f.sha) || !whole(f.bytes, FILE_MAX) || !f.bytes || !FORMATS.includes(f.format))) throw fail('LIST_INVALID');
    if (!lib) return { missing: [], first: [] };
    const here = new Set((await lib.books({ ids: files.map(f => f.sha) })).map(b => b.sha));
    const rows = new Map((await all('SELECT * FROM library_originals WHERE user_id=? AND sha IN (SELECT value FROM json_each(?))',
      [userId, JSON.stringify(files.map(f => f.sha))])).map(r => [r.sha, r]));
    const missing = [];
    for (const f of new Map(files.map(f => [f.sha, f])).values()) {
      const row = rows.get(f.sha);
      if (!here.has(f.sha)) continue;
      if (row?.state === 'READY') {   // also a book that has come back within the thirty days
        if (row.gone_at) await run('UPDATE library_originals SET gone_at=NULL WHERE user_id=? AND sha=?', [userId, f.sha]);
        continue;
      }
      missing.push({ sha: f.sha, offset: await alone(userId + f.sha, async () => {
        const kept = row?.state === 'PART' && row.bytes === f.bytes && row.received ? Math.min(row.received, await box.size(nameOf(userId, f.sha) + '.part') || 0) : 0;
        await run(`INSERT INTO library_originals(user_id,sha,format,bytes,received,state,seen_at) VALUES(?,?,?,?,?,'PART',?)
          ON CONFLICT(user_id,sha) DO UPDATE SET format=excluded.format,bytes=excluded.bytes,received=excluded.received,state='PART',seen_at=excluded.seen_at,gone_at=NULL`,
          [userId, f.sha, f.format, f.bytes, kept, now()]);
        return kept;
      }) });
    }
    // The book somebody is reading or has ordered goes ahead of the thousands.
    const lacks = new Set(missing.map(m => m.sha));
    const first = (await all(`SELECT sha,MAX(at) at FROM (SELECT sha,at FROM library_positions WHERE user_id=?
      UNION ALL SELECT sha,updated_at FROM library_courses WHERE user_id=?) GROUP BY sha ORDER BY at DESC`, [userId, userId])).map(r => r.sha).filter(sha => lacks.has(sha));
    return { missing, first };
  }

  async function append(userId, sha, { offset, total } = {}, data) {
    await onShelf(userId, sha);
    return alone(userId + sha, async () => {
      const row = await rowOf(userId, sha), name = nameOf(userId, sha);
      if (!row || row.state === 'LOST') throw fail('ORIGINAL_OFFSET', { offset: 0 });
      if (row.state === 'READY') return { offset: row.bytes, ready: true };
      if (total !== row.bytes || !whole(offset, total) || !Buffer.isBuffer(data) || !data.length || data.length > partBytes || offset + data.length > total) throw fail('LIST_INVALID');
      if (offset + data.length <= row.received && row.received < total) return { offset: row.received, ready: false };
      if (offset !== row.received && row.received < total) throw fail('ORIGINAL_OFFSET', { offset: row.received });
      if (row.received < total) {
        await box.append(name + '.part', offset, data);
        await run('UPDATE library_originals SET received=?,seen_at=? WHERE user_id=? AND sha=?', [offset + data.length, now(), userId, sha]);
        if (offset + data.length < total) return { offset: offset + data.length, ready: false };
      }
      // Everything is there; also the way back in when the last answer was lost.
      if (await digest(name + '.part') !== sha) {
        await box.remove(name + '.part');
        await run('UPDATE library_originals SET received=0 WHERE user_id=? AND sha=?', [userId, sha]);
        throw fail('ORIGINAL_DAMAGED');
      }
      await box.remove(name);
      await box.rename(name + '.part', name);
      await run("UPDATE library_originals SET state='READY',verified_at=? WHERE user_id=? AND sha=?", [now(), userId, sha]);
      return { offset: total, ready: true };
    });
  }

  async function state(userId, sha) {
    try { await onShelf(userId, sha); } catch (e) { if (e.code === 'BOOK_NOT_FOUND') return null; throw e; }
    const row = await rowOf(userId, sha);
    return row?.state === 'READY' ? { bytes: row.bytes, format: row.format } : null;
  }
  async function open(userId, sha, range) {
    if (!await state(userId, sha)) throw fail('BOOK_NOT_FOUND');
    try { return await box.read(nameOf(userId, sha), range); }
    catch (e) {
      if (e.code !== 'BOX_NO_FILE') throw e;
      await run("UPDATE library_originals SET state='LOST',received=0 WHERE user_id=? AND sha=?", [userId, sha]);
      throw fail('BOOK_NOT_FOUND');
    }
  }
  async function counts(userId) {
    if (!await allowed(userId) || !await store.has(userId)) return null;
    const { n: total } = await (await store.open(userId)).get('SELECT COUNT(*) n FROM books');
    const [row] = await all("SELECT COUNT(*) n FROM library_originals WHERE user_id=? AND state='READY' AND gone_at IS NULL", [userId]);
    return { ready: Math.min(row.n, total), total };
  }

  // Only what is still out of the library: the same book may have been sent again while this waited.
  async function drop(userId, sha) {
    const row = await rowOf(userId, sha);
    if (row && !row.gone_at) return;
    await box.remove(nameOf(userId, sha) + '.part');
    await box.remove(nameOf(userId, sha));
    await run('DELETE FROM library_originals WHERE user_id=? AND sha=?', [userId, sha]);
  }
  // A book that has left the shelves keeps its file for thirty days.
  async function sweep() {
    const old = new Date(Date.parse(now()) - KEPT_DAYS * 24 * 3600e3).toISOString();
    for (const r of await all('SELECT user_id,sha FROM library_originals WHERE gone_at<?', [old])) await alone(r.user_id + r.sha, () => drop(r.user_id, r.sha));
    for (const { user_id: userId } of await all('SELECT DISTINCT user_id FROM library_originals')) {
      const books = await store.has(userId) ? await (await store.open(userId)).all('SELECT sha FROM books') : [];
      const list = JSON.stringify(books.map(b => b.sha));
      await run('UPDATE library_originals SET gone_at=? WHERE user_id=? AND gone_at IS NULL AND sha NOT IN (SELECT value FROM json_each(?))', [now(), userId, list]);
      await run('UPDATE library_originals SET gone_at=NULL WHERE user_id=? AND gone_at IS NOT NULL AND sha IN (SELECT value FROM json_each(?))', [userId, list]);
    }
    const week = new Date(Date.parse(now()) - 7 * 24 * 3600e3).toISOString();
    if ((await all("SELECT 1 FROM library_originals WHERE state='READY' AND verified_at<? LIMIT 1", [week])).length) await verify();
    // The records of a removed account go with it, so what the box did not delete then is found by looking there.
    if (Date.parse(now()) - tidied > 7 * 24 * 3600e3) { await tidy(await listed()); tidied = Date.parse(now()); }
  }
  const listed = async () => new Map((await box.list()).filter(f => OURS.test(f.path)).map(f => [f.path, f.size]));
  async function tidy(found) {
    const mine = new Set((await all('SELECT user_id,sha FROM library_originals')).map(r => nameOf(r.user_id, r.sha)));
    for (const p of found.keys()) if (!mine.has(p.replace(/\.part$/, ''))) await box.remove(p);
  }
  // Once a week: is everything still there, and are some of the files still themselves.
  async function verify() {
    const at = now();
    const before = await all('SELECT user_id,sha FROM library_originals');
    const found = await listed();
    const rows = await all("SELECT * FROM library_originals WHERE state='READY'"), whole = [];
    let lost = 0;
    const lose = async r => { lost += await run("UPDATE library_originals SET state='LOST',received=0 WHERE user_id=? AND sha=? AND state='READY' AND verified_at=?", [r.user_id, r.sha, r.verified_at]); };
    const known = new Set(before.map(r => nameOf(r.user_id, r.sha)));
    for (const r of rows.filter(r => known.has(nameOf(r.user_id, r.sha)))) {
      if (found.get(nameOf(r.user_id, r.sha)) === r.bytes) whole.push(r);
      else if (await box.size(nameOf(r.user_id, r.sha)) !== r.bytes) await lose(r);   // it may have arrived after the list
    }
    for (let i = 0; i < SAMPLE && whole.length; i++) {
      const [r] = whole.splice(Math.floor(Math.random() * whole.length), 1);
      if (await digest(nameOf(r.user_id, r.sha)) !== r.sha) await lose(r);
    }
    await run("UPDATE library_originals SET verified_at=? WHERE state='READY' AND verified_at<?", [at, at]);
    await tidy(found);
    return { checked: rows.length, lost };
  }
  // At once out of sight; the box deletes thousands of files for a minute, so nobody waits for it, and what it could
  // not delete now is deleted by the sweep.
  async function forget(userId) {
    await run("UPDATE library_originals SET state='LOST',received=0,gone_at='1970' WHERE user_id=?", [userId]);
    const left = (await all('SELECT sha FROM library_originals WHERE user_id=?', [userId])).map(r => r.sha);
    const one = async () => { while (left.length) { const sha = left.pop(); await alone(userId + sha, () => drop(userId, sha)); } };
    const work = Promise.all([one(), one(), one(), one()]).catch(() => { tidied = 0; }).then(() => { clearing.delete(work); });
    clearing.add(work);
  }

  return { wanted, append, state, open, counts, sweep, verify, forget, idle: () => Promise.all(clearing), close: () => box.close() };
}

module.exports = { createOriginals, PART_BYTES };
