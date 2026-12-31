'use strict';
// Usage: node scripts/premium/knowledge-browser-smoke.cjs. Optional
// LP_KNOWLEDGE_PERSISTENT=1 LP_KNOWLEDGE_DOCS=6315 LP_KNOWLEDGE_LINES=54.
// Use ordinary disk-backed storage for scale tests. All materials are generated,
// the server has a fresh test DB, and all external traffic is blocked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const JSZip = require('jszip');
const root = path.resolve(__dirname,'../..');
const persistent = process.env.LP_KNOWLEDGE_PERSISTENT === '1';
if (persistent) {
  // Playwright owns and removes the temporary Chromium profile. Never point
  // it at an existing browser profile, even for a disk-backed measurement.
  const scratch = path.join(root,'.tmp','knowledge-bench');
  fs.mkdirSync(scratch,{recursive:true});
  process.env.TEMP=process.env.TMP=process.env.TMPDIR=scratch;
}
const { chromium } = require('playwright');
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer, waitForSmokeHealth } = require('../smoke-server-env');
const { REQUIRED_CONSENT_VERSION } = require('../../db/learnerArtifactsRepo');
const count = Number(process.env.LP_KNOWLEDGE_DOCS || 120);
const lines = Number(process.env.LP_KNOWLEDGE_LINES || 3);
assert.ok(Number.isInteger(count) && count >= 120 && count <= 7000);
assert.ok(Number.isInteger(lines) && lines >= 1 && lines <= 100);
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lp-knowledge-smoke-'));
const secret = randomBytes(24).toString('hex');
const env = { ...smokeServerEnv(dir,0), AUTH_BOOTSTRAP_SECRET:secret, TTS_ENABLED:'false' };
const bootstrap = SMOKE_SERVER_BOOTSTRAP + [
  'process.once("message", async () => {',
  '  const sql = require("./db/sqlite");',
  '  await sql._exec(sql.getDb(), "INSERT INTO users(id, role) VALUES (\'fixtureB\',\'learner\')");',
  '  const s = await require("./db/identityRepo").createSession("fixtureB");',
  '  process.send({cookie:s.cookieValue});',
  '});',
].join('\n');
const child = spawn(process.execPath,['-e',bootstrap],{cwd:root,env,stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
let browser, base, page, desktop, log='';
const launchOptions=process.env.LP_TEST_CHROME?{channel:'chrome',headless:true}:{headless:true};
child.stderr.on('data',chunk => { log=(log+chunk).slice(-2000); });
const marker = 'localonly'+randomBytes(8).toString('hex');
const passage = 'מפעלי תעשיית הנייר בישראל משתמשים במים. '+marker;
const query = 'бумажная промышленность Израиля';
const file = (name,data) => ({ name:marker+'-'+name, mimeType:'application/octet-stream', buffer:Buffer.from(data) });
async function zip(name,entries) {
  const z = new JSZip();
  for(const [key,value] of Object.entries(entries)) z.file(key,value);
  return file(name,await z.generateAsync({type:'nodebuffer', compression:'DEFLATE'}));
}
// Two PDF pages with explicit physical positions, independent printed
// labels, a searchable text layer and an image-only second page.
function pdf() {
  const stream = s => '<< /Length '+s.length+' >>\nstream\n'+s+'\nendstream';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /D /St 17 >>] >> >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 612 792] >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /Resources << >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F1 14 Tf 60 720 Td (Pageproof '+marker+') Tj ET'),
    stream('q 100 0 0 100 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /G ID A EI Q'),
  ];
  let s='%PDF-1.4\n',xref='xref\n0 8\n0000000000 65535 f \n';
  objects.forEach((body,i)=>{
    xref += String(s.length).padStart(10,'0')+' 00000 n \n';
    s += (i+1)+' 0 obj\n'+body+'\nendobj\n';
  });
  return file('proof.pdf',s+xref+'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n'+s.length+'\n%%EOF\n');
}
async function corpus() {
  const pdfFile = pdf();
  const source = [
    file('industry.txt','הקדמה\n'+passage),
    file('rights.html','<title>&lt;img src=x onerror=alert(1)&gt;</title><img src="https://example.invalid/'+marker+'"><p>בקרת־איכות</p>'),
    await zip('wheels.docx',{'word/document.xml':'<w:document><w:body><w:p/><w:p><w:r><w:t>הנה מֵסַב הגלגל.</w:t></w:r></w:p></w:body></w:document>'}),
    await zip('story.epub',{
      'META-INF/container.xml':'<container><rootfile full-path="book.opf"/></container>',
      'book.opf':'<package><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      'a.xhtml':'<body><p>סיפורים לילדים</p></body>'
    }),
    pdfFile,
    file('broken.pdf','%PDF-1.3\nbad'),
    file('same.txt','הקדמה\n'+passage),
    file('jerusalem.txt','История Иерусалима в письмах горожан.'),
    file('barber.txt','בחנות עבד סַפָּר מנוסה.'),
    file('book.txt','קניתי סֵפֶר חדש.'),
    file('rail.txt','תולדות מסילות הברזל במאה הקודמת.'),
    file('water.txt','Переработка воды в пустыне.'),
    file('wheel.txt','Слесарь заменил подшипник колеса.'),
    file('false-positives.txt','הוא סָפַר עד עשר.\nבקרת תהליך לשיפור איכות המוצר.\nהנייר הגיע לישראל מצרפת.'),
  ];
  for(let i=source.length;i<count;i++) {
    const body = Array.from({length:lines},(_,k)=>'פרק '+i+' שורה '+k+
      ' מתוך מסמך לימודי על חיי העיר. דוגמה לסדר חדש בתיקייה.').join('\n');
    source.push(file(i+'.txt', body));
  }
  return source;
}

const leaks=[], errors=[], writes=[];
let observe=false;
async function device(mobile=false) {
  const context=(!mobile && desktop) || await browser.newContext({locale:'ru-RU',serviceWorkers:'block',
    ...(mobile?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}:{})});
  await context.route('**/*',route=>{
    const r=route.request(),url=r.url();
    if (observe) {
      const body=r.postDataBuffer();
      if (!url.startsWith(base+'/') || url.includes(marker) || body?.includes(marker) ||
          body?.includes(query) || body?.includes('תעשיית הנייר')) leaks.push(r.resourceType());
      if (!['GET','HEAD'].includes(r.method())) writes.push(new URL(url).pathname);
    }
    return url.startsWith(base+'/')?route.continue():route.abort();
  });
  const login=await context.request.post(base+'/api/auth/bootstrap-login',{data:{secret}});
  assert.equal(login.status(),200);
  const user=await login.json();
  assert.equal((await context.request.post(base+'/api/auth/consent',{headers:{'X-LP-CSRF':user.csrf},
    data:{key:'cloud_texts',granted:true,version:REQUIRED_CONSENT_VERSION}})).status(),200);
  const p=await context.newPage();
  p.on('pageerror',error=>errors.push(error.message.slice(0,120)));
  p.on('dialog',async dialog=>{errors.push('Unexpected dialog');await dialog.dismiss();});
  return {context,p,id:user.user.id};
}

async function state(id) {
  return page.evaluate(async id=>{
    const open=indexedDB.open('lp-knowledge-'+id);
    const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    open.onupgradeneeded=()=>open.transaction.abort();
    const db=await request(open);
    try {
      const tx=db.transaction(['sources','docs','files','pages']);
      const [s,docs,files,pages]=await Promise.all([request(tx.objectStore('sources').getAll()),
        ...['docs','files','pages'].map(n=>request(tx.objectStore(n).count()))]);
      return {docs,files,pages,stats:s[0]?.stats,state:s[0]?.state};
    } finally {db.close();}
  },id);
}

async function searchAndRead(text,expected) {
  const started=performance.now();
  await page.fill('#query',text);
  await page.press('#query','Enter');
  const result=page.locator('#results article').first();
  await result.filter({hasText:expected}).waitFor({timeout:20000});
  await result.locator('button.open').click({timeout:20000});
  await page.locator('#reader[open] #passage').filter({hasText:expected}).waitFor({timeout:10000});
  return Math.round(performance.now()-started);
}

// A separate worker exercise using an actual browser directory handle in
// the disposable profile. This is OPFS, not an automated Windows consent test.
async function directoryChecks(phone) {
  const result=await phone.p.evaluate(async ({user,marker})=>{
    let sequence=0;
    const worker=new Worker('/js/knowledge/worker.mjs',{type:'module'});
    function send(method,args={}) {
      const id=++sequence;
      return new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error(method+' timeout')),10000);
        worker.onmessage=({data})=>{
          if(data.id!==id)return;
          clearTimeout(timeout);
          if(data.error)reject(Error(data.error));
          else resolve(data.result);
        };
        worker.postMessage({id,method,args});
      });
    }
    try {
      await send('init',{user});
      const handle=await (await navigator.storage.getDirectory()).getDirectoryHandle(marker,{create:true});
      const sub=await handle.getDirectoryHandle('edition',{create:true});
      async function write(dir,txt) {
        const f=await dir.getFileHandle('a.txt',{create:true});
        const out=await f.createWritable();
        await out.write(txt);
        await out.close();
      }
      await write(handle,'גרסה ראשונה');
      await write(sub,'גרסה ראשונה');
      const initial=await send('scan',{handle});
      const first=await send('list');
      const {sha256,documentId}=first.docs[0];
      const id=first.sources[0].id;
      await send('scan',{id});
      const repeat=await send('list');
      const original=await send('original',{sha256});
      const issued=await original.text();
      await write(sub,'גרסה אחרת');
      await send('scan',{id});
      const changed=await send('list');
      await handle.removeEntry('a.txt');
      await send('scan',{id});
      const missing=await send('list');
      const stale=await send('original',{sha256}).then(()=>true,()=>false);
      const backup=await send('backup');
      await send('disconnect',{id});
      const detached=await send('list');
      const after=await (await (await sub.getFileHandle('a.txt')).getFile()).text();
      const restored=await send('restore',{file:backup});
      const restoredAgain=await send('restore',{file:backup});
      return {initial,issued,after,stable:repeat.docs[0].documentId===documentId,
        copies:first.docs[0].files.length,unchanged:repeat.sources[0].stats.unchanged,
        changed:changed.docs.length,remaining:missing.docs.length,stale,
        detached:detached.docs.length,restored,restoredAgain};
    } finally {worker.terminate();}
  },{user:phone.id,marker});
  assert.deepEqual(result,{initial:'ready',issued:'גרסה ראשונה',after:'גרסה אחרת',stable:true,
    copies:2,unchanged:2,changed:2,remaining:1,stale:false,detached:0,restored:1,restoredAgain:0});
}

async function main() {
  base='http://127.0.0.1:'+await waitForSmokeServer(child,45000);
  await waitForSmokeHealth(base,{timeoutMs:65000});
  browser=await chromium.launch(launchOptions);
  if(persistent) desktop=await chromium.launchPersistentContext('',{...launchOptions,locale:'ru-RU',serviceWorkers:'block'});
  const first=await device();
  page=first.p;
  const files=await corpus();
  await page.goto(base+'/library.html',{waitUntil:'domcontentloaded'});
  const entrance=page.locator('.room-knowledge-entry a[href="/knowledge.html"]');
  await entrance.waitFor();
  for(const width of [380,481,550,1280]){
    await page.setViewportSize({width,height:850});
    assert.equal(await entrance.evaluate(a=>{
      const r=a.getBoundingClientRect();
      return a.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)) &&
        document.documentElement.scrollWidth<=innerWidth+1;
    }),true,'Room header at '+width);
  }
  await entrance.click();
  await page.waitForURL(base+'/knowledge.html',{waitUntil:'domcontentloaded'});
  await page.goto(base+'/knowledge-classic.html');
  await page.locator('#pickFiles').waitFor();
  observe=true;
  const chooser=page.waitForEvent('filechooser');
  await page.click('#pickFiles');
  await (await chooser).setFiles(files.slice(0,120));
  await page.locator('#pause').click();
  await page.locator('#cancel').click();
  await page.locator('#progress').waitFor({state:'hidden'});
  assert.equal((await state(first.id)).state,'stopped');

  await page.setInputFiles('#files',files.slice(0,120));
  await page.waitForFunction(()=>document.querySelector('#progress progress')?.value>0);
  await page.click('#pause');
  const before=await state(first.id);
  assert.ok(before.docs>0 && before.docs<119);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('#app').waitFor();
  assert.equal((await state(first.id)).state,'interrupted');
  await page.evaluate(()=>{
    window.frameDelays=[];
    // FileChooser.setFiles serializes buffers into the page. Time this
    // separately from the real change event, postMessage and IDB indexing.
    let previous=performance.now();
    window.selectStart=previous;
    document.querySelector('#files').addEventListener('change',()=>{
      const now=performance.now();
      window.selection={pickerMs:Math.round(now-window.selectStart),
        pickerMaxGap:Math.round(Math.max(now-previous,...window.frameDelays))};
      previous=now;
      window.frameDelays=[];
    },{capture:true,once:true});
    function sample() {
      const now=performance.now();
      window.frameDelays.push(now-previous);previous=now;requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  if(count>=500) {
    await page.exposeFunction('reportBenchmark',done=>console.log(JSON.stringify({done,count,elapsedMs:Math.round(performance.now()-start)})));
    await page.evaluate(()=>{
      const bar=document.querySelector('#progress progress');
      let next=500;
      new MutationObserver(()=>{
        if(bar.value>=next) { window.reportBenchmark(bar.value); next+=500; }
      }).observe(bar,{attributes:true,attributeFilter:['value']});
    });
  }
  const start=performance.now();
  await page.setInputFiles('#files',files);
  await page.locator('#progress').waitFor();
  await page.locator('#progress').waitFor({state:'hidden', timeout:Math.max(60000,count*100)});
  const ms=Math.round(performance.now()-start);
  const index=await state(first.id);
  const budget=await page.evaluate(async()=>{
    const times=[...window.frameDelays].sort((a,b)=>a-b);
    return {...window.selection,frames:times.length,p95:Math.round(times[Math.floor(times.length*0.95)]),
      max:Math.round(times.at(-1)),slowFrames:times.filter(t=>t>50).length,
      usageBytes:(await navigator.storage.estimate()).usage};
  });
  if(count>=500) console.log(JSON.stringify({persistent,ms,index,budget}));
  assert.equal(index.state,'ready');
  assert.equal(index.docs,count-2);
  assert.equal(index.files,count);
  assert.equal(index.stats.errors,1);
  // The PDF may have been committed just before interruption, so its OCR
  // status must be checked on the persistent document, not just the last run.
  await page.selectOption('#sort','ocrPending');
  await page.locator('#results article button.open').filter({hasText:'proof'}).waitFor();
  assert.equal(await page.locator('#results article').count(),1);
  await page.selectOption('#sort','recent');
  assert.ok(index.stats.unchanged>=before.docs);
  await page.setInputFiles('#files',files.slice(0,120));
  await page.locator('#progress').waitFor();
  await page.locator('#progress').waitFor({state:'hidden'});
  const again=await state(first.id);
  assert.equal(again.stats.unchanged,119);
  assert.equal(again.docs,index.docs);
  assert.equal(again.pages,index.pages);

  const timings=[];
  for (const [q,match] of [
    [query,'תעשיית הנייר'], ['подшипник','подшипник колеса'], ['מֵסַב גלגל','מֵסַב הגלגל'],
    ['рассказы для детей','סיפורים לילדים'], ['היסטוריה של ירושלים','История Иерусалима'],
    ['"בקרת איכות"','בקרת־איכות'], ['סֵפֶר','סֵפֶר'], ['סַפָּר','סַפָּר'],
    ['история железных дорог','תולדות מסילות הברזל'], ['מיחזור מים','Переработка воды'],
    ['Pageproof','Pageproof']
  ]) {
    timings.push(await searchAndRead(q,match));
    if(q===query) {
      assert.equal(await page.innerText('#passage'),passage);
      await page.click('#study');
      await page.locator('#lessonDialog[open]').waitFor({timeout:10000});
      await page.keyboard.press('Escape');
    }
    if(q==='Pageproof') {
      assert.match(await page.innerText('#locator'),/17/);
      await page.click('#next');
      await page.waitForFunction(()=>document.querySelector('#locator')?.innerText.includes('18'));
    }
    await page.keyboard.press('Escape');
  }
  const phone=await device(true);
  assert.equal(first.id,phone.id);
  await phone.p.goto(base+'/knowledge-classic.html');
  await phone.p.locator('#pickFiles').waitFor();
  await phone.p.selectOption('#lang','he');
  await phone.p.waitForFunction(()=>document.documentElement.dir==='rtl');
  assert.equal(await phone.p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal((await phone.p.innerText('body')).includes(marker),false);

  await directoryChecks(phone);
  const reply=once(child,'message');
  child.send('fixtureB');
  const [{cookie}]=await reply;
  assert.ok(cookie);
  await first.context.addCookies([{name:'lp_session',value:cookie,url:base,httpOnly:true}]);
  assert.equal((await (await first.context.request.get(base+'/api/auth/me')).json()).user.id,'fixtureB');
  await page.reload();
  await page.locator('#pickFiles').waitFor();
  assert.equal((await page.innerText('body')).includes(marker),false);
  assert.equal(await page.locator('#results article').count(),0);
  await page.setInputFiles('#files',[file('other.txt','לימוד משותף')]);
  await page.locator('#query').waitFor();
  assert.equal((await state('fixtureB')).docs,1);
  assert.equal((await state(first.id)).docs,index.docs);
  assert.deepEqual(leaks,[]);
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({pass:true,persistent,count,lines,index,ms,budget,searchToReaderMs:timings,leaks,writes,accounts:2,profiles:2}));
}
main().catch(async error=>{
  console.error(error,log,errors,leaks,writes);
  if(page&&!page.isClosed()) console.error((await page.innerText('body').catch(()=>'' )).slice(0,1200));
  process.exitCode=1;
}).finally(async()=>{
  if(desktop) await desktop.close();
  if(browser) await browser.close();
  child.kill();
});
