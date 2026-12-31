'use strict';
// Real local app, SQLite and authenticated CORS bridge on a synthetic profile.
// Optional --live requires explicit environment variables and never submits a lesson.
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {once}=require('node:events');
const fs=require('node:fs'),path=require('node:path');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../scripts/smoke-server-env');
const live=process.argv.includes('--live');
const secret=randomBytes(24).toString('hex');
const temp=path.join(__dirname,'..','.tmp');
fs.mkdirSync(temp,{recursive:true});
const dir=fs.mkdtempSync(path.join(temp,'knowledge-ui-'));
const env={...smokeServerEnv(dir,0),AUTH_BOOTSTRAP_SECRET:secret,TTS_ENABLED:'false'};
// Send the ephemeral bridge port to this isolated server. Keep the navigation
// a genuine loopback HTTP response (a browser-fulfilled document loses its
// network address space). The CSP still grants only one specific local port.
const fixtureBootstrap = `
let fixturePort;
process.on('message', args => {
  if (Number.isInteger(args.fixturePort) && args.fixturePort > 1024 && args.fixturePort !== 47839) {
    fixturePort = args.fixturePort;
    process.send({fixtureConfigured:true});
  }
});
const Response = require('node:http').ServerResponse;
const setHeader = Response.prototype.setHeader;
Response.prototype.setHeader = function(name,value) {
  if (fixturePort && name.toLowerCase()==='content-security-policy' && this.req?.url==='/knowledge-classic.html') {
    value = value.replace('http://127.0.0.1:47839','http://127.0.0.1:'+fixturePort);
  }
  return setHeader.call(this,name,value);
};
`;
const site=spawn(process.execPath,['-e',fixtureBootstrap+SMOKE_SERVER_BOOTSTRAP],{env,stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
let engine,browser;
async function main(){
  const base='http://127.0.0.1:'+await waitForSmokeServer(site,45000);
  assert.notEqual(new URL(base).port,'47839');
  await waitForSmokeHealth(base,{timeoutMs:65000});
  engine=spawn('python',['-B','-u','tests/knowledge-local-serve.py',base,...(live?['--live']:[])],
    {env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir,PYTHONUTF8:'1'},windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:engine.stdout});
  const {fixture:code,port}=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('engine-start')),155000);
    lines.on('line',line=>{const v=JSON.parse(line);if(v.fixture){clearTimeout(timer);resolve(v);}});
    engine.once('exit',()=>{clearTimeout(timer);reject(Error('engine-exit'));});
  });
  assert.ok(Number.isInteger(port)&&port>1024&&port<=65535&&port!==47839);
  const configured=once(site,'message');
  site.send({fixturePort:port});
  assert.equal((await configured)[0].fixtureConfigured,true);
  browser=await chromium.launch({headless:true,channel:process.env.LP_CHROME_CHANNEL||'chromium'});
  const context=await browser.newContext({locale:'ru-RU',serviceWorkers:'block'});
  const standard='http://127.0.0.1:47839';
  const local='http://127.0.0.1:'+port;
  const violations=[];
  let active=false;
  await context.route('**/*',async route=>{
    const r=route.request(),u=new URL(r.url());
    if(u.port==='47839'){violations.push('reserved-client-port');return route.abort();}
    if(!active&&u.origin===base&&r.method()==='GET'&&u.pathname==='/js/knowledge/local-engine.mjs'){
      const response=await route.fetch({maxRedirects:0});
      const body=(await response.text()).replace(standard,local);
      return route.fulfill({status:response.status(),contentType:'text/javascript',body});
    }
    if(u.origin===base&&(!active||r.method()==='GET'&&['/api/auth/me','/api/me/assistant'].includes(u.pathname)))return route.continue();
    if(u.origin===local&&engine.exitCode===null&&u.pathname.startsWith('/v1/')&&['OPTIONS','POST'].includes(r.method()))return route.continue();
    if(active)violations.push(r.resourceType());
    return route.abort();
  });
  const auth=await context.request.post(base+'/api/auth/bootstrap-login',{data:{secret}});
  assert.equal(auth.status(),200);
  const p=await context.newPage();
  p.setDefaultTimeout(40000);
  p.on('pageerror',()=>violations.push('application-error'));
  await p.goto(base+'/knowledge-classic.html');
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
  if(!live){
    for(const word of ['סַפָּר','סֵפֶר']){
      await p.fill('#engineQuery',word);
      await p.click('#engineFind');
      await p.waitForSelector('#engineHits:not([aria-busy=true])',{state:'attached'});
      const top=p.locator('#engineHits article').first();
      assert.match(await top.innerText(),/Огласовки совпадают/);
      assert.match(await p.locator('#engineHits').innerText(),/чтение не подтверждено/);
      await top.locator('button.open').click();
      assert.equal(await p.locator('#engineReader mark').innerText(),word);
      await p.keyboard.press('Escape');
    }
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
  if(!live){
    // Real authenticated local bridge, same tab, persistent UI state only.
    await p.selectOption('#engineField','title');
    await p.selectOption('#enginePageSize','50');
    await p.fill('#engineQuery','Reload Fixture');await p.click('#engineFind');
    await p.waitForFunction(()=>document.querySelectorAll('#engineHits article').length===50&&!document.querySelector('#engineHits')?.hasAttribute('aria-busy'));
    await p.click('#engineMore');
    await p.waitForFunction(()=>document.querySelectorAll('#engineHits article').length===10&&!document.querySelector('#engineHits')?.hasAttribute('aria-busy'));
    const stored=await p.evaluate(()=>{const k=Object.keys(sessionStorage).find(k=>k.startsWith('lp:knowledge:local-view:v1:'));return k?{key:k,value:JSON.parse(sessionStorage.getItem(k))}:null;});
    assert.deepEqual(stored?.value,{query:'Reload Fixture',field:'title',mode:'hybrid',offset:50,limit:50});
    active=false;await p.reload();await p.waitForSelector('#engineQuery');active=true;
    await p.waitForFunction(()=>document.querySelector('#enginePageJump')?.value==='2'&&document.querySelectorAll('#engineHits article').length===10&&!document.querySelector('#engineHits')?.hasAttribute('aria-busy'));
    assert.equal(await p.inputValue('#engineQuery'),'Reload Fixture');assert.equal(await p.inputValue('#engineField'),'title');assert.equal(await p.inputValue('#enginePageSize'),'50');assert.equal(await p.inputValue('#engineMode'),'lexical');
    assert.ok(!(await p.isVisible('#engineCode')),'reload unexpectedly requested pairing');
    // Simulate a previously valid page that no longer exists in current count.
    await p.evaluate(({key,value})=>sessionStorage.setItem(key,JSON.stringify({...value,offset:500})),stored);
    active=false;await p.reload();await p.waitForSelector('#engineQuery');active=true;
    await p.waitForFunction(()=>document.querySelector('#enginePageJump')?.value==='2'&&document.querySelectorAll('#engineHits article').length===10&&!document.querySelector('#engineHits')?.hasAttribute('aria-busy'));
    assert.match(await p.locator('#engineExplain').innerText(),/доступная страница/);
    const clamped=await p.evaluate(k=>JSON.parse(sessionStorage.getItem(k)),stored.key);assert.equal(clamped.offset,50);
    await p.locator('#engineDisconnect').evaluate(el=>el.click());
    await p.waitForFunction(()=>!Object.keys(sessionStorage).some(k=>k.startsWith('lp:knowledge:local-view:v1:')));
    console.log('local same-tab reload, profile-scoped query/filter/page/size restoration and clamp/disconnect cleanup passed');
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
