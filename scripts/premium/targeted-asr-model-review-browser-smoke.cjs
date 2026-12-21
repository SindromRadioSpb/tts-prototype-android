'use strict';
// Isolated UI contract test of an explicitly assigned model reviewer.
// This does not authenticate as, impersonate, or create any real editor.
const assert=require('node:assert/strict'),path=require('node:path'),{chromium}=require('playwright');
const root=path.resolve(__dirname,'../..');
(async()=>{
 const browser=await chromium.launch({headless:true,channel:process.env.LP_CHROME_CHANNEL||'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://localhost/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ru"><body><dialog id="d"><div id="body"></div></dialog><p id="status"></p></body></html>'}));
  await page.goto('http://localhost/');await page.evaluate(()=>window.I18N_LOCALES={});
  await page.addStyleTag({path:path.join(root,'public/css/mediatheque.css')});
  await page.addScriptTag({path:path.join(root,'public/i18n/locales/ru.js')});
  await page.addScriptTag({path:path.join(root,'public/js/mediatheque-video-queue.js')});
  await page.evaluate(async()=>{
   const sha=x=>x.repeat(64),id='mj_0123456789abcdef',path='/api/mentor-archive/targeted-ingress',reviewer='editor:fixture-reviewer',model_reviewers=[{id:reviewer,label:'Separate editor'},{id:'editor:*',label:'Wildcard'}],meta={video_id:'01234567890',position:1,playlist_id:'PL1234567890',playlist:'Fixture',title:'Fixture',channel:'Fixture',url:'https://www.youtube.com/watch?v=01234567890',duration_sec:30,sha256:sha('a')};
   window.registration={request_id:'fixture-ingress-model-001',device_id:'fixture-device-000001',meta,source_rows:[{parent_row_index:0,before_row_sha256:sha('a'),issue_code:'lexical'}],reason:'Exact fixture'};
   window.state={job_id:id,video_id:meta.video_id,title:'Fixture existing job',status:'asr_ready',targeted_enabled:true,current_revision:1,current_asr_sha256:sha('a'),can_request:true,can_confirm:false,model_review_enabled:true,model_reviewers,source_rows:[{parent_row_index:0,before_row_sha256:sha('a'),text:'שלום',start_ms:0,end_ms:1000}]};
   window.regs={};window.calls=[];
   const counts={rows:2,gaps:1,mismatches:1,operations:1},ledger={ledger_sha256:sha('e'),counts,blockers:[]},changes=[{operation_id:'op1',kind:'editorial',classification:'editorial_model_review',editorial_kind:'phonetic_spelling',model_review_eligible:true,row_only:true,before:[{text:'שלומ',start_ms:0,end_ms:1000}],after:[{text:'שלומ',start_ms:0,end_ms:1000}],display_before:'שלומ',display_after:'שלום'}];
   const evidence={review_gate:'human_audio',model_review_ledger:ledger,changes};
   window.stage=()=>{
    state.can_request=false;state.repair={mode:'targeted_v1',status:'staged',request_id:'request-model-fixture-1',owner_token:'owner',previous_asr_sha256:sha('a'),new_asr_sha256:sha('b'),evidence_sha256:sha('c'),review_status:'pending',model_review_status:'pending',review_mode:'editorial_model_review',reviewer_id:reviewer,evidence};
   };
   window.passReview=()=>{state.repair.review_status='pass';state.repair.model_review_status='pass';state.repair.review_sha256=sha('d');state.repair.review={verdict:'pass',reviewer,evidence_type:'editorial_model_review',human_audio_verified:false,full_source_model_reviewed:true,candidate_sha256:sha('b'),parent_sha256:sha('a'),evidence_sha256:sha('c'),ledger_sha256:sha('e'),counts,checked_change_ids:['op1'],checked_item_ids:['row1','row2','gap1','mismatch1','op1'],decisions:['row1','row2','gap1','mismatch1','op1'].map(id=>({id,item_sha256:sha('f'),classification:'confirmed_scope'}))};state.can_confirm=true;};
   const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
   const t=(key,args={})=>{const val=key.split('.').reduce((v,k)=>v?.[k],window.I18N_LOCALES.ru.mediatheque);return typeof val==='string'?val.replace(/\{(\w+)\}/g,(_,k)=>args[k]??''):key;};
   const api=async(url,body)=>{
    if(url==='/api/media-queue/jobs')return {jobs:[{...state,url:meta.url,owner_asr_repair:{},created_at:'2026-12-21T00:00:00Z'}],worker:null};
    if(url===path&&body===undefined)return {items:structuredClone(Object.values(regs)),model_reviewers};
    if(url===path){calls.push({url,body});const ingress={...body,scope:body.source_rows,status:'requested',model_review_status:null};regs[body.request_id]=ingress;return {ingress};}
    if(url.includes('/asr-repairs')&&body===undefined)return {status:structuredClone(state)};
    calls.push({url,body});
    if(url.endsWith('/asr-repairs')){state.can_request=false;state.repair={mode:'targeted_v1',status:'requested',request_id:body.request_id,review_mode:body.review_mode,reviewer_id:body.reviewer_id,owner_token:'owner',previous_asr_sha256:sha('a')};return {ok:true};}
    if(url.endsWith('/confirm')){state.current_revision++;state.current_asr_sha256=sha('b');state.repair.status='applied';state.can_confirm=false;return {ok:true};}
    throw new Error('unexpected '+url);
   };
   const dialog=document.querySelector('#d'),body=document.querySelector('#body');
   await window.MediathequeVideoQueue.open({api,t,esc,dialog,body,showDialog(_title,html){body.innerHTML=html;dialog.showModal();},announce(s){document.querySelector('#status').textContent=s;},errorText(e){return e.message;}});
  });
  await page.locator('[data-vq-repair="mj_0123456789abcdef"]').click();
  const panel=page.locator('#vq-repair-mj_0123456789abcdef');
  await panel.locator('[data-vq-target-row]').locator('xpath=ancestor::details[1]/summary').click();
  assert.equal(await panel.locator('[data-vq-target-reviewer] option[value="editor:*"]').count(),0);
  await panel.locator('[data-vq-target-reviewer]').selectOption('editor:fixture-reviewer');
  await panel.locator('[data-vq-target-row]').selectOption('lexical');
  await panel.locator('[data-vq-repair-reason]').fill('Separate editor review fixture');
  await panel.locator('[data-vq-repair-action="targetRequest"]').click();
  await page.waitForFunction(()=>calls.length===1);
  assert.equal(await page.evaluate(()=>calls[0].body.review_mode),'editorial_model_review');
  await page.evaluate(()=>stage());
  await panel.locator('[data-vq-repair-action="refresh"]').click();
  await panel.getByText('Ожидается независимое решение редактора').waitFor({state:'visible'});
  assert.equal(await panel.locator('[data-vq-target-human]').count(),0);
  assert.equal(await panel.locator('[data-vq-repair-action="confirm"]').count(),0);
  await page.evaluate(()=>passReview());
  await panel.locator('[data-vq-repair-action="refresh"]').click();
  await panel.locator('[data-vq-repair-action="batchAdd"]').click();
  await page.locator('[data-vq-target-submit]').click();
  await page.waitForFunction(()=>calls.length===2);
  assert.ok(await page.evaluate(()=>calls[1].url.endsWith('/confirm')&&calls[1].body.review_sha256==='d'.repeat(64)));
  await page.locator('[data-vq-first-ingress] > summary').click();
  await page.locator('[data-vq-ingress-json]').fill(await page.evaluate(()=>JSON.stringify(registration)));
  await page.locator('[data-vq-ingress-reviewer]').selectOption('editor:fixture-reviewer');
  await page.locator('[data-vq-ingress-preview]').click();
  assert.equal(await page.evaluate(()=>calls.length),2);
  assert.ok((await page.locator('[data-vq-ingress-registration]').textContent()).includes('editorial_model_review'));
  await page.locator('[data-vq-ingress-register]').click();
  await page.locator('[data-vq-ingress-entry="fixture-ingress-model-001"]').waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>calls.length),3);
  assert.ok(await page.evaluate(()=>calls[2].body.review_mode==='editorial_model_review'&&calls[2].body.reviewer_id==='editor:fixture-reviewer'));
  assert.ok(await page.evaluate(()=>calls.every(c=>!c.url.endsWith('/review'))));
  assert.deepEqual(errors,[]);
  console.log('PASS assigned model-review queue DOM: exact reviewer, pending read-only, complete machine receipt -> exact confirmation, first-ingress preview, no human-review POST');
  await page.close();
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
