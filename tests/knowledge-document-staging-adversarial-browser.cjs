'use strict';
// Independent real Chromium staging path. Synthetic remote source + API, no actual account.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
(async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
 // The actual remote order dialog exposes the limit before any page or cloud
 // staging request. The download fallback is only an instruction, not an upload.
 {
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'}),page=await context.newPage(),network=[];
 await context.route('**/*',async route=>{
  const u=new URL(route.request().url());network.push(u.pathname);
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><main>LOCAL SENTINEL</main>'});
  if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
  return route.fulfill({status:404,body:''});
 });
 await page.goto('https://fixture.invalid/');
 await page.evaluate(async()=>{
  const {openRemoteDocumentOrder}=await import('/js/knowledge/whole-document-order.mjs');
  const identity={documentId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',editionId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',sha256:'a'.repeat(64)};
  window.ops=[];window.cloudCalls=[];
  openRemoteDocumentOrder({ownerId:'alice',lang:'ru',current:{...identity,handle:'c'.repeat(32),title:'Large synthetic book'},verifyOwner:async()=>true,request:async(op,args)=>{
   window.ops.push({op,args});if(op==='document_info')return {...identity,sourceVerified:true,count:200,segmentsTotal:420,firstAnchor:'pdf:1',documentHandle:'d'.repeat(32)};
   if(op==='document_cancel')return {cancelled:true};throw Error('unexpected text read');
  },fetcher:async(...args)=>{window.cloudCalls.push(args[0]);throw Error('unexpected cloud request');}});
 });
 await page.waitForFunction(()=>document.querySelector('#wholeDocumentStatus').textContent.includes('420'));
 assert.equal(await page.locator('#wholeDocumentConfirm').isDisabled(),true);
 const hint=await page.locator('#wholeDocumentStatus').textContent();
 assert.match(hint,/180/);assert.match(hint,/200/);assert.match(hint,/Dot/);assert.match(hint,/Скачивание не создаёт учебное задание/);
 assert.deepEqual(await page.evaluate(()=>window.ops.map(x=>x.op)),['document_info','document_cancel']);
 assert.deepEqual(await page.evaluate(()=>window.cloudCalls),[]);assert.ok(!network.some(p=>p.startsWith('/api/')));
 await page.locator('#wholeDocumentClose').click();await page.locator('#documentOrderDialog').waitFor({state:'detached'});
 assert.equal(await page.evaluate(()=>window.ops.length),2);
 await context.close();console.log('Large-document remote dialog: exact 420 segments vs 180 limit; no stage or partial completion; explicit PC/file fallback.');
 }
 for(const stale of [false,true]){
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'}),page=await context.newPage(),network=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 await context.route('**/*',async route=>{
  const u=new URL(route.request().url());assert.equal(u.origin,'https://fixture.invalid');network.push(u.pathname);
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main>LOCAL SENTINEL</main>'});
  if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
  return route.fulfill({status:404,body:''});
 });
 await page.goto('https://fixture.invalid/');
 await page.evaluate(async()=>{
   const {openWholeDocumentOrder}=await import('/js/knowledge/whole-document-order.mjs');
   const {digest}=await import('/js/knowledge/catalog.mjs');const sha=s=>digest(new TextEncoder().encode(s));
   const identity={documentId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',editionId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',sha256:await sha('source')};
   const contents=Array.from({length:5},(_,i)=>'\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd '+i);
   const info={...identity,sourceVerified:true,count:contents.length,firstAnchor:'pdf:1'};
   let plan=null,parent=null,received=new Set(),lose=true,verified=true,reads=0;
   window.posts=[];window.attempted=[];window.contents=contents;window.revisions=[1,1,1,1,1];
   const source={info:async()=>info,page:async(i,index,anchor)=>({...identity,anchor,physical:index+1,revision:window.revisions[index],text:contents[index]}),
    async *pages(i,s,progress){for(let index=0;index<contents.length;index++){reads++;progress(index+1,contents.length);yield {...identity,anchor:'pdf:'+(index+1),physical:index+1,revision:window.revisions[index],text:contents[index]};}},close:async()=>{}};
   function status(){return {ok:true,id:'do_'+ 'a'.repeat(24),planId:plan.planId,status:parent,partsTotal:plan.chunks.length,received:received.size,counts:{STAGED:received.size},nextCursor:null,receipts:plan.chunks.map(c=>({chunkId:c.id,status:received.has(c.id)?'STAGED':'WAITING'}))};}
   const fetcher=async(url,opts={})=>{
    const method=opts.method||'GET';if(url==='/api/auth/me')return new Response(JSON.stringify({user:{id:'alice'},csrf:'fixture-csrf'}),{status:200});
    assertFixture(url.startsWith('/api/me/assistant/document-orders'));
    let out;
    if(method==='GET'){out=url.includes('?')&&url.split('?')[0].endsWith('document-orders')||url.endsWith('document-orders')?{ok:true,orders:parent?[status()]:[]}:status();}
    else{
      assertFixture(opts.headers['X-LP-CSRF']==='fixture-csrf');const body=JSON.parse(opts.body);window.posts.push({url,body});
      if(url.endsWith('document-orders')){plan=body.plan;parent='STAGING';out=status();}
      else if(url.endsWith('/parts')){
       for(const entry of body.parts){assertFixture(!received.has(entry.chunkId));const c=plan.chunks.find(x=>x.id===entry.chunkId);assertFixture(entry.text===contents[c.index]);received.add(entry.chunkId);window.attempted.push(entry.chunkId);}
       if(lose){lose=false;throw Error('offline');}out=status();
      } else if(url.endsWith('/commit')){assertFixture(received.size===plan.chunks.length);assertFixture(body.planId===plan.planId);parent='RUNNING';out=status();}
      else throw Error('unexpected action '+url);
    }
    return new Response(JSON.stringify(out),{status:200});
   };
   function assertFixture(value){if(!value)throw Error('fixture invariant');}
   window.openOrder=()=>openWholeDocumentOrder({ownerId:'alice',lang:'en',current:{title:'Synthetic source'},source,verifyOwner:async()=>verified,fetcher});
   window.openOrder();
 });
 await page.locator('#wholeDocumentApproval').waitFor({state:'visible'});
 await page.waitForFunction(()=>document.querySelector('#wholeDocumentStatus').textContent.includes('Plan verified'));
 assert.deepEqual(await page.evaluate(()=>window.posts),[],'source sent before manifest consent');
 await page.check('#wholeDocumentApproval');await page.click('#wholeDocumentConfirm');
 await page.waitForFunction(()=>window.attempted.length===4);
 await page.locator('#wholeDocumentResume').waitFor({state:'visible'});
 await page.waitForFunction(()=>!document.querySelector('#wholeDocumentResume').disabled);
 if(stale)await page.evaluate(()=>{window.revisions[0]=2;});
 await page.click('#wholeDocumentResume');
 if(stale){
   await page.waitForFunction(()=>document.querySelector('#wholeDocumentStatus').textContent.includes('Source or revision changed'),null,{timeout:5000});
   assert.equal(await page.evaluate(()=>window.posts.filter(x=>x.url.endsWith('/commit')).length),0);
   assert.equal(await page.evaluate(()=>window.attempted.length),4);
   await page.locator('#wholeDocumentClose').click();await page.locator('#documentOrderDialog').waitFor({state:'detached'});
   await context.close();console.log('Whole-document same-dialog stale resume blocked: previously staged OCR revision changed; no additional staging/commit.');continue;
 }
 await page.waitForFunction(()=>window.posts.some(x=>x.url.endsWith('/commit')));
 const data=await page.evaluate(()=>({posts:window.posts,attempted:window.attempted,contents:window.contents}));
 const create=data.posts.find(p=>p.url.endsWith('document-orders'));assert.ok(create.body.confirmed&&create.body.privateLesson);
 assert.ok(data.contents.every(v=>!JSON.stringify(create.body).includes(v)),'manifest contained raw source');
 assert.equal(new Set(data.attempted).size,5);assert.equal(data.attempted.length,5);
 assert.equal(data.posts.filter(x=>x.url.endsWith('document-orders')).length,1);
 assert.equal(data.posts.filter(x=>x.url.endsWith('/parts')).length,2);
 assert.equal(data.posts.filter(x=>x.url.endsWith('/commit')).length,1);
 await page.waitForFunction(()=>document.querySelector('#wholeDocumentStatus').textContent.includes('assistant is preparing'));
 await page.locator('#wholeDocumentClose').click();
 await page.locator('#documentOrderDialog').waitFor({state:'detached'});assert.equal(await page.locator('#documentOrderDialog').count(),0);
 assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
 assert.ok(!network.some(p=>p.startsWith('/api/')));assert.deepEqual(errors,[]);
 await context.close();console.log('Whole-document staging actual browser: no preconsent source, fresh WAITING stages one batch, lost response explicit resume skips acknowledged, exact five parts commit once, no storage.');
 }}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
