'use strict';
// Accounts for everyone (plan 2026-12-10 Task 5). The owner account carries the whole site (corpora,
// publication, news): "delete my account" must never erase it. Learners get a cloud ceiling; the
// owner none. 200 MB is Claude's call (owner's own state today ~45 MB inflated) — revisit on data.
const LEARNER_CLOUD_QUOTA_BYTES = 200 * 1024 * 1024;

const roleOf = auth => String(auth && auth.user && auth.user.role || '').toLowerCase();

function accountDeleteRefusal(auth) {
  return roleOf(auth) === 'owner' ? { status: 403, error: 'OWNER_DELETE_FORBIDDEN' } : null;
}

function cloudQuotaFor(auth) {
  return roleOf(auth) === 'owner' ? null : LEARNER_CLOUD_QUOTA_BYTES;
}

module.exports = { LEARNER_CLOUD_QUOTA_BYTES, accountDeleteRefusal, cloudQuotaFor };
