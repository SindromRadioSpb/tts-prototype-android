'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, response, quotation, locator } = require('./knowledge-lesson-fixture.cjs');
const { knowledgeLesson, lessonRows } = require('../assistant/knowledgeLesson');

test('only a bounded Hebrew quote with a validated, path-free version and locator is accepted', () => {
  for (const bad of [{ privateLesson: false }, { title: 'C:\\file' }, { ownerId: 'bob' }, { text: 'abcdefghi' },
    { file: 'document' }, { publish: true }, { options: { context: false } }, { knowledge: null },
    ...[{ anchor: 'pdf:5' }, { anchor: '../book' }, { physical: 5 }, { printed: 'file://book' },
      { start: -1 }, { end: 987654 }, { path: 'hidden' }, { documentId: 'file.txt' }, { sha256: 'abc' }]
      .map(patch => ({ knowledge: { ...locator, ...patch } }))]) {
    assert.equal(knowledgeLesson({ ...quotation, ...bad }, 'alice'), null);
  }
  const { printed, physical, ...other } = locator;
  for (const anchor of ['docx:7', 'epub:2:8', 'txt:11:2000', 'html:1']) {
    assert.ok(knowledgeLesson({ ...quotation, knowledge: { ...other, anchor } }, 'alice'));
  }
  const span = (anchor, endAnchor) => knowledgeLesson({ ...quotation, knowledge: { ...other, anchor, endAnchor } }, 'alice');
  const chapter = span('epub:1:10', 'epub:2:1');
  assert.equal(chapter.inputs[0].source.endAnchor, 'epub:2:1');
  assert.notEqual(chapter.options._knowledge, span('epub:1:10', 'epub:2:2').options._knowledge);
  assert.ok(span('txt:4', 'txt:4:2048'));
  for (const bad of ['html:5', 'txt:4', 'txt:3', '../book', 'txt:1:5']) assert.equal(span('txt:4', bad), null);
  assert.equal(knowledgeLesson({ ...quotation, knowledge: { ...locator, endAnchor: 'pdf:8' } }, 'alice'), null);
  const long = 'ש'.repeat(349) + '😃' + 'מ'.repeat(1000);
  const rows = lessonRows(long);
  assert.ok(rows.every(r => r.length <= 350 && r.isWellFormed()));
  assert.equal(rows.join(''), long);
});

test('session, CSRF, scoped consent, replay and cross-account isolation', async t => {
  const h = await fixture(); t.after(h.close);
  assert.equal((await h.post('guest')).status, 401);
  assert.equal((await h.post('alice', quotation, 'bad')).status, 403);
  const bob = { ...quotation, ownerId: 'bob' };
  assert.equal((await h.post('bob', bob)).error, 'CLOUD_CONSENT_REQUIRED');
  await h.grant('bob', true, 'retired-map');
  assert.equal((await h.post('bob', bob)).error, 'CLOUD_RECONSENT_REQUIRED');
  await h.grant('bob', true);
  assert.equal((await h.post('bob')).error, 'INVALID_QUOTATION');
  assert.equal((await h.post('alice', { ...quotation, public: true })).status, 400);
  const replies = await Promise.all(Array.from({ length: 8 }, () => h.post('alice')));
  assert.equal(replies.filter(r => r.status === 201).length, 1);
  const id = replies[0].order.order_id;
  assert.ok(replies.every(r => r.order.order_id === id && !r.order.inputs));
  assert.equal(await h.repo.get('bob', id), null);
  assert.equal((await h.repo.list('alice')).length, 1);
  const second = await h.post('bob', bob);
  assert.notEqual(second.order.order_id, id);
  assert.equal((await h.work.submitPart('bob', id, response)).error, 'ORDER_NOT_FOUND');
  assert.equal(await h.repo.cancel('bob', id), false);
  assert.ok(await h.repo.cancel('alice', id));
  assert.equal((await h.repo.get('alice', id)).inputs, null);
  assert.notEqual((await h.post('alice')).order.order_id, id);
  await h.grant('alice', false);
  assert.equal((await h.work.nextOrder('alice')).error, 'CLOUD_CONSENT_REQUIRED');
  const normal = await h.repo.create('alice', { inputs: [{ type: 'text', text: 'שלום' }] });
  await h.artifacts.purgeAllForUser('alice');
  assert.deepEqual((await h.repo.list('alice')).map(x => x.order_id), [normal.order_id]);
  assert.equal((await h.repo.list('bob')).length, 1);
});

test('a consent withdrawal during delivery cannot recreate a private lesson', async t => {
  const h = await fixture(); t.after(h.close);
  const { order } = await h.post('alice');
  const id = order.order_id;
  await h.work.nextOrder('alice');
  assert.ok((await h.work.submitPart('alice', id, response)).ok);
  const put = h.artifacts.put;
  t.mock.method(h.artifacts, 'put', async (...args) => {
    await h.grant('alice', false);
    return put(...args);
  });
  assert.equal((await h.work.finishOrder('alice', id)).error, 'CLOUD_CONSENT_REQUIRED');
  assert.equal(await h.artifacts.get('alice', 'assistant:' + id), undefined);
});

test('private delivery keeps the exact source on the same lesson across slim uploads and duplicate requests', async t => {
  const h = await fixture(); t.after(h.close);
  const { order } = await h.post('alice');
  const id = order.order_id;
  const { order: taken } = await h.work.nextOrder('alice');
  assert.deepEqual(taken.lines, [quotation.text]);
  assert.deepEqual(taken.options, { niqqud: true, translit: true, context: true, en: false });
  assert.ok(!JSON.stringify(taken).includes(locator.sha256));
  const plain = structuredClone(response);
  delete plain.rows[0].glosses;
  assert.ok((await h.work.submitPart('alice', id, plain)).ok);
  assert.equal((await h.work.finishOrder('alice', id)).error, 'ORDER_CONTEXT_MISSING');
  assert.ok((await h.work.submitPart('alice', id, response)).ok);
  const done = await h.work.finishOrder('alice', id);
  assert.equal(done.status, 'READY');
  assert.equal((await h.repo.get('alice', id)).inputs, null);
  assert.equal(await h.artifacts.get('bob', done.text_key), undefined);
  const get = async () => JSON.parse((await h.artifacts.get('alice', done.text_key)).payload_json).texts[0];
  const delivered = await get();
  assert.equal(delivered.text_key, 'assistant:' + id);
  assert.equal(delivered.source_meta.knowledge.anchor, 'pdf:4');
  assert.equal(delivered.source_meta.knowledge.printed, 'iii');
  assert.equal(delivered.source_meta.knowledge.sha256, locator.sha256);
  assert.equal(delivered.source_meta.public_corpus, undefined);
  assert.equal(delivered.word_gloss_ai_layer.rows.length, 1);
  assert.equal(delivered.rows[0].translit_ru, response.rows[0].translit_ru);
  const newer = new Date(Date.now() + 10000).toISOString();
  const uploaded = { ...delivered, title: 'Редакция ученика', source_meta: { provider: 'assistant' }, updated_at: newer };
  assert.ok((await h.artifacts.put('alice', 'mobile', { artifact_key: done.text_key, updated_at: newer, payload: { texts: [uploaded] } })).stored);
  assert.deepEqual((await get()).source_meta.knowledge, delivered.source_meta.knowledge);
  const again = await h.post('alice', { ...quotation, knowledge: { ...locator, documentId: locator.editionId } });
  assert.equal(again.order.text_key, done.text_key);
  assert.equal(again.reused, true);
  assert.equal((await get()).title, uploaded.title);
});

test('a lesson from the account library has a sentence in each row; earlier private lessons keep their rows', () => {
  const { orderLines } = require('../assistant/ordersRepo');
  const S = ['בבוקר ההוא יצאתי מן הבית מוקדם מן הרגיל והלכתי ברחוב הריק.', 'מוכר העיתונים עמד בפינה וחיכה בסבלנות לקונה הראשון של אותו היום!', 'לא.', 'הוא חייך אליי כאילו הכיר אותי שנים רבות, ואמר: "שלום."', 'את הספר כתב א. ב. יהושע בשנת 1977. זה היה מזמן.'];
  const input = library => [{ type: 'text', text: 'כותרת\n' + S.join(' '), source: { kind: 'knowledge', ...(library ? { library: true } : {}) } }];
  assert.deepEqual(orderLines(input(true)), ['כותרת', S[0], S[1], S[2] + ' ' + S[3], S[4]]);
  assert.deepEqual(orderLines(input(false)), ['כותרת', S.join(' ')]);
  assert.deepEqual(lessonRows('הילד הלך  אל הבית , וראה את אמו שחיכתה לו\u0001 . ', true), ['הילד הלך אל הבית, וראה את אמו שחיכתה לו.']);
  const endless = 'מילה '.repeat(400).trim(), rows = lessonRows(endless, true);
  assert.ok(rows.every(r => r.length <= 350)); assert.equal(rows.join(' '), endless);
});
