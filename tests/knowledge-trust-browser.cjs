'use strict';
// node tests/knowledge-trust-browser.cjs
// Real page and loopback API, synthetic auth and index. Refuse to contact any
// other local service. The test owns only its child process and fresh profiles.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const tmp = path.join(root, '.tmp');
fs.mkdirSync(tmp, {recursive:true});
assert.equal(path.dirname(fs.realpathSync(tmp)), fs.realpathSync(root));
const dir = fs.mkdtempSync(path.join(tmp, 'trust-test-'));
// Change only the endpoint and CSP port in the served responses, never an
// application file on disk. Never contact the user's running PC program.
const standard = 'http://127.0.0.1:47839';
let port = 0, local;
const alice = 'test-alice', bob = 'test-bob';
let owner = alice, siteOnline = true, origin, helper, live = false;
let step = 'start';
const records = [], violations = [], secrets = new Set(), localOnly = new Set(), contexts = new Set();
const title = 'SyntheticPrivateTitle', query = 'syntheticpassage';
const site = createServer((req, res) => {
  const name = req.url.split('?')[0];
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' "+local+"; img-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
  if (req.method !== 'GET' || req.headers.authorization || (req.url.includes('?') && !/\?v=[0-9]+$/.test(req.url))) {
    violations.push('website boundary');
    return res.writeHead(403).end();
  }
  if (name === '/api/auth/providers') return res.writeHead(200,{'Content-Type':'application/json'}).end('{}');
  if (name === '/api/auth/me') {
    if (!siteOnline) return res.writeHead(503).end();
    if (!owner) return res.writeHead(401).end();
    return res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({user:{id:owner,displayName:owner}}));
  }
  if (/^\/(?:icons\/linguistpro-ui\.svg|js\/app-nav\.js|css\/app-nav\.css|knowledge(?:-classic)?\.html|css\/knowledge(?:-[a-z]+)?\.css|js\/(?:atlas-search\.js|knowledge\/[a-z0-9-]+\.mjs))$/.test(name)) {
    const file = path.join(root,'public',name);
    if (fs.existsSync(file)) return res.writeHead(200,{'Content-Type':name.endsWith('.svg') ? 'image/svg+xml' : name.endsWith('.css') ? 'text/css' :
      name.endsWith('.html') ? 'text/html' : 'text/javascript'}).end(name === '/js/knowledge/local-engine.mjs' && local !== standard
          ? fs.readFileSync(file,'utf8').replace(standard,local) : fs.readFileSync(file));
  }
  if (name !== '/favicon.ico') violations.push('unexpected website path');
  res.writeHead(404).end();
});

function note(label) { step = label; console.log('trust:', label); }
function waitReply(command) {
  const h = helper;
  return new Promise((resolve,reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      h.lines.off('line',line);
      h.proc.off('exit',exit);
    };
    const timer = setTimeout(() => {cleanup();reject(Error('helper-timeout'));}, 50000);
    function exit() {cleanup();reject(Error('helper-exit'));}
    function line(text) {
      cleanup();
      try {
        const result = JSON.parse(text);
        if (result.error) return reject(Error(result.error));
        resolve(result);
      } catch { reject(Error('helper-protocol')); }
    }
    h.lines.once('line',line);
    h.proc.once('exit',exit);
    if (command) h.proc.stdin.write(command+'\n');
  });
}
async function startHelper(profileName='original') {
  const proc = spawn(process.env.PYTHON || 'python',['-B','-u','tests/knowledge-trust-fixture.py',origin,dir,String(port),profileName], {
    cwd:root, env:{...process.env,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'},
    windowsHide:true, stdio:['pipe','pipe','pipe']
  });
  helper = {proc,lines:createInterface({input:proc.stdout})};
  proc.stderr.on('data',data => {
    // Never put a proof, code or token into test output.
    const kind = data.toString().match(/^(?:[A-Za-z]+Error|[A-Za-z]+Exception):/m);
    if (kind) console.error('fixture:',kind[0]);
  });
  const ready = await waitReply();
  assert.equal(ready.ready,true);
  if (port) assert.equal(ready.port,port);
  else {port=ready.port;local='http://127.0.0.1:'+port;}
  assert.notEqual(local,standard);
  live = true;
}
async function stopHelper() {
  live = false;
  const h = helper;
  if (!h) return;
  helper = null;
  if (h.proc.exitCode == null) {
    const exit = once(h.proc,'exit');
    const guard = setTimeout(()=>h.proc.kill(),12000);
    h.proc.stdin.end('stop\n');
    await exit;
    clearTimeout(guard);
  }
  h.lines.close();
}
async function profile(name) {
  const ctx = await chromium.launchPersistentContext(path.join(dir,name),{
    channel:process.env.LP_CHROME_CHANNEL || 'chromium',headless:true,
    locale:'ru-RU',serviceWorkers:'block',viewport:{width:1280,height:860}
  });
  contexts.add(ctx);
  ctx.setDefaultTimeout(12000);
  ctx.on('close',()=>contexts.delete(ctx));
  await ctx.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), headers=req.headers();
    if (u.port === '47839') {violations.push('reserved port');return route.abort();}
    if (u.origin === origin) {
      const serialized = JSON.stringify([req.url(),headers,req.postData()]);
      if (req.method() !== 'GET' || headers.authorization ||
          [query,title,...secrets,...localOnly].some(s => s && serialized.includes(s))) violations.push('private website request');
      return route.continue();
    }
    if (u.origin !== local || !u.pathname.startsWith('/v1/') || !['OPTIONS','POST'].includes(req.method())) {
      violations.push('outbound request');
      return route.abort();
    }
    if (!live || helper?.proc.exitCode !== null) return route.abort('connectionrefused');
    if (req.method() === 'POST') {
      const body = req.postDataJSON(), action = u.pathname.slice(4);
      if (headers.cookie || headers.referer || u.search) violations.push('loopback metadata');
      if (['pair','challenge','reconnect'].includes(action) && headers.authorization) violations.push('unexpected authorization');
      if (headers.authorization?.startsWith('Bearer ')) secrets.add(headers.authorization.slice(7));
      if (action === 'pair' && (!body.publicKey || !body.code)) violations.push('missing pairing proof');
      if (action === 'reconnect' && (!body.signature || !body.challenge)) violations.push('missing device signature');
      for (const key of ['signature','challenge','deviceId','profileId','publicKey']) {
        if (typeof body[key] === 'string') localOnly.add(body[key]);
      }
      records.push({action,owner:body.owner,profile:name});
    }
    return route.continue();
  });
  return ctx;
}
async function tab(ctx) {
  const p = await ctx.newPage();
  p.on('pageerror',e=>violations.push('runtime: '+e.name));
  p.on('dialog',d=>d.accept());
  await p.goto(origin+'/knowledge-classic.html');
  return p;
}
const total = (action,uid=alice) => records.filter(r=>r.action===action && r.owner===uid).length;
async function pc(p) {
  await p.waitForSelector('#enginePC');
  if (await p.getAttribute('#enginePC','aria-pressed') !== 'true') await p.click('#enginePC');
}
async function linked(p,timeout=14000) {
  await p.waitForSelector('#engineQuery',{timeout});
  await p.locator('#engineHits .open').filter({hasText:title}).first().waitFor({timeout});
  assert.equal(await p.getAttribute('#enginePC','aria-pressed'),'true');
  assert.equal(await p.isVisible('#engineCode'),false);
}
async function read(p) {
  await p.fill('#engineQuery',query);
  await p.press('#engineQuery','Enter');
  await p.locator('#engineHits article').filter({hasText:query}).locator('.open').first().click();
  await p.waitForSelector('#engineReader[open]');
  assert.ok((await p.innerText('#enginePassage')).includes(query));
  await p.click('#engineClose');
}
async function pair(p) {
  await pc(p);
  const {code} = await waitReply('pair');
  assert.ok(typeof code === 'string' && /^[a-f0-9]{12}$/.test(code));
  secrets.add(code);
  await p.fill('#engineCode',code);
  await p.click('#enginePair');
  await linked(p);
  assert.equal(await p.inputValue('#engineCode'),'');
}
async function keyCheck(p) {
  const observation = await p.evaluate(async () => {
    const request = req => new Promise((ok,bad) => {
      req.onsuccess=()=>ok(req.result);
      req.onerror=()=>bad(req.error);
    });
    const db = await request(indexedDB.open('lp-knowledge-trust-v1'));
    const devices = await request(db.transaction('devices').objectStore('devices').getAll());
    db.close();
    const key = devices[0]?.privateKey;
    let blocked = false;
    if (key) {
      try { await crypto.subtle.exportKey('jwk',key); } catch(e) { blocked = e.name === 'InvalidAccessError'; }
    }
    return {
      private: key instanceof CryptoKey && key.type === 'private' && key.extractable === false &&
        key.algorithm.name === 'ECDSA' && key.algorithm.namedCurve === 'P-256' && key.usages.includes('sign'),
      blocked, saved:JSON.stringify([localStorage,sessionStorage,devices])
    };
  });
  assert.ok(observation.private && observation.blocked,'device key must be non-exportable P-256');
  assert.ok(!/Bearer |"token"\s*:/i.test(observation.saved));
  assert.ok(![...secrets].some(secret=>observation.saved.includes(secret)),'secret in browser storage');
}
async function fresh(p) {
  await p.waitForSelector('#enginePC');
  assert.ok(!(await p.locator('body').textContent()).includes(title));
  await pc(p);
  await p.waitForSelector('#engineCode');
  assert.equal(await p.isVisible('#engineQuery'),false);
}
async function run() {
  site.listen(0,'127.0.0.1');
  await once(site,'listening');
  assert.notEqual(site.address().port,47839);
  origin='http://127.0.0.1:'+site.address().port;
  note('fixture');
  await startHelper();
  let ctx = await profile('primary'), p = await tab(ctx);
  note('first trust and search');
  await fresh(p);
  assert.ok(await p.locator('[data-nav-id="knowledge"][aria-current="page"]').count() > 0);
  assert.equal(records.length,0);
  await pair(p);await read(p);await keyCheck(p);
  note('reload');
  await p.reload();await linked(p);await keyCheck(p);
  assert.ok(total('reconnect')>0);
  note('new tab');
  const second=await tab(ctx);
  await linked(second);await read(second);
  await second.close();await p.bringToFront();await read(p);
  note('close and restart browser');
  await ctx.close();
  ctx=await profile('primary');p=await tab(ctx);
  await linked(p);await keyCheck(p);
  note('expired in-memory session');
  const prior=total('reconnect');
  await waitReply('expire');
  await read(p);
  assert.ok(total('reconnect')>prior);
  note('offline PC and automatic recovery after client restart');
  await stopHelper();
  await p.reload();
  await p.waitForSelector('#engineRetry');
  assert.equal(await p.isVisible('#engineCode'),false);
  await keyCheck(p);
  await startHelper();
  await linked(p,30000);await read(p);
  note('another PC profile must not inherit trust');
  await stopHelper();
  await startHelper('alternate');
  const proofs = total('reconnect');
  await p.reload();
  await p.waitForSelector('#engineRetry');
  assert.equal(total('reconnect'),proofs);
  assert.ok(!(await p.locator('body').textContent()).includes(title));
  await keyCheck(p);
  await stopHelper();
  await startHelper();
  await linked(p,30000);
  note('website outage, no stale account access');
  siteOnline=false;
  await p.reload();await p.waitForSelector('#gate:not([hidden]) a, #gate:not([hidden]) button');
  assert.ok(!(await p.locator('body').textContent()).includes(title));
  siteOnline=true;
  await p.reload();await linked(p);
  note('signed-out tab and another account');
  await p.locator('#engineHits .open').first().click();
  await p.waitForSelector('#engineReader[open]');
  owner=null;
  await p.evaluate(()=>dispatchEvent(new Event('focus')));
  await p.waitForSelector('#app[hidden]',{state:'attached'});
  assert.ok(!(await p.locator('body').textContent()).includes(title));
  owner=bob;
  await p.reload();await fresh(p);
  assert.equal(records.filter(r=>r.owner===bob).length,0);
  owner=alice;
  await p.reload();await linked(p);
  note('fresh browser profile');
  const stranger=await profile('new-profile');
  await fresh(await tab(stranger));
  assert.ok(!records.some(r=>r.profile==='new-profile'));
  await stranger.close();
  assert.equal(total('pair'),1);
  assert.ok(total('challenge')>=4 && total('reconnect')>=4);
  note('local revocation');
  await waitReply('revoke');
  await p.reload();await fresh(p);
  assert.equal(total('pair'),1);
  note('explicitly trust again and disconnect');
  await pair(p);await keyCheck(p);
  const stillOpen = await tab(ctx);
  await linked(stillOpen);
  await p.bringToFront();
  await p.locator('.engine-status details summary').click();
  await p.click('#engineDisconnect');
  await p.waitForSelector('#engineQuery',{state:'hidden'});
  await stillOpen.waitForSelector('#engineQuery',{state:'hidden'});
  assert.ok(!(await stillOpen.locator('body').textContent()).includes(title));
  await stillOpen.close();
  const resumed=total('reconnect');
  await p.reload();await fresh(p);
  assert.equal(total('reconnect'),resumed);
  assert.equal(total('pair'),2);
  assert.equal(total('unpair'),1);
  assert.deepEqual(violations,[]);
  console.log(JSON.stringify({pass:true,pairings:total('pair'),reconnections:total('reconnect'),violations:0}));
}
run().catch(e=>{
  // Failures never expose synthetic keys, one-time codes, proofs or bearer strings.
  const message = ['port-in-use','helper-timeout','helper-protocol','helper-exit'].includes(e.message) ? e.message : e.name;
  console.error('trust failure:',step,message,e.stack?.split('\n').find(line=>line.includes('knowledge-trust-browser.cjs')));
  process.exitCode=1;
}).finally(async()=>{
  await Promise.all([...contexts].map(ctx=>ctx.close()));
  await stopHelper();
  site.close();
});
