'use strict';
// One ready material for the review account (spec 2026-12-11-openai-catalog-prep §2), built through the same
// createMaterial → submitPart → finishOrder path an assistant uses, so it is a real material, not a mock-up.
const SAMPLE = require('./demo/sample-material.json');

async function seedDemoMaterial({ work, repo, userId }) {
  if ((await repo.list(userId, { limit: 1 })).length) return 'exists';
  const rows = SAMPLE.rows;
  const made = await work.createMaterial(userId, { text: rows.map(r => r.he_plain).join('\n'), title: SAMPLE.title, tags: SAMPLE.tags,
    source: { kind: 'chat' } });
  if (!made || !made.order) throw Object.assign(new Error(String(made && made.error || 'SEED_CREATE_FAILED')), { code: made && made.error });
  const id = made.order.order_id;
  const part = await work.submitPart(userId, id, { row_from: 0, row_to: rows.length - 1, rows });
  const done = part && part.ok ? await work.finishOrder(userId, id) : part;
  if (!done || !done.ok) {
    await repo.cancel(userId, id).catch(() => {});
    throw Object.assign(new Error(String(done && done.error || 'SEED_FAILED')), { code: done && done.error });
  }
  return 'seeded';
}

module.exports = { seedDemoMaterial, SAMPLE };
