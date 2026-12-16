'use strict';

// Browser acceptance against the actual candidate Hall shell and worker,
// a disposable Express/SQLite server and synthetic audio. No production
// accounts, API credentials, or user-supplied file. Requires playwright and
// official compatible Chromium (CHROMIUM optionally identifies its binary).
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {chromium}=require('playwright');
const express=require('express');
const Caption=require('../../public/js/media-package-core');
const Table=require('../../public/js/material-revision-core');
const {rowGlossKey}=require('../../publication/glossRowKey');
const {buildEnvelope}=require('../../lib/freshPersonalMediaEnvelope');
const {createFreshMediaStore}=require('../../assistant/freshMediaStore');
const {BASE,installFreshMediaRoutes}=require('../../assistant/freshMediaRoutes');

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
  assert.equal((await store.pinEvidence(owner,evidence)).state,'pinned');
  const app=express(),allow=(_req,_res,next)=>next();let origin;
  installFreshMediaRoutes(app,{store,currentGrant:store.currentGrant,readLimit:allow,writeLimit:allow,
    canonicalOrigin:()=>origin,jsonParser:express.json({limit:'8mb',inflate:false}),
    requireUser:async(req,res)=>{
      const cookie=req.get('cookie')?.split(';').map(s=>s.trim()).find(s=>s.startsWith('fixture='));
      if(cookie==='fixture=a'||cookie==='fixture=b')return {user:{id:cookie==='fixture=a'?owner.ownerId:other.ownerId}};
      res.sendStatus(401);return null;
    },requireCsrf:(req,res)=>{
      if(req.get('x-csrf')==='fixture')return true;
      res.sendStatus(403);return false;
    }});
  app.get('/synthetic-fixture.wav',(_req,res)=>res.type('audio/wav').send(wav));
  app.get('/test-blank',(_req,res)=>res.type('html').send('<!doctype html><script src="/js/media-store.js"></script>'));
  app.use(express.static(path.join(__dirname,'../../public')));
  const server=app.listen(0,'127.0.0.1');let browser;
  try{
    await new Promise(ok=>server.once('listening',ok));
    origin='http://127.0.0.1:'+server.address().port;
    const response=await fetch(origin+BASE,{method:'POST',headers:{origin,cookie:'fixture=a','x-csrf':'fixture',
      'content-type':'application/json'},body:JSON.stringify(await buildEnvelope(evidence))});
    assert.equal(response.status,201);
    const release=await response.json(),url=origin+'/library.html?fresh_media_v1='+release.id;
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM||undefined});
    const a=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await a.addCookies([{name:'fixture',value:'a',url:origin}]);
    const page=await a.newPage();
    await page.goto(url);
    await page.locator('tr[data-fresh-row]').nth(5).waitFor();
    assert.equal(await page.locator('tr[data-fresh-row]').count(),6);
    assert.equal(await page.getByText('Книга на полке.').count(),1);
    assert.equal(await page.locator('tr[data-fresh-row] summary').count(),6);
    assert.equal(await page.locator('tr[data-fresh-row] button').count(),0);
    assert.equal(page.url(),url);

    // Exercise exact playback separately: put ONLY the allowed synthetic
    // bytes in this test profile, not the release or stored rows. This is
    // test setup, not evidence of an application media-transport feature.
    const blank=await a.newPage();await blank.goto(origin+'/test-blank');
    let sha=evidence.media.sha256;
    assert.equal(await blank.evaluate(sha=>MediaStore.mediaExists(MediaStore.mediaFileName(sha,'audio/wav','test.wav')),sha),false);
    assert.equal(await blank.evaluate(async sha=>{
      const blob=await (await fetch('/synthetic-fixture.wav')).blob();
      if(await MediaStore.sha256File(blob)!==sha)return false;
      return (await MediaStore.saveMedia(blob,MediaStore.mediaFileName(sha,'audio/wav','test.wav'))).ok;
    },sha),true);
    await blank.close();await page.reload();
    const buttons=page.locator('tr[data-fresh-row] button');
    await buttons.nth(4).waitFor();
    assert.equal(await buttons.count(),5);
    assert.equal(await page.locator('tr[data-row-idx="3"] button').count(),0);
    const out=[];
    for(const i of f.expected.duplicate_order_indices){
      const [start,end]=f.expected.approved_replay_ranges_ms[i].map(x=>x/1000);
      await page.locator('audio').evaluate(el=>{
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
    const b=await browser.newContext({serviceWorkers:'block'});
    await b.addCookies([{name:'fixture',value:'b',url:origin}]);
    const pageB=await b.newPage();await pageB.goto(url);
    await pageB.getByRole('button',{name:/Retry loading|Повторить загрузку|לנסות שוב/}).waitFor();
    assert.equal(await pageB.locator('tr[data-fresh-row]').count(),0);
    console.log(JSON.stringify({ok:true,scope:'candidate Hall + worker, loopback only',url_preserved:true,
      visible_rows:6,context_rows:6,replay_rows:5,other_account_visible_rows:0,repeat:out}));
  }finally{
    await browser?.close();await new Promise(ok=>server.close(ok));db.close();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
