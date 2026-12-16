'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const Caption=require('../public/js/media-package-core');
const Table=require('../public/js/material-revision-core');
const {rowGlossKey}=require('../publication/glossRowKey');
const {makeEnvelopeVerification,buildEnvelope}=require('../lib/freshPersonalMediaEnvelope');

const principal=Object.freeze({ownerId:'account:a',grantId:'grant:10'});
async function fixture(){
 const media={sha256:'d'.repeat(64),byte_length:31234,duration_ms:3200,audio_stream_index:0,
  sample_rate_hz:44100,clock:'studio-media-elapsed-ms-v1'};
 const raw=await Caption.createRawRevision({format:'asr',provider:'fixture',media_sha256:media.sha256,
  segments:[{text:'אני כאן',start_ms:40,end_ms:700},{text:'אני כאן',start_ms:800,end_ms:1400},
   {text:'אני כאן',start_ms:null,end_ms:null,quality_flags:['blind']}]});
 let i=0;
 const c=Caption.createCorrectedDraft(raw.segments,{id_factory:()=> 'cseg:envelope:'+i++});
 const ch=await Caption.revisionHash(Caption.ROLE_CORRECTED,c,[]);
 const material_id='material:fixture-envelope';
 const table={table_revision_id:'table:fixture-envelope',material_id,bound_caption_revision_id:'rev:'+ch,
  bound_caption_revision_sha256:ch,...await Table.createTableSnapshot({rows:c.map((s,j)=>({
   stable_row_id:'row:'+j,he_plain:s.text,he_niqqud:'אֲנִי כָּאן',translit:'ani kan',translit_ru:'ани кан',ru:'Я здесь.',
   caption_segment_id:s.caption_segment_id,source_segment_ids:s.source_segment_ids
  })),provider_context:{variable:'never-publish-this'}})};
 return {material_id,media,raw:{revision_id:'rev:'+raw.canonical_sha256,segments:raw.segments,operations:[],
  canonical_sha256:raw.canonical_sha256},corrected:{revision_id:'rev:'+ch,segments:c,operations:[],canonical_sha256:ch},table,
  context_layer:{schema:'word-gloss-ai-layer-v1',rows:table.rows.map((r,j)=>({
   order_index:j,key:rowGlossKey(r),glosses:[{gloss:'я'},{gloss:'здесь'}],mwe:[],model:'reviewed-fixture'
  }))},timing_gaps:[{stable_row_id:'row:2',reason:'source-untimed'}],
  observed_endpoints:{schema:'observed-source-endpoints-v1',media_sha256:media.sha256,clock:media.clock,
   audio_stream_index:media.audio_stream_index,sample_rate_hz:media.sample_rate_hz,
   raw_revision_id:'rev:'+raw.canonical_sha256,corrected_revision_id:'rev:'+ch,
   rows:raw.segments.slice(0,2).map(({source_segment_id,start_ms,end_ms})=>({source_segment_id,start_ms,end_ms}))}};

}
const record=evidence=>({...principal,evidence});
const make=evidence=>makeEnvelopeVerification({loadTrustedEvidence:async()=>record(evidence)});

test('store callback reconstructs exact authorized payload from independent selectors',async()=>{
 const e=await fixture(),p=await buildEnvelope(e);let called=0;
 const verify=makeEnvelopeVerification({loadTrustedEvidence:async selector=>{
  called++;assert.deepEqual(selector,{...principal,materialId:e.material_id,tableRevisionId:e.table.table_revision_id});
  assert.ok(Object.isFrozen(selector));return record(structuredClone(e));
 }});
 assert.equal(await verify({lesson_rows:p.lesson_rows,context_layer:p.context_layer,manifest:p.manifest},principal),true);
 assert.equal(called,1);
 assert.deepEqual(Object.keys(p.lesson_rows[0]),['stable_row_id','order_index','he_plain','he_niqqud','translit','translit_ru','ru']);
 assert.deepEqual(p.manifest.timing,{basis:'original-media-only',covered_rows:2,total_rows:3});
 assert.ok(!JSON.stringify(p).includes('never-publish-this'));
});

test('valid-looking and fully rehashed alternate text and context are not creator evidence',async()=>{
 const e=await fixture(),verify=make(e),edited=structuredClone(e);
 edited.table.rows[0].ru='Я тут.';
 Object.assign(edited.table,await Table.createTableSnapshot(edited.table));
 edited.context_layer.rows[0].key=rowGlossKey(edited.table.rows[0]);
 const fork=await buildEnvelope(edited);
 assert.equal(await verify(fork,principal),false);
 const glossOnly=structuredClone(e);
 glossOnly.context_layer.rows[1].glosses[1].gloss='тут';
 assert.notEqual((await buildEnvelope(glossOnly)).manifest.context.layer_sha256,fork.manifest.context.layer_sha256);
 assert.equal(await verify(await buildEnvelope(glossOnly),principal),false);
 const candidate=await buildEnvelope(e);
 candidate.context_layer.rows[0].model='other model'; // shape valid and same token count
 assert.equal(await verify(candidate,principal),false);
});

test('same text repeats are exact occurrences; added, reordered and Unicode-changed values are rejected',async()=>{
 const e=await fixture(),verify=make(e);
 const mutations=[
  p=>{[p.lesson_rows[0],p.lesson_rows[1]]=[p.lesson_rows[1],p.lesson_rows[0]];},
  p=>{p.lesson_rows[0].stable_row_id=p.lesson_rows[1].stable_row_id;},
  p=>{p.lesson_rows[0].he_plain+='\u200f';},
  p=>{p.lesson_rows[0].ru='Я здесь. ';},
  p=>{p.lesson_rows[0].he_niqqud='אני כאן';},
  p=>{p.lesson_rows[0].translit_ru='другая огласовка';},
  p=>{p.lesson_rows[0].order_index=-0;},
  p=>{p.manifest.rows[2].range_ms=[2000,2500];},
  p=>{p.audio='blob:example';},
  p=>{p.context_layer.rows[0].dicta={};},
  p=>{Object.defineProperty(p.context_layer.rows[0],'extra',{value:undefined,enumerable:true});},
 ];
 for(const mutate of mutations){
  const p=await buildEnvelope(e);mutate(p);assert.equal(await verify(p,principal),false);
 }
});

test('absent, cross-account, wrong-grant, wrong table and broken loader fail closed',async()=>{
 const e=await fixture(),p=await buildEnvelope(e);
 for(const load of [
  async()=>null,async()=>({...record(e),ownerId:'account:b'}),
  async()=>({...record(e),grantId:'grant:9'}),async()=>{throw new Error('database unavailable');},
  async()=>record({...e,table:{...e.table,table_revision_id:'table:stale'}}),
 ])assert.equal(await makeEnvelopeVerification({loadTrustedEvidence:load})(p,principal),false);
 assert.equal(await make(e)(p,null),false);
 assert.equal(await make(e)(p,{...principal,ownerId:'account:b'}),false);
 const outdated=structuredClone(p);outdated.manifest.table.revision_id='table:previous';
 assert.equal(await make(e)(outdated,principal),false);
 assert.throws(()=>makeEnvelopeVerification(),/Trusted evidence/);
});

test('shape and byte limit enforced before any authoritative lookup',async()=>{
 const e=await fixture(),p=await buildEnvelope(e);let calls=0;
 const verify=makeEnvelopeVerification({maxBytes:16,loadTrustedEvidence:async()=>{calls++;return record(e);}});
 assert.equal(await verify(p,principal),false);
 assert.equal(calls,0);
 const bad=structuredClone(p);delete bad.lesson_rows[1];
 assert.equal(await make(e)(bad,principal),false);
 const accessor=structuredClone(p);
 Object.defineProperty(accessor,'lesson_rows',{enumerable:true,get(){calls++;return p.lesson_rows;}});
 assert.equal(await make(e)(accessor,principal),false);
 assert.equal(calls,0);
});

test('even a self-consistent packet with invented playback cannot replace missing authoritative endpoints',async()=>{
 const observed=await fixture(), nativeWithoutProof=structuredClone(observed);
 delete nativeWithoutProof.observed_endpoints;
 const candidate=await buildEnvelope(observed), pending=await buildEnvelope(nativeWithoutProof);
 assert.equal(candidate.manifest.timing.covered_rows,2);
 assert.equal(pending.manifest.timing.covered_rows,0);
 assert.equal(pending.manifest.context.covered_rows,3);
 assert.equal(await make(nativeWithoutProof)(candidate,principal),false);
 assert.equal(await make(nativeWithoutProof)(pending,principal),true);
});

test('real publisher envelope and server-style receipt cross the browser receiver boundary',async()=>{
 const {createHash}=require('node:crypto');
 const {validateFreshMediaReceipt}=await import('../public/db/fresh-media-receipt.mjs');
 const payload=await buildEnvelope(await fixture()),id='fm-'+'a'.repeat(32);
 const raw=JSON.stringify(payload,(_,x)=>x && typeof x==='object' && !Array.isArray(x)
  ?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
 const revision='rev:'+createHash('sha256').update(raw,'utf8').digest('hex');
 const installed=await validateFreshMediaReceipt(id,{ok:true,replay:false,id,revision,payload});
 assert.equal(installed.payloadJson,raw);
});

test('trusted native pin → loopback route → cold-link controller → clean local SQLite',async t=>{
 const express=require('express'),{DatabaseSync}=require('node:sqlite'),{readFileSync}=require('node:fs');
 const {installFreshMediaRoutes,BASE}=require('../assistant/freshMediaRoutes');
 const {createFreshMediaStore}=require('../assistant/freshMediaStore');
 const ColdLink=require('../public/js/fresh-media-cold-link');
 const {createFreshMediaHallSession}=await import('../public/db/fresh-media-hall-session.mjs');
 const {FRESH_MEDIA_LOCAL_SCHEMA,readFreshMediaSnapshot}=await import('../public/db/fresh-media-snapshot.mjs');
 const serverDb=new DatabaseSync(':memory:'),receiver=new DatabaseSync(':memory:');
 t.after(()=>{serverDb.close();receiver.close();});
 serverDb.exec(`CREATE TABLE users(id TEXT PRIMARY KEY);
   CREATE TABLE consent_records(id INTEGER PRIMARY KEY,user_id TEXT,consent_key TEXT,granted INTEGER,consent_version TEXT,created_at TEXT,purged_at TEXT);
   INSERT INTO users VALUES ('account:a'),('account:b');
   INSERT INTO consent_records VALUES (10,'account:a','cloud_texts',1,'v1','1',NULL),(20,'account:b','cloud_texts',1,'v1','1',NULL);`);
 serverDb.exec(readFileSync(require.resolve('../migrations/131_fresh_private_media_pilot.sql'),'utf8'));
 receiver.exec(FRESH_MEDIA_LOCAL_SCHEMA);
 const run=async(sql,params)=>receiver.prepare(sql).run(...params);
 const query=async(sql,params)=>receiver.prepare(sql).all(...params);
 const withWriteTransaction=async(work,fence)=>{
   receiver.exec('BEGIN IMMEDIATE');
   try {
     const result=await work({run,query});
     fence();
     receiver.exec('COMMIT');
     return result;
   }catch(error){receiver.exec('ROLLBACK');throw error;}
 };
 const e=await fixture(),payload=await buildEnvelope(e),id='fm-'+'a'.repeat(32);
 const owner={ownerId:'account:a',grantId:'10'},other={ownerId:'account:b',grantId:'20'};
 const binding=values=>Object.fromEntries(values.map((v,i)=>[String(i+1),v]));
 const db=()=>({
   get(sql,args,cb){try{cb(null,serverDb.prepare(sql).get(binding(args)));}catch(e){cb(e);}},
   run(sql,args,cb){try{cb.call(serverDb.prepare(sql).run(binding(args)),null);}catch(e){cb(e);}},
 });
 const store=createFreshMediaStore({db,consentVersion:'v1',mint:()=>id});
 const app=express(),allow=(_req,_res,next)=>next();
 let origin;
 installFreshMediaRoutes(app,{store,jsonParser:express.json({limit:'8mb'}),
   readLimit:allow,writeLimit:allow,canonicalOrigin:()=>origin,
   currentGrant:async uid=>uid===owner.ownerId?owner.grantId:other.grantId,
   requireUser:async(req,res)=>{
     if(req.headers.cookie==='fixture=a')return {user:{id:owner.ownerId}};
     if(req.headers.cookie==='fixture=b')return {user:{id:other.ownerId}};
     res.sendStatus(401);return null;
   },
   requireCsrf:(req,res)=>{if(req.headers['x-csrf']==='test-only')return true;res.sendStatus(403);return false;}
 });
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 origin='http://127.0.0.1:'+server.address().port;
 const submit=(value,cookie='fixture=a')=>fetch(origin+BASE,{method:'POST',headers:{origin,cookie,
   'content-type':'application/json','x-csrf':'test-only'},body:JSON.stringify(value)});
 assert.equal((await submit(payload)).status,422,'a correct packet cannot pin itself');
 const firstPin=await store.pinEvidence(owner,e);
 assert.equal(firstPin.state,'pinned');
 assert.deepEqual(await store.pinEvidence(owner,e),firstPin);
 const changed=structuredClone(e);
 changed.context_layer.rows[0].glosses[1].gloss='тут';
 assert.deepEqual(await store.pinEvidence(owner,changed),{ok:false,error:'PIN_CONFLICT'});
 assert.equal((await submit(await buildEnvelope(changed))).status,422);
 assert.equal((await submit(payload,'fixture=b')).status,422);
 const stored=serverDb.prepare('SELECT payload_json FROM assistant_fresh_media_pins').get().payload_json;
 assert.equal(stored.includes('never-publish-this'),false);
 assert.equal(stored.includes('observed_endpoints'),false);
 const sent=await submit(payload);
 assert.equal(sent.status,201);
 let cookie='fixture=a',invalidate,opens=0,visible=false,swapAfterReceipt=false;
 const link='/library.html?fresh_media_v1='+id;
 const hall=createFreshMediaHallSession({origin,ColdLink,query,withWriteTransaction,
   subscribeInvalidation:f=>{invalidate=f;return ()=>{};},onState:()=>{},
   clearView:()=>{visible=false;},
   fetchPrivate:async(path,opts)=>{
     const response=await fetch(origin+path,{...opts,headers:{...opts.headers,cookie}});
     if(swapAfterReceipt&&path.startsWith(BASE+'/')&&response.status===200)cookie='fixture=b';
     return response;
   },
   renderVerified:(snapshot,{session,isCurrent})=>{
     assert.equal(session.accountId,owner.ownerId);
     assert.equal(isCurrent(),true);
     assert.deepEqual(snapshot.payload,payload);
     opens++;visible=true;return true;
   },
 });
 const opening=hall.navigate(link);
 assert.equal(hall.getState().state,'pending');
 assert.equal(hall.navigate(link),opening,'repeated delivery does not open twice');
 assert.equal((await opening).state,'opened');
 assert.equal(visible,true);
 assert.equal((await hall.navigate(link)).state,'opened');
 assert.equal(opens,1);
 cookie='fixture=b';
 invalidate();
 assert.equal(visible,false);
 assert.equal((await hall.navigate(link)).state,'unavailable');
 assert.equal(await readFreshMediaSnapshot({id,session:{accountId:other.ownerId,grantId:other.grantId},
   query,isCurrent:()=>true}),null);
 assert.equal(opens,1);
 invalidate();
 cookie='fixture=a';
 swapAfterReceipt=true;
 assert.equal((await hall.navigate(link)).state,'access-denied');
 assert.equal(visible,false,'a changed cookie after receipt may not expose old content');
 assert.equal(opens,1);
 hall.dispose();
 serverDb.exec(`INSERT INTO consent_records VALUES (30,'account:a','cloud_texts',0,'v1','2',NULL)`);
 assert.equal(serverDb.prepare('SELECT count(*) AS n FROM assistant_fresh_media_pins').get().n,0);
 assert.equal(serverDb.prepare('SELECT count(*) AS n FROM assistant_fresh_media').get().n,0);
 assert.equal((await submit(payload)).status,403);
 assert.deepEqual(await store.pinEvidence(owner,e),{ok:false,error:'CONSENT_REQUIRED'});
});
