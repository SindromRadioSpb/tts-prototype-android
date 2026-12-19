'use strict';
// Exact DB worker + SQLite/WASM on a disposable loopback origin and browser profiles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const publicDir = path.join(__dirname, '..', '..', 'public');
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (u.pathname === '/probe') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end('<!doctype html><title>Isolated sync fixture</title><script src="/js/fsrs-core.js"></script><script src="/js/cloud-sync.js"></script>');
  }
  if (u.pathname === '/api/learner/log') {
    const at = Number(u.searchParams.get('after_rid'));
    const count = Math.max(0, Math.min(500, 500-at));
    const rows = Array.from({ length: count }, (_, i) => {
      const n = at + i + 1;
      return { id: 'seed-'+n, item_key: 'fixture-'+(n%50), kind:'seed', reviewed_at:'2026-12-19T00:00:00.000Z', source:'room' };
    });
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ok:true,rows,next_rid:at+count}));
  }
  const p = path.resolve(publicDir, '.' + u.pathname);
  if (!p.startsWith(publicDir + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.writeHead(404).end();
  res.setHeader('Content-Type', p.endsWith('.wasm') ? 'application/wasm' : p.endsWith('.json') ? 'application/json' : 'text/javascript');
  fs.createReadStream(p).pipe(res);
});

async function run(browser, base, batched) {
  const context = await browser.newContext();
  await context.route('**/*', route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
  try {
    const page = await context.newPage();
    await page.goto(base+'/probe');
    return await page.evaluate(async useBatch=>{
      const db = await import('/db/local-db.js');
      await db.initLocalDB();
      // Both paths use the same DB + projection code. Only event ingest changes.
      if (!window.FsrsCore || !window.CloudSync) throw Error('missing production packages');
      const local = {...db};
      let writes = 0, queries = 0;
      local.appendReviewLog = async row => { writes++; return db.appendReviewLog(row); };
      local.hasReviewLogRow = async id => { queries++; return db.hasReviewLogRow(id); };
      if (useBatch) local.appendCloudReviewPage = async page => { writes++; return db.appendCloudReviewPage(page); };
      else delete local.appendCloudReviewPage;
      const start = performance.now();
      const first = await window.CloudSync.syncDown(local);
      const elapsed = Math.round(performance.now() - start);
      const cursor = await db.getSyncState(window.CloudSync.KEYS.DOWN_CURSOR);
      const count = await db.countReviewLog();
      const firstIO = { writes, queries };
      // A crash between commit and marker causes replay; all 500 keys stay unique.
      await db.setSyncState(window.CloudSync.KEYS.DOWN_CURSOR, '0');
      const repeat = await window.CloudSync.syncDown(local);
      const repeatCount = await db.countReviewLog();
      let invalid = null;
      if (useBatch) {
        try { await db.appendCloudReviewPage([{id:'not-written',item_key:'other',kind:'seed',reviewed_at:'2026-12-19T00:00:00Z',source:'room'},{id:'bad'}]); }
        catch (e) { invalid = e.message; }
      }
      return { first, repeat, elapsed, cursor, count, repeatCount, invalid, afterInvalid: await db.countReviewLog(), ...firstIO };
    },batched);
  } finally { await context.close(); }
}
(async()=>{
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless:true, ...(process.env.LP_TEST_CHROME ? {channel:'chrome'} : {}) });
  try {
    const fast = await run(browser,base,true);
    const legacy = await run(browser,base,false);
    for(const r of [fast,legacy]){
      assert.equal(r.first.ok,true,JSON.stringify(r));
      assert.equal(r.first.pulled,500); assert.equal(r.cursor,'500');
      assert.equal(r.count,500); assert.equal(r.repeat.ok,true); assert.equal(r.repeat.pulled,0); assert.equal(r.repeatCount,500);
    }
    assert.equal(fast.invalid,'SYNC_EVENT_INVALID'); assert.equal(fast.afterInvalid,500);
    assert.equal(fast.writes,1);assert.equal(fast.queries,0);
    assert.equal(legacy.writes,500);assert.equal(legacy.queries,500);
    console.log(JSON.stringify({ok:true,rows:500,eventSqlCalls:{legacy:legacy.writes+legacy.queries,batched:fast.writes+fast.queries},elapsedMs:{legacy:legacy.elapsed,batched:fast.elapsed},idempotent:true}));
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
