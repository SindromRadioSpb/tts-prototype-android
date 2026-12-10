'use strict';
// Accounts for everyone (plan 2026-12-10, Task 3): Google ID token verification with node:crypto only.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createGoogleVerifier } = require('../auth/googleIdToken');

const CLIENT = 'cid.apps.googleusercontent.com';
const NOW = 1_800_000_000_000;
const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const key1 = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const key2 = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = (k, kid) => ({ ...k.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' });

function sign(claims, { kid = 'k1', key = key1, alg = 'RS256' } = {}) {
  const head = b64({ alg, kid, typ: 'JWT' }), body = b64(claims);
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), key.privateKey).toString('base64url');
  return head + '.' + body + '.' + sig;
}
const claims = (over = {}) => ({ iss: 'https://accounts.google.com', aud: CLIENT, sub: '123', iat: NOW / 1000 - 10, exp: NOW / 1000 + 3600, nonce: 'n1', ...over });
function verifier(keys = [jwk(key1, 'k1')]) {
  const calls = { n: 0 };
  const fetchJwks = async () => { calls.n++; return { keys, maxAgeSec: 3600 }; };
  return { v: createGoogleVerifier({ clientId: CLIENT, fetchJwks, now: () => NOW }), calls };
}
const code = c => e => e.code === c;

test('valid token yields sub', async () => {
  assert.deepEqual(await verifier().v.verify(sign(claims()), { nonce: 'n1' }), { sub: '123' });
});

test('accepts bare issuer accounts.google.com', async () => {
  assert.equal((await verifier().v.verify(sign(claims({ iss: 'accounts.google.com' })), { nonce: 'n1' })).sub, '123');
});

test('refuses with a precise code', async () => {
  const { v } = verifier();
  await assert.rejects(v.verify(sign(claims({ aud: 'other' })), { nonce: 'n1' }), code('GOOGLE_TOKEN_AUDIENCE'));
  await assert.rejects(v.verify(sign(claims({ iss: 'https://evil' })), { nonce: 'n1' }), code('GOOGLE_TOKEN_ISSUER'));
  await assert.rejects(v.verify(sign(claims({ exp: NOW / 1000 - 61 })), { nonce: 'n1' }), code('GOOGLE_TOKEN_EXPIRED'));
  await assert.rejects(v.verify(sign(claims({ nonce: 'other' })), { nonce: 'n1' }), code('GOOGLE_TOKEN_NONCE'));
  await assert.rejects(v.verify(sign(claims(), { key: key2 }), { nonce: 'n1' }), code('GOOGLE_TOKEN_SIGNATURE'));
  await assert.rejects(v.verify(sign(claims(), { alg: 'HS256' }), { nonce: 'n1' }), code('GOOGLE_TOKEN_SIGNATURE'));
  const none = b64({ alg: 'none', kid: 'k1' }) + '.' + b64(claims()) + '.';
  await assert.rejects(v.verify(none, { nonce: 'n1' }), code('GOOGLE_TOKEN_SIGNATURE'));
  await assert.rejects(v.verify('not-a-jwt', { nonce: 'n1' }), code('GOOGLE_TOKEN_MALFORMED'));
  await assert.rejects(v.verify(sign(claims({ sub: '' })), { nonce: 'n1' }), code('GOOGLE_TOKEN_MALFORMED'));
});

test('unknown kid refetches once then refuses', async () => {
  const { v, calls } = verifier();
  await v.verify(sign(claims()), { nonce: 'n1' });
  await assert.rejects(v.verify(sign(claims(), { kid: 'k9' }), { nonce: 'n1' }), code('GOOGLE_TOKEN_SIGNATURE'));
  assert.equal(calls.n, 2);
  await assert.rejects(v.verify(sign(claims(), { kid: 'k9' }), { nonce: 'n1' }), code('GOOGLE_TOKEN_SIGNATURE'));
  assert.equal(calls.n, 2, 'no second refetch within 60 s');
});

test('jwks is cached', async () => {
  const { v, calls } = verifier();
  await v.verify(sign(claims()), { nonce: 'n1' });
  await v.verify(sign(claims()), { nonce: 'n1' });
  assert.equal(calls.n, 1);
});

test('jwks outage is reported', async () => {
  const v = createGoogleVerifier({ clientId: CLIENT, fetchJwks: async () => { throw new Error('down'); }, now: () => NOW });
  await assert.rejects(v.verify(sign(claims()), { nonce: 'n1' }), code('GOOGLE_JWKS_UNAVAILABLE'));
});
