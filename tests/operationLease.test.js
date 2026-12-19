'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
test('read-only CTEs do not broadcast writes; CTE writes and mixed SQL still invalidate', async () => {
  const { sqlMayWrite } = await import('../public/db/operation-lease.js');
  for (const sql of ["WITH a AS (SELECT 'DELETE; )') SELECT * FROM a", 'WITH RECURSIVE a(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM a WHERE x<3) SELECT * FROM a',
    'WITH "update" AS (SELECT 1), b AS (SELECT 2) SELECT * FROM b', '-- UPDATE texts\nSELECT 1;', '/* UPDATE texts */ SELECT 1; SELECT 2']) assert.equal(sqlMayWrite(sql), false, sql);
  for (const sql of ['WITH a AS (SELECT 1) DELETE FROM texts', 'WITH a AS (SELECT 1) UPDATE texts SET title=1', 'WITH a AS (SELECT 1) INSERT INTO texts SELECT * FROM a',
    'SELECT 1; DELETE FROM texts', 'CREATE TABLE example(id)', 'WITH broken AS (SELECT 1']) assert.equal(sqlMayWrite(sql), true, sql);
  const {lease,events}=await fixture();
  await lease.run(()=>lease.ensureOpen(),{sql:'WITH rows AS (SELECT 1) SELECT * FROM rows'});
  assert.equal(events.includes('commit-notification'),false);
});
async function fixture(options = {}) {
  const { OperationLease } = await import('../public/db/operation-lease.js');
  let tail = Promise.resolve(), physical = 0, transaction = false;
  const events = [];
  const locks = { request(name, { signal }, callback) {
    const request = tail.then(() => {
      if (signal.aborted) throw new Error('aborted');
      events.push('acquire');
      return callback().then(() => events.push('release'));
    });
    tail = request.catch(() => {}); return request;
  } };
  const lease = new OperationLease({ locks, lockName: 'fixture',
    open: async () => { physical++; assert.equal(physical, 1); events.push('open'); },
    close: async () => { if (physical) { events.push('close'); physical--; } },
    inTransaction: () => transaction,
    rollback: async () => { transaction = false; events.push('rollback'); },
    onCommit: () => events.push('commit-notification'), ...options,
  });
  return { lease, events, tx: value => { transaction = value; } };
}
test('serializes asynchronous calls and closes resources before releasing lock/reply', async () => {
  const { lease, events } = await fixture();
  await Promise.all([1, 2, 3].map(n => lease.run(async () => {
    await lease.ensureOpen(); events.push(`start${n}`); await delay(2); events.push(`end${n}`);
  })));
  assert.deepEqual(events, [1, 2, 3].flatMap(n => ['acquire', 'open', `start${n}`, `end${n}`, 'close', 'release']));
});
test('holds physical lease across transaction awaits and notifies only after commit', async () => {
  const { lease, events, tx } = await fixture();
  await lease.run(async () => { await lease.ensureOpen(); tx(true); }, { sql: 'BEGIN' });
  await lease.run(async () => {}, { sql: 'INSERT INTO fixture VALUES (1)' });
  assert.deepEqual(events, ['acquire', 'open']);
  await lease.run(async () => { tx(false); }, { sql: 'COMMIT' });
  assert.deepEqual(events, ['acquire', 'open', 'close', 'release', 'commit-notification']);
});
test('abandoned transaction rolls back; late continuation cannot become an autocommit write', async () => {
  const { lease, events, tx } = await fixture({ transactionIdleMs: 10 });
  await lease.run(async () => { await lease.ensureOpen(); tx(true); }, { sql: 'BEGIN' });
  await delay(25);
  let executed = false;
  await assert.rejects(lease.run(async () => { executed = true; }, { sql: 'INSERT INTO fixture VALUES (1)' }), { code: 'DB_TRANSACTION_ABORTED' });
  assert.equal(executed, false);
  assert.ok(events.includes('rollback'));
  await lease.run(() => lease.close(), { reset: true });
  await lease.run(() => lease.ensureOpen());
});
test('ordinary SQL error does not poison the queue or retain idle ownership', async () => {
  const { lease, events } = await fixture();
  await assert.rejects(lease.run(async () => { await lease.ensureOpen(); throw new Error('constraint'); }), /constraint/);
  await lease.run(() => lease.ensureOpen());
  assert.equal(events.filter(e => e === 'release').length, 2);
});
test('resuming a frozen worker checks elapsed time before a delayed write even if timers never fired', async () => {
  let clock = 100;
  const { lease, tx } = await fixture({ transactionIdleMs: 30000, now: () => clock });
  await lease.run(async () => { await lease.ensureOpen(); tx(true); }, { sql: 'BEGIN' });
  clock += 60000;
  let written = false;
  await assert.rejects(lease.run(async () => { written = true; }), { code: 'DB_TRANSACTION_ABORTED' });
  assert.equal(written, false);
});
test('missing Web Locks never permits uncoordinated physical access', async () => {
  const { lease, events } = await fixture({ locks: undefined });
  await assert.rejects(lease.run(() => lease.ensureOpen()), { code: 'DB_COORDINATION_UNSUPPORTED' });
  assert.deepEqual(events, []);
});

test('browser rejection is not mislabeled as a lock-wait timeout', async () => {
  const cause = new DOMException('Access denied', 'SecurityError');
  const { lease, events } = await fixture({ locks: { request: () => Promise.reject(cause) } });
  await assert.rejects(lease.run(() => lease.ensureOpen()), error => {
    assert.equal(error.code, 'DB_LOCK_REQUEST_FAILED');
    assert.equal(error.browserError, 'SecurityError');
    assert.equal(error.cause, cause);
    return true;
  });
  assert.equal(events.includes('open'), false);
});

test('native VFS coordination does not acquire the OPFS ownership lock', async () => {
  const { lease, events, tx } = await fixture({ requiresExternalLock: () => false,
    locks: { request() { throw new Error('must not request OPFS ownership'); } } });
  await lease.run(async () => { await lease.ensureOpen(); tx(true); }, { sql: 'BEGIN' });
  await lease.run(async () => { tx(false); }, { sql: 'COMMIT' });
  assert.deepEqual(events, ['open', 'close']);
});

test('native VFS still requires browser locking support', async () => {
  const { lease, events } = await fixture({ requiresExternalLock: () => false, locks: undefined });
  await assert.rejects(lease.run(() => lease.ensureOpen()), { code: 'DB_COORDINATION_UNSUPPORTED' });
  assert.deepEqual(events, []);
});

test('IDB keeps one connection across reads and commits, then closes explicitly', async () => {
  const { lease, events, tx } = await fixture({ requiresExternalLock: () => false, keepConnectionOpen: () => true });
  for (let i = 0; i < 100; i++) await lease.run(() => lease.ensureOpen(), { sql: 'SELECT 1' });
  assert.deepEqual(events, ['open']);
  await lease.run(async () => { tx(true); }, { sql: 'BEGIN' });
  await lease.run(async () => {}, { sql: 'INSERT INTO fixture VALUES (1)' });
  await lease.run(async () => { tx(false); }, { sql: 'COMMIT' });
  await lease.run(() => lease.ensureOpen(), { sql: 'SELECT 1' });
  assert.deepEqual(events, ['open', 'commit-notification']);
  await lease.run(() => lease.close(), { reset: true });
  assert.deepEqual(events, ['open', 'commit-notification', 'close']);
  await lease.run(() => lease.ensureOpen());
  assert.equal(events.filter(e => e === 'open').length, 2);
  await lease.close();
});

test('first selection releases OPFS selection lease after choosing persistent IDB', async () => {
  const { lease, events } = await fixture({ keepConnectionOpen: () => true });
  await lease.run(() => lease.ensureOpen());
  assert.deepEqual(events, ['acquire', 'open', 'release']);
  assert.equal(lease.opened, true);
  await lease.close();
});

test('only an expired acquisition deadline is a lock-wait timeout', async () => {
  const { lease } = await fixture({ waitMs: 5, locks: { request: (_name, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))) } });
  await assert.rejects(lease.run(() => lease.ensureOpen()), { code: 'DB_LOCK_WAIT_TIMEOUT' });
});
test('failed physical cleanup retains exclusion and blocks subsequent writes', async () => {
  let broken = true;
  const cause = new DOMException('fixture close failure', 'InvalidStateError');
  const { lease, events } = await fixture({ close: async () => { if (broken) throw cause; } });
  await assert.rejects(lease.run(() => lease.ensureOpen()), error => error.code === 'DB_STORAGE_CLOSE_FAILED' && error.cause === cause);
  assert.equal(cause.code, 11, 'the native DOMException is not overwritten');
  assert.equal(events.includes('release'), false);
  let written = false;
  await assert.rejects(lease.run(async () => { written = true; }), { code: 'DB_TRANSACTION_ABORTED' });
  assert.equal(written, false);
  broken = false;
  await lease.run(() => lease.close(), { reset: true });
  assert.equal(events.includes('release'), true);
});

for (const external of [true, false]) test(`failed open stops queued SQL until explicit retry (external=${external})`, async () => {
  const failure = Object.assign(new Error('fixture open failure'), { code: 'DB_LOCK_WAIT_TIMEOUT' });
  let attempts = 0, writes = 0, broken = true;
  const { lease } = await fixture({ requiresExternalLock: () => external,
    open: async () => { attempts++; if (broken) throw failure; } });
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => lease.run(async () => {
    await lease.ensureOpen(); writes++;
  })));
  assert.equal(attempts, 1, 'queued callers must not each retry the failed open');
  assert.equal(writes, 0);
  for (const result of results) assert.equal(result.reason, failure);
  await lease.run(() => lease.close(), { reset: true });
  await assert.rejects(lease.run(() => lease.ensureOpen()), error => error === failure,
    'lifecycle close is not permission for background SQL to retry');
  broken = false;
  await lease.run(() => lease.ensureOpen(), { retryOpen: true });
  assert.equal(attempts, 2);
});
