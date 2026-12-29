// node tests/knowledge-backup-browser.mjs
// Chromium temp profiles only. Synthetic evidence, no original files and no app server.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import assert from "node:assert/strict";

const browser = await chromium.launch({channel:process.env.LP_CHROME_CHANNEL || "chromium"});
const origin = "http://127.0.0.1:49001";
async function device(owner) {
  const page = await browser.newPage();
  await page.route("**/*",route => {
    const {origin:host,pathname} = new URL(route.request().url());
    if (host !== origin) return route.abort();
    if (pathname === "/") return route.fulfill({body:"<title>Backup</title>",contentType:"text/html"});
    if (!/^\/js\/(?:knowledge\/(?:backup|db|catalog|search|search-lexicon)\.mjs|atlas-search\.js)$/.test(pathname)) {
      return route.abort();
    }
    return route.fulfill({body:readFileSync("public" + pathname),contentType:"text/javascript"});
  });
  await page.goto(origin);
  await page.evaluate(async user => {
    window.owner = user;
    window.api = await import("/js/knowledge/db.mjs");
    window.archive = await import("/js/knowledge/backup.mjs");
    window.db = await api.open(user);
    window.restoreData = bytes => archive.restore(db,owner,{file:new Blob([Uint8Array.from(bytes)])});
    window.stats = async () => Promise.all(["docs","pages","sources","files"].map(async name =>
      api.request(api.store(db,name).count())));
  },owner);
  return page;
}

try {
  const from = await device("reader");
  const to = await device("reader");
  const other = await device("other");
  const result = await from.evaluate(async () => {
    const updated = new Date().toISOString();
    const workId = crypto.randomUUID();
    for (let n = 0; n < 4; n++) {
      const sha256 = String(n).repeat(64);
      const parts = n === 3 ? [] : Array.from({length:48},(_,idx) => ({
        physical:idx + 1, anchor:"pdf:" + (idx + 1), printed:"P-" + (idx + 7),
        ...(idx === 10 ? {text:"",needsOcr:true} :
          {text:"בקרת־איכות\n" + "много слов ".repeat(200) + n + "-" + idx})
      }));
      const doc = {
        sha256, documentId:crypto.randomUUID(), editionId:crypto.randomUUID(), workId,
        count:parts.length, format:parts.length?"pdf":"csv", updated, needsOcr:parts.length?1:0,
        metadata:{title:"Автор",type:"story",difficulty:"hard"},
        edits:{title:"Автор"}, history:[{at:updated,metadata:{title:"Первое"},workId}],
        ...(parts.length?{lastPage:19,lastRead:updated}:{}), debug:"never-export"
      };
      await api.commit(db,{id:crypto.randomUUID(),source:"directory",path:"private-folder" + n,sha256},doc,parts);
    }
    const blob = await archive.backup(db,owner);
    const handle = await (await navigator.storage.getDirectory()).getFileHandle("backup.gz",{create:true});
    const direct = await archive.backup(db,owner,{handle});
    return {
      docs:await api.all(db,"docs"), bytes:[...new Uint8Array(await blob.arrayBuffer())],
      streamed:[...new Uint8Array(await (await handle.getFile()).arrayBuffer())], direct
    };
  });
  assert.equal(result.direct,null);
  const raw = gunzipSync(Buffer.from(result.bytes)).toString();
  assert.equal(gunzipSync(Buffer.from(result.streamed)).toString(),raw);
  assert.doesNotMatch(raw,/private-folder|never-export|"terms"|"handle"/);
  await assert.rejects(other.evaluate(bytes => restoreData(bytes),result.bytes), /backup/);
  assert.deepEqual(await other.evaluate(() => stats()),[0,0,0,0]);
  for (const bytes of [
    result.bytes.slice(0,-4),
    [...gzipSync(raw.replace('"version":1','"version":2'))],
    [...gzipSync(raw.replace('"pdf:48"', '"pdf:49"'))],
    [...gzipSync(raw.replace('"title":"Автор"', '"title":null'))],
    [...gzipSync(raw.replace('{"end":4}', '{"end":3}'))]
  ]) {
    await assert.rejects(to.evaluate(data => restoreData(data),bytes),/backup/);
    assert.deepEqual(await to.evaluate(() => stats()),[0,0,0,0]);
  }
  assert.equal(await to.evaluate(data => restoreData(data),result.bytes),4);
  assert.deepEqual(await to.evaluate(() => stats()),[4,144,1,4]);
  const restored = await to.evaluate(async () => {
    const row = await api.get(db,"docs","0".repeat(64));
    const page = await api.pageAt(db,row.sha256,row.lastPage);
    const doc = structuredClone(row);
    row.metadata.title = "My edit";
    await api.put(db,"docs",row);
    return {doc,page};
  });
  const {debug,...expected} = result.docs[0];
  assert.deepEqual(restored.doc,{...expected,warnings:[]});
  assert.equal(restored.page.anchor,"pdf:20");
  assert.equal(restored.page.printed,"P-26");
  assert.match(restored.page.text,/^בקרת־איכות/);
  assert.ok(restored.page.terms.length);
  assert.equal(await to.evaluate(data => restoreData(data),result.bytes),0);
  assert.equal(await to.evaluate(async () => (await api.get(db,"docs","0".repeat(64))).metadata.title),"My edit");
  console.log("Backup and OPFS streaming, account isolation, corruption, merge-only, history/terms/pages OK",
    { rawBytes:Buffer.byteLength(raw), gzipBytes:result.bytes.length });
} finally {
  await browser.close();
}
