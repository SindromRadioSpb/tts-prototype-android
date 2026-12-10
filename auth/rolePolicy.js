'use strict';
// Deny-by-default session gate (accounts for everyone, plan 2026-12-10 Task 1). Until accounts opened to
// everyone, a session was the owner's or a reading-group member's, so most routes never checked the
// role. The default policy 'trusted' admits exactly those two roles, so nothing changes for them; the
// new 'learner' (anyone signed in with Google) reaches a route only when it asks for 'account'.
const ROLE_POLICIES = Object.freeze({
  trusted: Object.freeze(['owner', 'member']),
  owner: Object.freeze(['owner']),
  account: Object.freeze(['owner', 'learner', 'member']),
});

function makeRequireUser({ validateSession, getSessionCookie }) {
  return async function requireUser(req, res, policy = 'trusted') {
    const roles = ROLE_POLICIES[policy];
    if (!roles) throw new Error('UNKNOWN_ROLE_POLICY: ' + policy);
    const auth = await Promise.resolve().then(() => validateSession(getSessionCookie(req))).catch(() => null);
    if (!auth) { res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' }); return null; }
    if (!roles.includes(String(auth.user && auth.user.role || '').toLowerCase())) {
      res.status(403).json({ ok: false, error: 'ROLE_FORBIDDEN' });
      return null;
    }
    return auth;
  };
}

module.exports = { ROLE_POLICIES, makeRequireUser };
