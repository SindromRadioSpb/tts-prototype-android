'use strict';
// The version of a book's text: the same number on the server, in the browser and in the PC program
// (tests/fixtures/library-text-version.json is the shared proof).
const { createHash } = require('node:crypto');

// SQLite, JSON and UTF-8 each treat NUL and half of a surrogate pair differently; the text is normalised once.
const cleanText = value => String(value ?? '').toWellFormed().replace(/\0/g, '\ufffd');

function textVersion(pages) {
  const hash = createHash('sha256');
  for (const page of pages) {
    const body = Buffer.from(cleanText(page.text), 'utf8');
    hash.update(`${page.n}|${page.anchor}|${page.needsOcr ? 1 : 0}|${body.length}|`).update(body);
  }
  return hash.digest('hex');
}

module.exports = { textVersion, cleanText };
