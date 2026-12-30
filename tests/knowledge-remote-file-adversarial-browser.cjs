'use strict';
// Real Chromium mobile controller fixture, intercepted synthetic transport only.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),bytes=Buffer.from('SYNTHETIC PRIVATE FILE');
(async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page=await context.newPage(),errors=[],network=[];
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());assert.equal(u.origin,'https://fixture.invalid');network.push(u.pathname);
   if(u.pathname==='/'||u.pathname==='/away')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><main id="local">LOCAL SENTINEL</main><main id="root"></main>'});
   if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
   return route.fulfill({status:404,body:''});
  });
  await page.goto('https://fixture.invalid/');
  await page.evaluate(async({data,sha})=>{
   const {mountRemoteLibrary}=await import('/js/knowledge/remote-ui.mjs');
   window.ownerValid=true;window.allowed=true;window.serverGate=true;window.downloadReason=null;window.calls=[];window.created=[];window.revokedUrls=[];window.saved=[];window.delay=false;window.bad=false;
   const create=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);
   URL.createObjectURL=blob=>{const u=create(blob);window.created.push({u,type:blob.type,size:blob.size});return u;};
   URL.revokeObjectURL=u=>{window.revokedUrls.push(u);revoke(u);};
   const originalClick=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){
     if(this.href.startsWith('blob:')){window.saved.push({href:this.href,name:this.download});return;}return originalClick.call(this);
   };
   const handle='a'.repeat(32),device={pcId:'b'.repeat(32),profileId:'c'.repeat(32),online:true,enabled:true,generation:1};
   const raw=Uint8Array.from(data),manifest={transferId:'d'.repeat(32),totalBytes:raw.length,sha256:sha,filename:'synthetic.txt',mime:'text/plain',chunkBytes:262144,count:1,expiresAt:Math.floor(Date.now()/1000)+500};
   let active=false;
   function result(){return {blob:new Blob([raw],{type:'application/octet-stream'}),filename:manifest.filename,totalBytes:raw.length,sha256:manifest.sha256};}
   const transport={devices:async()=>[device],isPaired:async()=>true,connect:async()=>{active=true;},close:()=>{active=false;window.calls.push('close');},
     request:async(op)=>{
       window.calls.push(op);if(!active)throw Error('offline');
       if(op==='status')return {canDownload:window.allowed,canRender:false,serverFileEnabled:window.serverGate};
       if(op==='search')return {more:false,hits:[{handle,title:'SYNTHETIC',snippet:'SYNTHETIC'}]};
       if(op==='page')return {handle,text:'SYNTHETIC PAGE',title:'SYNTHETIC',canDownload:window.allowed&&!window.downloadReason,downloadReason:window.downloadReason};
       if(op==='file_prepare')return window.bad?{...manifest,filename:'../payload.exe'}:manifest;
       throw Error('invalid');
     },
     cancelFile:async()=>{window.calls.push('cancelFile');},
     downloadFile:async()=>{window.calls.push('downloadFile');if(window.delay)return new Promise(resolve=>{window.finish=()=>resolve(result());});return result();}
   };
   window.remote=mountRemoteLibrary({root:document.querySelector('#root'),owner:'A',lang:'en',verifyOwner:async()=>window.ownerValid,transport});window.remote.activate();
  },{data:[...bytes],sha:crypto.createHash('sha256').update(bytes).digest('hex')});
  async function connect(){
   await page.locator('#remoteSearch').waitFor({state:'visible'});await page.locator('#remoteQuery').fill('fixture');await page.locator('#remoteFind').click();await page.locator('#remoteHits button').click();await page.locator('#remoteReader').waitFor({state:'visible'});
  }
  async function prepare(){
   await page.locator('#remoteFilePrepare').click();await page.locator('#remoteFileConfirm').waitFor({state:'visible'});
   assert.match(await page.locator('#remoteFileManifest').textContent(),/synthetic\.txt/);
  }
  async function confirm(){
   await page.locator('#remoteFileConfirm').click();await page.locator('#remoteFileSave').waitFor({state:'visible'});
  }
  for(const [gate,permission,reason,hint] of [[false,true,null,/disabled on the server/],[null,true,null,/not confirmed/],[true,false,'permission',/permission on the PC/],[true,true,'unsupported',/format is unsupported/],[true,true,'size',/64 MiB/],[true,true,'unavailable',/source is unavailable/]]){
   await page.evaluate(({gate,permission,reason})=>{window.serverGate=gate;window.allowed=permission;window.downloadReason=reason;window.remote.activate();},{gate,permission,reason});await connect();
   assert.equal(await page.locator('#remoteFilePrepare').isDisabled(),true);assert.match(await page.locator('#remoteFileHint').textContent(),hint);
   assert.equal(await page.locator('#remoteFileConfirm').isVisible(),false);assert.equal(await page.locator('#remoteFileSave').isVisible(),false);
   assert.ok(await page.locator('.remote-paper').isVisible());assert.equal(await page.evaluate(()=>window.calls.includes('file_prepare')),false);
  }
  await page.evaluate(()=>{window.serverGate=true;window.allowed=true;window.downloadReason=null;window.remote.activate();});await connect();
  // Server flips off after the capability was advertised; a fresh check before preparation must prevent any PC SHA operation.
  await page.evaluate(()=>window.serverGate=false);await page.locator('#remoteFilePrepare').click();await page.waitForFunction(()=>document.querySelector('#remoteFileHint').textContent.includes('disabled on the server'));
  assert.equal(await page.evaluate(()=>window.calls.includes('file_prepare')),false);assert.equal(await page.locator('#remoteFileConfirm').isVisible(),false);
  await page.evaluate(()=>{window.serverGate=true;window.remote.activate();});await connect();await prepare();
  assert.equal(await page.evaluate(()=>window.calls.filter(x=>x==='downloadFile').length),0);
  assert.equal(await page.evaluate(()=>window.created.length),0);
  await page.locator('#remoteFileCancel').click();
  await page.waitForFunction(()=>window.calls.includes('cancelFile'));
  assert.equal(await page.evaluate(()=>window.calls.filter(x=>x==='downloadFile').length),0);
  await prepare();await confirm();assert.equal(await page.evaluate(()=>window.created.length),0);
  await page.locator('#remoteFileSave').click();await page.waitForFunction(()=>window.saved.length===1);
  assert.equal(await page.evaluate(()=>window.saved[0].name),'synthetic.txt');
  assert.equal(await page.evaluate(()=>window.created[0].type),'application/octet-stream');
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  assert.equal(await page.evaluate(()=>window.revokedUrls.length),1);
  assert.equal(await page.locator('#remoteFileSave').isVisible(),false);
  // Crucial: session changed immediately AFTER verified receipt, before Save.
  await page.evaluate(()=>window.remote.activate());await connect();await prepare();await confirm();
  await page.evaluate(()=>{window.ownerValid=false;});
  await page.locator('#remoteFileSave').click();await page.waitForTimeout(150);
  assert.equal(await page.evaluate(()=>window.saved.length),1,'stale owner able to save previously verified file');
  assert.equal(await page.evaluate(()=>window.created.length),1,'stale owner got a Blob URL');
  await page.evaluate(()=>{window.ownerValid=true;window.remote.activate();window.delay=true;});
  await connect();await prepare();await page.locator('#remoteFileConfirm').click();await page.waitForFunction(()=>typeof window.finish==='function');
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));window.finish();});
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#remoteFileSave').isVisible(),false);assert.equal(await page.evaluate(()=>window.created.length),1);
  await page.evaluate(()=>{delete document.hidden;window.delay=false;window.allowed=false;window.remote.activate();});await connect();
  assert.equal(await page.locator('#remoteFilePrepare').isDisabled(),true);
  await page.evaluate(()=>{window.allowed=true;window.bad=true;window.remote.activate();});await connect();await page.locator('#remoteFilePrepare').click();await page.waitForTimeout(100);
  assert.equal(await page.locator('#remoteFileConfirm').isVisible(),false);
  await page.goto('https://fixture.invalid/away');await page.goBack();
  assert.equal(await page.locator('#local').textContent(),'LOCAL SENTINEL');
  const storage=await page.evaluate(()=>({local:Object.entries(localStorage),session:Object.entries(sessionStorage)}));assert.deepEqual(storage.local,[]);
  for(const [key,value] of storage.session){
    assert.match(key,/^lp:knowledge:remote-(?:selected:v1:|stop:v1:|view:v1:|view-owner:v1)/);
    if(key.includes('remote-view:v1:')){const v=JSON.parse(value);assert.deepEqual(Object.keys(v).sort(),['field','limit','mode','offset','preferredMode','query'].sort());assert.ok(v.query.length<=180&&[25,50].includes(v.limit)&&Number.isSafeInteger(v.offset));}
    else assert.match(value,/^(?:1|fixture-A|A)$/);
    assert.doesNotMatch(value,/PRIVATE-PAGE|PRIVATE-SNIPPET|PRIVATE-TITLE|SYNTHETIC PAGE|SYNTHETIC SNIPPET|SYNTHETIC TITLE|SYNTHETIC PRIVATE FILE|blob:|claimSecret|ciphertext/i);
  }assert.ok(!network.some(p=>p.startsWith('/api/')));assert.deepEqual(errors,[]);
  console.log('R2 actual Chromium mobile synthetic consent/save/revoke/hide/Back and URL lifecycle passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
