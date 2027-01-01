'use strict';
// The person's own shelves: a name and a question. What stands on them is worked out anew every time.
const { randomUUID } = require('node:crypto');
const { cleanFilter, isEmpty, SORTS } = require('./filter');
const { cleanText } = require('./textVersion');
const NAME_MAX = 80, WORDS_MAX = 180, SHELVES_MAX = 200;
const fail = code => Object.assign(new Error(code), { code });

function cleanQuery(raw) {
  const q = typeof raw?.q === 'string' ? raw.q.trim() : '', filter = cleanFilter(raw?.filter);
  if (q.length > WORDS_MAX || (!q && isEmpty(filter))) throw fail('SHELF_INVALID');
  return { q, filter, sort: [...SORTS, 'match'].includes(raw.sort) ? raw.sort : q ? 'match' : 'title' };
}
function cleanName(raw) {
  const name = typeof raw === 'string' ? cleanText(raw).replace(/\s+/g, ' ').trim() : '';
  if (!name || [...name].length > NAME_MAX) throw fail('SHELF_INVALID');
  return name;
}

function createOwnShelves({ db, now = () => new Date().toISOString() }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));
  const list = async user => (await all('SELECT id,name,query_json,position,seen_at FROM library_own_shelves WHERE user_id=? ORDER BY position,created_at,id', [user]))
    .map(s => ({ id: s.id, name: s.name, query: JSON.parse(s.query_json), position: s.position, seenAt: s.seen_at }));
  const one = async (user, id) => { const s = (await list(user)).find(x => x.id === id); if (!s) throw fail('SHELF_NOT_FOUND'); return s; };

  return {
    list,
    // A shelf just removed comes back with its number and its place.
    async save(user, { id, name, query, position } = {}) {
      const clean = [cleanName(name), JSON.stringify(cleanQuery(query))], have = await list(user), known = typeof id === 'string' && /^[\w-]{8,64}$/.test(id);
      if (have.length >= SHELVES_MAX && !(known && have.some(s => s.id === id))) throw fail('SHELVES_FULL');
      const last = have.length ? have.at(-1).position + 1 : 0, at = now();
      await run('INSERT OR IGNORE INTO library_own_shelves(user_id,id,name,query_json,position,seen_at,created_at) VALUES(?,?,?,?,?,?,?)', [user, known ? id : randomUUID(), ...clean, Number.isInteger(position) ? position : last, at, at]);
    },
    async change(user, id, { name, query, move } = {}) {
      const s = await one(user, id), clean = [name === undefined ? s.name : cleanName(name), JSON.stringify(query === undefined ? s.query : cleanQuery(query))];
      await run('UPDATE library_own_shelves SET name=?,query_json=? WHERE user_id=? AND id=?', [...clean, user, id]);
      if (move !== 1 && move !== -1) return;
      const order = (await list(user)).map(x => x.id), at = order.indexOf(id), to = at + move;
      if (to < 0 || to >= order.length) return;
      [order[at], order[to]] = [order[to], order[at]];
      await run('UPDATE library_own_shelves SET position=(SELECT key FROM json_each(?) WHERE value=library_own_shelves.id) WHERE user_id=?', [JSON.stringify(order), user]);
    },
    async remove(user, id) {
      const { seenAt, ...shelf } = await one(user, id);
      await run('DELETE FROM library_own_shelves WHERE user_id=? AND id=?', [user, id]);
      return shelf;
    },
    async seen(user, id) { await run('UPDATE library_own_shelves SET seen_at=? WHERE user_id=? AND id=?', [now(), user, String(id)]); },
    async renameTag(user, from, to) {
      if (from === to) return;
      for (const s of await list(user)) if (s.query.filter.tags.includes(from))
        await run('UPDATE library_own_shelves SET query_json=? WHERE user_id=? AND id=?', [JSON.stringify({ ...s.query, filter: { ...s.query.filter, tags: [...new Set(s.query.filter.tags.map(t => t === from ? to : t))] } }), user, s.id]);
    }
  };
}

module.exports = { createOwnShelves };
