// Local whole-document planning only. This module neither reads a file/path nor sends
// an order: the caller supplies an immutable catalogue snapshot and explicitly
// authorizes each bounded quotation through the existing private-lesson flow.
import { digest } from './catalog.mjs';

const SHA = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const ANCHOR = /^(?:(pdf|txt|docx|html):([1-9]\d{0,8})|epub:[1-9]\d{0,8}:[1-9]\d{0,8})(?::\d{1,10})?$/;
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const HEBREW = /[א-ת]/u;
const asHash = text => digest(new TextEncoder().encode(text));
const invariant = (ok, code) => { if (!ok) throw Error(code); };
const integer = n => Number.isSafeInteger(n) && n >= 0;
export const DOCUMENT_LIMITS = Object.freeze({ chars: 24000, rows: 1000, open: 20 });
// Keep in sync with assistant/knowledgeLesson.js and assistant/ordersRepo.js.
// Raw lines are also bounded by requestLesson; the server's transformed rows
// must be counted independently, since a long paragraph creates multiple rows.
export function documentOrderRows(text) {
  let rows = 0;
  for (const line of text.replace(BIDI, '').split(/\r?\n/)) {
    let rest = line.trim();
    while (rest.length > 350) {
      const head = rest.slice(0, 350);
      let end = Math.max(...['. ', '? ', '! ', '׃ '].map(p => head.lastIndexOf(p))) + 1;
      if (end < 80) end = head.lastIndexOf(' ');
      if (end <= 0) end = /[\ud800-\udbff]/.test(head.at(-1)) ? 349 : 350;
      rows++;
      rest = rest.slice(end).trimStart();
    }
    if (rest) rows++;
  }
  return rows;
}
function within(text) {
  return text.length <= DOCUMENT_LIMITS.chars &&
    text.split(/\r?\n/).length <= DOCUMENT_LIMITS.rows &&
    documentOrderRows(text) <= DOCUMENT_LIMITS.rows;
}
function safeEnd(text, start, end) {
  if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--;
  invariant(end > start, 'invalid-range');
  // Do not split a CRLF pair or a base+combining-mark run if a nearby boundary exists.
  if (end < text.length && text[end - 1] === '\r' && text[end] === '\n') end--;
  while (end > start && end < text.length && /\p{M}/u.test(String.fromCodePoint(text.codePointAt(end)))) {
    end--;
    if (end > start && /[\udc00-\udfff]/.test(text[end])) end--;
  }
  // Deliberately fail rather than lose text on a pathological grapheme run.
  invariant(end > start, 'invalid-range');
  return end;
}
function* split(text) {
  let start = 0;
  while (start < text.length) {
    let end = safeEnd(text, start, Math.min(start + DOCUMENT_LIMITS.chars, text.length));
    // Prefer the last complete line if the maximum bound cuts one.
    if (end < text.length) {
      const br = text.lastIndexOf('\n', end - 1);
      if (br >= start + Math.floor((end - start) / 2)) end = br + 1;
    }
    while (!within(text.slice(start, end))) {
      end = safeEnd(text, start, start + Math.floor((end - start) * .75));
    }
    yield [start, end];
    start = end;
  }
}
function anchorAfter(a, b) {
  const [kind, ...left] = a.split(':'), [other, ...right] = b.split(':');
  if (kind !== other) return false;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = Number(right[i] || 0) - Number(left[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}
function pageLocator(page) {
  invariant(page && typeof page.anchor === 'string' && ANCHOR.test(page.anchor) && !page.endAnchor, 'invalid-anchor');
  const match = ANCHOR.exec(page.anchor);
  if (match[1] === 'pdf') invariant(page.physical === Number(match[2]) && page.physical <= 10000, 'invalid-physical');
  else invariant(page.physical === undefined && page.printed === undefined, 'invalid-physical');
  const result = { anchor: page.anchor };
  if (page.physical !== undefined) result.physical = page.physical;
  if (page.printed !== undefined && page.printed !== null && String(page.printed)) {
    invariant(/^[\p{L}\p{M}\p{N} .-]{1,32}$/u.test(String(page.printed)), 'invalid-printed');
    result.printed = String(page.printed);
  }
  return result;
}
function reason(page) {
  if (page.needsOcr || page.unreadable || page.status === 'error' || page.ocrPending) return 'needs-ocr';
  if (typeof page.text !== 'string' || !page.text.isWellFormed() || page.text.includes('\0')) return 'unreadable';
  if (!page.text.trim()) return page.verifiedBlank === true ? 'verified-blank' : 'no-reliable-text';
  return null;
}
function titleOK(title) {
  return typeof title === 'string' && title.trim() && title.length <= 120 &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069/\\]/u.test(title);
}
function planPayload(plan) {
  return { version: plan.version, scope: plan.scope, ownerId: plan.ownerId, documentId: plan.documentId,
    editionId: plan.editionId, sha256: plan.sha256, title: plan.title, count: plan.count,
    pages: plan.pages, chunks: plan.chunks, gaps: plan.gaps, coverage: plan.coverage };
}
async function checkPlan(plan) {
  invariant(plan?.version === 1 && plan.scope === 'whole-document' &&
    SHA.test(plan.planId) && (await asHash(JSON.stringify(planPayload(plan)))) === plan.planId, 'stale-plan');
}
export async function verifyDocumentBytes(bytes, sha256) {
  invariant(SHA.test(sha256), 'invalid-source');
  const actual = await digest(bytes);
  invariant(actual === sha256, 'source-changed');
  return actual;
}

// pages may be async iterable (e.g. one local page call at a time). count is the
// catalogue's complete active-anchor count, not the number of search results.
// Every page is represented, including blank/unreadable/non-Hebrew ones.
export async function createDocumentPlan({ ownerId, documentId, editionId, sha256, title, count, pages }) {
  invariant(typeof ownerId === 'string' && ownerId.length > 0 && UUID.test(documentId) &&
    UUID.test(editionId) && SHA.test(sha256) && titleOK(title) && integer(count) && count > 0, 'invalid-source');
  const result = { version: 1, scope: 'whole-document', ownerId, documentId, editionId, sha256,
    title: title.trim(), count, pages: [], chunks: [], gaps: [], coverage: {
      anchors: 0, readableAnchors: 0, eligibleAnchors: 0, chars: 0, plannedChars: 0, heldChars: 0,
      verifiedBlank: 0, unresolvedAnchors: 0, nonHebrewRanges: 0
    } };
  for await (const page of pages) {
    const index = result.pages.length;
    invariant(index < count && (page.n === undefined || page.n === index), 'incomplete-source');
    invariant(!page.sha256 || page.sha256 === sha256, 'source-changed');
    invariant(!page.documentId || page.documentId === documentId, 'source-changed');
    invariant(!page.editionId || page.editionId === editionId, 'source-changed');
    const loc = pageLocator(page);
    if (index) invariant(anchorAfter(result.pages[index - 1].anchor, loc.anchor), 'anchor-order');
    if (loc.physical !== undefined) invariant(loc.physical === index + 1, 'incomplete-source');
    const valid = typeof page.text === 'string' && page.text.isWellFormed();
    const text = valid ? page.text : '';
    const descriptor = { ...loc, index, revision: integer(page.revision) ? page.revision : null,
      textSha256: valid ? await asHash(text) : null, length: text.length };
    const rejected = reason(page);
    if (rejected) {
      descriptor.status = rejected;
      result.gaps.push({ ...loc, index, start: 0, end: text.length, reason: rejected });
      if (rejected === 'verified-blank') result.coverage.verifiedBlank++;
      else result.coverage.unresolvedAnchors++;
      result.coverage.heldChars += text.length;
    } else {
      descriptor.status = 'readable';
      result.coverage.readableAnchors++;
      let eligible = false;
      for (const [start, end] of split(text)) {
        const excerpt = text.slice(start, end);
        if (!HEBREW.test(excerpt)) {
          result.gaps.push({ ...loc, index, start, end, reason: 'non-hebrew' });
          result.coverage.nonHebrewRanges++;
          result.coverage.heldChars += end - start;
          continue;
        }
        const excerptSha256 = await asHash(excerpt);
        const id = await asHash(JSON.stringify([sha256, loc.anchor, start, end, excerptSha256]));
        result.chunks.push({ id, ...loc, index, start, end, excerptSha256,
          rows: documentOrderRows(excerpt), rawLines: excerpt.split(/\r?\n/).length });
        result.coverage.plannedChars += end - start;
        eligible = true;
      }
      if (eligible) result.coverage.eligibleAnchors++;
    }
    result.coverage.chars += descriptor.length;
    result.coverage.anchors++;
    result.pages.push(descriptor);
  }
  invariant(result.pages.length === count, 'incomplete-source');
  invariant(result.coverage.chars === result.coverage.plannedChars + result.coverage.heldChars, 'coverage');
  // No source text, original filename/path or arbitrary source metadata in manifest.
  result.planId = await asHash(JSON.stringify(planPayload(result)));
  return result;
}
export async function approveDocumentPlan(plan, { ownerId, planId, confirmed, acceptGaps = false }) {
  await checkPlan(plan);
  invariant(ownerId === plan.ownerId && planId === plan.planId && confirmed === true, 'scope-unapproved');
  invariant(plan.chunks.length > 0, 'no-orderable-text');
  invariant(acceptGaps || !plan.gaps.some(g => g.reason !== 'verified-blank'), 'unresolved-gaps');
  return { ownerId, planId, acceptGaps: !!acceptGaps };
}
function assertApproval(plan, approval) {
  invariant(approval?.planId === plan.planId && approval.ownerId === plan.ownerId &&
    (approval.acceptGaps || !plan.gaps.some(g => g.reason !== 'verified-blank')), 'scope-unapproved');
}
export function documentProgress(plan) {
  return { version: 1, ownerId: plan.ownerId, planId: plan.planId, receipts: {} };
}
function assertProgress(plan, progress) {
  invariant(progress?.version === 1 && progress.ownerId === plan.ownerId && progress.planId === plan.planId &&
    progress.receipts && typeof progress.receipts === 'object' && !Array.isArray(progress.receipts), 'stale-progress');
}
export async function nextDocumentBatch(plan, approval, progress, { ownerId, openOrders, max = 1 } = {}) {
  await checkPlan(plan);
  assertApproval(plan, approval);
  assertProgress(plan, progress);
  invariant(ownerId === plan.ownerId && integer(openOrders) && integer(max) && max > 0, 'invalid-capacity');
  const size = Math.max(0, Math.min(DOCUMENT_LIMITS.open - openOrders, max));
  // The backend repeats the capacity check atomically. No timer or background submission.
  return plan.chunks.filter(c => !Object.hasOwn(progress.receipts, c.id)).slice(0, size);
}
export async function prepareDocumentOrder(plan, approval, { ownerId, chunkId, page, verifiedSha256, title }) {
  await checkPlan(plan);
  assertApproval(plan, approval);
  invariant(ownerId === plan.ownerId && verifiedSha256 === plan.sha256, 'source-changed');
  const chunk = plan.chunks.find(c => c.id === chunkId);
  invariant(chunk, 'unknown-chunk');
  const expected = plan.pages[chunk.index];
  invariant(page && page.sha256 === plan.sha256 && !reason(page) &&
    JSON.stringify(pageLocator(page)) === JSON.stringify(pageLocator(expected)) &&
    (integer(page.revision) ? page.revision : null) === expected.revision &&
    page.text.length === expected.length && await asHash(page.text) === expected.textSha256, 'source-changed');
  const text = page.text.slice(chunk.start, chunk.end);
  invariant(text.isWellFormed() && HEBREW.test(text) && within(text) &&
    await asHash(text) === chunk.excerptSha256, 'source-changed');
  const label = title ?? (plan.title.slice(0, 80) + ' · ' + (plan.chunks.indexOf(chunk) + 1) + '/' + plan.chunks.length).replaceAll('/', '∕');
  invariant(titleOK(label), 'invalid-title');
  const knowledge = { documentId: plan.documentId, editionId: plan.editionId, sha256: plan.sha256,
    ...pageLocator(expected), start: chunk.start, end: chunk.end };
  return { ownerId, privateLesson: true, knowledge, text, title: label };
}
const ORDER = /^ao_[0-9a-f]{24}$/;
const STATUSES = new Set(['QUEUED', 'TAKEN', 'READY', 'RECEIVED', 'FAILED', 'DECLINED', 'CANCELLED', 'UNCERTAIN']);
export async function recordDocumentReceipt(plan, progress, chunkId, receipt) {
  await checkPlan(plan);
  assertProgress(plan, progress);
  invariant(plan.chunks.some(c => c.id === chunkId) && STATUSES.has(receipt?.status), 'invalid-receipt');
  invariant(receipt.status === 'UNCERTAIN' ? receipt.order_id === undefined :
    ORDER.test(receipt.order_id || ''), 'invalid-receipt');
  invariant(!['READY','RECEIVED'].includes(receipt.status) || receipt.text_key === 'assistant:' + receipt.order_id, 'invalid-receipt');
  const prior = progress.receipts[chunkId];
  invariant(!prior?.order_id || prior.order_id === receipt.order_id, 'order-conflict');
  invariant(!['READY','RECEIVED'].includes(prior?.status) || ['READY','RECEIVED'].includes(receipt.status), 'order-conflict');
  // A known order ID cannot be assigned to another excerpt in this plan.
  invariant(!receipt.order_id || !Object.entries(progress.receipts).some(([id, r]) =>
    id !== chunkId && r.order_id === receipt.order_id), 'order-conflict');
  return { ...progress, receipts: { ...progress.receipts, [chunkId]: {
    status: receipt.status, ...(receipt.order_id ? { order_id: receipt.order_id } : {}),
    ...(['READY','RECEIVED'].includes(receipt.status) ? { text_key: receipt.text_key } : {})
  } } };
}
