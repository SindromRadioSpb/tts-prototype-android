'use strict';
// External sign-in subjects → LinguistPro users (migration 119). First sign-in creates a 'learner';
// the 'owner' role is only ever assigned by identityRepo.ensureOwnerUser (bootstrap secret).
const crypto = require('node:crypto');

const run = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const get = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r)));
const isConstraint = e => e && /SQLITE_CONSTRAINT/.test(String(e.code || e.message));
const fail = code => Object.assign(new Error(code), { code });

function createUserIdentityRepo({ db }) {
  const dbOf = () => (typeof db === 'function' ? db() : db);

  async function lookup(provider, subject) {
    return get(dbOf(), `SELECT u.id, u.role FROM user_identities i JOIN users u ON u.id = i.user_id
      WHERE i.provider = ? AND i.subject = ?`, [provider, subject]);
  }

  async function findOrCreateBySubject({ provider, subject }) {
    const found = await lookup(provider, String(subject));
    if (found) return { user: found, created: false };
    const d = dbOf(), id = 'u_' + crypto.randomBytes(16).toString('hex');
    await run(d, "INSERT INTO users (id, role) VALUES (?, 'learner')", [id]);
    try {
      await run(d, 'INSERT INTO user_identities (provider, subject, user_id) VALUES (?, ?, ?)', [provider, String(subject), id]);
    } catch (e) {
      // A concurrent first sign-in with the same subject won: drop our orphan user and use theirs.
      await run(d, 'DELETE FROM users WHERE id = ?', [id]);
      if (!isConstraint(e)) throw e;
      const winner = await lookup(provider, String(subject));
      if (!winner) throw e;
      return { user: winner, created: false };
    }
    return { user: { id, role: 'learner' }, created: true };
  }

  async function linkSubject({ userId, provider, subject }) {
    try {
      await run(dbOf(), 'INSERT INTO user_identities (provider, subject, user_id) VALUES (?, ?, ?)', [provider, String(subject), String(userId)]);
    } catch (e) {
      if (isConstraint(e)) throw fail('IDENTITY_ALREADY_LINKED');
      throw e;
    }
    return { ok: true };
  }

  async function subjectForUser(userId, provider) {
    const r = await get(dbOf(), 'SELECT subject FROM user_identities WHERE user_id = ? AND provider = ?', [String(userId), provider]);
    return r ? r.subject : null;
  }

  return { findOrCreateBySubject, linkSubject, subjectForUser };
}

module.exports = { createUserIdentityRepo };
