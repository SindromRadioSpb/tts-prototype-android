'use strict';
// A book becomes lessons portion by portion. One press orders the first; the next is ordered when half of the
// previous has been read, and never more than one ahead — a book that was put down stops by itself.
const { createHash } = require('node:crypto');
const { lessonRows } = require('../assistant/knowledgeLesson');
const fail = code => Object.assign(new Error(code), { code });
const digest = s => createHash('sha256').update(s).digest('hex');
const CHARS = 8000, EARLIEST = 4000, ROWS = 900, FINISHED = 90;
const HEBREW = /[א-ת]/;
const OPTIONS = { niqqud: true, translit: true, en: false, context: true };
const uuid = (sha, tail) => { const h = digest(sha + tail); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const REASONS = { ORDER_ROWS_MISSING: 'урок пришёл неполным' };
const reasonOf = v => REASONS[v] || (/[а-яё]/i.test(v || '') ? v : 'урок не получился');

function createPortions({ db, store, artifacts, repos, now = () => new Date().toISOString(), nextLook = () => null, connected = async () => false }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const paragraphs = import('../public/js/knowledge/paragraphs.mjs');

  // One step at a time for each book: two devices pressing together get one order.
  const chains = new Map();
  function alone(key, work) {
    const next = (chains.get(key) || Promise.resolve()).then(work, work);
    const kept = next.catch(() => {}).then(() => { if (chains.get(key) === kept) chains.delete(key); });
    chains.set(key, kept);
    return next;
  }

  const rowsOf = (userId, sha) => all(`SELECT p.*,o.status,o.last_error,o.lease_until,o.executor,o.result_key,
      EXISTS(SELECT 1 FROM learner_artifacts a WHERE a.user_id=p.user_id AND a.kind='text_bundle' AND a.artifact_key='assistant:'||p.order_id) here
    FROM library_portions p JOIN assistant_orders o ON o.order_id=p.order_id WHERE p.user_id=? ${sha ? 'AND p.sha=?' : ''} ORDER BY p.sha,p.ordinal`, sha ? [userId, sha] : [userId]);
  const courseOf = async (userId, sha) => (await all('SELECT * FROM library_courses WHERE user_id=? AND sha=?', [userId, sha]))[0];
  const isReady = r => r.status === 'READY' || r.status === 'RECEIVED';
  const statusOf = r => isReady(r) ? 'ready' : r.status === 'TAKEN' && r.lease_until > now() ? 'taken' : ['QUEUED', 'TAKEN'].includes(r.status) ? 'queued' : 'failed';

  // `look`: when dot next looks for orders, in milliseconds.
  function view(rows, course, look) {
    const latest = rows.at(-1);
    if (!latest) return { status: 'none' };
    const status = statusOf(latest);
    const lookAt = look && status === 'queued' && latest.executor === 'dot' ? { lookAt: new Date(look).toISOString() } : {};
    const lessons = rows.filter(r => isReady(r) && r.here);
    const lesson = lessons.find(r => r.progress < FINISHED) || lessons.at(-1);
    if (lesson) return { status: 'ready', textKey: 'assistant:' + lesson.order_id,
      ...(status !== 'ready' ? { next: status, ...lookAt, ...(status === 'failed' ? { reason: reasonOf(latest.last_error) } : {}) }
        : !latest.last && course?.state !== 'ACTIVE' ? { more: true } : {}) };
    if (status === 'ready') return { status: 'none' };      // the person has deleted the lesson
    return { status, ...lookAt, ...(status === 'failed' ? { reason: reasonOf(latest.last_error) } : {}) };
  }
  const state = async (userId, sha) => view(await rowsOf(userId, sha), await courseOf(userId, sha), await nextLook(Date.parse(now())));

  // ── the borders of a portion ──
  async function firstHebrew(lib, book, from) {
    for (let n = from; n < book.pages; n += 64)
      for (const p of await lib.pages(book.sha, n, 64)) if (!p.needsOcr && HEBREW.test(p.text)) return p.n;
    return null;
  }
  async function startOf(userId, lib, book, rows) {
    const [seen] = await all('SELECT n FROM library_positions WHERE user_id=? AND sha=?', [userId, book.sha]);
    let at;
    if (seen) {
      const n = Math.min(seen.n, book.pages - 1), chapter = (await lib.chapters(book.sha)).filter(c => c.n <= n).at(-1);
      const leaf = (await lib.leaves(book.sha)).filter(x => x <= n).at(-1) ?? n;
      at = { n: chapter ? chapter.n : leaf, off: 0 };
    } else {
      const n = await firstHebrew(lib, book, 0);
      if (n === null) throw fail('NO_HEBREW');
      at = { n, off: 0 };
    }
    // What is already a lesson is not ordered again: go on from its end.
    for (let moved = true, first = true; moved;) {
      moved = false;
      for (const r of rows) {
        const same = r.text_sha === book.textSha;
        const after = same ? at.n > r.from_n || (at.n === r.from_n && at.off >= r.from_off) : at.n >= r.from_n;
        const before = same ? at.n < r.to_n || (at.n === r.to_n && at.off < r.to_off) : at.n < r.to_n;
        if (after && before) { at = { n: r.to_n, off: same ? r.to_off : 0 }; moved = true; first = false; }
      }
      if (!moved && !first) at.next = true;
    }
    return at;
  }
  async function cut(lib, book, at) {
    let { n, off } = at;
    if (at.next || off === 0) {
      const pages = n < book.pages ? await lib.pages(book.sha, n, 1) : [];
      if (at.next && !(pages[0] && !pages[0].needsOcr && HEBREW.test(pages[0].text.slice(off)))) {
        const found = await firstHebrew(lib, book, off ? n + 1 : n);
        if (found === null) throw fail('BOOK_END');
        n = found; off = 0;
      }
    }
    const segments = [];
    let raw = '', stop = false;
    for (let from = n; from < book.pages && raw.length <= CHARS && !stop; from += 16)
      for (const p of await lib.pages(book.sha, from, 16)) {
        if (p.needsOcr) { stop = true; break; }              // nothing is guessed about an unread page
        const text = p.n === n ? p.text.slice(off) : p.text;
        if (segments.length) raw += '\n';
        segments.push({ n: p.n, at: raw.length, off: p.n === n ? off : 0, length: text.length, anchor: p.anchor, printed: p.printed, chapter: p.chapter });
        raw += text;
        if (raw.length > CHARS) { stop = true; break; }
      }
    if (!segments.length || !HEBREW.test(raw)) throw fail('NO_HEBREW');
    let text = ['pdf', 'txt'].includes(book.format) ? (await paragraphs).joinLines(raw) : raw;
    if (text.length > CHARS) text = text.slice(0, border(text, segments));
    while (lessonRows(text, true).length > ROWS) text = text.slice(0, text.lastIndexOf('\n', Math.floor(text.length * 0.8)));
    const end = segments.filter(s => s.at < text.length || (s.at === 0)).at(-1), inside = text.length - end.at;
    const to = inside >= end.length ? { n: end.n + 1, off: 0 } : { n: end.n, off: end.off + inside };
    return { from: { n, off }, to, text, first: segments[0], end, last: to.n >= book.pages };
  }
  // The end of a chapter, else of a paragraph, else of a sentence, else a space.
  function border(text, segments) {
    const chapters = segments.filter((s, i) => i && s.chapter && s.chapter !== segments[i - 1].chapter && s.at > EARLIEST && s.at <= CHARS + 1);
    if (chapters.length) return chapters.at(-1).at - 1;
    const head = text.slice(0, CHARS + 1), paragraph = head.lastIndexOf('\n');
    if (paragraph >= EARLIEST) return paragraph;
    const sentence = [...head.matchAll(/[.?!׃:]["'״׳”)\]]*(?=\s)/g)].map(m => m.index + m[0].length).filter(i => i <= CHARS).at(-1) || 0;
    if (sentence >= EARLIEST) return sentence;
    const space = head.lastIndexOf(' ');
    return space >= EARLIEST ? space : /[\ud800-\udbff]/.test(text[CHARS - 1]) ? CHARS - 1 : CHARS;
  }

  function lesson(book, part) {
    const { first, end, text } = part, pdf = book.format === 'pdf';
    const source = { kind: 'knowledge', library: true, documentId: uuid(book.sha, 'document'), editionId: uuid(book.sha, 'edition'), sha256: book.sha,
      anchor: first.anchor, ...(end.anchor !== first.anchor ? { endAnchor: end.anchor } : {}), start: part.from.off, end: part.from.off + text.length,
      ...(pdf ? { physical: first.n + 1, ...(first.printed && /^[\p{L}\p{M}\p{N} .-]{1,32}$/u.test(first.printed) ? { printed: first.printed } : {}) } : {}), excerptSha256: digest(text) };
    const key = digest(JSON.stringify([source.sha256, source.anchor, source.start, source.end, source.excerptSha256, ...(source.endAnchor ? [source.endAnchor] : [])]));
    const where = pdf ? (first.n === end.n ? `, с. ${first.n + 1}` : `, с. ${first.n + 1}–${end.n + 1}`) : first.chapter ? ` · ${first.chapter.trim().slice(0, 40)}` : '';
    const name = (book.titleRu || book.title).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069/\\]/gu, ' ').trim();
    return { title: name.slice(0, 118 - where.length) + where, inputs: [{ type: 'text', text, source }], options: { ...OPTIONS, _knowledge: key } };
  }

  async function next(userId, sha, executor) {
    const lib = await store.has(userId) ? await store.open(userId) : null, book = lib && await lib.book(sha);
    if (!book) throw fail('BOOK_NOT_FOUND');
    const rows = await rowsOf(userId, sha), latest = rows.at(-1);
    const at = latest && rows.some(r => r.here) && isReady(latest)
      ? { n: latest.to_n, off: latest.text_sha === book.textSha ? latest.to_off : 0, next: true } : await startOf(userId, lib, book, rows.filter(r => r.here || !isReady(r)));
    if (at.n >= book.pages) throw fail('BOOK_END');
    const part = await cut(lib, book, at), order = lesson(book, part);
    const [grant] = await all("SELECT id FROM consent_records WHERE user_id=? AND consent_key='cloud_texts' ORDER BY created_at DESC,id DESC LIMIT 1", [userId]);
    let made;
    try {
      // The same text finds its earlier order; when that lesson has been deleted by the person, a new one is made.
      for (let key = order.options._knowledge; ;) {
        made = await repos[executor].create(userId, { ...order, options: { ...order.options, _knowledge: key }, knowledgeGrant: grant?.id || 'none' });
        if (!made.reused || !rows.some(r => r.order_id === made.order_id && isReady(r) && !r.here)) break;
        key = digest(key + made.order_id);
      }
    }
    catch (e) { throw e.code === 'OPEN_ORDERS_LIMIT' ? fail('QUEUE_FULL') : e; }
    // A crash between the two writes heals itself: the same text finds the same order again.
    await run(`INSERT OR IGNORE INTO library_portions(user_id,sha,ordinal,order_id,text_sha,from_n,from_off,to_n,to_off,chars,last,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      [userId, sha, (latest?.ordinal ?? -1) + 1, made.order_id, book.textSha, part.from.n, part.from.off, part.to.n, part.to.off, part.text.length, Number(part.last), now()]);
    await run(`INSERT INTO library_courses(user_id,sha,state,executor,title,author,updated_at) VALUES(?,?,'ACTIVE',?,?,?,?)
      ON CONFLICT(user_id,sha) DO UPDATE SET state='ACTIVE',executor=excluded.executor,title=excluded.title,author=excluded.author,updated_at=excluded.updated_at`,
      [userId, sha, executor, book.titleRu || book.title, book.authorRu || book.author, now()]);
  }

  async function order(user, sha) {
    return alone(user.id + sha, async () => {
      if (!(await artifacts.hasConsentVersioned(user.id))?.ok) throw fail('CLOUD_CONSENT_REQUIRED');
      if (!(await store.has(user.id) && await (await store.open(user.id)).book(String(sha)))) throw fail('BOOK_NOT_FOUND');
      const latest = (await rowsOf(user.id, sha)).at(-1), status = latest && statusOf(latest);
      if (status === 'failed') { await again(user.id, latest); return state(user.id, sha); }
      if (status === 'queued' || status === 'taken') return state(user.id, sha);
      const executor = user.role === 'owner' ? 'dot' : 'assistant';
      if (executor === 'assistant' && !await connected(user.id)) throw fail('NO_CONNECTION');
      await next(user.id, sha, executor);
      return state(user.id, sha);
    });
  }
  async function again(userId, row) {
    if (!await repos[row.executor].retry(userId, row.order_id)) throw fail('ORDER_STATE');
    await run("UPDATE library_courses SET state='ACTIVE' WHERE user_id=? AND sha=?", [userId, row.sha]);
  }
  const retry = (userId, sha) => alone(userId + sha, async () => {
    const latest = (await rowsOf(userId, sha)).at(-1);
    if (latest && statusOf(latest) === 'failed') await again(userId, latest);
    return state(userId, sha);
  });
  const cancel = (userId, sha) => alone(userId + sha, async () => {
    const latest = (await rowsOf(userId, sha)).at(-1), status = latest && statusOf(latest);
    if (status === 'taken') throw fail('ORDER_TAKEN');
    if (status === 'queued') {
      const from = latest.status, repo = repos[latest.executor];
      if (!await repo.setStatus(userId, latest.order_id, [from], 'CANCELLED', { inputs_json: null })) throw fail('ORDER_TAKEN');
      await repo.dropParts(userId, latest.order_id);
    }
    if (status === 'queued' || status === 'failed') await run('DELETE FROM library_portions WHERE order_id=?', [latest.order_id]);
    await run("UPDATE library_courses SET state='STOPPED',updated_at=? WHERE user_id=? AND sha=?", [now(), userId, sha]);
    return state(userId, sha);
  });

  // Quiet continuation: whatever stops it (a full queue, the end of the book) is not the reader's concern now.
  async function goOn(userId, sha, isHalf) {
    const course = await courseOf(userId, sha);
    if (course?.state !== 'ACTIVE') return;
    await alone(userId + sha, async () => {
      const latest = (await rowsOf(userId, sha)).at(-1);
      if (!latest || !isReady(latest) || latest.last || !await isHalf(latest)) return;
      try { await next(userId, sha, course.executor); }
      catch (e) {
        if (e.code === 'BOOK_END') await run('UPDATE library_portions SET last=1 WHERE order_id=?', [latest.order_id]);
        else if (!['QUEUE_FULL', 'BOOK_NOT_FOUND', 'NO_HEBREW', 'CLOUD_CONSENT_REQUIRED'].includes(e.code)) throw e;
      }
    });
  }
  const advance = (userId, sha, place) => goOn(userId, sha, async row => {
    if (place.n < row.from_n || (place.n === row.from_n && place.offset < row.from_off)) return false;
    if (place.n >= row.to_n && !(place.n === row.to_n && place.offset < row.to_off)) return true;
    const lib = await store.open(userId);
    let read = -row.from_off;
    for (const p of await lib.pages(sha, row.from_n, place.n - row.from_n)) read += p.text.length + 1;
    return read + place.offset >= row.chars / 2;
  });
  async function progress(userId, orderId, { row, rows } = {}) {
    if (!Number.isInteger(row) || !Number.isInteger(rows) || rows < 1 || row < 0 || row > rows) throw fail('PLACE_INVALID');
    const [p] = await all('SELECT * FROM library_portions WHERE user_id=? AND order_id=?', [userId, String(orderId)]);
    if (!p) throw fail('LESSON_NOT_FOUND');
    const percent = Math.round(100 * row / rows);
    await run('UPDATE library_portions SET progress=MAX(progress,?) WHERE order_id=?', [percent, p.order_id]);
    if (percent >= 50) await goOn(userId, p.sha, async latest => latest.order_id === p.order_id);
  }

  // «Учебные» on the home screen: also a book whose file has left the shelves.
  async function lessons(userId) {
    const courses = await all('SELECT * FROM library_courses WHERE user_id=? ORDER BY updated_at DESC', [userId]);
    if (!courses.length) return [];
    const bySha = Map.groupBy(await rowsOf(userId), r => r.sha), lib = await store.has(userId) ? await store.open(userId) : null;
    const look = await nextLook(Date.parse(now()));
    const here = new Map(lib ? (await lib.books({ ids: courses.map(c => c.sha) })).map(b => [b.sha, b]) : []);
    return courses.map(c => ({ sha: c.sha, title: here.get(c.sha)?.title || c.title, author: here.get(c.sha)?.author || c.author, here: here.has(c.sha), ...view(bySha.get(c.sha) || [], c, look) })).filter(x => x.status !== 'none');
  }

  // The library is being removed: texts waiting in orders go with it, finished lessons stay materials of their own.
  async function forget(userId) {
    const rows = await rowsOf(userId);
    for (const r of rows) if (['QUEUED', 'TAKEN', 'FAILED', 'DECLINED'].includes(r.status)) {
      await repos[r.executor].setStatus(userId, r.order_id, [r.status], 'CANCELLED', { inputs_json: null });
      await repos[r.executor].dropParts(userId, r.order_id);
      await run('DELETE FROM library_portions WHERE order_id=?', [r.order_id]);
    }
    await run('DELETE FROM library_courses WHERE user_id=?', [userId]);
  }

  return { order, state, cancel, retry, advance, progress, lessons, forget };
}

module.exports = { createPortions };
