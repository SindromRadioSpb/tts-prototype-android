'use strict';
// Real local app, SQLite and authenticated CORS bridge on a synthetic profile.
// Optional --live requires explicit environment variables and never submits a lesson.
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {once}=require('node:events');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../scripts/smoke-server-env');
const live=process.argv.includes('--live');
const secret=randomBytes(24).toString('hex');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'knowledge-ui-'));
const env={...smokeServerEnv(dir,0),AUTH_BOOTSTRAP_SECRET:secret,TTS_ENABLED:'false'};
const site=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{env,stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
let engine,browser;
async function main(){
  const base='http://127.0.0.1:'+await waitForSmokeServer(site,45000);
  await waitForSmokeHealth(base,{timeoutMs:65000});
  engine=spawn('python',['-B','-u','tests/knowledge-local-serve.py',base,...(live?['--live']:[])],
    {env:{...process.env,PYTHONUTF8:'1'},windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:engine.stdout});
  const code=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('engine-start')),155000);
    lines.on('line',line=>{const v=JSON.parse(line);if(v.fixture){clearTimeout(timer);resolve(v.fixture);}});
    engine.once('exit',()=>{clearTimeout(timer);reject(Error('engine-exit'));});
  });
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({locale:'ru-RU',serviceWorkers:'block'});
  const local='http://127.0.0.1:47839';
  const violations=[];
  let active=false;
  await context.route('**/*',route=>{
    const r=route.request(),u=new URL(r.url());
    if(u.origin===base&&(!active||r.method()==='GET'&&['/api/auth/me','/api/me/assistant'].includes(u.pathname)))return route.continue();
    if(u.origin===local&&['OPTIONS','POST'].includes(r.method()))return route.continue();
    if(active)violations.push(r.resourceType());
    return route.abort();
  });
  const auth=await context.request.post(base+'/api/auth/bootstrap-login',{data:{secret}});
  assert.equal(auth.status(),200);
  const p=await context.newPage();
  p.setDefaultTimeout(40000);
  p.on('pageerror',()=>violations.push('application-error'));
  await p.goto(base+'/knowledge.html');
  await p.click('#enginePC');
  const stamp=Date.now();
  active=true;
  await p.fill('#engineCode',code);await p.click('#enginePair');
  await p.waitForSelector('#engineQuery');
  await p.waitForSelector('#engineHits .open');
  console.log('paired to catalog ms',Date.now()-stamp);
  const queries=live?['бумажная промышленность Израиля','подшипник','מֵסַב','рассказы для детей','история Иерусалима','"בקרת איכות"','סֵפֶר','סַפָּר','железные дороги','מיחזור מים']:['бумажная промышленность Израиля'];
  let png=false;
  for(const [i,q] of queries.entries()){
    const start=Date.now();
    await p.fill('#engineQuery',q);await p.click('#engineFind');
    await p.waitForSelector('#engineHits:not([aria-busy=true])',{state:'attached'});
    const count=await p.locator('#engineHits .open').count();
    if(!count){console.log(JSON.stringify({i,count}));continue;}
    const item=p.locator('#engineHits article').first();
    const reason=await item.locator('bdi').innerText();
    const snippet=await item.locator('p').first().textContent({timeout:500}).catch(()=>'');
    await item.locator('button.open').click();
    await p.waitForSelector('#engineReader[open]');
    const ms=Date.now()-start;
    const matches=await p.locator('#engineReader').evaluate((e,s)=>{
      const text=e.textContent;
      const bare=text.normalize('NFKC').replace(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/g,'').replace(/־/g,' ');
      return {hebrew:/[א-ת]/.test(text),snippet:s?text.includes(s.replace(/^…|…$/g,'')):null,
        terms:[/נייר|бума/i,/תעש|промышлен/i,/ישראל|израил/i,/מיסב|מסב|подшипник/i,/ילד|дет[еи]/i,
          /ירושל|иерусалим/i,/בקרת איכות/,/ספר/,/מסיל|רכבת|железны/i,/מ[י]?חזור|מים/].map(r=>r.test(bare))};
    },snippet);
    console.log(JSON.stringify({i,count,ms,method:/нейро|смысл|семант/i.test(reason)?'neural':'lexical',...matches}));
    if(!live)assert.ok(matches.snippet&&matches.hebrew);
    if(live&&!png&&await p.isVisible('#engineOriginal')){
      await p.click('#engineOriginal');
      await p.waitForFunction(()=>document.querySelector('#engineReader img')?.naturalWidth>0);
      png=true;
      await p.click('#engineOriginal');
    }
    if(i===0){
      await p.click('#engineStudy');
      await p.waitForSelector('#lessonDialog[open]');await p.keyboard.press('Escape');
    }
    await p.keyboard.press('Escape');
  }
  if(live){
    await p.selectOption('#engineMode','semantic');
    await p.waitForSelector('#engineHits:not([aria-busy=true])',{state:'attached'});
    await p.fill('#engineQuery','Как производят бумагу на фабриках в Израиле');
    await p.click('#engineFind');
    await p.waitForSelector('#engineHits:not([aria-busy=true])',{state:'attached'});
    const semantic=p.locator('#engineHits article').first();
    assert.ok((await semantic.locator('bdi').innerText()).includes('по смыслу'));
    await semantic.locator('button.open').click();
    await p.waitForSelector('#engineReader[open] mark');
    await p.keyboard.press('Escape');
    console.log('pure E5 → exact anchor pass');
    await p.selectOption('#engineMode','hybrid');
    await p.waitForSelector('#engineHits:not([aria-busy=true])',{state:'attached'});
    for(const q of ['qzxnu920xz','אבגדהזזינק']){
      await p.fill('#engineQuery',q);await p.click('#engineFind');
      await p.waitForSelector('#engineHits:not([aria-busy=true])',{state:'attached'});
      assert.equal(await p.locator('#engineHits article').count(),0);
    }
    assert.ok(png);
  }
  assert.deepEqual(violations,[]);
  console.log(JSON.stringify({pass:true,live,png,violations}));
}
main().catch(e=>{
  // A failing browser assertion must not put the quotation or a token in logs.
  console.error(live?[e.name,e.stack?.split('\n').find(x=>x.includes('knowledge-local-browser.cjs'))]:e);
  process.exitCode=1;
}).finally(async()=>{
  if(browser)await browser.close();
  site.kill();
  if(engine&&engine.exitCode==null){
    const finished=once(engine,'exit');
    engine.stdin.end('\n');
    const guard=setTimeout(()=>engine.kill(),10000);
    await finished;clearTimeout(guard);
  }
});
