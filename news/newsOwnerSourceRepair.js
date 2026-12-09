'use strict';

const AdmZip = require('adm-zip');
const C = require('./newsPackCore');
const { archiveDraftHash } = require('./newsArchiveOrder');

const SHA = /^[a-f0-9]{64}$/;
const REASON = 'UNRELATED_RECOMMENDATION';
const fail = code => { const err = new Error(code); err.code = code; throw err; };

function repairRequest(body) {
  if (!body || Object.keys(body).some(k => !['expected_draft_sha256', 'remove', 'reason'].includes(k)) ||
      typeof body.expected_draft_sha256 !== 'string' || !SHA.test(body.expected_draft_sha256) ||
      body.reason !== REASON || !Array.isArray(body.remove) || body.remove.length < 1 || body.remove.length > 3)
    fail('SOURCE_REPAIR_INVALID');
  const removals = body.remove.map(x => {
    if (!x || Object.keys(x).some(k => !['p', 'expected_he'].includes(k)) ||
        !Number.isInteger(x.p) || x.p < 2 || x.p > 400 || typeof x.expected_he !== 'string' ||
        x.expected_he.length < 5 || x.expected_he.length > 300 || /[\r\n]/.test(x.expected_he))
      fail('SOURCE_REPAIR_INVALID');
    return { p: x.p, sha256: C.sha256(x.expected_he) };
  }).sort((a, b) => a.p - b.p);
  if (new Set(removals.map(x => x.p)).size !== removals.length) fail('SOURCE_REPAIR_INVALID');
  return { source_sha256: body.expected_draft_sha256, reason: REASON, removals };
}

function buildRepairedArchive(bytes, archiveId, repair) {
  const zip = new AdmZip(bytes);
  const manifest = JSON.parse(zip.readAsText('archive-order.json'));
  if (manifest.order_id !== archiveId || manifest.draft_sha256 !== repair.source_sha256 ||
      !/^[a-z0-9-]+\.draft\.json$/.test(manifest.draft)) fail('SOURCE_REPAIR_STALE');
  const draft = JSON.parse(zip.readAsText(manifest.draft));
  if (archiveDraftHash(draft, manifest.images) !== repair.source_sha256 || draft.source.paywalled)
    fail('SOURCE_REPAIR_STALE');
  const original = draft.learning.versions.find(C.isOriginal);
  const paragraphs = draft.source_text_he.split('\n\n');
  const removed = new Set(repair.removals.map(x => x.p));
  let deletedChars = 0;
  for (const x of repair.removals) {
    const p = paragraphs[x.p - 1];
    if (!p || C.sha256(p) !== x.sha256 || !original.rows.some(r => r.p === x.p))
      fail('SOURCE_REPAIR_STALE');
    if (draft.images.some(im => im.after_p === x.p)) fail('SOURCE_REPAIR_ANCHORED_IMAGE');
    deletedChars += p.length;
  }
  if (paragraphs.length - removed.size < 2 || deletedChars * 4 > draft.source_text_he.length)
    fail('SOURCE_REPAIR_INVALID');
  const shifted = p => p - repair.removals.filter(x => x.p < p).length;
  original.rows = original.rows.filter(r => !removed.has(r.p)).map(r => ({ ...r, p: shifted(r.p) }));
  draft.source_text_he = paragraphs.filter((_, i) => !removed.has(i + 1)).join('\n\n');
  for (const im of draft.images) if (im.after_p != null) im.after_p = shifted(im.after_p);
  manifest.source_repair = repair;
  manifest.draft_sha256 = archiveDraftHash(draft, manifest.images);
  if (manifest.draft_sha256 === repair.source_sha256) fail('SOURCE_REPAIR_INVALID');
  zip.updateFile(manifest.draft, Buffer.from(JSON.stringify(draft)));
  zip.updateFile('archive-order.json', Buffer.from(JSON.stringify(manifest)));
  return { buffer: zip.toBuffer(), manifest };
}

module.exports = { repairRequest, buildRepairedArchive };
