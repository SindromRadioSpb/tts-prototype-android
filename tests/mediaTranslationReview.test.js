'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const Zip=require('adm-zip');
const {openDb}=require('./helpers/newsDb.cjs');
const {dbRun}=require('../db/newsRepo');
const {sha}=require('../publication/materialArchive');
const {createTranslationReview,project}=require('../mediaqueue/translationReview');
const he=['היום, אחרי הרצח, הרוצח סמארה עומד במרכזו של תקדים משפטי.','לדברי הכתב, אין מאות פצועים.','מדובר במיקום השולט טופוגרפית על האזור.'];
const ru=['Сегодня Самара, которого репортёр называет убийцей, в центре дела.','По словам репортёра, раненых не сотни.','Это место возвышается над районом.'];
const raw=he.map((text,i)=>({start:i*3,end:(i+1)*3,text}));
function snapshot(lines=ru){
 const rows=he.map((hebrew_plain,i)=>({order_index:i,hebrew_plain,russian:lines[i]}));
 return {library:{texts:[{rows,source_meta:{source:{audio:{segments:raw.map((s,i)=>({...s,i,caption_segment_id:'cap'+i})),timingMap:{row_caption_segment_ids:['cap0','cap1','cap2']}}}},word_gloss_ai_layer:{rows:[
  {order_index:0,glosses:[{gloss:'убийца, по словам репортёра'}]},
  {order_index:1,glosses:[{gloss:'по словам репортёра'}]},
  {order_index:2,glosses:[{gloss:'возвышается'}]},
 ]}}]}};
}
test('signals distinguish reviewer-added attribution from attribution in Hebrew',()=>{
 const report=project(snapshot(),raw);
 assert.deepEqual(report.signals,[{order_index:0,field:'russian',code:'ADDITION'},{order_index:0,field:'gloss',code:'GLOSS'}]);
 assert.equal(report.rows[2].start_ms,6000); assert.equal(report.rows[1].raw[0].text,he[1]);
 assert.equal(report.rows[2].glosses[0],'возвышается');
});
test('source gaps and absent translation are visible without manufacturing text',()=>{
 const report=project(snapshot(['','','']),raw.slice(0,1));
 assert.equal(report.signals.filter(x=>x.code==='TIMING').length,2);
 assert.equal(report.signals.filter(x=>x.code==='OMISSION').length,3);
 assert.deepEqual(report.rows[1].raw,[]);
});
test('review binds to actual ASR and exact current public version, rejects self-review and stale revisions', async t=>{
 const db=await openDb(['114_media_translation_review.sql','139_media_translation_review_handoff.sql']); t.after(()=>new Promise(resolve=>db.close(resolve)));
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lp-shadow-')); t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'input.zip'); const zip=new Zip();
 zip.addFile('raw/segments.json',Buffer.from(JSON.stringify({segments:raw})));
 const bytes=zip.toBuffer(); await fs.writeFile(file,bytes);
 const id='mj_0000000000000001', url='https://www.youtube.com/watch?v=aaaaaaaaaaa';
 await dbRun(db,`INSERT INTO media_jobs(job_id,video_id,url,status,source,priority,created_at,updated_at,dot_editor_id,asr_zip_sha256,published_slug,published_work_id)
 VALUES(?,?,?,'published','owner',10,?,?,?,?,?,?)`,[id,'aaaaaaaaaaa',url,'2026-12-05','2026-12-05','writer',sha(bytes),'media-test','work-test']);
 let snap={snapshot:snapshot(),snapshot_sha256:'public-a'};
 const service=createTranslationReview({db,queue:{asrZipPath:()=>file},repo:{getPublicWork:()=>({item:snap})}});
 await assert.rejects(service.draft(id,'other',bytes),{code:'MEDIA_JOB_NOT_TAKEN'});
 let value=await service.inspectPublished(id); const rev=value.revision_sha256;
 const body={revision_sha256:rev,evidence:'asr',checked_rows:[0,1,2],issues:[{order_index:0,field:'russian',code:'ADDITION',source_quote:'הרוצח סמארה',reason:'Оговорки про репортёра в оригинале нет.',replacement:'убийца Самара'}]};
 await assert.rejects(service.submit(id,'writer',body),{code:'MEDIA_REVIEW_SELF'});
 await assert.rejects(service.submit(id,'reviewer',{...body,checked_rows:[0,1]}),{code:'MEDIA_REVIEW_COVERAGE'});
 await assert.rejects(service.submit(id,'reviewer',{...body,issues:[{...body.issues[0],source_quote:'не из источника'}]}),{code:'MEDIA_REVIEW_INPUT_INVALID'});
 value=await service.submit(id,'reviewer',body);
 assert.equal(value.verdict.status,'changes_requested'); assert.equal(value.mode,'shadow');
 assert.equal((await service.inspectPublished(id)).verdict.checked_rows,3);
 snap={snapshot:snapshot(['Сегодня убийца Самара оказался в центре судебного прецедента.',...ru.slice(1)]),snapshot_sha256:'public-b'};
 assert.equal((await service.get(id)).stale,true);
 await assert.rejects(service.submit(id,'reviewer',body),{code:'MEDIA_REVIEW_STALE'});
 value=await service.inspectPublished(id);
 assert.notEqual(value.revision_sha256,rev); assert.equal(value.verdict,null);
});

test('legacy ASR without manifest remains readable but malformed manifest and detached targeted proof fail closed',()=>{
 const {readSource}=require('../mediaqueue/asrEvidence');const z=new Zip();z.addFile('raw/segments.json',Buffer.from(JSON.stringify({segments:raw})));
 assert.deepEqual(readSource(z.toBuffer()).segments,raw);
 const malformed=new Zip(z.toBuffer());malformed.addFile('manifest.json',Buffer.from('{bad'));assert.throws(()=>readSource(malformed.toBuffer()),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE'});
 const orphan=new Zip(z.toBuffer());orphan.addFile('review.json',Buffer.from(JSON.stringify({targeted_v1:{evidence_sha256:'a'.repeat(64)}})));assert.throws(()=>readSource(orphan.toBuffer()),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE'});
 const wrong=new Zip(orphan.toBuffer());wrong.addFile('manifest.json',Buffer.from(JSON.stringify({completed:true})));assert.throws(()=>readSource(wrong.toBuffer()),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE'});
});
