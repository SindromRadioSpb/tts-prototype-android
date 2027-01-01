'use strict';
// A whole book becomes a study book. One press keeps only the wish; a portion is cut when dot asks for the next one,
// from the first page to the last, and nothing is left out here. Between books: single pages, the first two parts of
// a new book, the book being read, then the oldest order — a huge book never holds up the rest.
const { createHash } = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { lessonRows } = require('../assistant/knowledgeLesson');
const { hebrewMatchKey, LEASE_MS } = require('../assistant/ordersRepo');
const { createLessonFixes, pack } = require('./lessonFixes');
const gunzip = promisify(zlib.gunzip);
const CHARS = 8000, EARLIEST = 4000, PAGES = 12, LINES = 600, SCAN_CHARS = 2000, DAY = 24 * 3600e3;
const FIRST_PARTS = 2, AHEAD = 2, READING_DAYS = 14, TERMS_MAX = 300, FAILS_MAX = 3, SAME_RUN = 10 * 60e3;
const OPTIONS = { niqqud: true, translit: true, en: false, context: true };
const fail = code => Object.assign(new Error(code), { code });
const digest = s => createHash('sha256').update(s).digest('hex');
const parse = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch (_) { return d; } };
const REASONS = { SOURCE_LOST: 'урок пришёл неполным', CONTEXT_MISSING: 'урок пришёл без перевода слов', STUCK: 'dot трижды не смог закончить эту часть' };
const reasonOf = v => REASONS[v] || (/[а-яё]/i.test(v || '') ? v : 'урок не получился');

// Sentence, else line, else space: where a long page may be cut.
function border(text, max) {
  const head = text.slice(0, max + 1), least = Math.min(EARLIEST, max / 2);
  const sentence = [...head.matchAll(/[.?!׃]["'״׳”)\]]*(?=\s)/g)].map(m => m.index + m[0].length).filter(i => i <= max).at(-1) || 0;
  if (sentence >= least) return sentence;
  const gap = Math.max(head.lastIndexOf('\n'), head.lastIndexOf(' '));
  return gap >= least ? gap : /[\ud800-\udbff]/.test(text[max - 1]) ? max - 1 : max;
}

function createBookPlan({ db, store, artifacts, repo, now = () => new Date().toISOString(), nextLook = () => null }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const paragraphs = import('../public/js/knowledge/paragraphs.mjs');
  const fixes = createLessonFixes({ db, repo, now });

  // Everything that changes one person's queue goes one after another.
  const chains = new Map();
  function alone(key, work) {
    const next = (chains.get(key) || Promise.resolve()).then(work, work);
    const kept = next.catch(() => {}).then(() => { if (chains.get(key) === kept) chains.delete(key); });
    chains.set(key, kept);
    return next;
  }

  const ROWS = `SELECT p.*,o.status,o.last_error,o.lease_until,o.created_at asked_at,l.order_id lesson,l.payload_sha256 tag,l.work IS NOT NULL kept,
    f.asked_at fix_at,f.wish,f.row fix_row,f.answer,f.changed,f.answered_at,f.back,f.undone
    FROM library_portions p JOIN assistant_orders o ON o.order_id=p.order_id LEFT JOIN library_lessons l ON l.order_id=p.order_id
    LEFT JOIN library_lesson_fixes f ON f.order_id=p.order_id
    WHERE p.scope<>'follow' AND p.user_id=?`;
  const byPlace = (a, b) => a.from_n - b.from_n || a.from_off - b.from_off || a.forced - b.forced || a.ordinal - b.ordinal;
  const rowsOf = async (userId, sha) => (await all(ROWS + ' AND p.sha=?', [userId, sha])).sort(byPlace);
  const courseOf = async (userId, sha) => (await all("SELECT * FROM library_courses WHERE user_id=? AND sha=? AND scope<>'follow'", [userId, sha]))[0];
  const isShut = r => r.status === 'READY' || r.status === 'RECEIVED';
  // A finished part whose order is open again is being corrected: it is read all the while.
  const fixing = r => !!r.lesson && !!r.fix_at && !isShut(r), isReady = r => isShut(r) || fixing(r);
  const orderStatus = r => r.status === 'TAKEN' && r.lease_until > now() ? 'taken' : ['QUEUED', 'TAKEN'].includes(r.status) ? 'queued' : 'failed';
  const statusOf = r => isReady(r) ? (r.lesson ? 'ready' : 'empty') : orderStatus(r);
  const fixOf = r => fixing(r) ? { status: orderStatus(r), wish: r.wish, ...(orderStatus(r) === 'failed' ? { reason: reasonOf(r.last_error) } : {}) }
    : r.answer != null ? { status: 'done', answer: r.answer, changed: r.changed, at: r.answered_at, back: r.back !== null, undone: !!r.undone } : null;
  async function opened(userId, sha) {
    const lib = await store.has(userId) ? await store.open(userId) : null, book = lib && await lib.book(String(sha));
    if (!book) throw fail('BOOK_NOT_FOUND');
    return { lib, book };
  }

  // ---- how large the book is ----
  const linesOf = async (text, format) => lessonRows(['pdf', 'txt'].includes(format) ? (await paragraphs).joinLines(text) : text, true);
  const volumes = new Map();
  async function volumeOf(lib, book, from = 0, to = book.pages - 1) {
    const whole = from === 0 && to === book.pages - 1, kept = whole && volumes.get(book.sha + book.textSha);
    if (kept) return kept;
    const v = { pages: book.pages, rows: 0, chars: 0, scans: 0 };
    for (let n = from; n <= to; n += 64) for (const p of await lib.pages(book.sha, n, Math.min(64, to - n + 1))) {
      if (p.needsOcr) { v.scans++; v.chars += SCAN_CHARS; }
      else if (p.text.trim()) { v.rows += (await linesOf(p.text, book.format)).length; v.chars += p.text.length; }
    }
    if (!whole) return v;
    if (volumes.size > 500) volumes.clear();
    volumes.set(book.sha + book.textSha, v);
    return v;
  }
  async function volume(userId, sha, from, to) { const { lib, book } = await opened(userId, sha); return volumeOf(lib, book, from ?? 0, Math.min(to ?? Infinity, book.pages - 1)); }

  // ---- places in the book ----
  const same = (r, book) => r.text_sha === book.textSha;
  const startOf = (r, book) => ({ n: r.from_n, off: same(r, book) ? r.from_off : 0 });
  const endOf = (r, book) => ({ n: r.to_n, off: same(r, book) ? r.to_off : 0 });
  const before = (a, b) => a.n < b.n || (a.n === b.n && a.off < b.off);
  // The first place in [from, to) that no portion covers, and where the next portion begins.
  function gap(rows, book, from, to) {
    let at = from;
    for (const r of rows) {
      if (r.forced) continue;
      const a = startOf(r, book), b = endOf(r, book);
      if (!before(a, b)) continue;
      if (before(at, a)) return before(at, to) ? { at, until: before(a, to) ? a : to } : null;
      if (before(at, b)) at = b;
    }
    return before(at, to) ? { at, until: to } : null;
  }

  async function cut(lib, book, at, until) {
    const lines = [], pdf = book.format === 'pdf';
    let chars = 0, pages = 0, end = at, first = null, last = null;
    for (let n = at.n; n < book.pages; n++) {
      if (!before({ n, off: n === at.n ? at.off : 0 }, until)) break;
      const [p] = await lib.pages(book.sha, n, 1), from = n === at.n ? at.off : 0;
      let text = p.needsOcr ? '' : p.text.slice(from, n === until.n ? until.off : undefined), whole = true;
      const weight = p.needsOcr ? SCAN_CHARS : text.length;
      if (p.needsOcr || text.trim()) {
        if (lines.length && ((pdf && pages >= PAGES) || (chars >= EARLIEST && p.chapter !== last.chapter && p.chapter))) break;
        if (chars + weight > CHARS) {
          if (chars >= EARLIEST || (p.needsOcr && lines.length)) break;
          text = text.slice(0, border(text, CHARS - chars)); whole = false;
        }
        let rows = p.needsOcr ? [null] : await linesOf(text, book.format);
        if (lines.length + rows.length > LINES) {
          if (lines.length) break;
          while (rows.length > LINES) { text = text.slice(0, Math.max(1, text.lastIndexOf('\n', text.length >> 1))); rows = await linesOf(text, book.format); whole = false; }
        }
        for (const t of rows) lines.push({ page: n + 1, text: t });
        chars += p.needsOcr ? SCAN_CHARS : text.length; pages++;
        first ||= p; last = p;
      }
      end = !whole ? { n, off: from + text.length } : n === until.n ? until : { n: n + 1, off: 0 };
      if (!whole) break;
    }
    return { from: at, to: end, lines, chars, first, last };
  }

  // ---- the wish ----
  async function wish(user, sha, scope) {
    if (!(await artifacts.hasConsentVersioned(user))?.ok) throw fail('CLOUD_CONSENT_REQUIRED');
    const { lib, book } = await opened(user, sha), v = await volumeOf(lib, book), at = now();
    // An order of the older kind that nobody has begun gives way.
    for (const r of await all("SELECT p.order_id,o.status FROM library_portions p JOIN assistant_orders o ON o.order_id=p.order_id WHERE p.user_id=? AND p.sha=? AND p.scope='follow' AND o.executor='dot'", [user, sha]))
      if (['QUEUED', 'FAILED', 'DECLINED'].includes(r.status) && await repo.setStatus(user, r.order_id, [r.status], 'CANCELLED', { inputs_json: null })) {
        await repo.dropParts(user, r.order_id);
        await run('DELETE FROM library_portions WHERE order_id=?', [r.order_id]);
      }
    await run(`INSERT INTO library_courses(user_id,sha,state,executor,title,author,updated_at,scope,ordered_at,rows_total,chars_total) VALUES(?,?,'ACTIVE','dot',?,?,?,?,?,?,?)
      ON CONFLICT(user_id,sha) DO UPDATE SET state='ACTIVE',executor='dot',title=excluded.title,author=excluded.author,updated_at=excluded.updated_at,done=0,
        ordered_at=CASE WHEN library_courses.scope='book' THEN library_courses.ordered_at ELSE excluded.ordered_at END,
        scope=CASE WHEN library_courses.scope='book' THEN 'book' ELSE excluded.scope END,rows_total=excluded.rows_total,chars_total=excluded.chars_total`,
      [user, sha, book.titleRu || book.title, book.authorRu || book.author, at, scope, at, v.rows, v.chars]);
    return book;
  }
  const orderBook = (user, sha) => alone(user, async () => { await wish(user, sha, 'book'); return contents(user, sha); });
  const orderPages = (user, sha, from, to) => alone(user, async () => {
    const { book } = await opened(user, sha);
    if (![from, to].every(Number.isInteger) || from < 0 || to < from || to >= book.pages) throw fail('PLACE_INVALID');
    await wish(user, sha, 'pages');
    await run('INSERT OR IGNORE INTO library_page_requests(user_id,sha,from_n,to_n,created_at) VALUES(?,?,?,?,?)', [user, sha, from, to, now()]);
    return contents(user, sha);
  });
  // What is taken is finished; everything that waits is withdrawn, and its pages are free again. The wish itself stays
  // for «Продолжить»: pages asked for, and lines left out that were ordered anew.
  const stop = (user, sha) => alone(user, async () => {
    for (const r of await rowsOf(user, sha)) if (statusOf(r) === 'queued') await withdraw(user, r);
    await run("UPDATE library_courses SET state='STOPPED',updated_at=? WHERE user_id=? AND sha=? AND scope<>'follow'", [now(), user, sha]);
    return contents(user, sha);
  });
  async function withdraw(user, r) {
    if (!await repo.setStatus(user, r.order_id, [r.status], 'CANCELLED', { inputs_json: null })) return;
    await repo.dropParts(user, r.order_id);
    await fixes.forget(r.order_id);
    await run('DELETE FROM library_lesson_marks WHERE order_id=?', [r.order_id]);
    await run('DELETE FROM library_lessons WHERE order_id=?', [r.order_id]);
    await run('DELETE FROM library_portions WHERE order_id=?', [r.order_id]);
    if (!r.forced) {
      if (r.scope === 'pages') await run('INSERT OR IGNORE INTO library_page_requests(user_id,sha,from_n,to_n,created_at) VALUES(?,?,?,?,?)', [user, r.sha, r.from_n, r.to_off ? r.to_n : r.to_n - 1, r.asked_at]);
      return;
    }
    for (const p of await all('SELECT order_id,skipped_json FROM library_portions WHERE user_id=? AND sha=? AND skipped_json IS NOT NULL', [user, r.sha])) {
      const list = parse(p.skipped_json, []);
      if (list.some(s => s.forced === r.order_id)) await run('UPDATE library_portions SET skipped_json=? WHERE order_id=?',
        [JSON.stringify(list.map(({ forced, ...s }) => forced && forced !== r.order_id ? { ...s, forced } : s)), p.order_id]);
    }
  }
  const resume = (user, sha) => alone(user, async () => {
    await opened(user, sha);
    if (!await run("UPDATE library_courses SET state='ACTIVE',done=0,updated_at=? WHERE user_id=? AND sha=? AND scope<>'follow'", [now(), user, sha])) throw fail('BOOK_NOT_FOUND');
    return contents(user, sha);
  });
  const retry = (user, sha, orderId) => alone(user, async () => {
    const r = (await rowsOf(user, sha)).find(x => x.order_id === orderId);
    if (!r) throw fail('LESSON_NOT_FOUND');
    if (statusOf(r) === 'failed' && !await repo.retry(user, r.order_id)) throw fail('ORDER_STATE');
    return contents(user, sha);
  });
  // ---- a finished part once more ----
  const part = async (user, orderId) => (await all(ROWS + ' AND p.order_id=?', [user, String(orderId)]))[0];
  const withPart = (user, orderId, work) => alone(user, async () => {
    const r = await part(user, orderId);
    if (!r?.lesson) throw fail('LESSON_NOT_FOUND');
    await work(r);
    return { ...(({ tag, rows }) => ({ tag, rows }))(await part(user, orderId)), fix: fixOf(await part(user, orderId)) };
  });
  const askFix = (user, orderId, body) => withPart(user, orderId, async r => {
    if (!(await artifacts.hasConsentVersioned(user))?.ok) throw fail('CLOUD_CONSENT_REQUIRED');
    await opened(user, r.sha);
    await fixes.ask(user, r, fixing(r) && orderStatus(r) === 'taken', body);
  });
  const dropFix = (user, orderId) => withPart(user, orderId, async r => {
    if (!fixing(r)) return;
    if (orderStatus(r) === 'taken') throw fail('ORDER_TAKEN');
    await fixes.drop(user, r);
  });
  const swapFix = (user, orderId) => withPart(user, orderId, r => fixes.swap(user, r));

  // The lines dot has left out become a small part of their own, right after the part they belong to.
  const force = (user, sha, orderId, index) => alone(user, async () => {
    const r = (await rowsOf(user, sha)).find(x => x.order_id === orderId), skipped = parse(r?.skipped_json, []), s = skipped[index];
    if (!s) throw fail('LESSON_NOT_FOUND');
    if (!s.forced) {
      const { book } = await opened(user, sha);
      const piece = { from: { n: r.from_n, off: r.from_off }, to: { n: r.to_n, off: r.to_off }, textSha: r.text_sha, chars: 0, lines: s.lines, first: { n: s.lines[0].page - 1 }, last: { n: s.lines.at(-1).page - 1 } };
      skipped[index] = { ...s, forced: await make(user, book, piece, { scope: r.scope, forced: orderId + ':' + digest(JSON.stringify(s.lines)) }) };
      await run('UPDATE library_portions SET skipped_json=? WHERE order_id=?', [JSON.stringify(skipped), orderId]);
    }
    return contents(user, sha);
  });

  // ---- the next portion for dot ----
  async function make(user, book, part, { scope, forced = null }) {
    const [grant] = await all("SELECT id FROM consent_records WHERE user_id=? AND consent_key='cloud_texts' ORDER BY created_at DESC,id DESC LIMIT 1", [user]);
    const pdf = book.format === 'pdf', a = part.lines[0].page, b = part.lines.at(-1).page, { first, last } = part;
    const where = pdf ? `, с. ${a}${b > a ? '–' + b : ''}` : first.chapter ? ` · ${first.chapter.trim().slice(0, 40)}` : '';
    const name = (book.titleRu || book.title).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069/\\]/gu, ' ').trim(), textSha = part.textSha || book.textSha;
    const key = digest(JSON.stringify(['book', book.sha, textSha, part.from, part.to, forced]));
    const made = await repo.create(user, { title: name.slice(0, 118 - where.length) + where, options: { ...OPTIONS, _knowledge: key }, knowledgeGrant: grant?.id || 'none',
      inputs: [{ type: 'text', text: '', source: { kind: 'book', sha256: book.sha, format: book.format, lines: part.lines, chapter: first.chapter || null,
        anchor: first.anchor || null, endAnchor: last.anchor || null, ...(forced ? { forced: true } : {}) } }] });
    const [{ n: ordinal }] = await all('SELECT COALESCE(MAX(ordinal),-1)+1 n FROM library_portions WHERE user_id=? AND sha=?', [user, book.sha]);
    // A crash between the two writes heals itself: the same portion finds the same order again.
    await run(`INSERT OR IGNORE INTO library_portions(user_id,sha,ordinal,order_id,text_sha,from_n,from_off,to_n,to_off,chars,created_at,scope,forced) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [user, book.sha, ordinal, made.order_id, textSha, part.from.n, part.from.off, part.to.n, part.to.off, part.chars, now(), scope, Number(!!forced)]);
    return made.order_id;
  }
  // The next piece of [from, to) that has something in it; empty pages at the very end ask for nothing.
  async function piece(user, sha, from, to, scope) {
    const { lib, book } = await opened(user, sha), rows = await rowsOf(user, sha), limit = { n: to ?? book.pages, off: 0 };
    for (let at = { n: from, off: 0 }; ;) {
      const g = gap(rows, book, at, limit);
      if (!g) return null;
      const part = await cut(lib, book, g.at, g.until);
      if (part.lines.length) return make(user, book, part, { scope });
      at = part.to;
    }
  }
  async function candidates(user) {
    const rows = await all(ROWS, [user]), courses = await all("SELECT * FROM library_courses WHERE user_id=? AND scope<>'follow'", [user]);
    const list = [], add = (rank, at, get) => list.push({ rank, at, get }), stopped = new Set(courses.filter(c => c.state === 'STOPPED').map(c => c.sha));
    for (const r of rows) if (r.status === 'QUEUED' && fixing(r)) add(0, r.fix_at, async () => { await opened(user, r.sha); return r.order_id; });
      else if (r.status === 'QUEUED') add(r.scope === 'pages' ? 1 : 2, r.asked_at, async () => r.order_id);
    for (const q of await all('SELECT * FROM library_page_requests WHERE user_id=?', [user])) if (!stopped.has(q.sha)) add(1, q.created_at, async () => {
      const id = await piece(user, q.sha, q.from_n, q.to_n + 1, 'pages');
      if (!id) await run('DELETE FROM library_page_requests WHERE user_id=? AND sha=? AND from_n=? AND to_n=?', [user, q.sha, q.from_n, q.to_n]);
      return id;
    });
    const recent = new Date(Date.parse(now()) - READING_DAYS * DAY).toISOString();
    for (const c of courses) if (c.scope === 'book' && c.state === 'ACTIVE' && !c.done) {
      const mine = rows.filter(r => r.sha === c.sha).sort(byPlace), made = mine.filter(r => r.scope === 'book' && !r.forced).length;
      const place = mine.map((r, i) => [r.place_at || '', i]).sort((a, b) => a[0] < b[0] ? 1 : -1)[0];
      const reading = place && place[0] > recent && mine.length - 1 - place[1] < AHEAD;
      add(made < FIRST_PARTS ? 3 : reading ? 4 : 5, c.ordered_at, async () => {
        const id = await piece(user, c.sha, 0, null, 'book');
        if (!id) await run('UPDATE library_courses SET done=1 WHERE user_id=? AND sha=?', [user, c.sha]);
        return id;
      });
    }
    return list.sort((a, b) => a.rank - b.rank || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }
  const nextFor = user => alone(user, async () => {
    if (!(await artifacts.hasConsentVersioned(user))?.ok) return null;
    // What is begun is finished first: a run that lost its thread gets the same portion again. The third run in a row
    // that adds nothing to it puts it aside, so that one bad portion never holds up the other books.
    for (const held of await all(ROWS.replace('o.status,', 'o.status,o.attempts,') + " AND o.status='TAKEN' ORDER BY o.taken_at", [user])) {
      const idle = Date.parse(now()) - (Date.parse(held.lease_until) - LEASE_MS) >= SAME_RUN;
      if (!idle || await repo.recordFailure(user, held.order_id, 'STUCK') < FAILS_MAX) return take(user, held.order_id);
      await repo.setStatus(user, held.order_id, ['TAKEN'], 'FAILED');
    }
    for (const c of await candidates(user)) {
      let id = null;
      try { id = await c.get(); } catch (e) { if (!['BOOK_NOT_FOUND', 'OPEN_ORDERS_LIMIT'].includes(e.code)) throw e; }
      if (id) return take(user, id);
    }
    return null;
  });
  async function take(user, orderId) {
    const o = await repo.takeById(user, orderId), source = o?.inputs?.[0]?.source;
    if (!source) return null;
    const [p] = await all('SELECT * FROM library_portions WHERE order_id=?', [orderId]), pdf = source.format === 'pdf';
    const r = await part(user, orderId);
    return { order_id: o.order_id, title: o.title, sha: p.sha, ...(fixing(r) ? { fix: { wish: r.wish, row: r.fix_row } } : {}), format: source.format, chapter: source.chapter, forced: !!source.forced, source,
      lines: source.lines, lease_until: o.lease_until, from: { n: p.from_n, off: p.from_off }, textSha: p.text_sha,
      pages: pdf ? { from: p.from_n + 1, to: p.to_off ? p.to_n + 1 : p.to_n } : null };
  }

  // ---- a finished part ----
  // The status is written last: whatever stops this halfway, the order is still held and can be finished again.
  const complete = (user, orderId, { payload, rows, fixed, skipped = [], terms = [], work = null, answer = '', changed = 0 }) => alone(user, async () => {
    const [p] = await all('SELECT * FROM library_portions WHERE user_id=? AND order_id=?', [user, orderId]);
    if (!p) throw fail('ORDER_NOT_FOUND');
    if (fixing(await part(user, orderId))) {
      if (!rows) throw fail('LESSON_EMPTY');
      await fixes.publish(user, orderId, { payload, work, rows, fixed, skipped, answer, changed });
      const kept = await addTerms(user, p.sha, terms);
      if (!await repo.setStatus(user, orderId, ['TAKEN'], 'READY', { delivered_at: now(), inputs_json: null, last_error: null })) throw fail('ORDER_STATE');
      await repo.dropParts(user, orderId);
      await run('UPDATE library_courses SET updated_at=? WHERE user_id=? AND sha=?', [now(), user, p.sha]);
      return { terms_kept: kept };
    }
    if (rows) {
      const data = await pack(payload);
      await run('INSERT OR REPLACE INTO library_lessons(order_id,user_id,sha,payload,payload_sha256,created_at,work) VALUES(?,?,?,?,?,?,?)', [orderId, user, p.sha, data, digest(data), now(), work && await pack(work)]);
    }
    await run('UPDATE library_portions SET rows=?,fixed=?,skipped_json=?,finished_at=? WHERE order_id=?', [rows, fixed, skipped.length ? JSON.stringify(skipped) : null, now(), orderId]);
    const kept = await addTerms(user, p.sha, terms);
    if (!await repo.setStatus(user, orderId, ['TAKEN'], 'READY', { result_key: rows ? 'studybook:' + orderId : null, delivered_at: now(), inputs_json: null })) {
      await run('DELETE FROM library_lessons WHERE order_id=?', [orderId]);
      throw fail('ORDER_STATE');
    }
    await repo.dropParts(user, orderId);
    // The last part closes the book at once, not at dot's next question.
    const book = await store.has(user) ? await (await store.open(user)).book(p.sha) : null;
    const all_ = book && !gap(await rowsOf(user, p.sha), book, { n: 0, off: 0 }, { n: book.pages, off: 0 });
    await run('UPDATE library_courses SET updated_at=?,done=MAX(done,?) WHERE user_id=? AND sha=?', [now(), Number(!!all_), user, p.sha]);
    return { terms_kept: kept };
  });
  // The first accepted spelling of a name stays for the whole book.
  const termKey = he => hebrewMatchKey(he).replace(/[^א-ת]+/g, ' ').trim();
  async function addTerms(user, sha, terms) {
    const known = await termsOf(user, sha), by = new Map(known.map(t => [termKey(t.he), t])), kept = [];
    for (const t of terms) {
      const old = by.get(termKey(t.he));
      if (old) { if (old.ru !== t.ru) kept.push(old); } else if (known.length < TERMS_MAX) { known.push(t); by.set(termKey(t.he), t); }
    }
    if (terms.length) await run('UPDATE library_courses SET terms_json=? WHERE user_id=? AND sha=?', [JSON.stringify(known), user, sha]);
    return kept;
  }
  const termsOf = async (user, sha) => parse((await all('SELECT terms_json FROM library_courses WHERE user_id=? AND sha=?', [user, sha]))[0]?.terms_json, []);
  async function lesson(user, orderId) {
    const [r] = await all('SELECT l.*,p.ordinal FROM library_lessons l JOIN library_portions p ON p.order_id=l.order_id WHERE l.user_id=? AND l.order_id=?', [user, String(orderId)]);
    return r ? { sha: r.sha, tag: r.payload_sha256, ...JSON.parse(await gunzip(r.payload)) } : null;
  }
  const portion = async (user, orderId) => (await all("SELECT * FROM library_portions WHERE user_id=? AND order_id=? AND scope<>'follow'", [user, String(orderId)]))[0] || null;
  // The part that ends where this one begins.
  async function previous(user, order) {
    const r = (await rowsOf(user, order.sha)).find(x => x.lesson && !x.forced && x.text_sha === order.textSha && x.to_n === order.from.n && x.to_off === order.from.off);
    return r ? lesson(user, r.order_id) : null;
  }

  // ---- what the person sees ----
  async function speed(user) {
    const done = await all("SELECT chars,finished_at FROM library_portions WHERE user_id=? AND scope<>'follow' AND finished_at>? ORDER BY finished_at", [user, new Date(Date.parse(now()) - 7 * DAY).toISOString()]);
    if (done.length < 3) return null;
    return done.reduce((n, r) => n + r.chars, 0) / Math.max(1, (Date.parse(now()) - Date.parse(done[0].finished_at)) / DAY);
  }
  const doneChars = rows => rows.filter(isReady).reduce((n, r) => n + r.chars, 0);
  const percentOf = (c, rows) => c.scope !== 'book' ? null : c.done && !rows.some(r => !isReady(r)) ? 100 : Math.min(99, Math.floor(100 * doneChars(rows) / Math.max(1, c.chars_total)));
  // A book whose file is gone from the library stands still; the same file back again goes on by itself.
  const stateOf = (c, rows, waiting, here) => c.state === 'STOPPED' ? 'stopped' : rows.some(r => ['queued', 'taken'].includes(statusOf(r))) ? 'active'
    : waiting || (c.scope === 'book' && !c.done) ? here ? 'active' : 'stopped' : 'done';

  async function contents(user, sha) {
    const c = await courseOf(user, sha);
    if (!c) return { status: 'none', scope: null, percent: null, parts: [], skipped: [], days: null };
    const rows = await rowsOf(user, sha), requests = await all('SELECT * FROM library_page_requests WHERE user_id=? AND sha=? ORDER BY from_n', [user, sha]);
    const lib = await store.has(user) ? await store.open(user) : null, book = lib && await lib.book(sha), chapters = book ? await lib.chapters(sha) : [];
    const pdf = !book || book.format === 'pdf', status = stateOf(c, rows, requests.length > 0, !!book);
    // Pages are asked for and not cut yet: they are shown as waiting until a part covers them.
    const waiting = book && status !== 'stopped' ? requests.filter(q => gap(rows, book, { n: q.from_n, off: 0 }, { n: q.to_n + 1, off: 0 })) : [];
    const reads = rows.filter(r => r.place_at).sort((a, b) => a.place_at < b.place_at ? 1 : -1)[0];
    const rate = status === 'active' && c.scope === 'book' ? await speed(user) : null;
    let days = null;
    if (rate) {
      let left = 0;
      for (const x of await all("SELECT * FROM library_courses WHERE user_id=? AND scope='book' AND state='ACTIVE' AND done=0 AND ordered_at<=?", [user, c.ordered_at]))
        left += Math.max(0, x.chars_total - doneChars(x.sha === sha ? rows : await rowsOf(user, x.sha)));
      days = Math.max(1, Math.ceil(left / rate));
    }
    const open = rows.filter(r => !isShut(r)).map(orderStatus), toFix = rows.some(r => fixing(r) && orderStatus(r) !== 'failed');
    const look = (status === 'active' || toFix) && !open.includes('taken') ? await nextLook(Date.parse(now())) : null;
    return { status, fixing: toFix, scope: c.scope, title: c.title, author: c.author, here: !!book, rows: c.rows_total, percent: percentOf(c, rows), days, lookAt: look ? new Date(look).toISOString() : null,
      waiting: waiting.map(q => ({ from: q.from_n + 1, to: q.to_n + 1 })), reading: reads ? { orderId: reads.order_id, row: reads.place_row } : null,
      parts: rows.map((r, i) => { const s = statusOf(r); return { orderId: r.order_id, number: i + 1, status: s, chapter: chapters.filter(x => x.n <= r.from_n).at(-1)?.title || null,
        from: pdf ? r.from_n + 1 : null, to: pdf ? Math.max(r.from_n + 1, r.to_off ? r.to_n + 1 : r.to_n) : null, n: r.from_n, rows: r.rows, fixed: r.fixed || 0, progress: r.progress, forced: !!r.forced, ...(r.lesson ? { tag: r.tag, fix: fixOf(r), canFix: !!r.kept && !!book } : {}),
        ...(s === 'failed' ? { reason: reasonOf(r.last_error) } : {}) }; }),
      skipped: rows.flatMap(r => parse(r.skipped_json, []).map((s, index) => ({ s, r, index }))).filter(x => !x.s.forced)
        .map(({ s, r, index }) => ({ orderId: r.order_id, index, reason: s.reason, from: pdf ? s.lines[0].page : null, to: pdf ? s.lines.at(-1).page : null, lines: s.lines.length })) };
  }
  // `sha`: only that book, also when nothing of it is ready.
  async function books(user, sha) {
    const courses = await all(`SELECT * FROM library_courses WHERE user_id=? AND scope<>'follow'${sha ? ' AND sha=?' : ''} ORDER BY updated_at DESC`, sha ? [user, sha] : [user]);
    if (!courses.length) return [];
    const bySha = Map.groupBy(sha ? await rowsOf(user, sha) : await all(ROWS, [user]), r => r.sha), asked = new Set((await all('SELECT sha FROM library_page_requests WHERE user_id=?', [user])).map(r => r.sha));
    const lib = await store.has(user) ? await store.open(user) : null, here = new Map(lib ? (await lib.books({ ids: courses.map(c => c.sha) })).map(b => [b.sha, b]) : []);
    return courses.map(c => {
      const rows = (bySha.get(c.sha) || []).sort(byPlace), ready = rows.filter(r => r.lesson && isReady(r));
      const last = rows.filter(r => r.place_at).sort((a, b) => a.place_at < b.place_at ? 1 : -1)[0];
      // Where to go on: the part being read, or the one after it when it is read to the end.
      const on = last && last.progress >= 98 ? ready.find(r => byPlace(r, last) > 0) || last : last || ready[0];
      return { sha: c.sha, title: here.get(c.sha)?.title || c.title, titleRu: c.title, author: here.get(c.sha)?.author || c.author, authorRu: c.author, here: here.has(c.sha), scope: c.scope,
        status: stateOf(c, rows, asked.has(c.sha), here.has(c.sha)), percent: percentOf(c, rows), ready: ready.length, rows: ready.reduce((n, r) => n + (r.rows || 0), 0), failed: rows.filter(r => statusOf(r) === 'failed').length,
        reading: on ? { orderId: on.order_id, number: rows.indexOf(on) + 1, progress: on.progress } : null, opened: last?.place_at || null, updatedAt: [c.updated_at, last?.place_at || ''].sort().at(-1) };
    }).filter(b => sha || b.ready || b.status !== 'done').sort((a, b) => a.updatedAt < b.updatedAt ? 1 : -1);
  }
  // The button at the open book.
  async function state(user, sha) {
    const [b] = await books(user, sha);
    if (!b) return { kind: 'book', status: 'none' };
    const working = b.status === 'active' && (await rowsOf(user, sha)).some(r => statusOf(r) === 'taken');
    const look = b.status === 'active' && !working ? await nextLook(Date.parse(now())) : null;
    return { kind: 'book', status: b.status, scope: b.scope, percent: b.percent, ready: b.ready, failed: b.failed, reading: b.reading, working, lookAt: look ? new Date(look).toISOString() : null };
  }
  // The later reading wins whatever order the devices report in; a clock ahead of the server counts as now.
  const place = (user, orderId, about) => alone(user, () => setPlace(user, orderId, about));
  async function setPlace(user, orderId, { row, rows, at, tag } = {}) {
    if (tag && Number.isInteger(row) && row > 0) {
      // Read on a copy of an earlier edition.
      const map = await fixes.mapFrom(user, String(orderId), tag);
      if (map) { row = (map[Math.min(row, map.length) - 1] ?? 0) + 1; rows = (await portion(user, orderId)).rows; }
    }
    if (![row, rows].every(Number.isInteger) || rows < 1 || row < 0 || row > rows || !(Date.parse(at) > 0)) throw fail('PLACE_INVALID');
    const when = new Date(Math.min(Date.parse(at), Date.parse(now()))).toISOString();
    if (!(await all("SELECT 1 FROM library_portions WHERE user_id=? AND order_id=? AND scope<>'follow'", [user, String(orderId)])).length) throw fail('LESSON_NOT_FOUND');
    await run('UPDATE library_portions SET place_row=?,place_at=?,progress=MAX(progress,?) WHERE user_id=? AND order_id=? AND COALESCE(place_at,\'\')<=?',
      [row, when, Math.round(100 * row / rows), user, String(orderId), when]);
    const [r] = await all('SELECT place_row row,place_at at,progress FROM library_portions WHERE order_id=?', [String(orderId)]);
    return r;
  }

  // One book left the shelves: what is ready stays. The whole library: nothing stays.
  const forget = (user, sha) => alone(user, async () => {
    const rows = sha ? await rowsOf(user, sha) : await all(ROWS, [user]), tail = sha ? ' AND sha=?' : '', p = sha ? [user, sha] : [user];
    for (const r of rows) if (sha && fixing(r)) await fixes.drop(user, r); else if (!sha || !isReady(r)) await withdraw(user, r);
    await run('DELETE FROM library_page_requests WHERE user_id=?' + tail, p);
    if (sha) await run("UPDATE library_courses SET state='STOPPED' WHERE user_id=? AND sha=? AND scope<>'follow'", p);
    else await run("DELETE FROM library_courses WHERE user_id=? AND scope<>'follow'", p);
  });
  async function waiting(user) {
    if ((await all("SELECT 1 FROM library_portions p JOIN assistant_orders o ON o.order_id=p.order_id WHERE p.user_id=? AND p.scope<>'follow' AND o.status IN ('QUEUED','TAKEN') LIMIT 1", [user])).length) return true;
    const wished = await all(`SELECT c.sha FROM library_courses c WHERE c.user_id=? AND c.scope<>'follow' AND c.state='ACTIVE'
      AND ((c.scope='book' AND c.done=0) OR EXISTS (SELECT 1 FROM library_page_requests q WHERE q.user_id=c.user_id AND q.sha=c.sha))`, [user]);
    return wished.length > 0 && await store.has(user) && (await (await store.open(user)).books({ ids: wished.map(c => c.sha) })).length > 0;
  }

  return { inTurn: alone, askFix, dropFix, swapFix, mapFrom: fixes.mapFrom, volume, orderBook, orderPages, stop, resume, retry, force, nextFor, complete, portion, lesson, previous, termsOf, contents, state, books, place, forget, waiting };
}

module.exports = { createBookPlan, CHARS, LINES };
