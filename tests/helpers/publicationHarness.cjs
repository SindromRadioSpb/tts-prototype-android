'use strict';
// Shared harness for publication tests that publish a Mediatheque archive (same steps as the owner's wizard).
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const sqlite3=require('sqlite3');
const fixture=require('./mediathequeArchiveFixture.cjs');
const Core=require('../../public/js/portable-learning-package-core');
const Portable=require('../../public/js/studio-portable-learning-package');
const Playback=require('../../public/js/playback-source');
const {createPublicationRepo}=require('../../db/publicationRepo');

const MIGRATIONS=['020_identity.sql','056_group_song_corpus_p0.sql','057_group_corpus_audio_revisions.sql','058_group_corpus_catalog_metadata.sql',
  '063_publication_domain.sql','067_mediatheque_structure.sql','068_mediatheque_material_purge.sql','069_mediatheque_purge_sources.sql',
  '104_publication_snapshot_store.sql','105_publication_corrections.sql'];
const exec=(db,s)=>new Promise((resolve,reject)=>db.exec(s,e=>e?reject(e):resolve()));
const all=(db,s,p=[])=>new Promise((resolve,reject)=>db.all(s,p,(e,r)=>e?reject(e):resolve(r)));
const run=(db,s,p=[])=>new Promise((resolve,reject)=>db.run(s,p,e=>e?reject(e):resolve()));

async function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-corr-'));
  const db=await new Promise((resolve,reject)=>{const d=new sqlite3.Database(':memory:',e=>e?reject(e):resolve(d));});
  await exec(db,'PRAGMA foreign_keys=ON');
  for(const m of MIGRATIONS)await exec(db,fs.readFileSync(path.join(__dirname,'..','..','migrations',m),'utf8'));
  await exec(db,"INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner'),('member','user','Member')");
  t.after(async()=>{await new Promise(r=>db.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  return {db,dir,repo:createPublicationRepo({db,dataDir:dir}),owner:{id:'owner',role:'owner'}};
}
// rows: optional [{ru}] overrides for the first rows of the fixture.
async function archiveBytes(variant,{rows=null,glossLayer=null}={}){
  const input=fixture();
  input.table_revisions[0].rows[0].ru='привет '+variant;input.text_card.card.rows[0].russian='привет '+variant;
  if(rows)rows.forEach((r,i)=>{if(r&&r.ru!=null&&input.table_revisions[0].rows[i]){input.table_revisions[0].rows[i].ru=r.ru;input.text_card.card.rows[i].russian=r.ru;}});
  if(glossLayer)input.word_gloss_ai_layer=glossLayer;
  input.playback_source=Playback.append(null,{url:'https://www.youtube.com/watch?v=sYd4zgR7f6w'});
  return Buffer.from(await Portable.zipFiles(await Core.buildPackageFiles(input,{mode:'snapshot'}),'nodebuffer'));
}
const SLUG='media-'+'1'.repeat(20);
async function publishArchive(h,title,key,{slug=SLUG,rows=null,glossLayer=null}={}){
  const prepared=await h.repo.prepareMediathequeArchive(h.owner,await archiveBytes(title,{rows,glossLayer}),{mode:'youtube'});
  const o=n=>({idempotencyKey:key+'-'+n});
  let corpus=(await h.repo.listPublisherCorpora(h.owner)).find(c=>c.slug===slug);
  if(!corpus)corpus=await h.repo.createCorpus(h.owner,{slug,title:'Channel'},o('create'));
  let detail=await h.repo.getPublisherCorpus(h.owner,corpus.corpus_id);
  if(!detail.draft){await h.repo.createRevisionDraft(h.owner,corpus.corpus_id,o('rev'));detail=await h.repo.getPublisherCorpus(h.owner,corpus.corpus_id);}
  const copied=await h.repo.copyMediathequeArchive(h.owner,corpus.corpus_id,{token:prepared.token,title,creator:'Channel',expectedVersion:detail.draft.version},o('copy'));
  const rights=await h.repo.recordMaterialRights(h.owner,corpus.corpus_id,{itemIds:copied.items.map(i=>i.item_id),expectedVersion:copied.draft_version,
    preset:{public_read_allowed:true,public_stream_allowed:true,package_download_allowed:true,basis:'OWNER_ATTESTATION_2026_09_23',asserted_at:'2026-09-23'}},o('rights'));
  await h.repo.publish(h.owner,corpus.corpus_id,{expectedVersion:rights.draft_version},o('publish'));
  const items=(await h.repo.getPublicMediatheque()).items;
  return {corpus,item:items.find(i=>i.title===title),prepared};
}
module.exports={setup,archiveBytes,publishArchive,SLUG,exec,all,run,MIGRATIONS};
