'use strict';
// Editor connector, Task 3: /mcp/editor — the owner's editorial tools behind an editor-scope bearer
// (plan docs/superpowers/plans/2026-12-11-editor-connector.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { installEditorMcp } = require('../editor/mcp');
const { createEditorTools, PHASE_A_TOOLS } = require('../editor/tools');

const PROTOCOL = '2025-11-25';
function fakes(calls) {
  const rec = (name, answer) => async (...a) => { calls.push([name, ...a]); if (answer instanceof Error) throw answer; return typeof answer === 'function' ? answer(...a) : answer; };
  return {
    harvester: { nextEdition: rec('nextEdition', { edition_id: 'ed1', slot: 'evening', retry: false, articles: 7, download: '/x' }) },
    orders: { list: rec('orders.list', [{ order_id: 'no1' }]), fail: rec('orders.fail', { order_id: 'no1', status: 'failed' }) },
    cardTranslations: { next: rec('cards.next', [{ item_key: 'na_1', fields: {} }]), submit: rec('cards.submit', [{ item_key: 'na_1', fields: { title: 'published' } }]) },
    newsRepo: { applyCorrections: rec('news.apply', { batch_id: 'b1', applied: 1, rejected: 0 }), listCorrections: rec('news.list', []),
      rollbackCorrections: rec('news.rollback', { batch_id: 'b2' }) },
    queue: { nextForDot: rec('queue.next', { job_id: 'mj1', title: 'T', duration_sec: 60, url: 'https://youtu.be/x' }), dotQuota: rec('queue.quota', { limit: 5, used: 0, left: 5 }) },
    channels: { candidates: rec('channels.candidates', [{ video_id: 'v1', title_ru: null }, { video_id: 'v2', title_ru: 'есть' }]) },
    candidateRound: rec('candidateRound', { translated: 1, picks: [], quota: { left: 5 } }),
    mediaCorrections: { apply: rec('media.apply', { batch_id: 'mb1' }), list: rec('media.list', []), rollback: rec('media.rollback', { batch_id: 'mb2' }) },
    newsTask: { meta: () => ({ version: 'nv1', updated: '2026-12-04' }), text: () => '# Задание для dot: выпуск новостей\n' },
    mediaTask: { meta: () => ({ version: 'mv1', updated: '2026-12-02' }), text: () => '# Задание для dot: видео для Медиатеки\n' },
  };
}
const ACTOR = { id: 'editor:ned_1', editor_id: 'ned_1', label: 'Claude', kind: 'editor', via: 'connection' };

async function harness({ deps } = {}) {
  const calls = [];
  const audits = [];
  const f = { ...fakes(calls), audit: (...a) => audits.push(a), ...(deps || {}) };
  const app = express();
  let base = '';
  installEditorMcp(app, {
    origin: () => base,
    oauth: { verifyBearer: async (req, opt) => (opt && opt.scope === 'editor' && req.get('authorization') === 'Bearer tok-ed'
      ? { user_id: 'uo', connection_id: 'c1', client_name: 'Claude', scope: 'editor' } : null) },
    actorFor: async p => (p.connection_id === 'c1' ? ACTOR : null),
    tools: createEditorTools(f),
  });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const post = (body, tok = 'tok-ed') => fetch(base + '/mcp/editor', { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOL, ...(tok ? { authorization: 'Bearer ' + tok } : {}) },
    body: JSON.stringify(body) });
  const read = async r => { const t = await r.text(); if (!t) return null;
    if (t.startsWith('event:')) { const p = t.split(/\r?\n\r?\n/).map(b => b.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('')).filter(Boolean); return JSON.parse(p[p.length - 1]); }
    return JSON.parse(t); };
  const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });
  const call = async (name, args, tok) => { const r = await post(rpc('tools/call', { name, arguments: args }), tok); return { status: r.status, body: await read(r) }; };
  return { base, calls, audits, post, read, rpc, call, close: () => new Promise(r => server.close(r)) };
}
const out = r => r.body.result.structuredContent;

test('no token, a bad token or an orders-scope token → 401 pointing at the editor resource metadata', async (t) => {
  const h = await harness(); t.after(h.close);
  for (const tok of [null, 'bad', 'tok-orders']) {
    const r = await h.post(h.rpc('tools/list', {}), tok);
    assert.equal(r.status, 401);
    assert.equal(r.headers.get('www-authenticate'), `Bearer resource_metadata="${h.base}/.well-known/oauth-protected-resource/mcp/editor"`);
  }
});

test('tools/list returns the phase-A tools with schemas, descriptions and hints', async (t) => {
  const h = await harness(); t.after(h.close);
  const list = await h.read(await h.post(h.rpc('tools/list', {})));
  const names = list.result.tools.map(x => x.name).sort();
  assert.deepEqual(names, [...PHASE_A_TOOLS].sort());
  for (const tool of list.result.tools) {
    assert.ok(tool.description.length > 30, tool.name); assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.annotations.openWorldHint, false);
  }
  const by = n => list.result.tools.find(x => x.name === n).annotations;
  assert.equal(by('editor_status').readOnlyHint, true);
  assert.equal(by('news_corrections_submit').destructiveHint, true);
  assert.equal(by('news_fail_order').destructiveHint, true);
  assert.match(list.result.tools.find(x => x.name === 'editor_status').description, /first/i);
});

test('editor_status sums what waits for the editor', async (t) => {
  const h = await harness(); t.after(h.close);
  const s = out(await h.call('editor_status', {}));
  assert.deepEqual(s.news.edition, { edition_id: 'ed1', slot: 'evening', retry: false });
  assert.equal(s.news.orders_open, 1);
  assert.equal(s.news.card_translations_waiting, 1);
  assert.deepEqual(s.media.job, { job_id: 'mj1', title: 'T', duration_sec: 60, retry: false });
  assert.equal(s.media.candidates_untranslated, 1);
  assert.match(s.instruction.version, /^[0-9a-f]{12}$/);
});

test('editor_instructions returns the workflow and the current dot tasks', async (t) => {
  const h = await harness(); t.after(h.close);
  const w = out(await h.call('editor_instructions', { topic: 'workflow' }));
  assert.match(w.version, /^[0-9a-f]{12}$/); assert.match(w.text, /editor_status/);
  assert.match(w.text, /best available/);
  assert.match(w.text, /личным заданиям mentor_private/);
  assert.match(w.text, /Не задерживай выпуск допущенного задания/);
  assert.match(out(await h.call('editor_instructions', { topic: 'news' })).text, /^# Задание для dot/);
  assert.equal(out(await h.call('editor_instructions', { topic: 'media' })).version, 'mv1');
  assert.equal((await h.call('editor_instructions', { topic: 'x' })).body.result.isError, true);
});

test('card translations pass through unchanged; corrections run as the connection editor', async (t) => {
  const h = await harness(); t.after(h.close);
  assert.deepEqual(out(await h.call('news_card_translations_next', { limit: 25 })).items, [{ item_key: 'na_1', fields: {} }]);
  const items = [{ item_key: 'na_1', fields: { title: { source: 'כותרת', translation: 'Заголовок' } } }];
  const sub = out(await h.call('news_card_translations_submit', { items }));
  assert.equal(sub.published, 1);
  assert.deepEqual(h.calls.find(c => c[0] === 'cards.submit')[1], { items });
  const batch = { label: 'проверка', reason: 'тест' }, targets = [{ work_id: 'na_1.or', changes: [] }];
  await h.call('news_corrections_submit', { batch, targets, idempotency_key: 'k1' });
  const apply = h.calls.find(c => c[0] === 'news.apply');
  assert.equal(apply[1], ACTOR); assert.deepEqual(apply[2], { batch, targets });
  assert.deepEqual(apply[3], { idempotencyKey: 'k1', actorLabel: 'editor:ned_1', source: 'dot' });
  await h.call('media_corrections_submit', { batch, targets: [] });
  assert.deepEqual(h.calls.find(c => c[0] === 'media.apply')[2], { editorId: 'ned_1', idempotencyKey: null });
  await h.call('news_fail_order', { order_id: 'no1', reason: 'платная статья' });
  assert.deepEqual(h.calls.find(c => c[0] === 'orders.fail').slice(1), [ACTOR, 'no1', 'платная статья']);
});

test('rollback needs a batchId or a correctionId', async (t) => {
  const h = await harness(); t.after(h.close);
  assert.equal(out(await h.call('news_corrections_rollback', {})).error, 'PUBLICATION_INPUT_INVALID');
  await h.call('news_corrections_rollback', { batchId: 'b1' });
  assert.deepEqual(h.calls.find(c => c[0] === 'news.rollback')[2], { batchId: 'b1' });
});

test('an unknown tool and a throwing service are errors, not crashes; a coded 4xx keeps its code', async (t) => {
  const boom = Object.assign(new Error('x'), { code: 'NEWS_NOT_FOUND', status: 404 });
  const h = await harness({ deps: { cardTranslations: { next: async () => { throw new Error('db down'); }, submit: async () => { throw boom; } } } });
  t.after(h.close);
  assert.equal(out(await h.call('nope', {})).error, 'UNKNOWN_TOOL');
  assert.equal(out(await h.call('news_card_translations_next', {})).error, 'SERVER_ERROR');
  assert.equal(out(await h.call('news_card_translations_submit', { items: [] })).error, 'NEWS_NOT_FOUND');
  assert.equal((await h.post(h.rpc('tools/list', {}))).status, 200);
});

// Review I2 (2026-12-11): public-content writes leave the same audit events as the REST routes, with the batch id.
test('corrections through the connector write the REST audit events with batch ids', async (t) => {
  const h = await harness(); t.after(h.close);
  await h.call('news_corrections_submit', { batch: {}, targets: [] });
  await h.call('news_corrections_rollback', { batchId: 'b1' });
  await h.call('media_corrections_submit', { batch: {}, targets: [] });
  await h.call('media_corrections_rollback', { correctionId: 'c9' });
  await h.call('news_card_translations_submit', { items: [] });
  const ev = h.audits.map(a => [a[0], a[1], a[2].batch_id, a[2].editor]);
  assert.deepEqual(ev, [
    ['news_corrections_applied', 'editor:ned_1', 'b1', 'editor:ned_1'],
    ['news_corrections_rolled_back', 'editor:ned_1', 'b2', 'editor:ned_1'],
    ['media_corrections_applied', 'editor:ned_1', 'mb1', 'editor:ned_1'],
    ['media_corrections_rolled_back', 'editor:ned_1', 'mb2', 'editor:ned_1'],
    ['news_card_translations_published', 'editor:ned_1', undefined, 'editor:ned_1'],
  ]);
});

// Review minor 1, re-graded (2026-12-11): media corrections run as the owner, so a bare key is shared with dot;
// the connector's explicit key is its editor's own.
test('a media idempotency key is scoped to the connection editor', async (t) => {
  const h = await harness(); t.after(h.close);
  await h.call('media_corrections_submit', { batch: {}, targets: [], idempotency_key: 'fix-1' });
  assert.equal(h.calls.find(c => c[0] === 'media.apply')[2].idempotencyKey, 'ned_1:fix-1');
});
