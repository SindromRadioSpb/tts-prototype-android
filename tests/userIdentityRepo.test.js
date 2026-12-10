'use strict';
// Accounts for everyone (plan 2026-12-10, Task 2): a Google subject maps to one LinguistPro user.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createUserIdentityRepo } = require('../db/userIdentityRepo');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));
const get = (db, s, p = []) => new Promise((res, rej) => db.get(s, p, (e, r) => e ? rej(e) : res(r)));

async function fresh() {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('121_user_identities.sql'));
  return { db, repo: createUserIdentityRepo({ db }) };
}

test('first sign-in creates a learner', async () => {
  const { db, repo } = await fresh();
  const out = await repo.findOrCreateBySubject({ provider: 'google', subject: 's1' });
  assert.equal(out.created, true);
  assert.equal(out.user.role, 'learner');
  const row = await get(db, 'SELECT email, display_name FROM users WHERE id=?', [out.user.id]);
  assert.equal(row.email, null);
  assert.equal(row.display_name, null);
});

test('second sign-in returns the same user', async () => {
  const { repo } = await fresh();
  const a = await repo.findOrCreateBySubject({ provider: 'google', subject: 's1' });
  const b = await repo.findOrCreateBySubject({ provider: 'google', subject: 's1' });
  assert.equal(b.created, false);
  assert.equal(b.user.id, a.user.id);
});

test('concurrent first sign-ins make one user', async () => {
  const { db, repo } = await fresh();
  const [a, b] = await Promise.all([
    repo.findOrCreateBySubject({ provider: 'google', subject: 's9' }),
    repo.findOrCreateBySubject({ provider: 'google', subject: 's9' }),
  ]);
  assert.equal(a.user.id, b.user.id);
  assert.equal((await get(db, "SELECT COUNT(*) c FROM users WHERE role='learner'")).c, 1);
});

test('link refuses a subject owned by another user', async () => {
  const { db, repo } = await fresh();
  await repo.findOrCreateBySubject({ provider: 'google', subject: 's1' });
  await exec(db, "INSERT INTO users(id, role) VALUES('u_owner','owner')");
  await assert.rejects(() => repo.linkSubject({ userId: 'u_owner', provider: 'google', subject: 's1' }), e => e.code === 'IDENTITY_ALREADY_LINKED');
});

test('owner linked keeps owner role', async () => {
  const { db, repo } = await fresh();
  await exec(db, "INSERT INTO users(id, role) VALUES('u_owner','owner')");
  assert.deepEqual(await repo.linkSubject({ userId: 'u_owner', provider: 'google', subject: 's2' }), { ok: true });
  const out = await repo.findOrCreateBySubject({ provider: 'google', subject: 's2' });
  assert.equal(out.user.id, 'u_owner');
  assert.equal(out.user.role, 'owner');
  assert.equal(await repo.subjectForUser('u_owner', 'google'), 's2');
});

test('a user links only one google account', async () => {
  const { db, repo } = await fresh();
  await exec(db, "INSERT INTO users(id, role) VALUES('u_owner','owner')");
  await repo.linkSubject({ userId: 'u_owner', provider: 'google', subject: 's2' });
  await assert.rejects(() => repo.linkSubject({ userId: 'u_owner', provider: 'google', subject: 's3' }), e => e.code === 'IDENTITY_ALREADY_LINKED');
});

test('delete cascades', async () => {
  const { db, repo } = await fresh();
  const { user } = await repo.findOrCreateBySubject({ provider: 'google', subject: 's1' });
  await exec(db, `DELETE FROM users WHERE id='${user.id}'`);
  assert.equal((await get(db, 'SELECT COUNT(*) c FROM user_identities')).c, 0);
});
