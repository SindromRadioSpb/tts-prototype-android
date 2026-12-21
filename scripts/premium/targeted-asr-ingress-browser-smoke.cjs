'use strict';
// No real account, archive, audio or publication. This drives the actual queue DOM
// against the first-ingress contract and a disposable in-memory registration set.
const assert=require('node:assert/strict'),path=require('node:path'),{chromium}=require('playwright');
const root=path.resolve(__dirname,'../..');
(async()=>{
 const browser=await chromium.launch({headless:true,channel:process.env.LP_CHROME_CHANNEL||'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:900}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://localhost/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ru"><body><dialog id="d"><div id="body"></div></dialog><p id="status"></p></body></html>'}));
  await page.goto('http://localhost/');
  await page.addStyleTag({path:path.join(root,'public/css/mediatheque.css')});
  await page.evaluate(()=>window.I18N_LOCALES={});
  await page.addScriptTag({path:path.join(root,'public/i18n/locales/ru.js')});
  await page.addScriptTag({path:path.join(root,'public/js/mediatheque-video-queue.js')});
  await page.evaluate(async()=>{
   const sha=x=>x.repeat(64),path='/api/mentor-archive/targeted-ingress',meta={video_id:'01234567890',position:1,playlist_id:'PL1234567890',playlist:'Fixture',title:'Fixture',channel:'Fixture',url:'https://www.youtube.com/watch?v=01234567890',duration_sec:120,sha256:sha('a')};
   const make=(id,ready)=>({request_id:id,device_id:'fixture-device-00001',status:'staged',owner_token:'fixture-token',meta:{...meta,title:id},standard_ready:ready,candidate_sha256:sha('b'),evidence_sha256:sha('c'),review_status:ready?'pass':'pending',review_sha256:ready?sha('d'):null,
     review:ready?{verdict:'pass',candidate_sha256:sha('b'),evidence_sha256:sha('c'),checked_change_ids:['op1'],evidence_type:'exact_duplicate',human_audio_verified:false,full_source_audio_reviewed:false}:null,
     evidence:{review_gate:ready?'exact_duplicate':'human_audio',whole_source_audio_review_required:!ready,changes:[{operation_id:'op1',kind:'replace',before:[{text:'שלום',start_ms:1000,end_ms:2000}],after:[{text:'התראות',start_ms:1000,end_ms:2000}]}]}});
   window.items={'first-ingress-auto0001':make('first-ingress-auto0001',true),'first-ingress-hold0001':make('first-ingress-hold0001',false)};window.writes=[];
   window.registration={request_id:'first-ingress-new00001',device_id:'fixture-device-00001',meta,source_rows:[{parent_row_index:0,before_row_sha256:sha('f'),issue_code:'lexical'}],reason:'Fixture'};
   const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
   const t=(key,args={})=>{const val=key.split('.').reduce((v,k)=>v?.[k],window.I18N_LOCALES.ru.mediatheque);return typeof val==='string'?val.replace(/\{(\w+)\}/g,(_,k)=>args[k]??''):key;};
   const api=async(url,body)=>{
    if(url==='/api/media-queue/jobs')return {jobs:[],worker:null};
    if(url===path&&body===undefined)return {items:structuredClone(Object.values(items))};
    if(url===path&&body){writes.push({url,body});const item={request_id:body.request_id,device_id:body.device_id,meta:body.meta,status:'requested',scope:body.source_rows,owner_token:'fresh-token'};items[item.request_id]=item;return {ingress:structuredClone(item)};}
    const id=url.slice(path.length+1).split('/')[0],item=items[id];
    if(!item)throw new Error('unexpected '+url);
    if(body===undefined)return {ingress:structuredClone(item)};
    writes.push({url,body});
    if(url.endsWith('/review')){item.review_status=body.verdict;item.review_sha256=sha('d');item.review={verdict:body.verdict,candidate_sha256:sha('b'),evidence_sha256:sha('c'),checked_change_ids:body.checked_change_ids,evidence_type:'human_audio',human_audio_verified:true,full_source_audio_reviewed:body.full_source_audio_reviewed};}
    else if(url.endsWith('/confirm')){item.status='admitted';item.asset_id='asr_'+ 'f'.repeat(32);item.batch_id='mb_'+ 'a'.repeat(32);item.url='/mediatheque.html?mentor_request='+item.batch_id;}
    else throw new Error('unexpected '+url);
    return {ingress:structuredClone(item)};
   };
   const dialog=document.querySelector('#d'),body=document.querySelector('#body');
   await window.MediathequeVideoQueue.open({api,t,esc,dialog,body,showDialog(_title,html){body.innerHTML=html;dialog.showModal();},announce(s){document.querySelector('#status').textContent=s;},errorText(e){return e.message;}});
  });
  await page.locator('[data-vq-first-ingress] > summary').click();
  const registration=await page.evaluate(()=>JSON.stringify(window.registration));
  await page.locator('[data-vq-ingress-json]').fill(registration);
  await page.locator('[data-vq-ingress-preview]').click();
  assert.equal(await page.evaluate(()=>writes.length),0);
  await page.locator('[data-vq-ingress-json]').fill(registration+' ');
  await page.locator('[data-vq-ingress-register]').click();
  assert.equal(await page.evaluate(()=>writes.length),0);
  await page.locator('[data-vq-ingress-preview]').click();
  await page.locator('[data-vq-ingress-register]').click();
  await page.locator('[data-vq-ingress-entry="first-ingress-new00001"]').waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>writes.length),1);
  const pending=page.locator('[data-vq-ingress-entry="first-ingress-hold0001"]');
  await pending.locator('summary[data-vq-ingress-open]').click();
  await pending.locator('[data-vq-ingress-checked]').check();await pending.locator('[data-vq-ingress-human]').check();
  await pending.locator('[data-vq-ingress-findings]').fill('Synthetic fixture, no real audio claim');
  assert.equal(await pending.locator('[data-vq-ingress-action="activate"]').count(),0);
  await pending.locator('[data-vq-ingress-action="pass"]').click();
  assert.equal(await page.evaluate(()=>writes.length),1);
  await pending.locator('[data-vq-ingress-full]').check();
  await pending.locator('[data-vq-ingress-action="pass"]').click();
  await pending.locator('[data-vq-ingress-action="select"]').waitFor({state:'visible'});
  const auto=page.locator('[data-vq-ingress-entry="first-ingress-auto0001"]');
  await auto.locator('summary[data-vq-ingress-open]').click();
  await auto.locator('[data-vq-ingress-action="select"]').click();
  assert.equal(await auto.locator('[data-vq-ingress-human]').count(),0);
  await pending.locator('[data-vq-ingress-action="select"]').click();
  assert.equal(await page.locator('[data-vq-ingress-batch] li').count(),2);
  // Stale evidence in the second selection must stop the sequence before POST.
  await page.evaluate(()=>items['first-ingress-hold0001'].review_sha256='e'.repeat(64));
  await page.locator('[data-vq-ingress-submit-batch]').click();
  await page.waitForFunction(()=>writes.length===3&&document.querySelector('#status').textContent.includes('MENTOR_TARGETED_STALE'));
  assert.equal(await page.evaluate(()=>items['first-ingress-auto0001'].status),'admitted');
  assert.equal(await page.evaluate(()=>items['first-ingress-hold0001'].status),'staged');
  assert.equal(await page.locator('[data-vq-ingress-batch] li').count(),1);
  assert.ok(await auto.locator('a[href^="/mediatheque.html?mentor_request=mb_"]').count());
  assert.deepEqual(errors,[]);
  console.log('PASS first-ingress queue DOM at 390px: exact import preview, full-source human gate, auto gate, admission, stale stop, draft only');
  await page.close();
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
