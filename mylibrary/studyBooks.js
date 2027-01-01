'use strict';
// The finished parts of the person's study books: read on any device, with the same notes and bookmarks on all of them.
const { createHash } = require('node:crypto');
const MARKS_MAX = 1000, BODY_MAX = 20000;
// On a device that several people use, a part says whose it is.
const ownerTag = user => createHash('sha256').update('study-books:' + user).digest('hex').slice(0, 16);
const fail = code => Object.assign(new Error(code), { code });

function createStudyBooks({ db, plan, now = () => new Date().toISOString() }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this); }));

  const rowsIn = async (user, orderId) => {
    const [r] = await all("SELECT p.rows FROM library_lessons l JOIN library_portions p ON p.order_id=l.order_id WHERE l.user_id=? AND l.order_id=?", [user, String(orderId)]);
    if (!r) throw fail('LESSON_NOT_FOUND');
    return r.rows;
  };
  // `from`: the edition this device has; the answer says where its rows stand now.
  async function part(user, orderId, from) {
    const l = await plan.lesson(user, orderId);
    if (!l) throw fail('LESSON_NOT_FOUND');
    const meta = l.text.source_meta;
    return { tag: l.tag, bundle: { library: { texts: [{ ...l.text, source_meta: { ...meta, study_book: { ...meta?.study_book, owner: ownerTag(user), tag: l.tag } } }] }, ...(from ? { map: await plan.mapFrom(user, String(orderId), from) } : {}) } };
  }
  async function marks(user, orderId) {
    await rowsIn(user, orderId);
    return (await all('SELECT row,kind,body,at,deleted FROM library_lesson_marks WHERE user_id=? AND order_id=? ORDER BY row,kind', [user, String(orderId)])).map(m => ({ ...m, deleted: !!m.deleted }));
  }
  async function state(user, orderId) {
    const list = await marks(user, orderId), [r] = await all('SELECT place_row row,place_at at FROM library_portions WHERE user_id=? AND order_id=? AND place_at IS NOT NULL', [user, String(orderId)]);
    const [l] = await all('SELECT payload_sha256 tag FROM library_lessons WHERE user_id=? AND order_id=?', [user, String(orderId)]);
    return { marks: list, place: r || null, tag: l.tag };
  }
  // Each note and bookmark by itself: the later one wins; a clock ahead of the server counts as now.
  // `tag`: the edition they were made on.
  const setMarks = (user, orderId, list, tag) => plan.inTurn(user, () => putMarks(user, orderId, list, tag));
  async function putMarks(user, orderId, list, tag) {
    const now_ = await rowsIn(user, orderId), top = Date.parse(now()), map = await plan.mapFrom(user, String(orderId), tag), rows = map ? map.length : now_;
    if (!Array.isArray(list) || list.length > MARKS_MAX || list.some(m => !Number.isInteger(m?.row) || m.row < 0 || m.row >= rows || !['note', 'bookmark'].includes(m.kind)
      || !(Date.parse(m.at) > 0) || typeof (m.body ?? '') !== 'string' || (m.body || '').length > BODY_MAX)) throw fail('MARKS_INVALID');
    for (const m of map ? await moved(user, orderId, list, map) : list) await run(`INSERT INTO library_lesson_marks(order_id,user_id,row,kind,body,at,deleted) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(order_id,row,kind) DO UPDATE SET body=excluded.body,at=excluded.at,deleted=excluded.deleted WHERE excluded.at>=library_lesson_marks.at`,
    [String(orderId), user, m.row, m.kind, m.deleted ? '' : m.body || '', new Date(Math.min(Date.parse(m.at), top)).toISOString(), Number(!!m.deleted)]);
    return marks(user, orderId);
  }
  // Two rows that are one now: a note made on either is added, and removing one does not remove the other.
  async function moved(user, orderId, list, map) {
    const there = new Map((await marks(user, orderId)).filter(m => !m.deleted).map(m => [m.row + m.kind, m])), many = row => map.indexOf(row) !== map.lastIndexOf(row), out = new Map();
    for (const m of list) {
      const row = map[m.row], key = row + m.kind, was = out.get(key) || there.get(key);
      if (m.deleted && many(row)) continue;
      const body = m.kind === 'note' && !m.deleted && many(row) && was && !was.body.includes(m.body) ? was.body + '\n\n' + m.body : m.body;
      out.set(key, { ...m, row, body, at: was && was.at > m.at && body !== m.body ? was.at : m.at });
    }
    return [...out.values()];
  }
  return { part, state, setMarks, ownerTag };
}

module.exports = { createStudyBooks };
