'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const sqlite=require('sqlite3'),Zip=require('adm-zip'), {createHash}=require('node:crypto');
const {dbGet,dbRun}=require('../db/newsRepo');
const {createPublicationRepo}=require('../db/publicationRepo');
const {createMediaQueue}=require('../mediaqueue/mediaQueueRepo');
const {createDailyPublisher}=require('../mediaqueue/dailyPublisher');
const {buildMediaArchive}=require('../editor/mediaArchive');
const {segmentsFromAsrZip}=require('../editor/mediaJob');
const {createLessonRevisionService}=require('../mediaqueue/lessonRevisions');
const exec=(db,s)=>new Promise((ok,no)=>db.exec(s,e=>e?no(e):ok()));
const URL='https://youtu.be/sYd4zgR7f6w', owner={id:'owner',role:'owner'}, editor={target:'editor:example',role:'editor',user_id:'owner'};
const models=[{start:0,end:2,text:'שלום חבר',words:[{word:'שלום',start:0.1,end:0.95},{word:'חבר',start:1,end:1.8}]},{start:2.1,end:3,text:'תודה'}];
const layer=(h,n,l,c,ru,gloss,span={})=>({he_plain:h,he_niqqud:n,translit:l,translit_ru:c,ru,glosses:gloss.map(g=>({gloss:g})),...span});
const pair=layer('שלום חבר','שָׁלוֹם חָבֵר','shalom khaver','шалом хавэр','Привет, друг',['привет','друг']);
const first=layer('שלום','שָׁלוֹם','shalom','шалом','Привет',['привет'],{source_from:0,source_to:0,source_word_from:0,source_word_to:0});
const second=layer('חבר','חָבֵר','khaver','хавэр','Друг',['друг'],{source_from:0,source_to:0,source_word_from:1,source_word_to:1});
const third=layer('תודה','תּוֹדָה','toda','тода','Спасибо',['спасибо'],{source_from:1,source_to:1});
const migrations=['020_identity','056_group_song_corpus_p0','057_group_corpus_audio_revisions','058_group_corpus_catalog_metadata',
  '063_publication_domain','067_mediatheque_structure','068_mediatheque_material_purge','069_mediatheque_purge_sources','099_media_queue','100_media_queue_publish','101_media_channels','102_media_worker_seen','103_media_daily_seen','104_publication_snapshot_store','105_publication_corrections','107_live_edition_pointers','114_media_translation_review','132_mentor_archive','133_media_asr_repairs','135_media_targeted_asr','136_media_targeted_ingress','137_editorial_model_review','138_mentor_private_delivery','139_media_translation_review_handoff','140_media_lesson_revisions','141_media_owner_deleted','142_publication_structural_lineage'];
async function setup(t,{title='Neutral classroom exercise',raw=models,alternative=null}={}){
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'lp-neutral-lesson-rev-'));
 const db=await new Promise((ok,no)=>{const conn=new sqlite.Database(':memory:',e=>e?no(e):ok(conn));});
 t.after(async()=>{await new Promise(r=>db.close(r));fs.rmSync(d,{recursive:true,force:true});});
 await exec(db,'PRAGMA foreign_keys=ON');
 for(const m of migrations)await exec(db,fs.readFileSync(path.join(__dirname,'../migrations/'+m+'.sql'),'utf8'));
 await exec(db,"INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner')");
 const repo=createPublicationRepo({db,dataDir:d}),queue=createMediaQueue({db,dataDir:d});
 const daily=createDailyPublisher({repo,queue,ownerActor:async()=>owner});
 let active=true;
 const service=createLessonRevisionService({db,queue,repo,ownerActor:async()=>owner,
   editorTargets:async()=>active?[{id:editor.target,role:'editor',name:'Editor'}]:[]});
 const z=new Zip();const add=(n,o)=>z.addFile(n,Buffer.from(JSON.stringify(o)));
 const manifest={completed:true,audio:{sha256:'ab'.repeat(32),bytes:1234,container_duration_seconds:3.5}};
 if(alternative) {
   const cell={start:0,end:2,text:alternative,words:[]};
   const decoded={window_index:0,status:'decoded',selected_by_vad:true,context_start_sample:0,context_end_sample:48000,absolute_offset_seconds:0,
    model_segments_local:[cell],model_segments_absolute:[cell]};
   const data=Buffer.from(JSON.stringify(decoded)+'\n');z.addFile('raw/windows.jsonl',data);
   Object.assign(manifest,{processing_profile:'windowed-review',pcm:{sample_rate:16000,duration_seconds:3.5},files:{
     'raw/windows.jsonl':{bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')}
   }});
 }
 add('manifest.json',manifest);
 add('raw/segments.json',{segments:raw});
 const bin=z.toBuffer(), src=segmentsFromAsrZip(bin);
 const {job}=await queue.enqueue({url:URL,source:'owner',actorId:'owner'});
 const lease=await queue.lease('worker');
 await queue.step(lease.job_id,'worker',{status:'acquiring',meta:{title,duration_sec:4,channel_title:'Neutral fixtures'}});
 await queue.acceptAsrZip(lease.job_id,'worker',bin);
 const taken=await queue.takeForDot(job.job_id,'example');
 const a=await buildMediaArchive({job:{...taken,title},audio:src.audio,segments:src.segments,rows:{0:pair,1:{drop:true},2:{drop:true},3:{drop:true}},title,exportedAt:'2026-09-10T12:34:56.000Z'});
 const pub=(await daily.publish(job.job_id,'example',a.bytes)).material;
 const live=await repo.getPublicWork(pub.slug,pub.workId);
 const start={job_id:job.job_id,target:editor.target,expected_base_hash:live.item.snapshot_sha256,eligible_content:true};
 return {db,repo,queue,service,start,video:pub,disable:()=>{active=false;}};
}
const args=(r,more)=>({expected_base_hash:r.base_hash,expected_draft_hash:r.draft_hash,expected_source_sha:r.source_sha,content_eligible:true,...more});
const approve=r=>({expected_base_hash:r.base_hash,expected_draft_hash:r.draft_hash,expected_preview_hash:r.preview_hash,approved_content:true});
test('owner starts and reviews exact split/add; editor checkpoint is durable, stale safe, forward rollback retains work',async t=>{
 const h=await setup(t),s=h.service;
 await assert.rejects(s.start('member',h.start),{code:'REVISION_OWNER_REQUIRED'});
 const initial=(await s.start('owner',h.start)).revision;
 assert.equal((await s.start('owner',h.start)).already_started,true);
 await assert.rejects(s.readSource({...editor,user_id:'other'},initial.id),{code:'REVISION_NOT_FOUND'});
 await assert.rejects(s.stage(editor,initial.id,args(initial,{from:0,total:3,rows:[second],complete:false})),{code:'REVISION_SOURCE_COVERAGE'});
 await assert.rejects(s.stage(editor,initial.id,args(initial,{from:0,total:3,rows:[{...first,start_ms:100}],complete:false})),{code:'REVISION_ROW_LAYERS'});
 const source=await s.readSource(editor,initial.id,{offset:'0',limit:'1'});
 assert.equal(source.source.rows[0].verified_split_words[0].start_ms,100);
 const a=args(initial,{from:0,total:3,rows:[first],complete:false});
 const next=(await s.stage(editor,initial.id,a)).revision;
 assert.equal((await s.stage(editor,initial.id,a)).already_staged,true);
 await assert.rejects(s.stage(editor,initial.id,{...a,rows:[{...first,ru:'Здравствуйте'}]}),{code:'REVISION_STALE'});
 const {revision}=await s.stage(editor,initial.id,args(next,{from:1,total:3,rows:[second,third],complete:true}));
 assert.equal(revision.state,'preview');
 assert.equal((await s.stage(editor,initial.id,a)).already_staged,true);
 assert.equal((await h.repo.getPublicWork(h.video.slug,h.video.workId)).item.snapshot_sha256,initial.base_hash);
 const detail=(await s.detail('owner',initial.id)).revision;
 assert.equal(detail.diff.total,4);
 assert.ok(detail.diff.rows.some(r=>r.kind==='added'&&r.new.start_ms===100&&r.evidence.kind==='verified_asr_word_boundaries'));
 await assert.rejects(s.publish('owner',initial.id,{...approve(revision),expected_preview_hash:'a'.repeat(64)}),{code:'REVISION_STALE'});
 const published=await s.publish('owner',initial.id,approve(revision));
 assert.equal(published.receipt.workId,h.video.workId);
 assert.equal((await h.repo.getPublicWork(h.video.slug,h.video.workId)).item.snapshot.library.texts[0].rows.length,3);
 assert.equal((await s.publish('owner',initial.id,approve(revision))).already_published,true);
 const rd=(await s.detail('owner',initial.id)).revision;
 assert.ok(rd.rollback_preview_hash);
 const ra={expected_current_hash:rd.current_hash,expected_rollback_preview_hash:rd.rollback_preview_hash,approved_content:true};
 await assert.rejects(s.rollback('owner',initial.id,{...ra,expected_rollback_preview_hash:'a'.repeat(64)}),{code:'REVISION_STALE'});
 const rolled=await s.rollback('owner',initial.id,ra);
 assert.equal(rolled.receipt.workId,h.video.workId);
 assert.equal((await h.repo.getPublicWork(h.video.slug,h.video.workId)).item.snapshot.library.texts[0].rows.length,1);
 assert.equal((await s.rollback('owner',initial.id,ra)).already_rolled_back,true);
});
test('content hold prevents source assignment; revoked editor and deleted work cannot reopen',async t=>{
 const unsafe=await setup(t,{title:'[synthetic hostage placeholder]'});
 await assert.rejects(unsafe.service.start('owner',unsafe.start),{code:'REVISION_CONTENT_HOLD'});
 const h=await setup(t),s=h.service,r=(await s.start('owner',h.start)).revision;
 await assert.rejects(s.stage(editor,r.id,args(r,{from:0,total:2,rows:[{...pair,source_from:0,source_to:0,en:'[synthetic attack placeholder]'}],complete:false})),{code:'REVISION_CONTENT_HOLD'});
 await assert.rejects(s.stage(editor,r.id,args(r,{from:0,total:2,rows:[{...first,he_plain:'מילה',he_niqqud:'מִילָה'}],complete:false})),{code:'REVISION_UNVERIFIED_LEXICAL_CHANGE'});
 h.disable();
 await assert.rejects(s.readAssigned(editor,r.id),{code:'REVISION_NOT_FOUND'});
 await dbRun(h.db,"UPDATE media_jobs SET status='owner_deleted' WHERE job_id=?",[r.job_id]);
 const saved=await dbGet(h.db,"SELECT state,base_archive,candidate_archive FROM media_lesson_revisions WHERE revision_id=?",[r.id]);
 assert.deepEqual(saved,{state:'closed',base_archive:null,candidate_archive:null});
 assert.equal((await s.detail('owner',r.id)).revision.public_url,undefined);
 await assert.rejects(s.publish('owner',r.id,approve(r)),{code:'REVISION_SOURCE_STALE'});
});





test('exact archived alternate Hebrew is accepted at the same interval, with no guessed karaoke',async t=>{
 const h=await setup(t,{alternative:'שלום חברים'}),s=h.service,r=(await s.start('owner',h.start)).revision;
 const edit=layer('שלום חברים','שָׁלוֹם חֲבֵרִים','shalom khaverim','шалом хавэрим','Привет, друзья',['привет','друзья'],{source_from:0,source_to:0});
 const {revision}=await s.stage(editor,r.id,args(r,{from:0,total:2,rows:[edit,third],complete:true}));
 const preview=(await s.detail('owner',r.id)).revision;
 assert.ok(preview.diff.rows.some(x=>x.evidence?.kind==='archived_window_variant'&&x.new.start_ms===0&&x.new.end_ms===2000&&x.new.word_timing.length===0));
 const {receipt}=await s.publish('owner',r.id,approve(revision));
 assert.equal(receipt.workId,h.video.workId);
 const text=(await h.repo.getPublicWork(h.video.slug,h.video.workId)).item.snapshot.library.texts[0];
 assert.equal(text.rows[0].hebrew_plain,edit.he_plain);
 assert.deepEqual(text.source_meta.word_timing_excluded_rows,[0]);
});

test('merge collapses identical simultaneous observations without deleting a genuinely separate repeat',async t=>{
 const repeat={...models[1],start:3.1,end:3.4};
 const h=await setup(t,{raw:[models[0],models[1],models[1],repeat]}),s=h.service,r=(await s.start('owner',h.start)).revision;
 const firstRow={...pair,source_from:0,source_to:0};
 const dupe={...third,source_from:1,source_to:2};
 const last={...third,source_from:3,source_to:3};
 await assert.rejects(s.stage(editor,r.id,args(r,{from:0,total:2,rows:[firstRow,{...dupe,source_to:3}],complete:true})),{code:'REVISION_UNVERIFIED_LEXICAL_CHANGE'});
 const {revision}=await s.stage(editor,r.id,args(r,{from:0,total:3,rows:[firstRow,dupe,last],complete:true}));
 const p=(await s.detail('owner',r.id)).revision;
 assert.ok(p.diff.rows.some(x=>x.evidence?.kind==='verified_exact_duplicate'));
 assert.equal((await s.publish('owner',r.id,approve(revision))).receipt.workId,h.video.workId);
});
