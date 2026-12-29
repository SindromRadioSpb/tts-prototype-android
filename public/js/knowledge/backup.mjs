// v1: a private, unencrypted gzip of UTF-8 JSON lines. Never send it to the
// server. Only the canonical catalog and extracted evidence, no folder paths,
// handles, original file blobs, or derived postings. Rebuild terms on restore.
import { commit, get, put, request, store } from "./db.mjs";
import { clean, digest, uuid } from "./catalog.mjs";

const MiB = 1024 * 1024;
const maxBytes = 32 * 1024 * MiB;
const maxLine = 8 * MiB;
const maxDocs = 100000;
const hash = /^[0-9a-f]{64}$/;
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();
const ownerTag = owner => digest(encoder.encode("lp-knowledge-v1/" + owner));

function check(ok, reason = "backup") {
  if (!ok) throw Error(reason);
}
function object(value) {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value;
}
function string(value, re) {
  check(typeof value === "string" && re.test(value));
  return value;
}
function date(value) {
  check(typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
  return value;
}
function metadata(value) {
  const result = clean(object(value));
  if (["easy","medium","hard"].includes(value.difficulty)) result.difficulty = value.difficulty;
  return result;
}
function documentRow(row) {
  const { sha256, documentId, editionId, workId, format, count, needsOcr = 0, history, warnings = [] } = object(row);
  string(sha256,hash);
  for (const key of [documentId,editionId,workId]) string(key,id);
  string(format,/^(?:pdf|html?|docx|txt|epub|csv)$/);
  check(Number.isInteger(count) && (format === "csv" ? count === 0 : count > 0 && count <= (format === "pdf" ? 10000 : 100000)));
  check(Number.isInteger(needsOcr) && needsOcr >= 0 && needsOcr <= count);
  check(Array.isArray(history) && history.length <= 10000);
  check(Array.isArray(warnings) && warnings.length <= 20);
  const doc = { sha256, documentId, editionId, workId, format, count, needsOcr,
    updated: date(row.updated), metadata: metadata(row.metadata),
    warnings: warnings.map(code => string(code,/^[a-z-]{1,40}$/)),
    history: history.map(h => h.previous ?
      { at: date(h.at), previous: string(h.previous,hash) } :
      { at: date(h.at), metadata: metadata(h.metadata), workId: string(h.workId,id) })
  };
  check(doc.metadata.title && doc.metadata.type);
  if (row.edits) doc.edits = metadata(row.edits);
  if (row.lastRead) doc.lastRead = date(row.lastRead);
  if (Number.isInteger(row.lastPage) && row.lastPage >= 0 && row.lastPage < count) doc.lastPage = row.lastPage;
  return doc;
}

function pageRow(row, doc, n) {
  const { text, anchor, physical, printed, chapter, needsOcr, ocr, originalLayer } = object(row);
  check(typeof text === "string" && text.length <= 512 * 1024);
  string(anchor,/^(?:(?:html|docx|txt|pdf):[1-9]\d{0,8}|epub:[1-9]\d{0,8}:[1-9]\d{0,8})(?::[1-9]\d{0,8})?$/);
  check(anchor.startsWith((doc.format === "htm" ? "html" : doc.format) + ":"));
  const page = { text, anchor };
  if (doc.format === "pdf") {
    check(physical === n + 1 && anchor === "pdf:" + physical);
    page.physical = physical;
    if (printed != null) page.printed = string(printed,/^[\p{L}\p{M}\p{N}. -]{1,32}$/u);
    if (needsOcr === true) page.needsOcr = true;
    if (ocr) {
      check(!needsOcr && Array.isArray(ocr) && ocr.length > 0 && ocr.length <= 4);
      check(!ocr.includes("heb_rivok") || ocr.length === 1);
      page.ocr = ocr.map(code => string(code,/^(?:[a-z]{3}|heb_rivok)$/));
      check(typeof originalLayer === "string" && originalLayer.length <= 512 * 1024);
      page.originalLayer = originalLayer;
    }
  }
  if (chapter != null) {
    check(typeof chapter === "string" && chapter.length <= 200);
    page.chapter = chapter;
  }
  return page;
}

async function* records(db, owner) {
  yield { format:"lp-knowledge", version:1, owner:await ownerTag(owner) };
  const keys = await request(store(db,"docs").getAllKeys());
  check(keys.length <= maxDocs, "size");
  for (const sha of keys) {
    const doc = documentRow(await get(db,"docs",sha));
    yield doc;
    for (let n = 0; n < doc.count; n += 16) {
      const stop = Math.min(n + 16, doc.count);
      const range = IDBKeyRange.bound([sha,n], [sha,stop], false, true);
      const batch = await request(store(db,"pages").index("loc").getAll(range));
      check(batch.length === stop - n);
      for (const [i,p] of batch.entries()) {
        check(p.n === n + i);
        yield pageRow(p,doc,n+i);
      }
    }
  }
  yield { end:keys.length };
}

export async function backup(db, owner, { handle } = {}) {
  check(owner && db.name === "lp-knowledge-" + owner);
  let total = 0;
  const rows = records(db,owner);
  const stream = new ReadableStream({
    async pull(controller) {
      const { value, done } = await rows.next();
      if (done) return controller.close();
      const line = encoder.encode(JSON.stringify(value) + "\n");
      check(line.length <= maxLine && (total += line.length) <= maxBytes, "size");
      controller.enqueue(line);
    },
    cancel: () => rows.return()
  }).pipeThrough(new CompressionStream("gzip"));
  if (handle) {
    await stream.pipeTo(await handle.createWritable());
    return null;
  }
  let size = 0;
  const chunks = [];
  await stream.pipeTo(new WritableStream({
    write(chunk) {
      check((size += chunk.length) <= 256 * MiB,"size");
      chunks.push(chunk);
    }
  }));
  return new Blob(chunks, {type:"application/gzip"});
}

async function* lines(file) {
  const reader = file.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const decoder = new TextDecoder("utf-8", {fatal:true});
  let total = 0, pending = "";
  try {
    for (;;) {
      const { done,value } = await reader.read();
      if (done) break;
      check((total += value.length) <= maxBytes,"size");
      const fragments = decoder.decode(value,{stream:true}).split("\n");
      fragments[0] = pending + fragments[0];
      pending = fragments.pop();
      check(pending.length <= maxLine,"size");
      for (const fragment of fragments) {
        check(fragment.length <= maxLine,"size");
        yield object(JSON.parse(fragment));
      }
    }
    check(!pending && !decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function* books(file, owner) {
  const tag = await ownerTag(owner);
  const seen = new Set(), identities = new Set();
  let started = false, ended = false, doc, pages, anchors, chars, missing;
  for await (const row of lines(file)) {
    check(!ended);
    if (!started) {
      check(row.format === "lp-knowledge" && row.version === 1 && row.owner === tag);
      started = true;
      continue;
    }
    if (!doc) {
      if (row.end != null) {
        check(row.end === seen.size);
        ended = true;
        continue;
      }
      doc = documentRow(row);
      check(seen.size < maxDocs && !seen.has(doc.sha256) && !identities.has(doc.documentId));
      seen.add(doc.sha256);
      identities.add(doc.documentId);
      pages = [];
      anchors = new Set();
      chars = missing = 0;
    } else {
      const page = pageRow(row,doc,pages.length);
      check(!anchors.has(page.anchor));
      anchors.add(page.anchor);
      chars += page.text.length + (page.originalLayer?.length || 0);
      check(chars <= 16 * MiB, "size");
      if (page.needsOcr) missing++;
      pages.push(page);
    }
    if (pages.length === doc.count) {
      check(missing === doc.needsOcr);
      yield {doc,pages};
      doc = null;
    }
  }
  check(ended);
}

export async function restore(db, owner, { file }) {
  check(owner && db.name === "lp-knowledge-" + owner);
  check(file instanceof Blob && file.size <= maxBytes,"size");
  // Validate the entire immutable Blob (including its gzip trailer) before the
  // first write. Only one document at a time in RAM. Retrying after a quota
  // error or crash skips completed hashes, never overwriting current edits.
  try {
    for await (const _book of books(file,owner)) { /* validation */ }
  } catch (err) {
    throw Error(err.message === "size" ? "size" : "backup");
  }
  let added = 0;
  for await (const {doc,pages} of books(file,owner)) {
    const {sha256} = doc;
    if (await get(db,"docs",sha256)) continue;
    if (!added && !await get(db,"sources","backup")) {
      await put(db,"sources",{id:"backup", kind:"backup", name:"Backup", state:"ready"});
    }
    await commit(db,{id:uuid(),source:"backup",path:sha256,sha256},doc,pages);
    added++;
  }
  return added;
}
