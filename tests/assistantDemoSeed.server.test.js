'use strict';
// The review account starts with one ready material (spec 2026-12-11-openai-catalog-prep §2).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createOrdersRepo } = require('../assistant/ordersRepo');
const { createOrderWork } = require('../assistant/orderWork');
const { seedDemoMaterial, SAMPLE } = require('../assistant/demoSeed');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));

async function setup(consent = { ok: true }) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('u_demo_review','learner')");
  const repo = createOrdersRepo({ db });
  const puts = [];
  const work = createOrderWork({ repo, assistantName: async () => 'sample',
    artifacts: { hasConsentVersioned: async () => consent, put: async (u, d, art) => { puts.push(art); return { ok: true }; } } });
  return { repo, work, puts };
}

test('the sample is valid: every row passes and every row keeps its word glosses', async () => {
  const { repo, work, puts } = await setup();
  assert.equal(await seedDemoMaterial({ work, repo, userId: 'u_demo_review' }), 'seeded');
  const [o] = await repo.list('u_demo_review');
  assert.equal(o.status, 'READY');
  assert.equal(puts.length, 1);
  const ready = (await repo.events('u_demo_review', o.order_id, { limit: 50 })).find(e => e.type === 'ready');
  assert.equal(ready.detail.rows, SAMPLE.rows.length);
  assert.equal(ready.detail.gloss_rows, SAMPLE.rows.length);
});

test('a second sign-in does not add a second sample', async () => {
  const { repo, work } = await setup();
  await seedDemoMaterial({ work, repo, userId: 'u_demo_review' });
  assert.equal(await seedDemoMaterial({ work, repo, userId: 'u_demo_review' }), 'exists');
  assert.equal((await repo.list('u_demo_review')).length, 1);
});

test('without the cloud copy the seed fails loudly instead of leaving a half order', async () => {
  const { repo, work } = await setup({ ok: false });
  await assert.rejects(seedDemoMaterial({ work, repo, userId: 'u_demo_review' }), /CLOUD/);
  assert.equal((await repo.list('u_demo_review')).length, 0);
});
