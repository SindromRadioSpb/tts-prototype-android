'use strict';
// Purely local, one request on stdin. Never echo the key, challenge or signature.
// Use the same SPKI and raw P-256 signature formats as the site's WebCrypto.
const { createPublicKey, verify } = require('node:crypto');
const { readFileSync } = require('node:fs');

function decode(value, size) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw Error();
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== size || bytes.toString('base64url') !== value) throw Error();
  return bytes;
}

try {
  const data = JSON.parse(readFileSync(0, 'utf8'));
  const spki = decode(data.publicKey, 91);
  const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1' ||
      !key.export({ format: 'der', type: 'spki' }).equals(spki)) throw Error();
  if (data.action === 'verify') {
    if (typeof data.challenge !== 'string' || !data.challenge.startsWith('LinguistPro-Knowledge-v1:')) throw Error();
    if (!verify('sha256', Buffer.from(data.challenge, 'utf8'),
      { key, dsaEncoding: 'ieee-p1363' }, decode(data.signature, 64))) throw Error();
  } else if (data.action !== 'validate') throw Error();
} catch {
  process.exitCode = 2;
}
