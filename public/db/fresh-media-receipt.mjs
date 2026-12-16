// Receiver boundary for a committed v1 release. This is integrity checking,
// not an authorization mechanism: only the authenticated, same-origin release
// GET may supply the receipt. No generic bundle/legacy import fallback.
const ID = /^fm-[a-f0-9]{32}$/;
const SHA = /^[a-f0-9]{64}$/;
const MAX = 8 * 1024 * 1024;
const utf8 = new TextEncoder();
const reserved = new Set(['__proto__', 'constructor', 'prototype']);
const GAP = new Set(['source-untimed', 'unverified-range', 'excluded-range']);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const exact = (v, names) => object(v) && Object.keys(v).length === names.length &&
  names.every(k => Object.hasOwn(v, k));
const fail = () => { throw Object.assign(new Error('Invalid media release receipt'), { code: 'INVALID_RELEASE_RECEIPT' }); };
function canonical(v, depth = 0) {
  if (depth > 36) fail();
  if (v === null || typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v) && !Object.is(v, -0)) return v;
  if (Array.isArray(v)) {
    if (Object.keys(v).length !== v.length) fail();
    return Array.from({ length: v.length }, (_, i) => {
      if (!Object.hasOwn(v, i)) fail();
      return canonical(v[i], depth + 1);
    });
  }
  if (!object(v) || ![Object.prototype, null].includes(Object.getPrototypeOf(v))) fail();
  const out = Object.create(null);
  for (const k of Object.keys(v).sort()) {
    if (reserved.has(k)) fail();
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!Object.hasOwn(d, 'value')) fail();
    out[k] = canonical(d.value, depth + 1);
  }
  return out;
}
async function sha(value) {
  return Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', utf8.encode(value))),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function validateFreshMediaReceipt(expectedId, receipt) {
  if (typeof expectedId !== 'string' || !ID.test(expectedId) ||
      !exact(receipt, ['ok','id','revision','replay','payload']) ||
      receipt.ok !== true || receipt.id !== expectedId || receipt.replay !== false ||
      typeof receipt.revision !== 'string' || !receipt.revision.startsWith('rev:') || !SHA.test(receipt.revision.slice(4))) fail();
  const { revision } = receipt;
  const payloadJson = JSON.stringify(canonical(receipt.payload));
  if (utf8.encode(payloadJson).length > MAX || await sha(payloadJson) !== revision.slice(4)) fail();
  const p = JSON.parse(payloadJson);
  if (!exact(p, ['manifest','lesson_rows','context_layer'])) fail();
  const { manifest:m, lesson_rows: rows, context_layer:c } = p;
  if (!exact(m, ['schema','material_id','media','captions','table','context','rows','timing','sha256']) ||
      m.schema !== 'personal-media-release-v1' || !SHA.test(m.sha256) ||
      !exact(c, ['schema','rows']) || c.schema !== 'word-gloss-ai-layer-v1' ||
      !Array.isArray(rows) || !rows.length || rows.length > 1000 ||
      !Array.isArray(m.rows) || m.rows.length !== rows.length ||
      !Array.isArray(c.rows) || c.rows.length !== rows.length ||
      !Number.isSafeInteger(m.media?.duration_ms) || m.media.duration_ms < 1 ||
      !SHA.test(m.media?.sha256) || m.media.clock !== 'studio-media-elapsed-ms-v1' ||
      m.timing?.basis !== 'original-media-only' || m.timing.total_rows !== rows.length ||
      m.context?.covered_rows !== rows.length) fail();
  const ids = new Set();
  let playable = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], timing = m.rows[i], gloss = c.rows[i];
    if (!exact(r, ['stable_row_id','order_index','he_plain','he_niqqud','translit','translit_ru','ru']) ||
        typeof r.stable_row_id !== 'string' || !r.stable_row_id || ids.has(r.stable_row_id) ||
        r.order_index !== i || timing?.order_index !== i || timing.stable_row_id !== r.stable_row_id ||
        gloss?.order_index !== i || !Array.isArray(gloss.glosses) || !gloss.glosses.length ||
        typeof r.he_plain !== 'string' || !r.he_plain.trim() || typeof r.ru !== 'string' || !r.ru.trim() ||
        !['he_niqqud','translit','translit_ru'].every(k => r[k] === null || typeof r[k] === 'string')) fail();
    ids.add(r.stable_row_id);
    if (timing.range_ms === null) {
      if (!GAP.has(timing.timing_gap)) fail();
    } else {
      const b = timing.range_ms;
      if (timing.timing_gap !== null || !Array.isArray(b) || b.length !== 2 ||
          !b.every(Number.isSafeInteger) || b[0] < 0 || b[1] <= b[0] || b[1] > m.media.duration_ms) fail();
      playable++;
    }
  }
  if (m.timing.covered_rows !== playable) fail();
  // Feed plain serializable data into the worker; worker also verifies before
  // committing if another caller can reach its request handler.
  return { id: expectedId, revision, payloadJson };
}
