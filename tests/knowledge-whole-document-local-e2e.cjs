'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const {fixture}=require('./knowledge-lesson-fixture.cjs');
const root=path.resolve(__dirname,'..');
const base='/api/me/assistant/document-orders';
test('actual browser local whole-document order exceeds temporary remote cap, held OCR explicit, real parent queue', {timeout:120000}, async()=>{
 const h=await fixture();const browser=await chromium.launch({headless:true,channel:process.env.LP_CHROME_CHANNEL||'chromium'});
 let page,owner='alice';const posted=[],rateRejected=[];
 try{
  page=await browser.newPage({viewport:{width:1280,height:844}});
  await page.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   assert.equal(u.origin,'https://fixture.test');
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body>
<button id="begin">Start local document</button><button id="overview">Orders</button><script type="module">
import {openLocalDocumentOrder,openWholeDocumentOrdersOverview} from '/js/knowledge/whole-document-order.mjs';
const ids={sha256:'a'.repeat(64),documentId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',editionId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'};
const total=182,info={...ids,count:total,firstAnchor:'pdf:1',sourceVerified:true,snapshotSha256:'b'.repeat(64)};
const synthetic=Array.from({length:total},(_,i)=>({...ids,n:i,anchor:'pdf:'+(i+1),physical:i+1,revision:1,needsOcr:i===total-1,text:i===total-1?'':'שלום עולם. LocalWholeSynthetic '+(i+1),prev:i?'pdf:'+i:null,next:i+1<total?'pdf:'+(i+2):null}));
const owner=new URL(location.href).searchParams.get('owner')||'alice';
const verifyOwner=async()=>true;
window.sourceCalls=[];
document.getElementById('begin').onclick=()=>openLocalDocumentOrder({ownerId:owner,lang:'en',current:{...ids,title:'Local whole book'},verifyOwner,local:async(op,args)=>{sourceCalls.push(op);return structuredClone(op==='document-info'?info:synthetic.find(p=>p.anchor===args.anchor));}});
document.getElementById('overview').onclick=()=>openWholeDocumentOrdersOverview({ownerId:owner,lang:'en',verifyOwner});
</script></body></html>`});
   if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname),'utf8')});
   if(u.pathname==='/api/auth/me')return route.fulfill({json:{ok:true,user:{id:owner},csrf:'csrf-'+owner}});
   if(u.pathname.startsWith(base)){
    const method=req.method(),body=method==='POST'?req.postData():undefined;if(body){const parsed=JSON.parse(body);if(u.pathname.endsWith('/parts')&&!rateRejected.length){rateRejected.push(parsed.parts.map(x=>x.chunkId));return route.fulfill({status:429,headers:{'Retry-After':'1'},json:{ok:false,error:'RATE_LIMIT'}});}posted.push({path:u.pathname,parts:parsed.parts?.map(x=>x.chunkId),size:Buffer.byteLength(body)});}
    const r=await fetch(h.base+u.pathname+u.search,{method,headers:{'x-test-user':owner,'X-LP-CSRF':req.headers()['x-lp-csrf']||'csrf-'+owner,'content-type':'application/json'},...(body?{body}:{})});
    return route.fulfill({status:r.status,json:await r.json()});
   }
   throw Error('unexpected fixture route '+u.pathname);
  });
  await page.goto('https://fixture.test/');
  await page.locator('#begin').click();
  await page.waitForFunction(()=>document.querySelector('#wholeDocumentSummary')?.textContent.includes('Parts: 181'));
  assert.equal(posted.length,0);
  await page.locator('#wholeDocumentGaps summary').click();assert.match(await page.locator('#wholeDocumentGaps').innerText(),/OCR required/);
  await page.locator('#wholeDocumentApproval').check();assert.equal(await page.locator('#wholeDocumentConfirm').isEnabled(),false);
  await page.locator('#wholeDocumentAcceptGaps').check();
  const start=Date.now();await page.locator('#wholeDocumentConfirm').click();
  await page.waitForFunction(()=>document.querySelector('#wholeDocumentStatus')?.textContent.includes('All parts staged'),{},{timeout:90000});
  assert.equal(posted.filter(x=>x.path===base).length,1);assert.equal(posted.filter(x=>x.path.endsWith('/commit')).length,1);
  const batches=posted.filter(x=>x.path.endsWith('/parts'));assert.equal(batches.length,Math.ceil(181/4));assert.deepEqual(batches[0].parts,rateRejected[0]);assert.equal(rateRejected.length,1);assert.equal(new Set(batches.flatMap(x=>x.parts)).size,181);assert.ok(batches.every(x=>x.parts.length<=4&&x.size<=256*1024));
  const r=await fetch(h.base+base,{headers:{'x-test-user':'alice','X-LP-CSRF':'csrf-alice'}}),v=await r.json();assert.equal(v.orders.length,1);
  const a=v.orders[0];assert.equal(a.received,181);assert.equal(a.partsTotal,181);assert.equal(a.status,'RUNNING');assert.equal(a.counts.QUEUED,20);assert.equal(a.counts.STAGED,161);
  assert.equal(JSON.stringify(a).includes('LocalWholeSynthetic'),false);
  console.log('local 182-page plan (181 eligible + held OCR), one confirmation, '+batches.length+' bounded batches, 20 admitted/161 deferred in '+(Date.now()-start)+' ms');
  await page.locator('#wholeDocumentClose').click();
  await page.reload();await page.locator('#overview').click();
  await page.waitForFunction(()=>document.querySelector('#documentOrdersOverviewList')?.textContent.includes('181 / 181'));
  assert.ok((await page.locator('#documentOrdersOverviewList').innerText()).includes(a.id));
  assert.equal((await page.locator('#documentOrdersOverviewList').innerText()).includes('LocalWholeSynthetic'),false);
  await page.locator('#documentOrdersOverviewClose').click();owner='bob';await page.goto('https://fixture.test/?owner=bob');await page.locator('#overview').click();
  await page.waitForFunction(()=>document.querySelector('#documentOrdersOverviewStatus')?.textContent.includes('No eligible'));
  assert.equal((await page.locator('#documentOrdersOverviewList').innerText()).includes(a.id),false);
 }finally{await browser.close();await h.close();}
});
