'use strict';

// The connector writes only these optional bibliographic assertions, not guessed data or learner state.
const widths = { publication: 160, issue: 48, author: 160, pages: 80, genre: 64, batch_id: 100 };
const numbers = { year: 9999, position: 99999 };
const properties = {};
for (const [key, maxLength] of Object.entries(widths)) properties[key] = { type: 'string', minLength: 1, maxLength };
for (const [key, maximum] of Object.entries(numbers)) properties[key] = { type: 'integer', minimum: 1, maximum };
properties.pages.description = 'Printed pages (not PDF page index), e.g. 9–13. Omit if unverified.';
properties.position.description = 'One-based work position in the issue table of contents; omit if unknown.';
properties.batch_id.description = 'Stable identifier shared by materials of the same delivery batch; independent of issue/collection.';
const catalogSchema = { type: 'object', properties, additionalProperties: false };
const isRecord = value => value != null && typeof value === 'object' && !Array.isArray(value);
const cleanString = (s, max) => {
  if (typeof s !== 'string' || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s)) return null;
  const value = s.normalize('NFC').trim().replace(/\s+/gu, ' ');
  return value && value.length <= max ? value : null;
};
function cleanCatalog(input) {
  if (input === undefined) return {};
  if (!isRecord(input)) return null;
  const out = {};
  for (const key of Object.keys(input).sort()) {
    if (!Object.hasOwn(properties, key)) return null;
    const v = input[key], val = Object.hasOwn(widths, key) ? cleanString(v, widths[key])
      : Number.isInteger(v) && v >= 1 && v <= numbers[key] ? v : null;
    if (val === null) return null;
    out[key] = val;
  }
  return out;
}
function deliveryMeta(input) {
  const { batch_id, ...bibliography } = cleanCatalog(input) || {};
  return { ...(Object.keys(bibliography).length ? { bibliography } : {}), ...(batch_id ? { intake: { batch: batch_id } } : {}) };
}

module.exports = { catalogSchema, cleanCatalog, cleanString, deliveryMeta, isRecord };
