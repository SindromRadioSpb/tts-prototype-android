'use strict';
// Sign-in for the ChatGPT plugin reviewer and the domain challenge (spec 2026-12-11-openai-catalog-prep §1, §3).
// The review asks for a login and a password with no codes or magic links; our accounts sign in with Google only.
// So: one fixed learner account, enabled only while the environment holds DEMO_REVIEW_LOGIN and a password of
// 16+ characters (DEMO_REVIEW_PASSWORD). Nothing about it lives in the repository.
const crypto = require('node:crypto');
const { safeReturn } = require('./googleSignInRoutes');

const DEMO_USER_ID = 'u_demo_review';
const PASSWORD_MIN = 16;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

function demoEnabled(env) {
  return !!(env && String(env.DEMO_REVIEW_LOGIN || '') && String(env.DEMO_REVIEW_PASSWORD || '').length >= PASSWORD_MIN);
}

// Compare digests, so neither the length nor the content leaks through timing.
function same(a, b) {
  const h = v => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

function mountDemoReviewLogin(app, {
  env = process.env, ensureUser, sessions, sessionTtlSec, setSessionCookie,
  cloudConsent = { ensure: async () => 'kept' }, seed = async () => 'skipped', audit = () => {},
  limiter = (req, res, next) => next(), failMax = 20, now = () => Date.now(),
}) {
  // One account, so one shared failure budget: a guesser spread over many addresses is still stopped.
  let fails = [];
  const locked = () => { const t = now(); fails = fails.filter(x => x > t - FAIL_WINDOW_MS); return fails.length >= failMax; };

  app.post('/api/auth/demo-login', limiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!demoEnabled(env)) return res.status(404).json({ ok: false, error: 'DEMO_DISABLED' });
    const origin = req.get('origin');
    if (origin) { try { if (new URL(origin).host !== req.get('host')) return res.status(403).json({ ok: false, error: 'CROSS_ORIGIN' }); } catch (_) { return res.status(403).json({ ok: false, error: 'CROSS_ORIGIN' }); } }
    if (locked()) { res.set('Retry-After', String(FAIL_WINDOW_MS / 1000)); return res.status(429).json({ ok: false, error: 'TOO_MANY_AUTH_FAILURES' }); }
    const body = req.body || {};
    const okLogin = same(String(body.login || '').trim(), String(env.DEMO_REVIEW_LOGIN));
    const okPass = same(String(body.password || ''), String(env.DEMO_REVIEW_PASSWORD));
    if (!okLogin || !okPass) {
      fails.push(now());
      audit('demo_login_failed', null, {}, req.ip);
      return res.status(401).json({ ok: false, error: 'BAD_CREDENTIALS' });
    }
    try {
      await ensureUser(DEMO_USER_ID);
      const s = await sessions.create(DEMO_USER_ID, { deviceLabel: 'Review', ip: req.ip, userAgent: req.get('user-agent') });
      setSessionCookie(req, res, s.cookieValue, sessionTtlSec);
      audit('demo_login', DEMO_USER_ID, { sessionId: s.sessionId }, req.ip);
      const cloud = await cloudConsent.ensure(DEMO_USER_ID).catch(() => 'kept');
      const sample = await seed(DEMO_USER_ID).catch(() => 'failed');
      return res.json({ ok: true, cloud, sample, return: safeReturn(body.return) });
    } catch (_) {
      if (!res.headersSent) return res.status(500).json({ ok: false, error: 'DEMO_LOGIN_FAILED' });
    }
  });
}

// https://<host>/.well-known/openai-apps-challenge → the token from the OpenAI dashboard, exactly, as plain text.
function mountAppsChallenge(app, { env = process.env } = {}) {
  app.get('/.well-known/openai-apps-challenge', (req, res) => {
    const token = String(env.OPENAI_APPS_CHALLENGE || '').trim();
    res.set('Cache-Control', 'no-store');
    if (!token) return res.status(404).type('text/plain').send('Not found');
    return res.status(200).type('text/plain').send(token);
  });
}

module.exports = { mountDemoReviewLogin, mountAppsChallenge, demoEnabled, DEMO_USER_ID, PASSWORD_MIN };
