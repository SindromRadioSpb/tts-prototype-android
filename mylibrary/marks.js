'use strict';
// The star and the tags of a book. They belong to the person and the fingerprint of the book, so its study book
// carries the same ones, and they wait when the book leaves the library.
const { randomUUID } = require('node:crypto');
const STAR = '★', LABEL_MAX = 40, PER_BOOK = 30, PER_PERSON = 300, UNDO_MS = 24 * 3600 * 1000;
const fail = code => Object.assign(new Error(code), { code });

const cleanLabel = v => typeof v !== 'string' ? '' : v.toWellFormed().normalize('NFKC').replace(/[\p{Cc}\u00ad\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '');
const tagKey = label => cleanLabel(label).toLowerCase().replaceAll('ё', 'е');
function checked(label) {
  const clean = cleanLabel(label);
  if (!clean || [...clean].length > LABEL_MAX) throw fail('TAG_INVALID');
  return { tag: tagKey(clean), label: clean };
}

function createMarks({ db, now = () => new Date().toISOString() }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));

  async function known(user, { tag, label }) {
    if (tag !== STAR && !(await all('SELECT 1 FROM library_marks WHERE user_id=? AND tag=? LIMIT 1', [user, tag])).length
      && (await all("SELECT COUNT(DISTINCT tag) n FROM library_marks WHERE user_id=? AND tag<>?", [user, STAR]))[0].n >= PER_PERSON) throw fail('TAGS_FULL');
    await run('INSERT OR IGNORE INTO library_tags(user_id,tag,label,created_at) VALUES(?,?,?,?)', [user, tag, label, now()]);
  }
  const api = {
    // Every marked book: fingerprint → keys of its tags.
    async of(user) {
      const out = new Map();
      for (const { sha, tag } of await all('SELECT sha,tag FROM library_marks WHERE user_id=?', [user])) { const s = out.get(sha); if (s) s.add(tag); else out.set(sha, new Set([tag])); }
      return out;
    },
    labels: async user => new Map((await all('SELECT tag,label FROM library_tags WHERE user_id=?', [user])).map(t => [t.tag, t.label])),
    async set(user, sha, label, on) {
      const t = checked(label);
      if (!on) { await run('DELETE FROM library_marks WHERE user_id=? AND sha=? AND tag=?', [user, sha, t.tag]); return; }
      if (t.tag !== STAR && (await all('SELECT COUNT(*) n FROM library_marks WHERE user_id=? AND sha=? AND tag NOT IN (?,?)', [user, sha, STAR, t.tag]))[0].n >= PER_BOOK) throw fail('TAGS_FULL');
      await known(user, t);
      // Set by hand: no press can take it back.
      await run('INSERT INTO library_marks(user_id,sha,tag,act,at) VALUES(?,?,?,NULL,?) ON CONFLICT(user_id,sha,tag) DO UPDATE SET act=NULL', [user, sha, t.tag, now()]);
    },
    async setAll(user, shas, label, on) {
      const t = checked(label), act = randomUUID(), list = JSON.stringify(shas);
      await run('DELETE FROM library_marks_removed WHERE user_id=? AND at<?', [user, new Date(Date.parse(now()) - UNDO_MS).toISOString()]);
      if (!on) {
        await run(`INSERT INTO library_marks_removed(user_id,act,sha,tag,label,at) SELECT m.user_id,?,m.sha,m.tag,COALESCE(t.label,m.tag),? FROM library_marks m
          LEFT JOIN library_tags t ON t.user_id=m.user_id AND t.tag=m.tag WHERE m.user_id=? AND m.tag=? AND m.sha IN (SELECT value FROM json_each(?))`, [act, now(), user, t.tag, list]);
        return { act, changed: await run('DELETE FROM library_marks WHERE user_id=? AND tag=? AND sha IN (SELECT sha FROM library_marks_removed WHERE user_id=? AND act=?)', [user, t.tag, user, act]) };
      }
      await known(user, t);
      const full = t.tag === STAR ? '' : `AND (SELECT COUNT(*) FROM library_marks m WHERE m.user_id=? AND m.sha=value AND m.tag<>'${STAR}')<${PER_BOOK}`;
      return { act, changed: await run(`INSERT OR IGNORE INTO library_marks(user_id,sha,tag,act,at) SELECT ?,value,?,?,? FROM json_each(?) WHERE 1 ${full}`, [user, t.tag, act, now(), list, ...(full ? [user] : [])]) };
    },
    async undo(user, act) {
      if (typeof act !== 'string') throw fail('TAG_INVALID');
      let changed = await run('DELETE FROM library_marks WHERE user_id=? AND act=?', [user, act]);
      await run('INSERT OR IGNORE INTO library_tags(user_id,tag,label,created_at) SELECT DISTINCT user_id,tag,label,at FROM library_marks_removed WHERE user_id=? AND act=?', [user, act]);
      changed += await run('INSERT OR IGNORE INTO library_marks(user_id,sha,tag,act,at) SELECT user_id,sha,tag,NULL,at FROM library_marks_removed WHERE user_id=? AND act=?', [user, act]);
      await run('DELETE FROM library_marks_removed WHERE user_id=? AND act=?', [user, act]);
      return { changed };
    },
    // Into a tag that exists already: the two become one under its name.
    async rename(user, tag, label) {
      const t = checked(label);
      if (tag === STAR || t.tag === STAR || !(await all('SELECT 1 FROM library_tags WHERE user_id=? AND tag=?', [user, String(tag)])).length) throw fail('TAG_INVALID');
      await run('INSERT INTO library_tags(user_id,tag,label,created_at) VALUES(?,?,?,?) ON CONFLICT(user_id,tag) DO UPDATE SET label=excluded.label WHERE library_tags.tag=?', [user, t.tag, t.label, now(), tag]);
      if (t.tag === tag) return t.tag;
      await run('UPDATE OR IGNORE library_marks SET tag=? WHERE user_id=? AND tag=?', [t.tag, user, tag]);
      await api.drop(user, tag);
      return t.tag;
    },
    async drop(user, tag) {
      if (tag === STAR || typeof tag !== 'string') throw fail('TAG_INVALID');
      await run('DELETE FROM library_marks WHERE user_id=? AND tag=?', [user, tag]);
      await run('DELETE FROM library_tags WHERE user_id=? AND tag=?', [user, tag]);
    },
    // Another file lies where a book was: its marks go to the new one, and stay with the old one if it is still here.
    async replace(user, pairs, gone) {
      for (const [from, to] of pairs) {
        await run('INSERT OR IGNORE INTO library_marks(user_id,sha,tag,act,at) SELECT user_id,?,tag,act,at FROM library_marks WHERE user_id=? AND sha=?', [to, user, from]);
        if (gone.has(from)) await run('DELETE FROM library_marks WHERE user_id=? AND sha=?', [user, from]);
      }
    }
  };
  return api;
}

module.exports = { createMarks, tagKey, STAR };
