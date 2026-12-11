'use strict';
// Sign in with Google (accounts for everyone, plan 2026-12-10 Task 4).
// Full-page redirect, OIDC implicit flow: response_type=id_token, response_mode=fragment. The app pages
// send COOP same-origin, so Google's popup/iframe button cannot work here; a redirect needs no client
// secret either. Google returns to /api/auth/google/callback with the token in the URL fragment; that
// static page posts it same-origin to /api/auth/google/finish, where the Lax state cookie is present.
const crypto = require('node:crypto');
const path = require('node:path');

const STATE_COOKIE = 'lp_g_state';
const STATE_TTL_SEC = 600;
const DEFAULT_RETURN = '/library.html#cloud';
const LEARNER_SESSION_CAP = 10;
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

const rnd = () => crypto.randomBytes(32).toString('base64url');
const fail = (res, status, error) => res.status(status).json({ ok: false, error });

// Only a same-origin path: "/x…", never "//host", "/\host", a scheme, or control characters.
function safeReturn(value) {
  const v = String(value || '');
  if (!v || v.length > 200 || v[0] !== '/' || v[1] === '/' || v[1] === '\\') return DEFAULT_RETURN;
  if (!/^[A-Za-z0-9/_.\-#?=&%~]+$/.test(v)) return DEFAULT_RETURN;
  return v;
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return '';
}

function sameText(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function mountGoogleSignIn(app, {
  clientId, redirectUri, verifier, identities, sessions, sessionTtlSec, setSessionCookie, readSession,
  audit = () => {}, limiter = (req, res, next) => next(), demoEnabled = () => false,
  cloudConsent = { ensure: async () => 'kept' },
  returnHtmlPath = path.join(__dirname, '..', 'public', 'auth-google-return.html'),
}) {
  const secure = req => req.secure || req.get('x-forwarded-proto') === 'https';
  // A replayed cookie must not log in twice: remember consumed states until they expire anyway.
  const usedStates = new Map();
  const consume = (state) => {
    const now = Date.now();
    for (const [k, exp] of usedStates) if (exp < now) usedStates.delete(k);
    if (usedStates.has(state)) return false;
    usedStates.set(state, now + STATE_TTL_SEC * 1000);
    return true;
  };
  const setState = (req, res, value, maxAge) => res.append('Set-Cookie',
    `${STATE_COOKIE}=${value}; Path=/api/auth/google; HttpOnly; SameSite=Lax${secure(req) ? '; Secure' : ''}; Max-Age=${maxAge}`);

  app.get('/api/auth/providers', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    let linked = false;
    try { const s = await readSession(req); if (s) linked = !!(await identities.subjectForUser(s.user.id, 'google')); } catch (_) {}
    return res.json({ ok: true, google: { enabled: !!clientId, linked }, demo: { enabled: !!demoEnabled() } });
  });

  app.get('/api/auth/google/start', limiter, (req, res) => {
    let uri;
    try { uri = redirectUri(req); } catch (_) { return fail(res, 400, 'GOOGLE_HOST_UNSUPPORTED'); }
    const mode = req.query.mode === 'link' ? 'link' : 'login';
    const state = rnd(), nonce = rnd();
    const back = Buffer.from(safeReturn(req.query.return)).toString('base64url');
    setState(req, res, [state, nonce, mode, back].join('.'), STATE_TTL_SEC);
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: uri, response_type: 'id_token', response_mode: 'fragment',
      scope: 'openid', state, nonce, prompt: 'select_account' });
    res.set('Cache-Control', 'no-store');
    return res.redirect(302, AUTH_URL + '?' + q.toString());
  });

  app.get('/api/auth/google/callback', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    return res.sendFile(returnHtmlPath);
  });

  app.post('/api/auth/google/finish', limiter, (req, res) => finish(req, res).catch(() => {
    if (!res.headersSent) fail(res, 500, 'GOOGLE_SIGNIN_FAILED');
  }));

  async function finish(req, res) {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin) { try { if (new URL(origin).host !== req.get('host')) return fail(res, 403, 'CROSS_ORIGIN'); } catch (_) { return fail(res, 403, 'CROSS_ORIGIN'); } }
    const raw = readCookie(req, STATE_COOKIE);
    setState(req, res, '', 0);   // single use, whatever happens next
    const [state, nonce, mode, back] = raw.split('.');
    const body = req.body || {};
    if (!raw || !state || !nonce || !sameText(state, body.state) || !consume(state)) return fail(res, 400, 'GOOGLE_STATE_MISMATCH');
    const ret = safeReturn(Buffer.from(String(back || ''), 'base64url').toString());
    let sub;
    try { ({ sub } = await verifier.verify(String(body.id_token || ''), { nonce })); }
    catch (e) { audit('google_signin_failed', null, { code: String(e.code || 'GOOGLE_TOKEN_INVALID') }, req.ip); return fail(res, 401, String(e.code || 'GOOGLE_TOKEN_INVALID')); }

    if (mode === 'link') {
      const current = await readSession(req);
      if (!current) return fail(res, 401, 'GOOGLE_LINK_NEEDS_SESSION');
      try { await identities.linkSubject({ userId: current.user.id, provider: 'google', subject: sub }); }
      catch (e) { if (e.code === 'IDENTITY_ALREADY_LINKED') return fail(res, 409, 'IDENTITY_ALREADY_LINKED'); throw e; }
      audit('google_linked', current.user.id, {}, req.ip);
      const cloud = await cloudConsent.ensure(current.user.id).catch(() => 'kept');
      return res.json({ ok: true, linked: true, cloud, return: ret });
    }

    const { user, created } = await identities.findOrCreateBySubject({ provider: 'google', subject: sub });
    const s = await sessions.create(user.id, { deviceLabel: 'Google', ip: req.ip, userAgent: req.get('user-agent') });
    setSessionCookie(req, res, s.cookieValue, sessionTtlSec);
    if (user.role !== 'owner') {
      const now = Date.now();
      const live = (await sessions.list(user.id)).filter(x => !x.revoked_at && Date.parse(x.expires_at) > now)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      for (const old of live.slice(0, Math.max(0, live.length - LEARNER_SESSION_CAP))) await sessions.revoke(user.id, old.id);
    }
    audit(created ? 'google_signup' : 'google_login', user.id, { sessionId: s.sessionId }, req.ip);
    const cloud = await cloudConsent.ensure(user.id).catch(() => 'kept');
    return res.json({ ok: true, created, cloud, return: ret });
  }
}

module.exports = { mountGoogleSignIn, safeReturn, DEFAULT_RETURN, LEARNER_SESSION_CAP };
