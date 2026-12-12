'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../scripts/premium/lib/cp0-test-db');
const repo = require('../db/learnerArtifactsRepo');
const { rowGlossKey } = require('../publication/glossRowKey');
const { restoreMissing } = require('../lib/assistantSyncLayer');

const key = 'assistant:ao_0123456789abcdef01234567';
const row = { order_index: 0, hebrew_plain: 'ים', russian: 'море' };
const layer = { schema: 'word-gloss-ai-layer-v1', rows: [{ order_index: 0, key: rowGlossKey(row), glosses: [{ gloss: 'море' }], mwe: [] }] };
const bundle = hints => ({ texts: [{ text_key: key, title: 'Lesson', rows: [row], word_gloss_ai_layer: hints }] });

test('an old slim device cannot erase delivered hints; a device can repair a missing layer without replacing text', async () => {
  const ctx = await T.setup('assistant-layer-sync');
  try {
    const at = '2026-10-01T00:00:00.000Z', next = '2026-10-02T00:00:00.000Z';
    const save = (uid, stamp, payload, repair = false) => repo.put(uid, 'device', { artifact_key: key, updated_at: stamp, payload, restore_assistant_layer: repair });
    const get = async uid => JSON.parse((await repo.get(uid, key)).payload_json).texts[0];
    assert.ok((await save('u1', at, bundle(layer))).stored);
    assert.ok((await save('u1', next, bundle(null))).stored);
    assert.deepEqual((await get('u1')).word_gloss_ai_layer, layer);
    await save('u2', next, bundle(null));
    const repair = { texts: [{ title: 'wrong' }], word_gloss_ai_layer: layer };
    assert.equal((await save('u2', at, repair, true)).stored, false);
    assert.ok((await save('u2', next, repair, true)).stored);
    assert.equal((await get('u2')).title, 'Lesson');
    assert.deepEqual((await get('u2')).word_gloss_ai_layer, layer);
    assert.equal((await save('u2', next, repair, true)).stored, false);
  } finally { await T.cleanup(ctx); }
});

test('carry across a confirmed translation; preserve manual edits and explicit layer removal', () => {
  const original = bundle(layer).texts[0];
  const changed = { rows: [{ ...row, russian: 'водоём' }] };
  const correction = { order_index: 0, field: 'russian', before_text: 'море', after_text: 'водоём' };
  assert.equal(restoreMissing(changed, original, layer), 0);
  assert.equal(restoreMissing(changed, original, layer, [correction, { order_index: 0, field: 'gloss', after_text: null }]), 0);
  assert.equal(restoreMissing(changed, original, layer, [correction]), 1);
  assert.equal(changed.word_gloss_ai_layer.rows[0].key, rowGlossKey(changed.rows[0]));
  changed.word_gloss_ai_layer.rows[0].glosses = [{ gloss: 'мой вариант' }];
  assert.equal(restoreMissing(changed, original, layer, [correction]), 0);
});
