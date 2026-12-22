'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require("node:fs"),path=require("node:path");
const H=require('./helpers/publicationHarness.cjs'), fixture=require('./helpers/mediathequeArchiveFixture.cjs');
const {rowGlossKey}=require('../publication/glossRowKey'), Core=require('../public/js/portable-learning-package-core'),
  Portable=require('../public/js/studio-portable-learning-package'), Playback=require('../public/js/playback-source');
const ASR='a1'.repeat(32), AUDIO='a'.repeat(64), VIDEO='https://www.youtube.com/watch?v=sYd4zgR7f6w';
const evidence={asrSha:ASR,audioSha:AUDIO,verifyAsrSegments:r=>r.length===1&&r[0].start_ms===0&&r[0].end_ms===1000,
  validateCandidate(){}};
const args=async(h)=>{
 for(const migration of ['103_media_daily_seen.sql','142_publication_structural_lineage.sql'])
   await H.exec(h.db,fs.readFileSync(path.join(__dirname,'../migrations',migration),'utf8'));
 const f=fixture(), original=f.table_revisions[0].rows[0];
 const layer={schema:'word-gloss-ai-layer-v1',rows:[{order_index:0,key:rowGlossKey({he_niqqud:original.he_niqqud,ru:'Original A'}),
   model:'m',glosses:[{gloss:'Original',wrong_hint:false}],mwe:[]}]};
 const a=await H.publishArchive(h,'Neutral fixture','orig',{rows:[{ru:'Original A'}],glossLayer:layer});
 await h.repo.publishMediathequeDailyAddition(h.owner,{ref:a.item.ref},{idempotencyKey:'shelf'});
 const raw=f.raw_revisions[0]; raw.provenance.asr_zip_sha256=ASR;
 original.ru='New B'; f.text_card.card.rows[0].russian=original.ru;
 layer.rows[0].key=rowGlossKey({he_niqqud:original.he_niqqud,ru:original.ru});
 f.word_gloss_ai_layer=layer;
 f.playback_source=Playback.append(null,{url:VIDEO},{now:'2026-01-01T00:00:00.000Z'});
 const bytes=Buffer.from(await Portable.zipFiles(await Core.buildPackageFiles(f,{mode:'snapshot'}),'nodebuffer'));
 const input={slug:a.item.ref.slug,workId:a.item.ref.workId,expectedSnapshotHash:a.item.ref.snapshotHash};
 return {a,input,bytes};
};
const reason = code => ({code});
test('preview is stable; owner can revise in place, retry, and rollback exact historical archive',async t=>{
 const h=await H.setup(t),{input,bytes}=await args(h), old=await h.repo.readMediathequeRevision(h.owner,input);
 const p=await h.repo.previewMediathequeRevision(h.owner,input,bytes,evidence);
 assert.equal(p.previewHash,(await h.repo.previewMediathequeRevision(h.owner,input,bytes,evidence)).previewHash);
 assert.notEqual(p.nextSnapshotHash,old.snapshotHash);
 let commits=0;
 const apply={...input,expectedPreviewHash:p.previewHash}, opts={idempotencyKey:'revision',beforeCommit:async(db,out)=>{
   assert.equal(db,h.db);assert.equal(out.workId,input.workId);commits++;
 }};
 const done=await h.repo.applyMediathequeRevision(h.owner,apply,bytes,evidence,opts);
 const retry=await h.repo.applyMediathequeRevision(h.owner,apply,bytes,evidence,opts);
 assert.equal(retry.editionId,done.editionId);assert.equal(retry.repeat,true);assert.equal(commits,1);
 assert.equal(done.snapshotHash,p.nextSnapshotHash);
 await assert.rejects(h.repo.getPublicWork(input.slug,input.workId,{requireClientCapability:true}),reason('CLIENT_UPGRADE_REQUIRED'));
 await assert.rejects(h.repo.getPublicPackage(input.slug,{requireClientCapability:true}),reason('CLIENT_UPGRADE_REQUIRED'));
 const live=await h.repo.getPublicWork(input.slug,input.workId,{requireClientCapability:true,structuralRowsV1:true});
 assert.equal(live.continuity.structural_v1.from_snapshot_sha256,old.snapshotHash);
 assert.equal(live.continuity.structural_v1.rows[0].to.ru,'New B');
 assert.equal(live.item.snapshot.library.texts[0].rows[0].russian,'New B');assert.equal(live.item.public_work_id,input.workId);
 const b={...input,expectedSnapshotHash:done.snapshotHash}, e={...evidence,historicalOrigin:{editionId:old.editionId,snapshotHash:old.snapshotHash}};
 const q=await h.repo.previewMediathequeRevision(h.owner,b,old.archiveBytes,e);
 const rolled=await h.repo.applyMediathequeRevision(h.owner,{...b,expectedPreviewHash:q.previewHash},old.archiveBytes,e,{idempotencyKey:'roll'});
 const final=await h.repo.getPublicWork(input.slug,input.workId,{structuralFrom:old.snapshotHash});
 assert.equal(final.continuity.structural_v1.from_snapshot_sha256,old.snapshotHash);
 assert.equal(rolled.workId,input.workId); assert.equal(final.item.snapshot.library.texts[0].rows[0].russian,'Original A');
});
test('bad binding, stale preview and rejecting owner callback do not alter live snapshot or strand a draft',async t=>{
 const h=await H.setup(t),{a,input,bytes}=await args(h);
 await assert.rejects(h.repo.previewMediathequeRevision({id:'member',role:'user'},input,bytes,evidence),reason('PUBLISHER_FORBIDDEN'));
 await assert.rejects(h.repo.previewMediathequeRevision(h.owner,input,bytes,{...evidence,audioSha:'f'.repeat(64)}),reason('MATERIAL_ASR_REVISION_MISMATCH'));
 const q=await h.repo.previewMediathequeRevision(h.owner,input,bytes,evidence);
 await assert.rejects(h.repo.applyMediathequeRevision(h.owner,{...input,expectedPreviewHash:'f'.repeat(64)},bytes,evidence,{idempotencyKey:'stale'}),reason('MATERIAL_CHANGED'));
 await assert.rejects(h.repo.applyMediathequeRevision(h.owner,{...input,expectedPreviewHash:q.previewHash},bytes,evidence,
  {idempotencyKey:'denied',beforeCommit:async()=>{throw Object.assign(new Error('changed'),{code:'STATE_CHANGED'});}}),reason('STATE_CHANGED'));
 const fresh=await h.repo.getPublisherCorpus(h.owner,a.corpus.corpus_id);
 assert.equal(fresh.draft,null);
 assert.equal((await h.repo.getPublicWork(input.slug,input.workId)).item.snapshot_sha256,input.expectedSnapshotHash);
});

test('generic publisher cannot commit a protected staged revision',async t=>{
 const h=await H.setup(t),{a,input}=await args(h);
 const d=await h.repo.createRevisionDraft(h.owner,a.corpus.corpus_id,{idempotencyKey:'protected-draft'});
 await H.run(h.db,`INSERT INTO publication_idempotency(actor_user_id,operation,idempotency_key,request_sha256,result_json,created_at)
  VALUES(?,?,?,?,?,?)`,['owner','STAGE_VIDEO_WORK_REVISION','internal-key','1'.repeat(64),JSON.stringify({draftId:d.draft_id,version:1}),
  '2026-01-01T00:00:00.000Z']);
 await assert.rejects(h.repo.publish(h.owner,a.corpus.corpus_id,{expectedVersion:1},{idempotencyKey:'ordinary'}),reason('MATERIAL_REVISION_DRAFT_PROTECTED'));
 assert.equal((await h.repo.getPublicWork(input.slug,input.workId)).item.snapshot_sha256,input.expectedSnapshotHash);
});
test('ordinary correction after a structural revision composes exact maps and fences stale rollback',async t=>{
 const h=await H.setup(t),{input,bytes}=await args(h), old=await h.repo.readMediathequeRevision(h.owner,input);
 const p=await h.repo.previewMediathequeRevision(h.owner,input,bytes,evidence);
 const apply={...input,expectedPreviewHash:p.previewHash};
 const done=await h.repo.applyMediathequeRevision(h.owner,apply,bytes,evidence,{idempotencyKey:'revision'});
 const expected={...input,expectedSnapshotHash:done.snapshotHash};
 const rollbackEvidence={...evidence,historicalOrigin:{editionId:old.editionId,snapshotHash:old.snapshotHash}};
 const rollback=await h.repo.previewMediathequeRevision(h.owner,expected,old.archiveBytes,rollbackEvidence);
 const out=await h.repo.correctMediathequeRows(h.owner,{
   batch:{label:'Neutral test',reason:'Regression fixture',source:'dot'},
   targets:[{...expected,changes:[{order_index:0,field:'russian',expected:'New B',replacement:'Correction C',defect:'Neutral'}]}]
 },{idempotencyKey:'text-correction'});
 assert.equal(out.applied,1);
 const latest=await h.repo.getPublicWork(input.slug,input.workId,{requireClientCapability:true,structuralRowsV1:true});
 const direct=latest.continuity.structural_v1;
 const read=from=>h.repo.getPublicWork(input.slug,input.workId,{requireClientCapability:true,structuralRowsV1:true,structuralFrom:from});
 const composed=(await read(old.snapshotHash)).continuity.structural_v1;
 const explicit=(await read(done.snapshotHash)).continuity.structural_v1;
 assert.deepEqual(direct,explicit);
 assert.equal(direct.from_snapshot_sha256,done.snapshotHash);
 assert.equal(composed.from_snapshot_sha256,old.snapshotHash);
 assert.equal(composed.to_snapshot_sha256,latest.item.snapshot_sha256);
 assert.deepEqual([direct.rows[0].from.ru,direct.rows[0].to.ru],['New B','Correction C']);
 assert.deepEqual([composed.rows[0].from.ru,composed.rows[0].to.ru],['Original A','Correction C']);
 assert.equal(direct.rows[0].stable_row_id,composed.rows[0].stable_row_id);
 assert.equal((await read('e'.repeat(64))).continuity.structural_v1,undefined);
 await assert.rejects(h.repo.applyMediathequeRevision(h.owner,{...expected,expectedPreviewHash:rollback.previewHash},
   old.archiveBytes,rollbackEvidence,{idempotencyKey:'stale-rollback'}),reason('MATERIAL_CHANGED'));
 await assert.rejects(h.repo.applyMediathequeRevision(h.owner,apply,bytes,evidence,{idempotencyKey:'revision'}),reason('MATERIAL_CHANGED'));
});
test('exact publication receipt cannot be replayed after owner deletion',async t=>{
 const h=await H.setup(t),{input,bytes}=await args(h);
 const p=await h.repo.previewMediathequeRevision(h.owner,input,bytes,evidence);
 const apply={...input,expectedPreviewHash:p.previewHash}, opts={idempotencyKey:'revision'};
 await h.repo.applyMediathequeRevision(h.owner,apply,bytes,evidence,opts);
 const out=await h.repo.deleteMediathequeMaterials(h.owner,{items:[{slug:input.slug,workId:input.workId}]},{idempotencyKey:'owner-delete'});
 assert.equal(out.deleted.length,1);
 await assert.rejects(h.repo.applyMediathequeRevision(h.owner,apply,bytes,evidence,opts),reason('MATERIAL_NOT_FOUND'));
 assert.equal((await H.all(h.db,'SELECT * FROM publication_structural_lineage')).length,0);
});
