'use strict';
// Accounts for everyone (plan 2026-12-10, Task 5): the owner cannot delete the owner account by
// mistake; a learner's cloud copy has a ceiling; the owner's has none.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../scripts/premium/lib/cp0-test-db');
const repo = require('../db/learnerArtifactsRepo');
const { accountDeleteRefusal, LEARNER_CLOUD_QUOTA_BYTES, cloudQuotaFor } = require('../auth/accountGuards');

test('owner cannot delete own account', () => {
  assert.deepEqual(accountDeleteRefusal({ user: { role: 'owner' } }), { status: 403, error: 'OWNER_DELETE_FORBIDDEN' });
  assert.equal(accountDeleteRefusal({ user: { role: 'learner' } }), null);
  assert.equal(accountDeleteRefusal({ user: { role: 'member' } }), null);
});

test('quota is 200 MB for learners and none for the owner', () => {
  assert.equal(LEARNER_CLOUD_QUOTA_BYTES, 200 * 1024 * 1024);
  assert.equal(cloudQuotaFor({ user: { role: 'learner' } }), LEARNER_CLOUD_QUOTA_BYTES);
  assert.equal(cloudQuotaFor({ user: { role: 'owner' } }), null);
});

// One database for the file: the migration runner applies once per process.
let ctx;
test.before(async () => { ctx = await T.setup('account-quota'); });
test.after(async () => { await T.cleanup(ctx); });

test('quota refuses overflow and counts a replaced artifact once', async () => {
  {
    const at = (s) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
    const body = (n) => JSON.stringify({ t: 'x'.repeat(n) });
    const first = await repo.put('u1', 'd1', { artifact_key: 'a', updated_at: at(1), payload: body(100) }, { quotaBytes: 300 });
    assert.equal(first.stored, true);
    assert.equal(await repo.usageBytes('u1'), Buffer.byteLength(body(100)));
    // replacing "a" with a bigger body is measured against the others only
    assert.equal((await repo.put('u1', 'd1', { artifact_key: 'a', updated_at: at(2), payload: body(250) }, { quotaBytes: 300 })).stored, true);
    const over = await repo.put('u1', 'd1', { artifact_key: 'b', updated_at: at(3), payload: body(100) }, { quotaBytes: 300 });
    assert.equal(over.ok, false);
    assert.equal(over.error, 'CLOUD_QUOTA_EXCEEDED');
    assert.equal(over.limit, 300);
    assert.ok(over.used >= 250);
    // no quota (owner) → stored
    assert.equal((await repo.put('u1', 'd1', { artifact_key: 'b', updated_at: at(4), payload: body(100) })).stored, true);
    assert.equal(await repo.usageBytes('u2'), 0);
  }
});

test('both cloud write routes pass the role quota', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server.js'), 'utf8');
  for (const call of ['learnerArtifactsRepo.put(', 'learnerArtifactsRepo.putCourseProgress(']) {
    const at = src.indexOf(call); assert.ok(at > 0, call);
    assert.match(src.slice(at, at + 400), /cloudQuotaFor\(/, call);
  }
});

// Final review I-3: course progress lives in the same table and must count against the same ceiling,
// or a learner fills the disk by writing many course ids.
test('course progress respects the quota', async () => {
  {
    const E = require('../public/js/course-evidence');
    const at = new Date(Date.now() - 60_000).toISOString();
    await repo.put('u2', 'd1', { artifact_key: 'a', updated_at: at, payload: JSON.stringify({ t: 'x'.repeat(400) }) });
    const p = E.emptyProgress('ulpan');
    const size = Buffer.byteLength(JSON.stringify(p));
    const refused = await repo.putCourseProgress('u2', 'd1', 'ulpan', p, null, { quotaBytes: 400 + size });
    assert.equal(refused.ok, false);
    assert.equal(refused.error, 'CLOUD_QUOTA_EXCEEDED');
    assert.equal((await repo.putCourseProgress('u2', 'd1', 'ulpan', p, null, { quotaBytes: 1000 + size })).ok, true);
    assert.equal((await repo.putCourseProgress('u2', 'd1', 'ulpan', p, null)).conflict, true, 'no quota (owner) still runs the usual checks');
  }
});
