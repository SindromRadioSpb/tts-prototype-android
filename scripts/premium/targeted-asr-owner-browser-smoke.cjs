'use strict';
// Browser-level owner queue acceptance with an isolated in-memory API contract.
// Never calls the live service; no credentials or real jobs are used.
const assert=require('node:assert/strict'), path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..');
(async()=>{
 const browser=await chromium.launch({headless:true,channel:process.env.LP_CHROME_CHANNEL||'chrome'});
 try{
  for(const [lang,width] of [['ru',1280],['he',390]]){
   const page=await browser.newPage({viewport:{width,height:900}});
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('http://localhost/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="'+lang+'" dir="'+(lang==='he'?'rtl':'ltr')+'"><body><dialog id="d"><div id="body"></div></dialog><p id="status"></p></body></html>'}));
   await page.goto('http://localhost/');
   await page.addStyleTag({path:path.join(root,'public/css/mediatheque.css')});
   await page.evaluate(()=>window.I18N_LOCALES={});
   await page.addScriptTag({path:path.join(root,'public/i18n/locales/'+lang+'.js')});
   await page.addScriptTag({path:path.join(root,'public/js/mediatheque-video-queue.js')});
   await page.evaluate(async()=>{
    const sha=c=>c.repeat(64),mk=(id,ready)=>({job_id:id,video_id:'01234567890',title:'Fixture '+id,status:'asr_ready',targeted_enabled:true,current_revision:0,current_asr_sha256:sha('a'),can_request:false,can_confirm:ready,
      repair:{mode:'targeted_v1',status:'staged',request_id:'repair-'+id,owner_token:'token-'+id,previous_asr_sha256:sha('a'),new_asr_sha256:sha('b'),evidence_sha256:sha('c'),review_sha256:ready?sha('d'):null,review_status:ready?'pass':'pending',review:ready?{verdict:'pass',candidate_asr_sha256:sha('b'),evidence_sha256:sha('c'),checked_change_ids:['op1'],evidence_type:'exact_duplicate',human_audio_verified:false}:null,
       evidence:{review_gate:ready?'exact_duplicate':'human_audio',changes:[{operation_id:'op1',kind:'replace',reason:'proof',before:[{text:'שלום',start_ms:1000,end_ms:2000}],after:[{text:'התראות',start_ms:1000,end_ms:2000,words:[{word:'התראות',start_ms:1050,end_ms:1900}]}]}]}}});
    window.fixtures={mj_0123456789abcdef:mk('mj_0123456789abcdef',false),mj_fedcba9876543210:mk('mj_fedcba9876543210',true)};
    window.writes=[];
    const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
    const t=(key,args={})=>{const val=key.split('.').reduce((v,k)=>v?.[k],window.I18N_LOCALES[document.documentElement.lang].mediatheque);return typeof val==='string'?val.replace(/\{(\w+)\}/g,(_,k)=>args[k]??''):key;};
    const api=async(url,body)=>{
     if(url==='/api/media-queue/jobs')return {jobs:Object.values(fixtures).map(x=>({...x,url:'https://youtu.be/'+x.video_id,owner_asr_repair:{},created_at:'2026-12-21T00:00:00Z'})),worker:null};
     const id=url.match(/\/jobs\/([^/]+)/)?.[1],state=fixtures[id];if(!state)throw new Error('unexpected '+url);
     if(body===undefined)return {status:structuredClone(state)};
     writes.push({url,body});
     if(url.endsWith('/review')){state.repair.review_status=body.verdict;state.repair.review_sha256=sha('d');state.can_confirm=body.verdict==='pass';state.repair.review={verdict:body.verdict,candidate_asr_sha256:sha('b'),evidence_sha256:sha('c'),checked_change_ids:body.checked_change_ids,evidence_type:'human_audio',human_audio_verified:true};}
     else if(url.endsWith('/confirm')){state.repair.status='applied';state.current_revision++;state.current_asr_sha256=sha('b');state.can_confirm=false;}
     else throw new Error('unexpected write '+url);
     return {ok:true};
    };
    const dialog=document.querySelector('#d'),body=document.querySelector('#body');
    await window.MediathequeVideoQueue.open({api,t,esc,dialog,body,showDialog(_title,html){body.innerHTML=html;dialog.showModal();},announce(s){document.querySelector('#status').textContent=s;},errorText(e){return e.message;}});
   });
   const first='mj_0123456789abcdef',second='mj_fedcba9876543210';
   await page.locator('[data-vq-repair="'+first+'"]').click();
   const a=page.locator('#vq-repair-'+first);
   await a.locator('[data-vq-target-checked]').waitFor({state:'visible'});
   assert.equal(await a.locator('[data-vq-repair-action="confirm"]').count(),0);
   await a.locator('[data-vq-repair-action="targetPass"]').click();
   assert.equal(await page.evaluate(()=>writes.length),0);
   await a.locator('[data-vq-target-checked]').check();
   await a.locator('[data-vq-target-human]').check();
   await a.locator('[data-vq-target-findings]').fill('Independent listening fixture');
   await a.locator('[data-vq-repair-action="targetPass"]').click();
   await a.locator('[data-vq-repair-action="batchAdd"]').waitFor({state:'visible'});
   await a.locator('[data-vq-repair-action="batchAdd"]').click();
   await page.locator('[data-vq-repair="'+second+'"]').click();
   const b=page.locator('#vq-repair-'+second);
   await b.locator('[data-vq-repair-action="batchAdd"]').click();
   assert.equal(await page.locator('[data-vq-target-batch] li').count(),2);
   assert.equal(await page.evaluate(()=>writes.length),1);
   await page.evaluate(id=>fixtures[id].current_revision++,second);
   await page.locator('[data-vq-target-submit]').click();
   await page.waitForFunction(()=>writes.length===2&&document.querySelector('#status').textContent.includes('MEDIA_ASR_REPAIR_STALE'));
   assert.equal(await page.locator('[data-vq-target-batch] li').count(),1);
   const calls=await page.evaluate(()=>writes);
   assert.ok(calls[1].url.includes(first)&&calls[1].url.endsWith('/confirm'));
   assert.equal(calls[1].body.expected_revision,0);
   assert.equal(calls[1].body.evidence_sha256,'c'.repeat(64));
   assert.equal(await page.evaluate(id=>fixtures[id].repair.status,second),'staged');
   assert.deepEqual(errors,[]);
   await page.close();
   console.log('PASS actual queue DOM / isolated API '+lang+' '+width+'px: review, exact batch, stale stop');
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
