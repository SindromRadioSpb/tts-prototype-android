"use strict";
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const sqlite3=require('sqlite3');
const AdmZip=require('adm-zip');
const fixture=require('./helpers/mediathequeArchiveFixture.cjs');
const Core=require('../public/js/portable-learning-package-core');
const Portable=require('../public/js/studio-portable-learning-package');
const Playback=require('../public/js/playback-source');
const {createPublicationRepo}=require('../db/publicationRepo');
const {createMediaQueue}=require('../mediaqueue/mediaQueueRepo');
const {createDailyPublisher}=require('../mediaqueue/dailyPublisher');
const {createMentorLibrary}=require('../mediaqueue/mentorLibrary');
const {dbGet,dbRun}=require('../db/newsRepo');
const MIGRATIONS = ['020_identity.sql', '056_group_song_corpus_p0.sql', '057_group_corpus_audio_revisions.sql', '058_group_corpus_catalog_metadata.sql',
  '063_publication_domain.sql', '067_mediatheque_structure.sql', '068_mediatheque_material_purge.sql', '069_mediatheque_purge_sources.sql',
  '099_media_queue.sql', '100_media_queue_publish.sql', '101_media_channels.sql', '102_media_worker_seen.sql', '103_media_daily_seen.sql', '105_publication_corrections.sql', '114_media_translation_review.sql', '132_mentor_archive.sql', '133_media_asr_repairs.sql','135_media_targeted_asr.sql','136_media_targeted_ingress.sql','137_editorial_model_review.sql','138_mentor_private_delivery.sql','139_media_translation_review_handoff.sql'];

const owner={id:'owner',role:'owner'}, now=()=>Date.parse('2026-12-20T10:00:00Z'), stamp=new Date(now()).toISOString();
const exec=(db,sql)=>new Promise((resolve,reject)=>db.exec(sql,e=>e?reject(e):resolve()));
const migration=f=>fs.readFileSync(path.join(__dirname,'../migrations',f),'utf8');
const denied={code:'MEDIA_JOB_OWNER_DELETED',status:409};
async function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-owner-deleted-'));
  const db=await new Promise((resolve,reject)=>{const d=new sqlite3.Database(':memory:',e=>e?reject(e):resolve(d));});
  t.after(async()=>{await new Promise(r=>db.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  await exec(db,'PRAGMA foreign_keys=ON');
  for(const name of MIGRATIONS) await exec(db,migration(name));
  await dbRun(db,"INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner')");
  const repo=createPublicationRepo({db,dataDir:dir,now:()=>stamp}),queue=createMediaQueue({db,dataDir:dir,now});
  const publisher=createDailyPublisher({repo,queue,ownerActor:async()=>owner,now});
  const mentor=createMentorLibrary({db,publication:repo,queue,ownerActor:async()=>owner,now,dataDir:dir});
  return {db,repo,queue,publisher,mentor};
}
async function published(h,n){
  const video='fixture000'+n;
  const {job}=await h.queue.enqueue({url:'https://youtu.be/'+video,source:'owner',actorId:'owner'});
  const lease=await h.queue.lease('worker');
  assert.equal(lease.job_id,job.job_id);
  const zip=new AdmZip(); zip.addFile('manifest.json',Buffer.from('{"completed":true}'));
  zip.addFile('raw/segments.json',Buffer.from(JSON.stringify({segments:[{start:0,end:4,text:'שלום '+n}]})));
  await h.queue.acceptAsrZip(job.job_id,'worker',zip.toBuffer());
  await h.queue.takeForDot(job.job_id,'ed');
  const input=fixture(); input.table_revisions[0].rows[0].ru='Фраза '+n;
  input.text_card.card.rows[0].russian='Фраза '+n;
  input.playback_source=Playback.append(null,{url:'https://www.youtube.com/watch?v='+video});
  const archive=Buffer.from(await Portable.zipFiles(await Core.buildPackageFiles(input,{mode:'snapshot'}),'nodebuffer'));
  const pub=await h.publisher.publish(job.job_id,'ed',archive);
  const ref=pub.material;
  const task='task-'+n, asset='asset-'+n, batch='batch-'+n, gen='a'.repeat(48), hash=pub.job.asr_zip_sha256;
  await dbRun(h.db,"INSERT INTO mentor_batches(batch_id,user_id,kind,json,created_at,updated_at) VALUES(?,'owner','active','{}',?,?)",[batch,stamp,stamp]);
  await dbRun(h.db,`INSERT INTO mentor_assets(asset_id,user_id,video_id,audio_sha,zip_sha,bytes,profile,seconds,
    metrics_json,features_json,archive,created_at) VALUES(?,'owner',?,?,?,1,'local',4,'{}','{}',X'00',?)`,[asset,video,hash,hash,stamp]);
  await dbRun(h.db,`INSERT INTO mentor_tasks(task_id,user_id,batch_id,asset_id,ordinal,audience,assignee,job_id,status,updated_at)
    VALUES(?,'owner',?,?,1,'public','editor:ed',?,'waiting',?)`,[task,batch,asset,job.job_id,stamp]);
  await dbRun(h.db,'UPDATE media_jobs SET mentor_json=?,dot_lease_generation=? WHERE job_id=?',[JSON.stringify({task_id:task,assignee:'editor:ed'}),gen,job.job_id]);
  const corpus=await dbGet(h.db,'SELECT * FROM published_corpora WHERE slug=?',[ref.slug]);
  return {ref,id:job.job_id,task,video,archive,corpus,binding:{generation:gen,asrSha:hash}};
}
async function checkDeleted(h,a){
  const j=await h.queue.get(a.id);assert.equal(j.status,'owner_deleted');
  const task=(await h.mentor.overview('owner')).tasks.find(t=>t.task_id===a.task);
  assert.equal(task.status,'owner_deleted');assert.equal(task.url,null);assert.equal(task.can_handoff,false);
  await assert.rejects(h.queue.requireDotSource(a.id,'ed',a.binding),denied);
  await assert.rejects(h.queue.takeForDot(a.id,'ed',a.binding),denied);
  await assert.rejects(h.queue.renewForDot(a.id,'ed',a.binding),denied);
  await assert.rejects(h.queue.retry(a.id),denied);
  await assert.rejects(h.queue.withdraw(a.id),denied);
  await assert.rejects(h.queue.asrZipPath(a.id),denied);
  await assert.rejects(h.publisher.publish(a.id,'ed',a.archive,null,a.binding),denied);
  await assert.rejects(h.mentor.handoffTask('owner',{task_id:a.task,expected_updated_at:stamp,target:null}),{code:'MENTOR_HANDOFF_BLOCKED'});
  const reused=await h.queue.enqueue({url:'https://youtu.be/'+a.video,source:'owner',actorId:'owner'});
  assert.equal(reused.existing,true); assert.equal(reused.job.job_id,a.id);
  assert.equal((await h.queue.playlistCapacity([{video_id:a.video}])).existing.has(a.video),true);
}
test('owner-delete singleton atomically fences mentor, old publication and corpus pointer rollback before cleanup',async t=>{
  const h=await setup(t), a=await published(h,1);
  const drop={slug:a.ref.slug,workId:a.ref.workId};
  await assert.rejects(h.repo.deleteMediathequeMaterials(owner,{items:[drop],faultAfter:'publish'},{idempotencyKey:'cut-single'}),{code:'FAULT_AFTER_PUBLISH'});
  await checkDeleted(h,a);
  assert.deepEqual((await h.repo.getPublicMediatheque()).items,[]);
  await assert.rejects(h.repo.restore(owner,a.corpus.corpus_id,{editionId:a.corpus.current_edition_id},{idempotencyKey:'do-not-restore'}),{code:'EDITION_PURGED'});
  const r=await h.repo.deleteMediathequeMaterials(owner,{items:[drop]},{idempotencyKey:'cut-single-again'}); assert.equal(r.deleted.length,1);
  await checkDeleted(h,a);
});
test('owner-delete multi-work marks only exact matching jobs and leaves other current work',async t=>{
  const h=await setup(t), a=await published(h,1), b=await published(h,2);
  const drop={slug:a.ref.slug,workId:a.ref.workId};
  await assert.rejects(h.repo.deleteMediathequeMaterials(owner,{items:[drop],faultAfter:'draft'},{idempotencyKey:'cut-draft'}),{code:'FAULT_AFTER_DRAFT'});
  assert.equal((await h.queue.get(a.id)).status,'published');
  await assert.rejects(h.repo.deleteMediathequeMaterials(owner,{items:[drop],faultAfter:'publish'},{idempotencyKey:'cut-multi'}),{code:'FAULT_AFTER_PUBLISH'});
  await checkDeleted(h,a);
  assert.equal((await h.queue.get(b.id)).status,'published');
  assert.deepEqual((await h.repo.getPublicMediatheque()).items.map(x=>x.ref.workId),[b.ref.workId]);
});
test('legacy backfill requires exact purge evidence, never merely absent from a public corpus',async t=>{
  const h=await setup(t), a=await published(h,1), b=await published(h,2);
  await h.repo.deleteMediathequeMaterials(owner,{items:[{slug:a.ref.slug,workId:a.ref.workId}]},{idempotencyKey:'legacy-owner-delete'});
  // Fixtures model pre-141 status left behind by completed older deletion.
  await dbRun(h.db,"UPDATE media_jobs SET status='published' WHERE job_id=?",[a.id]);
  await dbRun(h.db,"UPDATE mentor_tasks SET status='waiting' WHERE task_id=?",[a.task]);
  // Temporary withdrawal has no purge tombstone and must not become terminal.
  await h.repo.withdraw(owner,b.corpus.corpus_id,{reasonCode:'OWNER_REVIEW'},{idempotencyKey:'temporarily-withdrawn'});
  await exec(h.db,migration('141_media_owner_deleted.sql'));
  await checkDeleted(h,a);
  assert.equal((await h.queue.get(b.id)).status,'published');
  await assert.rejects(h.publisher.publish(b.id,'ed',b.archive,null,b.binding),{code:'MEDIA_JOB_WORK_NOT_PUBLIC'});
  await exec(h.db,migration('141_media_owner_deleted.sql'));
  await checkDeleted(h,a);
});
