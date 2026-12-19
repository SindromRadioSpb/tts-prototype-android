'use strict';
// A disposable localhost worker deliberately leaves exactly one native
// statement open, then exercises the production SQLite/VFS ownership path.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const publicDir = path.resolve(__dirname, '../../public');
const marker = '/* isolated-close-fixture */ SELECT 1;';
const runtimePath = path.join(publicDir, 'db/db-worker-runtime.js');
const runtime = fs.readFileSync(runtimePath, 'utf8');
const endpoint = "if (type === 'exec') { await execMulti(sql); return {}; }";
assert.ok(runtime.includes(endpoint));
const faultWorker = runtime.replace(endpoint, `if (type === 'exec' && sql === ${JSON.stringify(marker)}) {
  const interrupted = sqlite3.statements(db, 'SELECT 1');
  const pending = await interrupted.next();
  if (pending.done) throw new Error('fixture statement was not opened');
  return {};
}
${endpoint}`);

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (pathname === '/probe') return res.setHeader('Content-Type', 'text/html').end('<!doctype html><title>Disposable storage check</title>');
  if (pathname === '/db/db-worker-runtime.js') return res.setHeader('Content-Type', 'text/javascript').end(faultWorker);
  const file = path.resolve(publicDir, '.' + pathname);
  if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
  res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({headless:true});
  try {
    const ctx = await browser.newContext({serviceWorkers:'block'});
    await ctx.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    const page = await ctx.newPage();
    await page.goto(base + '/probe');
    const result = await page.evaluate(async sql => {
      const db = await import('/db/local-db.js');
      await db.initLocalDB();
      const backend = db.getVfsInfo();
      await db.execRaw("CREATE TABLE close_fixture (id INTEGER PRIMARY KEY, marker TEXT); INSERT INTO close_fixture VALUES(1, 'preserved');");
      await db.execRaw(sql);
      const held = (await navigator.locks.query()).held.some(lock => lock.name === 'linguistpro-opfs-db-owner-v1');
      const rows = await db.dbQuery('SELECT marker FROM close_fixture ORDER BY id');
      await db.execRaw("INSERT INTO close_fixture VALUES(2, 'continued');");
      return { backend, held, rows, count:(await db.dbQuery('SELECT COUNT(*) AS n FROM close_fixture'))[0].n };
    }, marker);
    assert.deepEqual(result.backend, {name:'AccessHandlePool',kind:'sync'});
    assert.deepEqual(result.rows, [{marker:'preserved'}]);
    assert.equal(result.held, false);
    assert.equal(result.count, 2);
    console.log(JSON.stringify({ok:true, retainedExistingRow:true, laterWriteWorked:true, ownerLockReleased:true}));
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.close());
