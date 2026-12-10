'use strict';
// Google ID token (OIDC) verification with node:crypto only — no client secret, no dependency.
// RS256 only; keys from Google's JWKS, cached by Cache-Control (5 min … 24 h); an unknown kid
// refetches at most once a minute (key rotation) and is otherwise a signature failure.
const crypto = require('node:crypto');

const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const SKEW_SEC = 60;
const fail = code => Object.assign(new Error(code), { code });

async function fetchGoogleJwks() {
  const r = await fetch(JWKS_URL, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error('JWKS_HTTP_' + r.status);
  const m = /max-age=(\d+)/.exec(r.headers.get('cache-control') || '');
  return { keys: (await r.json()).keys || [], maxAgeSec: m ? Number(m[1]) : 3600 };
}

function createGoogleVerifier({ clientId, fetchJwks = fetchGoogleJwks, now = Date.now }) {
  let cache = null, expiresAt = 0, lastForced = -Infinity;

  async function load(force) {
    if (!force && cache && now() < expiresAt) return cache;
    if (force) {
      if (now() - lastForced < 60_000) return cache || new Map();
      lastForced = now();
    }
    let got;
    try { got = await fetchJwks(); } catch (_) { throw fail('GOOGLE_JWKS_UNAVAILABLE'); }
    const ttl = Math.min(Math.max(Number(got.maxAgeSec) || 0, 300), 86_400) * 1000;
    cache = new Map((got.keys || []).filter(k => k && k.kid && k.kty === 'RSA').map(k => [k.kid, k]));
    expiresAt = now() + ttl;
    return cache;
  }

  async function verify(idToken, { nonce } = {}) {
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) throw fail('GOOGLE_TOKEN_MALFORMED');
    let head, claims;
    try { head = JSON.parse(Buffer.from(parts[0], 'base64url')); claims = JSON.parse(Buffer.from(parts[1], 'base64url')); }
    catch (_) { throw fail('GOOGLE_TOKEN_MALFORMED'); }
    if (!head || head.alg !== 'RS256' || !head.kid || !parts[2]) throw fail('GOOGLE_TOKEN_SIGNATURE');
    let jwk = (await load(false)).get(head.kid);
    if (!jwk) jwk = (await load(true)).get(head.kid);
    if (!jwk) throw fail('GOOGLE_TOKEN_SIGNATURE');
    let ok = false;
    try {
      const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      ok = crypto.verify('sha256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'));
    } catch (_) { ok = false; }
    if (!ok) throw fail('GOOGLE_TOKEN_SIGNATURE');
    if (!claims || typeof claims.sub !== 'string' || !claims.sub) throw fail('GOOGLE_TOKEN_MALFORMED');
    if (!ISSUERS.has(claims.iss)) throw fail('GOOGLE_TOKEN_ISSUER');
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(clientId)) throw fail('GOOGLE_TOKEN_AUDIENCE');
    const t = now() / 1000;
    if (!(Number(claims.exp) > t - SKEW_SEC)) throw fail('GOOGLE_TOKEN_EXPIRED');
    if (Number(claims.iat) > t + SKEW_SEC) throw fail('GOOGLE_TOKEN_EXPIRED');
    if (!nonce || claims.nonce !== nonce) throw fail('GOOGLE_TOKEN_NONCE');
    return { sub: claims.sub };
  }

  return { verify };
}

module.exports = { createGoogleVerifier, fetchGoogleJwks, JWKS_URL };
