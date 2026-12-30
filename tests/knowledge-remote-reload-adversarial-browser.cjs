'use strict';
// Synthetic reload fixture; no actual user data, account, remote connection, or external network.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),device={pcId:'a'.repeat(32),profileId:'b'.repeat(32),generation:1,online:true,enabled:true};
const query='SYNTHETIC QUERY', spec={query,field:'text',mode:'hybrid',limit:50,offset:550};
(async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 const page=await context.newPage(),network=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 await context.route('**/*',async route=>{
   const u=new URL(route.request().url());assert.equal(u.origin,'https://fixture.invalid');network.push(u.pathname);
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><main id="local">LOCAL SENTINEL</main><main id="root"></main>'});
   if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
   return route.fulfill({status:404,body:''});
 });
 async function mount({owner='A',dev=device,valid=true,paired=true,connectFailure='',activate=true,total=1200,devices=null}={}){
   await page.evaluate(async opts=>{
    const {mountRemoteLibrary}=await import('/js/knowledge/remote-ui.mjs');
    window.calls=[];window.valid=opts.valid;window.paired=opts.paired;window.total=opts.total;
    const log=(op,args)=>window.calls.push({op,args});
    const transport={
      devices:async()=>{log('devices');return opts.devices||[opts.dev];},
      isPaired:async()=>window.paired,
      pair:async()=>{log('pair');throw Error('unexpected pairing');},
      connect:async d=>{log('connect',d);if(opts.connectFailure)throw Error(opts.connectFailure);},
      close:()=>log('close'),revoke:async()=>{log('revoke');window.paired=false;},
      request:async(op,args)=>{
        log(op,args);if(op==='status')return {semanticAvailable:true};
        if(op==='search'){const n=Math.min(args.limit,Math.max(0,window.total-args.offset));return {
          hits:Array.from({length:n},(_,i)=>({handle:(args.offset+i+1).toString(16).padStart(32,'0'),title:'PRIVATE FIXTURE TITLE '+(args.offset+i+1),snippet:'PRIVATE FIXTURE SNIPPET'})),
          mode:args.mode,more:args.offset+n<window.total,nextOffset:args.offset+n<window.total?args.offset+n:null,offset:args.offset,limit:args.limit,scanned:n,skippedUnavailable:0,indexCounts:true,countUnit:'pages',totalExact:true,total:window.total,matchedPages:window.total,matchedDocuments:17,countScope:'exact'};}
        throw Error('invalid');
      }};
    window.remote=mountRemoteLibrary({root:document.querySelector('#root'),owner:opts.owner,lang:'en',mobile:true,verifyOwner:async()=>window.valid,transport});
    if(opts.activate)window.remote.activate();
   },{owner,dev,valid,paired,connectFailure,activate,total,devices});
 }
 async function reload(opts){await page.reload();await mount(opts);}
 async function searches(){return page.evaluate(()=>window.calls.filter(x=>x.op==='search').map(x=>x.args));}
 async function waitSpec(s){await page.waitForFunction(x=>window.calls.some(r=>r.op==='search'&&Object.keys(x).every(k=>r.args[k]===x[k])),s);await page.locator('#remoteHits article').first().waitFor();}
 async function configure(){await page.locator('#remoteSearch').waitFor({state:'visible'});await page.locator('#remoteQuery').fill(query);await page.locator('#remoteField').selectOption('text');await page.locator('#remoteMode').selectOption('hybrid');await page.locator('#remotePageSize').selectOption('50');await page.locator('#remoteFind').click();await waitSpec({...spec,offset:0});await page.locator('#remotePageJump').fill('12');await page.locator('#remoteJump').click();await waitSpec(spec);}
 async function storage(){return page.evaluate(()=>[...Object.entries(localStorage),...Object.entries(sessionStorage)]);}
 async function checkScrub(){assert.equal(await page.locator('#remoteHits article').count(),0);assert.equal(await page.locator('#remoteQuery').inputValue(),'');}
 await page.goto('https://fixture.invalid/');await mount({activate:false});
 await page.waitForTimeout(100);assert.deepEqual(await page.evaluate(()=>window.calls),[],'fresh local browsing must not dispatch remote API');
 await page.evaluate(()=>window.remote.activate());await configure();
 const saved=await storage(),entry=saved.find(([k,v])=>v.includes(query)&&k.includes('remote-view'));
 assert.ok(entry,'minimal view state not persisted');const [key,raw]=entry;let view=JSON.parse(raw);
 assert.deepEqual(Object.keys(view).sort(),['field','limit','mode','offset','preferredMode','query'].sort());
 assert.deepEqual(Object.fromEntries(Object.keys(spec).map(k=>[k,view[k]])),spec);
 assert.doesNotMatch(JSON.stringify(saved),/PRIVATE FIXTURE|ciphertext|claimSecret|privateKey|blob:/i);
 await reload();await waitSpec(spec);
 assert.deepEqual(await searches(),[spec],'reload must dispatch only restored query after connection/status');
 assert.equal(await page.locator('#remoteQuery').inputValue(),query);
 assert.equal(await page.locator('#remotePageSize').inputValue(),'50');
 assert.equal(await page.locator('#remoteField').inputValue(),'text');
 assert.equal(await page.locator('#remoteMode').inputValue(),'hybrid');
 assert.equal(await page.evaluate(()=>window.calls.filter(x=>x.op==='pair').length),0);
 // Same PC id, changed profile: prior query must not be sent.
 await reload({dev:{...device,profileId:'c'.repeat(32)}});await page.locator('#remoteHits article').first().waitFor();assert.ok((await searches()).every(s=>s.query!==query));
 // Original paired PC now offline; another online PC must never receive its saved query.
 await reload();await configure();await reload({devices:[{...device,online:false},{...device,pcId:'d'.repeat(32)}]});await page.locator('#remoteHits article').first().waitFor();assert.ok((await searches()).every(s=>s.query!==query));
 // Different owner in same tab.
 await reload({owner:'B'});await page.locator('#remoteHits article').first().waitFor();assert.ok((await searches()).every(s=>s.query!==query));
 // Explicit invalid/expired session: no search, no rendered view.
 await reload({valid:false});await page.waitForTimeout(100);await checkScrub();assert.equal((await searches()).length,0);
 await reload({connectFailure:'revoked'});await page.waitForTimeout(250);await checkScrub();assert.equal((await searches()).length,0);
 // Restore a freshly entered query and ensure exact count shrink clamps safely.
 await reload();await configure();
 await reload({total:120});await waitSpec({...spec,offset:100});assert.ok((await searches()).length<=2);
 // Corrupt view setting (offset, field, query length). Do not dispatch malformed request.
 await reload();await configure();
 const actual=(await storage()).find(([k,v])=>k.includes('remote-view')&&v.includes(query));assert.ok(actual);
 await page.evaluate(([k,v])=>{const o=JSON.parse(v);o.query='x'.repeat(10000);o.field='../../etc';o.limit=999;o.offset=-1;const s=sessionStorage.getItem(k)!==null?sessionStorage:localStorage;s.setItem(k,JSON.stringify(o));},actual);
 await reload();await page.locator('#remoteHits article').first().waitFor();assert.ok((await searches()).every(s=>s.query.length<=180&&['all','text','title','author',''].includes(s.field)&&[25,50].includes(s.limit)&&s.offset>=0&&s.offset<=1000000));
 await configure();
 await page.locator('#remoteSettings').click();await page.locator('#remoteDisconnect').click();
 await page.waitForTimeout(100);await checkScrub();
 await reload({activate:false});await page.evaluate(()=>window.remote.activate());await page.locator('#remoteDevices button').first().waitFor();
 await page.locator('#remoteDevices button').first().click();await page.locator('#remoteHits article').first().waitFor();assert.ok((await searches()).every(s=>s.query!==query),'explicit close must discard old query');
 await configure();await page.locator('#remoteSettings').click();await page.locator('#remoteRevoke').click();await page.waitForFunction(()=>window.calls.some(x=>x.op==='revoke'));await checkScrub();
 assert.ok(!(await storage()).some(([k,v])=>k.includes('remote-view')&&v.includes(query)),'revoked view remained in storage');
 assert.equal(await page.locator('#local').textContent(),'LOCAL SENTINEL');assert.ok(!network.some(p=>p.startsWith('/api/')));assert.deepEqual(errors,[]);
 console.log('Remote reload adversarial passed: fresh local no API, same valid paired query/filter/page, scope/profile/revoke/close/corruption, exact count shrink, no content persisted.');
 await context.close();
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
