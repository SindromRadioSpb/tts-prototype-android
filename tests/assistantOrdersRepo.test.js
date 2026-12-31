'use strict';
// Assistant connector stage A, Task 1: the order store (spec §7.2: lease 4 h, ≤20 open, ≤1000 lines).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createOrdersRepo, LEASE_MS } = require('../assistant/ordersRepo');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));
const get = (db, s, p = []) => new Promise((res, rej) => db.get(s, p, (e, r) => e ? rej(e) : res(r)));

async function fresh() {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('ub','learner')");
  let t = Date.UTC(2026, 11, 10, 12, 0, 0);
  const clock = { now: () => new Date(t).toISOString(), add: ms => { t += ms; } };
  return { db, clock, repo: createOrdersRepo({ db, now: clock.now }) };
}
const text = n => Array.from({ length: n }, (_, i) => 'שורה ' + (i + 1)).join('\n');
const order = (n = 3) => ({ kind: 'material', inputs: [{ type: 'text', text: text(n) }], options: {}, title: 'T' });

test('lease is four hours', () => { assert.equal(LEASE_MS, 4 * 3600 * 1000); });

test('create rejects the 21st open order', async () => {
  const { repo } = await fresh();
  for (let i = 0; i < 20; i++) await repo.create('ua', order());
  await assert.rejects(repo.create('ua', order()), { code: 'OPEN_ORDERS_LIMIT' });
  await repo.create('ub', order());
});

test('create rejects more than 1000 lines and an empty text', async () => {
  const { repo } = await fresh();
  await repo.create('ua', order(1000));
  await assert.rejects(repo.create('ua', order(1001)), { code: 'ORDER_TOO_LONG' });
  await assert.rejects(repo.create('ua', { ...order(), inputs: [{ type: 'text', text: ' \n \n' }] }), { code: 'ORDER_EMPTY' });
  await assert.rejects(repo.create('ua', { ...order(), inputs: [{ type: 'image', url: 'x' }] }), { code: 'ORDER_INPUT_UNSUPPORTED' });
});

test('take leases for 4 hours; the same order comes back to resume, also after expiry', async () => {
  const { repo, clock } = await fresh();
  const o = await repo.create('ua', order());
  const first = await repo.take('ua');
  assert.equal(first.order_id, o.order_id);
  assert.equal(first.status, 'TAKEN');
  const resumed = await repo.take('ua'); assert.equal(resumed.order_id, o.order_id); assert.equal(resumed.retry, true);
  clock.add(LEASE_MS + 1);
  const again = await repo.take('ua');
  assert.equal(again.order_id, o.order_id);
  assert.equal(again.retry, true);
});

test('take never returns another user\'s order; get hides it', async () => {
  const { repo } = await fresh();
  const o = await repo.create('ua', order());
  assert.equal(await repo.take('ub'), null);
  assert.equal(await repo.get('ub', o.order_id), null);
});

test('putPart same body twice is idempotent, a different body for the same range replaces it', async () => {
  const { repo } = await fresh();
  const o = await repo.create('ua', order());
  assert.equal((await repo.putPart('ua', o.order_id, { from: 0, to: 2, body: { rows: [1] } })).stored, 'new');
  assert.equal((await repo.putPart('ua', o.order_id, { from: 0, to: 2, body: { rows: [1] } })).stored, 'same');
  assert.equal((await repo.putPart('ua', o.order_id, { from: 0, to: 2, body: { rows: [2] } })).stored, 'new');
  const parts = await repo.parts('ua', o.order_id);
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0].body, { rows: [2] });
});

test('a late part cannot recreate a cancelled order or write to a different owner', async t => {
  const { db, repo } = await fresh(); t.after(() => db.close());
  const o = await repo.create('ua', order());
  const payload = {from:0,to:2,body:{rows:[1]}};
  assert.equal((await repo.putPart('ub',o.order_id,payload)).ok,false);
  assert.equal((await repo.putPart('ua',o.order_id,payload)).ok,true);
  assert.equal(await repo.cancel('ua',o.order_id),true);
  assert.equal((await repo.putPart('ua',o.order_id,payload)).ok,false);
  assert.deepEqual(await repo.parts('ua',o.order_id),[]);
});
test('cancel works only from QUEUED/TAKEN', async () => {
  const { repo } = await fresh();
  const o = await repo.create('ua', order());
  assert.equal(await repo.cancel('ua', o.order_id), true);
  assert.equal(await repo.cancel('ua', o.order_id), false);
  assert.equal((await repo.get('ua', o.order_id)).status, 'CANCELLED');
  const p = await repo.create('ua', order());
  assert.equal(await repo.setStatus('ua', p.order_id, ['QUEUED'], 'READY', {}), true);
  assert.equal(await repo.cancel('ua', p.order_id), false);
});

test('recordFailure counts attempts and keeps the last code; events are per user', async () => {
  const { repo } = await fresh();
  const o = await repo.create('ua', order());
  assert.equal(await repo.recordFailure('ua', o.order_id, 'A'), 1);
  assert.equal(await repo.recordFailure('ua', o.order_id, 'B'), 2);
  assert.equal((await repo.get('ua', o.order_id)).last_error, 'B');
  await repo.event(o.order_id, 'ua', 'part_rejected', { code: 'B' });
  assert.ok((await repo.events('ua', o.order_id)).some(e => e.type === 'part_rejected' && e.detail.code === 'B'));
  assert.deepEqual(await repo.events('ub', o.order_id), []);
});

test('deleting the user removes orders, parts and events', async () => {
  const { db, repo } = await fresh();
  const o = await repo.create('ua', order());
  await repo.putPart('ua', o.order_id, { from: 0, to: 2, body: {} });
  await repo.event(o.order_id, 'ua', 'x', {});
  await exec(db, "DELETE FROM users WHERE id='ua'");
  for (const t of ['assistant_orders', 'assistant_order_parts', 'assistant_order_events'])
    assert.equal((await get(db, `SELECT COUNT(*) n FROM ${t}`)).n, 0, t);
});
test('title search returns only the learner’s live assistant lessons, including after a rename', async t => {
  const { db, repo } = await fresh();
  t.after(() => db.close());
  await exec(db, mig('023_learner_artifacts.sql') + mig('050_learner_artifact_meta.sql'));
  async function lesson(user, title) {
    const o = await repo.create(user, order());
    const key = 'assistant:' + o.order_id;
    await repo.setStatus(user, o.order_id, ['QUEUED'], 'READY', { result_key: key });
    await get(db, "INSERT INTO learner_artifacts(user_id,artifact_key,updated_at,payload_json) VALUES(?,?,'now','{}')", [user,key]);
    await get(db, 'INSERT INTO learner_artifact_meta(user_id,artifact_key,title,rows_count) VALUES(?,?,?,3)', [user,key,title]);
    return key;
  }
  const first = await lesson('ua','Библиотека');
  const second = await lesson('ua','Школьная библиотека');
  const foreign = await lesson('ub','Библиотека');
  const result = await repo.searchMaterials('ua','БИБЛИОТЕК');
  assert.deepEqual(new Set(result.matches.map(x => x.text_key)), new Set([first,second]));
  assert.deepEqual((await repo.searchMaterials('ub','библиотека')).matches.map(x => x.text_key), [foreign]);
  assert.equal(result.matches[0].rows_count,3);
  await get(db,"DELETE FROM learner_artifacts WHERE user_id=? AND artifact_key=?",['ua',first]);
  assert.deepEqual((await repo.searchMaterials('ua','библиотека')).matches.map(x => x.text_key), [second]);
  for (let i=0;i<5;i++) await lesson('ua','Библиотека');
  const many = await repo.searchMaterials('ua','библиотека');
  assert.equal(many.more,true);
  assert.equal(many.matches.length,5);
  assert.equal((await repo.searchMaterials('ua','%')).ok,false);
});
