'use strict';
// node tests/knowledge-lesson-browser.cjs
// Full disposable local server + two independent browser profiles. Synthetic accounts,
// source text and assistant response. No credentials, providers or external requests.
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const sqlite3 = require('sqlite3');
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer, waitForSmokeHealth } = require('../scripts/smoke-server-env');
const { REQUIRED_CONSENT_VERSION } = require('../db/learnerArtifactsRepo');
const { response, quotation, endpoint } = require('./knowledge-lesson-fixture.cjs');
const digest = str => crypto.createHash('sha256').update(str).digest('hex');
const pageText = 'לפני ' + quotation.text + ' אחרי';
const original = 'SYNTHETIC_UNSELECTED\n' + pageText + '\nSYNTHETIC_END';
const other = 'Never-send-this-filename.txt';

async function run() {
  const root = path.resolve(__dirname, '..');
  const out = path.join(root, '.tmp/knowledge-lesson');
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.join(out, 'fixture-'));
  const secret = crypto.randomBytes(24).toString('hex');
  const env = { ...smokeServerEnv(dir, 0), AUTH_BOOTSTRAP_SECRET: secret, TTS_ENABLED: 'false' };
  const child = spawn(process.execPath, ['-e', SMOKE_SERVER_BOOTSTRAP],
    { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
  let browser, db;
  try {
    const base = 'http://127.0.0.1:' + await waitForSmokeServer(child, 45000);
    await waitForSmokeHealth(base, { timeoutMs: 60000 });
    browser = await chromium.launch({ headless: true });
    db = new sqlite3.Database(path.join(dir, 'app.db'));
    const sql = (q, args) => new Promise((resolve, reject) => db.run(q, args, e => e ? reject(e) : resolve()));
    const token = crypto.randomBytes(24).toString('hex');
    const rpc = async (name, args) => {
      const r = await fetch(base + '/mcp/assistant', { method: 'POST', headers: { authorization: 'Bearer ' + token,
        accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      assert.equal(r.status, 200);
      const body = await r.text();
      const output = body.startsWith('event:') ? body.split(/\r?\n/).filter(x => x.startsWith('data:')).at(-1).slice(5) : body;
      return JSON.parse(output).result.structuredContent;
    };
    let owner;
    const sent = [], errors = [];
    const device = async (width, lang) => {
      const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block',
        colorScheme: lang === 'en' ? 'dark' : 'light',
      });
      const login = await context.request.post(base + '/api/auth/bootstrap-login', { data: { secret } });
      assert.equal(login.status(), 200);
      const { user, csrf } = await login.json();
      if (!owner) {
        owner = user.id;
        const consent = await context.request.post(base + '/api/auth/consent', { headers: { 'X-LP-CSRF': csrf },
          data: { key: 'cloud_texts', granted: true, version: REQUIRED_CONSENT_VERSION } });
        assert.equal(consent.status(), 200);
        const at = new Date().toISOString();
        await sql('INSERT INTO assistant_oauth_clients(client_id,client_name,redirect_uris_json,created_at) VALUES(?,?,?,?)',
          ['fixture', 'Fixture', '[]', at]);
        await sql('INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at,scope) VALUES(?,?,?,?,?,?)',
          ['fixture', owner, 'fixture', 'Fixture', at, 'orders']);
        await sql('INSERT INTO assistant_tokens(token_sha256,connection_id,user_id,kind,expires_at) VALUES(?,?,?,?,?)',
          [digest(token), 'fixture', owner, 'access', new Date(Date.now() + 600000).toISOString()]);
      }
      assert.equal(user.id, owner);
      await context.route('**/*', route => {
        const req = route.request();
        if (new URL(req.url()).origin !== base) return route.abort();
        if (req.method() === 'POST') sent.push({ url: req.url(), body: req.postData() });
        return route.continue();
      });
      await context.addInitScript(lang => { if (location.protocol === 'http:') localStorage.setItem('app.locale', lang); }, lang);
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror', err => errors.push(err.message));
      return page;
    };
    for (const [width, lang] of [[380, 'he'], [1280, 'en'], [1280, 'ru']]) {
      const page = await device(width, lang);
      await page.goto(base + '/knowledge-classic.html');
      const chooser = page.waitForEvent('filechooser');
      await page.click('#pickFiles');
      await (await chooser).setFiles({ name: other, mimeType: 'text/plain', buffer: Buffer.from(original) });
      await page.waitForSelector('#results .open');
      await page.fill('#query', quotation.text);
      await page.press('#query', 'Enter');
      await page.waitForSelector('#results article p');
      await page.click('#results .open');
      await page.waitForSelector('#reader[open] #passage');
      assert.equal(await page.textContent('#passage'), pageText);
      await page.locator('#passage').evaluate((root, selected) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const range = new Range();
        const from = root.textContent.indexOf(selected);
        let offset = 0;
        for (let n; (n = walker.nextNode());) {
          const end = offset + n.length;
          if (offset <= from && from < end) range.setStart(n, from - offset);
          if (offset < from + selected.length && from + selected.length <= end) {
            range.setEnd(n, from + selected.length - offset); break;
          }
          offset = end;
        }
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      }, quotation.text);
      assert.equal(await page.evaluate(() => getSelection().toString()), quotation.text);
      await page.click('#study');
      await page.waitForSelector('#lessonSend:enabled');
      assert.equal(await page.textContent('#lessonDialog blockquote'), quotation.text);
      assert.equal(await page.locator('#lessonDialog').evaluate(e => e.scrollWidth <= e.clientWidth), true);
      assert.equal(await page.getAttribute('#lessonDialog', 'dir'), lang === 'he' ? 'rtl' : 'ltr');
      await page.screenshot({ path: path.join(out, lang + '.png') });
      assert.equal(sent.length, 0);
      if (lang !== 'ru') {
        await page.keyboard.press('Escape');
        await page.waitForSelector('#lessonDialog', { state: 'detached' });
        await page.context().close();
        continue;
      }

      await page.click('#lessonSend');
      await page.waitForSelector('#lessonDialog section[hidden]', { state: 'attached' });
      assert.equal(sent.length, 1);
      assert.equal(sent[0].url, base + endpoint);
      const payload = JSON.parse(sent[0].body);
      assert.equal(payload.text, quotation.text);
      assert.equal(payload.knowledge.sha256, digest(original));
      assert.equal(payload.knowledge.anchor, 'txt:2');
      assert.equal(payload.knowledge.start, 5);
      for (const forbidden of [other, 'SYNTHETIC_', 'לפני', 'אחרי']) assert.ok(!sent[0].body.includes(forbidden));
      const { order } = await rpc('next_order', {});
      assert.deepEqual(order.lines, [quotation.text]);
      assert.ok(!JSON.stringify(order).includes(digest(original)));
      const part = await rpc('submit_part', { order_id: order.order_id, ...response });
      assert.ok(part.ok, JSON.stringify(part));
      const done = await rpc('finish_order', { order_id: order.order_id });
      assert.equal(done.status, 'READY');
      const otherDevice = await device(380, 'he');
      await otherDevice.goto(base + '/library.html?open=' + encodeURIComponent(done.text_key), { waitUntil: 'domcontentloaded' });
      await otherDevice.waitForSelector('#roomReaderTable tbody tr', { timeout: 30000 });
      assert.equal(await otherDevice.locator('#roomReaderTable tbody tr[data-row-idx]').count(), 1);
      const source = otherDevice.locator('#readerAssistantSlot a[href^="/knowledge.html#"]');
      await source.waitFor({ state: 'visible' });
      const returnLink = await source.evaluate(a => a.href);
      assert.equal(returnLink, base + '/knowledge.html#' + [digest(original), 'txt:2', 5, 5 + quotation.text.length,
        digest(quotation.text)].map(encodeURIComponent).join('/'));
      await otherDevice.screenshot({ path: path.join(out, 'room.png') });
      await source.click();
      await otherDevice.click('.lib-page a[href^="/knowledge-classic.html#"]');   // not in the account library: the previous screen has it
      await otherDevice.waitForSelector('#notice:not([hidden])');
      assert.ok(!await otherDevice.locator('#reader').isVisible());
      await page.goto('about:blank');
      await page.goto(returnLink.replace('/knowledge.html', '/knowledge-classic.html'));
      await page.waitForSelector('#passage mark');
      assert.equal(await page.textContent('#passage mark'), quotation.text);
      const chapter = quotation.text + '\n' + quotation.text;
      const html = '<h1>' + quotation.text + '</h1><p>' + quotation.text + '</p><h1>Private next chapter</h1>';
      await otherDevice.setInputFiles('#files', { name: 'chapter.html', mimeType: 'text/html', buffer: Buffer.from(html) });
      await otherDevice.click('#results .open');
      await otherDevice.click('#expand');
      await otherDevice.waitForSelector('#expand[aria-pressed=true]');
      assert.equal(await otherDevice.textContent('#passage'), chapter);
      await otherDevice.click('#study');
      await otherDevice.click('#lessonSend');
      await otherDevice.waitForSelector('#lessonDialog section[hidden]', { state: 'attached' });
      const chapters = sent.filter(r => r.url === base + endpoint);
      assert.equal(chapters.length, 2);
      const extra = JSON.parse(chapters.at(-1).body);
      assert.equal(extra.text, chapter);
      assert.equal(extra.knowledge.anchor, 'html:1');
      assert.equal(extra.knowledge.endAnchor, 'html:2');
      const second = (await rpc('next_order', {})).order;
      assert.deepEqual(second.lines, [quotation.text, quotation.text]);
      assert.ok((await rpc('submit_part', { order_id: second.order_id, row_from: 0, row_to: 1, rows: [...response.rows, ...response.rows] })).ok);
      const ready = await rpc('finish_order', { order_id: second.order_id });
      assert.equal(ready.status, 'READY');
      await otherDevice.goto(base + '/library.html?open=' + encodeURIComponent(ready.text_key), { waitUntil: 'domcontentloaded' });
      await source.waitFor({ state: 'visible', timeout: 30000 });
      assert.equal(await source.evaluate(a => a.href), base + '/knowledge.html#' + [digest(html), 'html:1', 0,
        chapter.length, digest(chapter), 'html:2'].map(encodeURIComponent).join('/'));
      await source.click();
      await otherDevice.click('.lib-page a[href^="/knowledge-classic.html#"]');
      await otherDevice.waitForSelector('#passage mark');
      assert.equal(await otherDevice.textContent('#passage mark'), chapter);
      console.log('PASS · chapter bounded by next heading → private lesson → exact multi-paragraph source');
      assert.deepEqual(errors, []);
      console.log('PASS · local selection → confirmed private order → delivered source → exact passage, second device has no local copy');
    }
  } finally {
    if (browser) await browser.close();
    if (db) await new Promise(r => db.close(r));
    child.kill();
  }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
