'use strict';

// Browser acceptance against the actual candidate Hall shell and worker,
// a disposable Express/SQLite server and synthetic audio. No production
// accounts, API credentials, or user-supplied file. Requires playwright and
// official compatible Chromium (CHROMIUM optionally identifies its binary).
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomBytes}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const express=require('express');
const Caption=require('../../public/js/media-package-core');
const Table=require('../../public/js/material-revision-core');
const {rowGlossKey}=require('../../publication/glossRowKey');
const {createFreshMediaStore}=require('../../assistant/freshMediaStore');
const {openSyntheticFixture}=require('../../assistant/freshMediaSyntheticFixture');
const {BASE,STUDIO_PILOT,installFreshMediaRoutes}=require('../../assistant/freshMediaRoutes');
const {createStudioPilotProducer}=require('../../assistant/freshMediaStudioPilot');

async function fixture(dir){
  const f=JSON.parse(fs.readFileSync(path.join(dir,'fixture.json'),'utf8'));
  const wav=fs.readFileSync(path.join(dir,'hebrew-fixture.wav'));
  assert.equal(createHash('sha256').update(wav).digest('hex'),f.media_sha256);
  assert.equal(wav.toString('ascii',8,12),'WAVE');
  const media={sha256:f.media_sha256,byte_length:wav.length,duration_ms:f.duration_ms,audio_stream_index:0,
    sample_rate_hz:wav.readUInt32LE(24),clock:'studio-media-elapsed-ms-v1'};
  const raw=await Caption.createRawRevision({format:'asr',provider:'synthetic-fixture',media_sha256:media.sha256,
    segments:f.rows.map(r=>({text:r.hebrew_plain,start_ms:r.source_reference_range_ms[0],end_ms:r.source_reference_range_ms[1]}))});
  let seq=0;
  const corrected=Caption.createCorrectedDraft(raw.segments,{id_factory:()=> 'cseg:fixture:'+seq++});
  const ch=await Caption.revisionHash(Caption.ROLE_CORRECTED,corrected,[]);
  const material_id='material:synthetic-hall';
  const table={table_revision_id:'table:synthetic-hall',material_id,bound_caption_revision_id:'rev:'+ch,
    bound_caption_revision_sha256:ch,...await Table.createTableSnapshot({rows:corrected.map((s,i)=>({
      stable_row_id:f.rows[i].stable_row_id,he_plain:s.text,he_niqqud:f.rows[i].hebrew_niqqud,
      translit:'',translit_ru:'',ru:f.rows[i].russian,caption_segment_id:s.caption_segment_id,source_segment_ids:s.source_segment_ids,
    }))})};
  const answers=[['книга','на','полке'],['да'],['это','книга','моя'],['стол','рядом с','дверью'],['да'],['дверь','открыта']];
  const context_layer={schema:'word-gloss-ai-layer-v1',rows:table.rows.map((r,i)=>({
    order_index:i,key:rowGlossKey(r),glosses:answers[i].map(gloss=>({gloss})),mwe:[],model:'reviewed-fixture',
  }))};
  const raw_id='rev:'+raw.canonical_sha256;
  const evidence={material_id,media,
    raw:{revision_id:raw_id,segments:raw.segments,operations:[],canonical_sha256:raw.canonical_sha256},
    corrected:{revision_id:'rev:'+ch,segments:corrected,operations:[],canonical_sha256:ch},table,context_layer,
    timing_gaps:[{stable_row_id:f.rows[3].stable_row_id,reason:'unverified-range'}],
    observed_endpoints:{schema:'observed-source-endpoints-v1',media_sha256:media.sha256,clock:media.clock,
      audio_stream_index:0,sample_rate_hz:media.sample_rate_hz,raw_revision_id:raw_id,corrected_revision_id:'rev:'+ch,
      rows:raw.segments.filter((_,i)=>i!==3).map(({source_segment_id,start_ms,end_ms})=>({source_segment_id,start_ms,end_ms}))}};
  return {wav,evidence,f};
}

function addReturningShellFixture(app){
  const {execFileSync}=require('node:child_process');
  const root=path.join(__dirname,'../..'), previous='aa947a265e71b0c60456e3d39c01be0a131f9a2a';
  const git=(args)=>execFileSync('git',['-C',root,...args],{maxBuffer:16*1024*1024});
  const assets=new Map();
  for(const line of git(['diff','--name-status',previous,'HEAD','--','public']).toString().trim().split(/\r?\n/)){
    const [kind,name]=line.split('\t');
    if(kind==='M')assets.set('/'+name.slice('public/'.length),git(['show',previous+':'+name]));
    if(kind==='A')assets.set('/'+name.slice('public/'.length),null);
  }
  const alias=pathname=>({'/':'/index.html','/study-studio.html':'/index.html',
    '/study-library.html':'/library.html'})[pathname]||pathname;
  const state={old:false,holdOldInstall:false};
  const file=(pathname,old)=>{
    pathname=alias(pathname);
    if(old&&assets.has(pathname))return assets.get(pathname);
    const full=path.resolve(root,'public','.'+pathname);
    const parent=path.join(root,'public')+path.sep;
    if(!full.startsWith(parent)||!fs.existsSync(full)||!fs.statSync(full).isFile())return null;
    return fs.readFileSync(full);
  };
  const configs=[false,true].map(old=>{
    const src=(old?git(['show',previous+':server.js']):fs.readFileSync(path.join(root,'server.js'))).toString();
    const shell=src.match(/const SHELL_INTEGRITY_PATHS = \[([\s\S]*?)\];/);
    const sw=file('/sw.js',old).toString();
    const version=sw.match(/const CACHE_VERSION = "v([^"]+)"/)?.[1];
    const integrity=Object.fromEntries([...shell[1].matchAll(/"([^"]+)"/g)].map(([,key])=>{
      const bytes=file(new URL(key,'http://127.0.0.1').pathname,old);
      assert.ok(bytes,'fixture integrity asset exists: '+key);
      return [key,createHash('sha256').update(bytes).digest('hex')];
    }));
    return {version,shellIntegrity:integrity};
  });
  app.get('/api/client-config',(req,res)=>res.set('Cache-Control','no-store')
    .json(configs[(state.old||state.holdOldInstall&&Boolean(req.query.sw_install))?1:0]));
  app.use((req,res,next)=>{
    if(req.method!=='GET')return next();
    const filename=alias(req.path);
    if(req.path!==filename||(state.old&&assets.has(filename))){
      const bytes=file(filename,state.old);
      if(!bytes)return res.sendStatus(404);
      return res.type(path.extname(filename)).set('Cache-Control','no-cache').send(bytes);
    }
    next();
  });
  return {...state,settings:state,next:configs[0].version,previous:configs[1].version};
}
async function returningProfile(browser,origin,url,fixture){
  const ctx=await browser.newContext({serviceWorkers:'allow'});
  try{
    await ctx.addCookies([{name:'fixture',value:'a',url:origin}]);
    await ctx.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
    fixture.settings.old=true;
    const setup=await ctx.newPage();
    await setup.goto(origin+'/library.html');
    await setup.waitForFunction(()=>!!navigator.serviceWorker.controller,{},{timeout:45000});
    const version=async page=>await page.evaluate(()=>new Promise(resolve=>{
      const worker=navigator.serviceWorker.controller;
      if(!worker)return resolve(null);
      const pairs=new MessageChannel();
      const timer=setTimeout(()=>resolve(null),1200);
      pairs.port1.onmessage=e=>{clearTimeout(timer);resolve(e.data?.version||null);};
      worker.postMessage({type:'GET_VERSION'},[pairs.port2]);
    }));
    assert.equal(await version(setup),fixture.previous);
    await setup.evaluate(()=>localStorage.setItem('lp-fixture-returning-profile','retained'));
    await setup.close();
    fixture.settings.old=false;
    fixture.settings.holdOldInstall=true;
    const reopened=await ctx.newPage();
    const link=new URL(url);link.hash='room=hub';
    await reopened.goto(link.href);
    assert.equal(await version(reopened),fixture.previous);
    assert.equal(await reopened.locator('tr[data-fresh-row]').count(),0,'old shell cannot show the new route');
    const offered=reopened.locator('.room-update-toast .ru-upd');
    await offered.waitFor({timeout:30000});
    fixture.settings.holdOldInstall=false;
    await offered.click();
    await reopened.locator('tr[data-fresh-row]').nth(5).waitFor({timeout:45000});
    await reopened.waitForFunction(wanted=>(document.getElementById('roomFooterVersion')?.textContent||'').includes(wanted),
      fixture.next,{timeout:30000});
    const t=Date.now();
    while(await version(reopened)!==fixture.next&&Date.now()-t<12000)await new Promise(r=>setTimeout(r,200));
    assert.equal(await version(reopened),fixture.next);
    const finalUrl=new URL(reopened.url());
    assert.equal(finalUrl.searchParams.get('fresh_media_v1'),link.searchParams.get('fresh_media_v1'));
    assert.equal(finalUrl.hash,link.hash);
    assert.equal(await reopened.evaluate(()=>localStorage.getItem('lp-fixture-returning-profile')),'retained');
    assert.equal(await reopened.locator('tr[data-fresh-row] summary').count(),6);
    const button=reopened.locator('tr[data-row-idx="1"] button');await button.waitFor();
    await reopened.locator('#roomContent audio').evaluate(a=>{
      window.returningProof=[];
      for(const type of ['playing','pause'])a.addEventListener(type,e=>{window.returningProof.push([e.type,a.currentTime]);},{once:true});
    });
    await button.click();
    await reopened.waitForFunction(()=>window.returningProof?.length===2);
    const trace=await reopened.evaluate(()=>window.returningProof);
    assert.equal(trace[0][0],'playing');assert.ok(Math.abs(trace[0][1]-3.55)<.18);
    assert.equal(trace[1][0],'pause');assert.ok(Math.abs(trace[1][1]-4.60)<.24);
    assert.equal(await reopened.locator('tr[data-row-idx="3"] button').count(),0);
    assert.equal(await offered.count(),0);
    return {old:fixture.previous,new:fixture.next,link_preserved:true,local_data_retained:true,trace};
  }finally{
    fixture.settings.old=false;fixture.settings.holdOldInstall=false;
    await ctx.close();
  }
}
async function main(){
  const dir=process.env.FRESH_MEDIA_FIXTURE_DIR;
  assert.ok(dir,'Set FRESH_MEDIA_FIXTURE_DIR to the generated six-row audio fixture directory');
  const {wav,evidence,f}=await fixture(dir);
  const owner={ownerId:'fixture-account-a',grantId:'fixture-grant-a'};
  const other={ownerId:'fixture-account-b',grantId:'fixture-grant-b'};
  const db=new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY);
    INSERT INTO users VALUES('fixture-account-a'),('fixture-account-b');
    CREATE TABLE consent_records(id TEXT PRIMARY KEY,user_id TEXT,consent_key TEXT,granted INTEGER,
      consent_version TEXT,created_at TEXT,purged_at TEXT);
    INSERT INTO consent_records VALUES('fixture-grant-a','fixture-account-a','cloud_texts',1,'v1','1',NULL),
      ('fixture-grant-b','fixture-account-b','cloud_texts',1,'v1','1',NULL);`);
  db.exec(fs.readFileSync(path.join(__dirname,'../../migrations/131_fresh_private_media_pilot.sql'),'utf8'));
  const binding=values=>Object.fromEntries(values.map((v,i)=>[String(i+1),v]));
  const store=createFreshMediaStore({db:()=>({
    get(sql,args,cb){try{cb(null,db.prepare(sql).get(binding(args)));}catch(e){cb(e);}},
    run(sql,args,cb){try{cb.call(db.prepare(sql).run(binding(args)),null);}catch(e){cb(e);}},
  }),consentVersion:'v1'});
  const syntheticFixture=openSyntheticFixture(path.join(dir,'hebrew-fixture.wav'));
  const app=express(),allow=(_req,_res,next)=>next();let origin,previewTarget=null;
  const previewToken=process.env.FRESH_MEDIA_LOCAL_PREVIEW==='1'?randomBytes(24).toString('hex'):null;
  if(previewToken)app.get('/pilot-preview/'+previewToken,(_req,res)=>{
    if(!previewTarget)return res.sendStatus(404);
    res.set('Cache-Control','no-store').set('Referrer-Policy','no-referrer')
      .cookie('fixture','a',{httpOnly:true,sameSite:'lax',maxAge:2*60*60*1000})
      .redirect(303,previewTarget);
  });
  installFreshMediaRoutes(app,{store,currentGrant:store.currentGrant,readLimit:allow,writeLimit:allow,
    canonicalOrigin:()=>origin,
    syntheticFixture,studioProducer:createStudioPilotProducer({store,syntheticFixture}),
    studioJsonParser:express.json({limit:'96kb',inflate:false}),
    requireUser:async(req,res)=>{
      const cookie=req.get('cookie')?.split(';').map(s=>s.trim()).find(s=>s.startsWith('fixture='));
      if(cookie==='fixture=a'||cookie==='fixture=b')return {user:{id:cookie==='fixture=a'?owner.ownerId:other.ownerId}};
      res.sendStatus(401);return null;
    },requireCsrf:(req,res)=>{
      if((req.get('x-csrf')||req.get('x-lp-csrf'))==='fixture')return true;
      res.sendStatus(403);return false;
    }});
  app.get('/api/auth/me',(req,res)=>{
    if(!/(?:^|;\s*)fixture=a(?:;|$)/.test(req.get('cookie')||''))return res.sendStatus(401);
    return res.json({ok:true,user:{id:owner.ownerId,role:'user'},csrf:'fixture',consents:{cloud_texts:{granted:true,version:'v2'}}});
  });
  const returning=process.env.FRESH_MEDIA_RETURNING_UI==='1'?addReturningShellFixture(app):null;
  app.use(express.static(path.join(__dirname,'../../public')));
  const server=app.listen(0,'127.0.0.1');let browser;
  try{
    await new Promise(ok=>server.once('listening',ok));
    origin='http://127.0.0.1:'+server.address().port;
    const headers={origin,cookie:'fixture=a','x-csrf':'fixture','content-type':'application/json',
      'x-lp-fresh-account':owner.ownerId,'x-lp-fresh-grant':owner.grantId};
    const candidate={material_id:evidence.material_id,
      source:{sha256:evidence.media.sha256,byte_length:evidence.media.byte_length,duration_ms:evidence.media.duration_ms},
      raw:evidence.raw,corrected:evidence.corrected,table:evidence.table};
    const invalid=structuredClone(candidate);
    invalid.raw.segments[1].start_ms+=50;
    const blocked=await fetch(origin+STUDIO_PILOT,{method:'POST',headers,body:JSON.stringify(invalid)});
    assert.equal(blocked.status,422);
    assert.equal(db.prepare('SELECT count(*) n FROM assistant_fresh_media_pins').get().n,0);
    const response=await fetch(origin+STUDIO_PILOT,{method:'POST',headers,body:JSON.stringify(candidate)});
    assert.equal(response.status,201);
    let release=await response.json(),url=origin+'/library.html?fresh_media_v1='+release.id;
    let originalPath=BASE+'/'+release.id+'/synthetic-original';
    const envA={cookie:'fixture=a','x-lp-fresh-account':owner.ownerId,'x-lp-fresh-grant':owner.grantId};
    const bytes=await fetch(origin+originalPath,{headers:envA});
    assert.equal(bytes.status,200);
    assert.deepEqual(Buffer.from(await bytes.arrayBuffer()),wav);
    assert.equal((await fetch(origin+originalPath)).status,401);
    assert.equal((await fetch(origin+originalPath,{headers:{...envA,cookie:'fixture=b'}})).status,403);
    assert.equal((await fetch(origin+originalPath,{headers:{cookie:'fixture=b',
      'x-lp-fresh-account':other.ownerId,'x-lp-fresh-grant':other.grantId}})).status,404);
    if(process.env.FRESH_MEDIA_HTTP_ONLY==='1'){
      db.exec(`INSERT INTO consent_records VALUES('fixture-revoked','fixture-account-a','cloud_texts',0,'v1','2',NULL)`);
      assert.equal((await fetch(origin+originalPath,{headers:envA})).status,403);
      assert.equal(db.prepare('SELECT count(*) n FROM assistant_fresh_media_pins').get().n,0);
      console.log(JSON.stringify({ok:true,scope:'loopback HTTP only',modified_timing_rejected:true,
        synthetic_save_accepted:true,original_bytes_verified:wav.length,
        wrong_account_blocked:true,revocation_purged:true,browser_playback_verified:false}));
      return;
    }
    const {chromium}=require('playwright');
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM||undefined});
    let studioUiVerified=false;
    if(process.env.FRESH_MEDIA_STUDIO_UI==='1'){
      const studio=await browser.newContext({serviceWorkers:'block'});
      await studio.addCookies([{name:'fixture',value:'a',url:origin}]);
      await studio.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
      const form=await studio.newPage();
      form.on('response',async r=>{
        if(r.url().endsWith(STUDIO_PILOT)&&r.request().method()==='POST')
          console.log('Studio pilot HTTP',r.status(),await r.text().catch(()=>''));
      });
      form.on('pageerror',e=>{console.error('Studio page error:',e.message);});
      await form.goto(origin+'/index.html');
      await form.waitForFunction(()=>window.StudioImport&&window.LocalAsrClient);
      try{
        // Stub only the external niqqud model, not import/save/worker/media.
        await form.evaluate(rows=>{
          const readings=new Map(rows.map(r=>[r.hebrew_plain,r.hebrew_niqqud]));
          LocalAsrClient.getPairingToken=()=> 'fixture-pairing-only';
          LocalAsrClient.Client.prototype.vocalizeTexts=async texts=>({results:texts.map(he=>readings.get(he)||he)});
          StudioImport.open();StudioImport.switchTab('file');
        },f.rows);
        await form.locator('#v3ImportCaptionsFile').setInputFiles(path.join(dir,'he-reference-all.srt'));
        await form.locator('#v3ImportCaptionsMedia').waitFor({timeout:15000});
        await form.locator('#v3ImportCaptionsMediaLite').uncheck();
        await form.locator('#v3ImportCaptionsMediaFile').setInputFiles(path.join(dir,'hebrew-fixture.wav'));
        await form.locator('#v3ImportCaptionsTranslationFile').setInputFiles(path.join(dir,'ru-reference-all.srt'));
        await form.locator('#v3ImportCaptionsMediaRemove').waitFor({timeout:15000});
        await form.locator('#v3ImportCaptionsTranslationRemove').waitFor({timeout:15000});
        await form.locator('#v3ImportPrepareTask').click();
        const pilot=form.locator('#lmtFreshSyntheticPilot');
        await pilot.waitFor({timeout:15000});
        await pilot.check();
        const dialog=form.locator('dialog.study-source-dialog[open]');
        const dicta=dialog.locator('input[type="checkbox"]:not(#lmtFreshSyntheticPilot)');
        for(const label of await dicta.all())if(await label.isVisible()&&await label.isChecked())await label.uncheck();
        await dialog.getByRole('button',{name:/Собрать учебный материал|Build the study material|בניית חומר/}).click();
        const hall=form.locator('#lmtFreshSyntheticHallLink');
        await hall.waitFor({timeout:20000});
        const href=await hall.getAttribute('href');
        assert.match(href,/^\/library\.html\?fresh_media_v1=fm-[a-f0-9]{32}$/);
        url=origin+href;
        const actualId=new URL(url).searchParams.get('fresh_media_v1');
        assert.notEqual(actualId,release.id,'Studio must create its own release, not use the HTTP fixture');
        release={id:actualId};
        originalPath=BASE+'/'+release.id+'/synthetic-original';
        studioUiVerified=true;
      }catch(e){
        console.error('Studio UI failure diagnostics',await form.evaluate(()=>({
          importStatus:document.querySelector('#v3ImportStatus')?.textContent,
          mediaStatus:document.querySelector('#v3ImportCaptionsMediaStatus')?.textContent,
          translationStatus:document.querySelector('#v3ImportCaptionsTranslationStatus')?.textContent,
          dialog:document.querySelector('dialog.study-source-dialog[open]')?.innerText?.slice(0,1800),
        })).catch(()=>null));
        throw e;
      }finally{await studio.close();}
    }
    const a=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await a.addCookies([{name:'fixture',value:'a',url:origin}]);
    const page=await a.newPage();
    let requestCount=0;
    await page.route('**'+originalPath,route=>{requestCount++;return route.abort();});
    await page.goto(url);
    await page.locator('tr[data-fresh-row]').nth(5).waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('tr[data-fresh-row] summary').length===6);
    assert.equal(await page.locator('tr[data-fresh-row]').count(),6);
    assert.equal(await page.getByText('Книга на полке.').count(),1);
    assert.equal(await page.locator('tr[data-fresh-row] button').count(),0);
    assert.equal(page.url(),url);
    assert.ok(requestCount>0,'missing-source fallback checked');
    await page.unroute('**'+originalPath);

    // Still the same clean receiver: no local audio is seeded, even after
    // playback. The candidate must fetch and rehash its own private WAV.
    const expectedAbsent=sha=>MediaStore.mediaExists(MediaStore.mediaFileName(sha,'audio/wav','test.wav'));
    assert.equal(await page.evaluate(expectedAbsent,evidence.media.sha256),false);
    await page.reload();
    const buttons=page.locator('tr[data-fresh-row] button');
    await buttons.nth(4).waitFor();
    assert.equal(await buttons.count(),5);
    assert.equal(await page.locator('tr[data-row-idx="3"] button').count(),0);
    assert.equal(await page.evaluate(expectedAbsent,evidence.media.sha256),false);
    const out=[];
    for(const i of f.expected.duplicate_order_indices){
      const [start,end]=f.expected.approved_replay_ranges_ms[i].map(x=>x/1000);
      await page.locator('#roomContent audio').evaluate(el=>{
        window.proof=[];
        for(const event of ['playing','pause'])el.addEventListener(event,e=>{
          window.proof.push({event,time:el.currentTime,trusted:e.isTrusted});
        },{once:true});
      });
      await page.locator('tr[data-row-idx="'+i+'"] button').click();
      await page.waitForFunction(()=>window.proof?.some(e=>e.event==='pause'));
      const [begin,stop]=await page.evaluate(()=>window.proof);
      assert.equal(begin.event,'playing');
      assert.ok(begin.trusted&&stop.trusted);
      assert.ok(Math.abs(begin.time-start)<.18,JSON.stringify(begin));
      assert.ok(stop.time>=end-.04&&stop.time<=end+.24,JSON.stringify(stop));
      out.push({row:i,start:begin.time,stop:stop.time});
    }
    // Reproduce the iPhone symptom: verified WAV, no metadata event. Only
    // suppress native loading. The fallback uses the real browser audio graph.
    const stalled=await a.newPage();
    await stalled.addInitScript(()=>{
      const proto=HTMLMediaElement.prototype;
      const src=Object.getOwnPropertyDescriptor(proto,'src');
      Object.defineProperty(proto,'src',{...src,set(url){
        if(this.closest('#roomContent')&&url.startsWith('blob:'))return;
        src.set.call(this,url);
      }});
      window.pcmProof=[];
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(when,offset,duration){
        const result=start.apply(this,arguments);
        const trace={offset,duration,frames:this.buffer.length,rate:this.buffer.sampleRate,
          nonzero:this.buffer.getChannelData(0).some(x=>Math.abs(x)>.001),begin:this.context.currentTime};
        window.pcmProof.push(trace);
        this.addEventListener('ended',()=>{trace.elapsed=this.context.currentTime-trace.begin;},{once:true});
        return result;
      };
    });
    const corrupt=Buffer.from(wav);corrupt[100]^=1;
    await stalled.route('**'+originalPath,r=>r.fulfill({status:200,contentType:'audio/wav',body:corrupt}));
    await stalled.goto(url);
    await stalled.getByRole('button',{name:/Retry loading|Повторить загрузку|לנסות שוב/}).waitFor({timeout:12000});
    assert.equal(await stalled.locator('tr[data-fresh-row] button').count(),0);
    await stalled.unroute('**'+originalPath);
    await stalled.reload();
    await stalled.locator('tr[data-fresh-row] button').nth(4).waitFor({timeout:12000});
    assert.equal(await stalled.locator('tr[data-row-idx="3"] button').count(),0);
    assert.equal(await stalled.locator('#roomContent audio').evaluate(a=>a.readyState),0);
    for(const i of f.expected.duplicate_order_indices){
      const [left,right]=f.expected.approved_replay_ranges_ms[i].map(n=>n/1000);
      await stalled.locator('tr[data-row-idx="'+i+'"] button').click();
      await stalled.waitForFunction(t=>window.pcmProof.some(e=>e.offset===t&&e.elapsed>0),left,{timeout:5000});
      const proof=await stalled.evaluate(()=>window.pcmProof.at(-1));
      assert.equal(proof.frames,272000);assert.equal(proof.rate,16000);assert.ok(proof.nonzero);
      assert.ok(Math.abs(proof.duration-(right-left))<.001);
      assert.ok(Math.abs(proof.elapsed-proof.duration)<.20,JSON.stringify(proof));
    }
    await stalled.getByRole('button',{name:/Play recording|Слушать запись|האזנה להקלטה/}).click();
    await stalled.getByRole('button',{name:/^Stop$|^Остановить$|^עצירה$/}).click();
    await stalled.waitForFunction(()=>window.pcmProof.length===3&&'elapsed' in window.pcmProof[2]);
    assert.ok(await stalled.evaluate(()=>window.pcmProof[2].elapsed<2));
    console.log('Verified PCM playback with metadata blocked',await stalled.evaluate(()=>window.pcmProof));
    await stalled.close();
    const b=await browser.newContext({serviceWorkers:'block'});
    await b.addCookies([{name:'fixture',value:'b',url:origin}]);
    const pageB=await b.newPage();await pageB.goto(url);
    await pageB.getByRole('button',{name:/Retry loading|Повторить загрузку|לנסות שוב/}).waitFor();
    assert.equal(await pageB.locator('tr[data-fresh-row]').count(),0);
    if(previewToken){
      assert.ok(studioUiVerified,'local preview requires a lesson made through the real Studio UI');
      previewTarget='/library.html?fresh_media_v1='+release.id;
      const previewUrl=origin+'/pilot-preview/'+previewToken;
      const bootstrap=await fetch(previewUrl,{redirect:'manual'});
      assert.equal(bootstrap.status,303);
      assert.equal(bootstrap.headers.get('location'),previewTarget);
      assert.match(bootstrap.headers.get('set-cookie'),/^fixture=a;/);
      await browser.close();browser=null;
      console.log(JSON.stringify({ok:true,real_studio_ui:true,visible_rows:6,context_rows:6,replay_rows:5,
        other_account_visible_rows:0,repeat:out,local_preview:previewUrl,expires_minutes:120}));
      await new Promise(resolve=>setTimeout(resolve,2*60*60*1000));
    }
    const returningResult=returning?await returningProfile(browser,origin,url,returning):null;
    db.exec(`INSERT INTO consent_records VALUES('fixture-revoked','fixture-account-a','cloud_texts',0,'v1','2',NULL)`);
    assert.equal((await fetch(origin+originalPath,{headers:envA})).status,403);
    console.log(JSON.stringify({ok:true,scope:'candidate Hall + worker, loopback only',url_preserved:true,
      real_studio_ui:studioUiVerified,visible_rows:6,context_rows:6,replay_rows:5,other_account_visible_rows:0,repeat:out,returning: returningResult}));
  }finally{
    await browser?.close();await new Promise(ok=>server.close(ok));db.close();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
