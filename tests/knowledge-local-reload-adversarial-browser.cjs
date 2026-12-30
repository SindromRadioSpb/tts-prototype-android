'use strict';
// Independent local-only reload fixture using authenticated synthetic loopback protocol.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),origin='https://fixture.invalid',local='http://127.0.0.1:47839/v1/',owner='synthetic-A',profile='a'.repeat(32),device='b'.repeat(32),token='synthetic-local-token-123456789',sha='f'.repeat(64),query='SYNTHETIC QUERY';
(async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
 const context=await browser.newContext({viewport:{width:1280,height:850},serviceWorkers:'block'});
 const page=await context.newPage(),calls=[],issues=[];
 let total=1200,authOwner=owner,profileId=profile,revoked=false;
 page.on('pageerror',e=>issues.push(e.message));page.on('dialog',d=>d.accept());
 const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Private-Network':'true'};
 await context.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   if(req.url().startsWith(local)){
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const action=u.pathname.split('/').at(-1),b=req.postDataJSON();calls.push({action,b});
    assert.equal(b.owner,authOwner);
    const reply=(data,status=200)=>route.fulfill({status,headers,json:{ok:status===200,...data}});
    if(action==='pair')return reply({token,profileId,deviceId:device,expiresIn:600});
    if(action==='challenge')return reply({challenge:['LinguistPro-Knowledge-v1',profileId,device,crypto.createHash('sha256').update('LinguistPro library/'+authOwner).digest('hex'),'d'.repeat(43)].join(':')});
    if(action==='reconnect'||action==='end-session')return revoked?reply({error:'revoked'},401):reply({token,expiresIn:600});
    if(action==='status')return revoked?reply({error:'revoked'},401):reply({state:'idle',total,documents:total,pages:total,embedded:1200,model:'multilingual-e5-large-instruct'});
    if(action==='unpair')return reply({});
    if(action==='search')return reply({mode:b.mode,hits:Array.from({length:Math.min(b.limit,Math.max(0,total-b.offset))},(_,i)=>({title:'PRIVATE FIXTURE TITLE',snippet:'PRIVATE FIXTURE SNIPPET',sha256:sha,anchor:'pdf:'+(1+i+b.offset),revision:77,physical:1+i+b.offset})),total,totalExact:true,matchedPages:total,matchedDocuments:total,more:b.offset+b.limit<total});
    throw Error('unexpected local action '+action);
   }
   assert.equal(u.origin,origin);
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><main id="engine"></main>'});
   if(u.pathname==='/api/auth/me')return route.fulfill({json:{ok:true,user:{id:authOwner},csrf:'fake-csrf'}});
   if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
   if(u.pathname.startsWith('/api/knowledge-remote'))issues.push('remote API dispatched while local');
   return route.fulfill({status:404,body:''});
 });
 async function mount(){await page.evaluate(async owner=>{const {connectLibrary}=await import('/js/knowledge/local-engine.mjs');window.ui=await connectLibrary({owner,lang:'en',root:document.querySelector('#engine')});},authOwner);}
 async function reload(){calls.length=0;await page.reload();await mount();}
 const searches=()=>calls.filter(x=>x.action==='search').map(x=>x.b);
 async function waitRequest(spec){for(let i=0;i<100;i++){if(searches().some(x=>Object.keys(spec).every(k=>x[k]===spec[k])))break;await page.waitForTimeout(50);}assert.ok(searches().some(x=>Object.keys(spec).every(k=>x[k]===spec[k])),JSON.stringify(searches()));await page.locator('#engineHits .open').first().waitFor();}
 async function enter(){await page.locator('#engineHits .open').first().waitFor();await page.locator('#engineQuery').fill(query);await page.selectOption('#engineField','text');await page.selectOption('#engineMode','hybrid');await page.selectOption('#enginePageSize','50');await page.press('#engineQuery','Enter');await waitRequest({query,field:'text',mode:'hybrid',limit:50,offset:0});await page.locator('#enginePageJump').fill('12');await page.locator('#engineJump').click();await waitRequest({query,field:'text',mode:'hybrid',limit:50,offset:550});}
 await page.goto(origin);await mount();assert.equal(calls.length,0);
 await page.click('#enginePC');await page.fill('#engineCode','ab3456789012');await page.press('#engineCode','Enter');await enter();
 const key='lp:knowledge:local-view:v1:'+owner+':'+profile+':'+device;
 const saved=await page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)),key);
 assert.deepEqual(saved,{query,field:'text',mode:'hybrid',limit:50,offset:550});
 assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(Object.entries(sessionStorage))),/PRIVATE FIXTURE|synthetic-local-token|pdf:/);
 await reload();await waitRequest(saved);assert.equal(searches().length,1);assert.equal(calls.some(x=>x.action==='pair'),false);assert.equal(await page.inputValue('#engineQuery'),query);
 total=120;await reload();await waitRequest({...saved,offset:100});assert.ok(searches().length<=3);
 total=1200;await page.evaluate(k=>sessionStorage.setItem(k,JSON.stringify({query:'x'.repeat(10000),field:'../../etc',mode:'invalid',limit:999,offset:-1})),key);await reload();await waitRequest({query:'',offset:0,limit:25});
 await enter();
 // New authenticated profile with same owner + device ID: old view erased, not dispatched.
 profileId='c'.repeat(32);
 await page.evaluate(async ({owner,profileId,device})=>{const {devices}=await import('/js/knowledge/trust.mjs');const t=await devices(owner);const reg=await t.prepare();await reg.save({profileId,deviceId:device});t.close();},{owner,profileId,device});
 await reload();await waitRequest({query:'',offset:0,limit:25});assert.ok(searches().every(s=>s.query!==query));assert.equal(await page.evaluate(k=>sessionStorage.getItem(k),key),null);
 await enter();
 const profileKey='lp:knowledge:local-view:v1:'+owner+':'+profileId+':'+device;
 authOwner='synthetic-B';await reload();await page.waitForTimeout(150);assert.equal(searches().length,0);assert.equal(await page.evaluate(k=>sessionStorage.getItem(k),profileKey),null);
 await page.click('#enginePC');await page.fill('#engineCode','ab3456789012');await page.press('#engineCode','Enter');await enter();
 const accountKey='lp:knowledge:local-view:v1:'+authOwner+':'+profileId+':'+device;
 revoked=true;await reload();await page.waitForTimeout(500);assert.equal(searches().length,0);assert.equal(await page.locator('#engineHits .open').count(),0);assert.equal(await page.evaluate(k=>sessionStorage.getItem(k),accountKey),null);
 assert.deepEqual(issues,[]);
 console.log('Local-only reload adversarial: exact minimal restored view after reconnect, no re-pair, bounds/shrink, invalid state ignored, revoke clears, no remote API or source data.');
 await context.close();
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
