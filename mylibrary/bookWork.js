'use strict';
// dot's side of a study book: the next portion with what is needed to do it well, its rows checked at once, the end.
const { checkPart, assemble } = require('./lessonCheck');
const FAILS_MAX = 3, BEFORE = 5;
const err = (error, extra = {}) => ({ ok: false, error, ...extra });
const words = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

function createBookWork({ plan, repo, store, originals, now = () => new Date().toISOString() }) {
  const sourceOf = o => o?.inputs?.[0]?.source?.kind === 'book' ? o.inputs[0].source : null;
  const isBook = async (user, orderId) => { const o = await repo.get(user, orderId); return !!o && (!!sourceOf(o) || String(o.result_key).startsWith('studybook:') || (o.status === 'READY' && !o.result_key)); };
  async function held(user, orderId) {
    const o = await repo.get(user, orderId);
    if (!o) return { fail: err('ORDER_NOT_FOUND') };
    if (o.status !== 'TAKEN') return { fail: err('ORDER_STATE', { status: o.status }) };
    if (!o.lease_until || o.lease_until < now()) return { fail: err('ORDER_NOT_TAKEN') };
    return { o, source: sourceOf(o) };
  }

  async function next(user, base) {
    const o = await plan.nextFor(user);
    if (!o) return { order: null };
    const book = await (await store.open(user)).book(o.sha), file = originals && await originals.state(user, o.sha), url = `${base}/${o.order_id}`;
    const a = assemble(o.lines, await repo.parts(user, o.order_id)), { missing } = a, whole = missing.length === 1 && missing[0][0] === 0 && missing[0][1] === o.lines.length - 1;
    const last = (await plan.previous(user, o))?.text.rows.slice(-BEFORE) || [], { percent, parts } = await plan.contents(user, o.sha);
    return { order: { order_id: o.order_id, title: o.title, author: book?.authorRu || book?.author || '', about: (book?.description || '').slice(0, 1000), chapter: o.chapter, forced: o.forced,
      ...(!file ? {} : file.format === 'pdf' && o.pages ? { pages: { ...o.pages, pdf: url + '/pages.pdf', images: Array.from({ length: o.pages.to - o.pages.from + 1 }, (_, i) => `${url}/pages/${o.pages.from + i}.jpg`) } }
        : file.format !== 'pdf' ? { file: url + '/file' } : {}),
      lines: o.lines.map((l, i) => ({ i, ...l })), terms: await plan.termsOf(user, o.sha), before: last.map(r => ({ he: r.hebrew_plain, ru: r.russian })),
      lease_until: o.lease_until, ...(whole || (o.fix && !missing.length) ? {} : { missing_ranges: missing }), ...(o.fix ? { fix: { ...o.fix, rows: a.made.map(given), skipped: a.skipped.map(s => ({ reason: s.reason, lines: s.lines.length })) } } : {}), book: { percent, parts_ready: parts.filter(p => p.status === 'ready').length } } };
  }

  // A row of the lesson in the form dot hands it in.
  const given = ({ src, page, kind, table: t, gloss: g, fixed }) => ({ src, page, kind, he_plain: t.hebrew_plain, ...(t.hebrew_niqqud ? { he_niqqud: t.hebrew_niqqud, translit: t.translit, translit_ru: t.translit_ru } : {}), ru: t.russian,
    ...(g ? { glosses: g.glosses.map(x => ({ gloss: x.gloss })), ...(g.mwe?.length ? { mwe: g.mwe } : {}) } : {}), ...(fixed ? { fixed } : {}) });
  // How many rows of the lesson are not as they were.
  function changes(was, is) {
    const signs = text => { const words = new Map((text.word_gloss_ai_layer?.rows || []).map(g => [g.order_index, [g.glosses, g.mwe || []]]));
      return text.rows.map((r, i) => JSON.stringify([r.hebrew_plain, r.hebrew_niqqud, r.translit, r.translit_ru, r.russian, r.translation_meta?.book, words.get(i) || null])); };
    const left = signs(was);
    let added = 0;
    for (const s of signs(is)) { const i = left.indexOf(s); if (i < 0) added++; else left.splice(i, 1); }
    return added || left.length;
  }
  // What is still to do: a line without words is half done.
  const left = a => a.missing.reduce((n, [x, y]) => n + 2 * (y - x + 1), 0) + a.withoutContext.length;
  // What has been handed in stays: a repeated order goes on from there.
  async function incomplete(user, orderId, code, extra) {
    const attempts = await repo.recordFailure(user, orderId, code);
    if (attempts >= FAILS_MAX) await repo.setStatus(user, orderId, ['TAKEN'], 'FAILED');
    return err(code, { ...extra, attempts });
  }
  async function submit(user, orderId, body) {
    const { o, source, fail } = await held(user, orderId);
    if (fail) return fail;
    if (source.forced && body?.skipped?.length) return err('ORDER_FORCED');
    const r = checkPart(source.lines, body);
    if (!r.ok) { await repo.event(o.order_id, user, 'part_rejected', { code: r.error }); return err(r.error, { detail: r.detail }); }
    const before = left(assemble(source.lines, await repo.parts(user, orderId)));
    const stored = await repo.putPart(user, orderId, { from: body.src_from, to: body.src_to, body: r.body });
    if (stored.ok === false) return err(stored.error);
    const a = assemble(source.lines, await repo.parts(user, orderId));
    // Work that moves on starts the count of failures anew.
    if (left(a) < before) await repo.setStatus(user, orderId, ['TAKEN'], 'TAKEN', { attempts: 0 });
    await repo.event(orderId, user, 'part_accepted', { from: body.src_from, to: body.src_to, rows: r.body.rows.length, skipped: r.body.skipped.length });
    return { ok: true, accepted_rows: r.body.rows.length, missing_ranges: a.missing, ...(r.context.length ? { rows_without_context: r.context } : {}) };
  }

  function termsFrom(list) {
    if (list === undefined) return { terms: [] };
    if (!Array.isArray(list) || list.length > 100) return { bad: { max: 100 } };
    const terms = [];
    for (let i = 0; i < list.length; i++) {
      const he = words(list[i]?.he, 80), ru = words(list[i]?.ru, 120);
      if (!/[א-ת]/.test(he) || !ru) return { bad: { index: i } };
      terms.push({ he, ru, kind: list[i].kind === 'name' ? 'name' : 'term' });
    }
    return { terms };
  }
  async function finish(user, orderId, { terms: given, review } = {}) {
    const before = await repo.get(user, orderId);
    if (before?.status === 'READY') return { ok: true, status: 'READY' };
    const { o, source, fail } = await held(user, orderId);
    if (fail) return fail;
    const a = assemble(source.lines, await repo.parts(user, orderId));
    if (a.missing.length) return incomplete(user, orderId, 'SOURCE_LOST', { missing_ranges: a.missing });
    if (a.withoutContext.length) return incomplete(user, orderId, 'CONTEXT_MISSING', { src: a.withoutContext });
    if (words(review?.note, 1000).length < 5) return err('REVIEW_REQUIRED');
    const { terms, bad } = termsFrom(given);
    if (bad) return err('TERM_INVALID', { detail: bad });
    const p = await plan.portion(user, orderId), at = now();
    const rows = a.rows.map((r, i) => { const { page, kind, was, unread, changed, fixed } = a.layers[i];
      return { ...r, translation_provider: 'assistant', translation_meta: { assistant_name: 'dot', order_id: orderId,
        book: { page, kind, ...(unread ? { unread } : {}), ...(changed || (fixed && !unread) ? { was } : {}), ...(fixed ? { fixed } : {}) } } }; });
    const text = { title: o.title, topic: '', level: '', tags: [], language: 'he', text_key: 'studybook:' + orderId, provider: 'assistant', updated_at: at, created_at: at,
      source_meta: { provider: 'assistant', study_book: { sha256: p.sha, order_id: orderId, chapter: source.chapter },
        knowledge: { kind: 'knowledge', library: true, sha256: p.sha, anchor: source.anchor || anchorOf(source), ...(source.endAnchor && source.endAnchor !== source.anchor ? { endAnchor: source.endAnchor } : {}),
          ...(source.format === 'pdf' ? { physical: source.lines[0].page } : {}) } },
      rows, ...(a.gloss.length ? { word_gloss_ai_layer: { schema: 'word-gloss-ai-layer-v1', rows: a.gloss } } : {}) };
    const old = await plan.lesson(user, orderId);
    if (old) text.created_at = old.text.created_at;
    const { terms_kept } = await plan.complete(user, orderId, { payload: { text }, rows: rows.length, fixed: a.fixed, skipped: a.skipped, terms, work: { source, parts: await repo.parts(user, orderId), src: a.src },
      answer: words(review.note, 1000), changed: old ? changes(old.text, text) : 0 });
    await repo.event(orderId, user, 'ready', { rows: rows.length, fixed: a.fixed, skipped: a.skipped.reduce((n, s) => n + s.lines.length, 0) });
    return { ok: true, status: 'READY', rows: rows.length, ...(terms_kept.length ? { terms_kept } : {}) };
  }
  const anchorOf = source => source.format === 'pdf' ? 'pdf:' + source.lines[0].page : null;
  return { next, submit, finish, isBook };
}

module.exports = { createBookWork };
