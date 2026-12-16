'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const Save=require('../public/js/material-save');
const Native=require('../public/js/fresh-media-native-source');
const Caption=require('../public/js/media-package-core');
const Table=require('../public/js/material-revision-core');
const MaterialRepo=require('../public/js/material-revision-repository');
const MediaRepo=require('../public/js/media-package-repository');
const {buildEnvelope}=require('../lib/freshPersonalMediaEnvelope');
const {rowGlossKey}=require('../publication/glossRowKey');
const mediaSha='a'.repeat(64);

async function nativeFixture(t){
  const {MIGRATIONS}=await import('../public/db/migrations.js');
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE texts(id TEXT PRIMARY KEY,text_key TEXT,source_meta_json TEXT,updated_at TEXT);
    CREATE TABLE sentences(id TEXT PRIMARY KEY,text_id TEXT NOT NULL,order_index INTEGER NOT NULL,
      he_plain TEXT,he_niqqud TEXT,translit TEXT,translit_ru TEXT,ru TEXT,meta_json TEXT,edit_meta_json TEXT,
      translation_provider TEXT,translation_meta_json TEXT,created_at TEXT,UNIQUE(text_id,order_index));`);
  db.exec(MIGRATIONS[44]);db.exec(MIGRATIONS[45]);
  const ldb={
    async dbQuery(sql,params){return db.prepare(sql).all(...params);},
    async dbRun(sql,params){return db.prepare(sql).run(...params);},
    async execRaw(sql){db.exec(sql);},
    async createText(text){db.prepare('INSERT INTO texts(id,text_key,source_meta_json) VALUES (?,?,?)')
      .run(text.id,text.text_key,text.source_meta_json);},
    async addSentences(id,rows){
      for(const [i,row] of rows.entries())db.prepare(`INSERT INTO sentences(id,text_id,order_index,he_plain,he_niqqud,
        translit,translit_ru,ru,edit_meta_json) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(row.id,id,i,row.he_plain,row.he_niqqud,row.translit,row.translit_ru,row.ru,row.edit_meta_json);
    },
    async updateText(id,meta){db.prepare('UPDATE texts SET source_meta_json=? WHERE id=?').run(meta.source_meta_json,id);},
    async getTextById(id){return db.prepare('SELECT * FROM texts WHERE id=?').get(id);},
  };
  const materialRepo=MaterialRepo.createRepository(ldb,Table);
  const mediaRepo=MediaRepo.createRepository(ldb,Caption);
  const raw=await Caption.createRawRevision({format:'asr',provider:'fixture',media_sha256:mediaSha,
    segments:[{text:'שלום',start_ms:30,end_ms:600},{text:'שלום',start_ms:2000,end_ms:2730}]});
  const {package_id,corrected_revision_id,corrected_track_id}=await mediaRepo.createPackage({
    media:{sha256:mediaSha,duration_ms:4000,size_bytes:8000,opfs_path:'local-only',original_name:'private.wav'},
    raw_revision:raw});
  const revision=await mediaRepo.getRevision(corrected_revision_id);
  const target={package_id,track_id:corrected_track_id,revision_id:corrected_revision_id,
    revision_sha256:revision.canonical_sha256};
  const state={sourceText:'שלום\nשלום',session:{},rows:revision.segments.map(s=>({
    he:s.text,he_niqqud:'שָׁלוֹם',ru:'Привет.',translit:'shalom',translit_ru:'шалом',
    edit_meta_json:JSON.stringify({_studio_source:{caption_segment_id:s.caption_segment_id,
      raw_source_segment_ids:s.source_segment_ids}}),
  }))};
  const ready=Save.prepare(Save.capture(()=>state),{},()=>[]);
  let serial=0;
  const dependencies={localMode:true,getDb:async()=>ldb,mediaPassport:()=>null,
    resolveMedia:async()=>({context:{ref:target,package:{media_sha256:mediaSha}},resolution:null}),
    mediaPackage:{resolveBindTarget:async()=>target,browserRepository:()=>mediaRepo,
      buildMediaSaveOutcome:({binding})=>({status:binding.mapping.provenance_checked?'bound_verified':'bound_unverified',package_id}),
      attachMediaSaveOutcome:(m,outcome)=>({...m,media_binding_outcome:outcome})},
    newId:()=>('id:'+ ++serial),translationFields:()=>({}),revisionRepository:MaterialRepo,revisionCore:Table};
  return {db,ready,dependencies,materialRepo,mediaRepo,state,target,revision};
}

test('real Studio first save selects actual SQLite revisions, with repeated rows kept distinct',async t=>{
  const f=await nativeFixture(t);let evidence,stamp;
  const result=await Save.commitCreate(f.ready,{...f.dependencies,captureFreshMediaFirstSave:async(firstSave,isCurrent)=>{
    assert.ok(Object.isFrozen(firstSave));
    stamp=firstSave;evidence=await Native.selectFirstSave({firstSave,isCurrent,materialRepo:f.materialRepo,mediaRepo:f.mediaRepo});
  }});
  assert.deepEqual(result.warnings,[]);
  assert.equal(stamp.textId,result.text.id);
  assert.deepEqual(evidence.source,{sha256:mediaSha,byte_length:8000,duration_ms:4000});
  assert.equal(evidence.corrected.revision_id,f.target.revision_id);
  assert.deepEqual(evidence.table.rows.map(r=>r.ru),['Привет.','Привет.']);
  assert.notEqual(evidence.table.rows[0].stable_row_id,evidence.table.rows[1].stable_row_id);
  assert.equal(JSON.stringify(evidence).includes('private.wav'),false);
  assert.equal(JSON.stringify(evidence).includes('local-only'),false);
  const {source,...native}=evidence,media={...source,audio_stream_index:0,sample_rate_hz:44100,clock:'studio-media-elapsed-ms-v1'};
  const released=await buildEnvelope({...native,media,context_layer:{schema:'word-gloss-ai-layer-v1',
    rows:native.table.rows.map((r,i)=>({order_index:i,key:rowGlossKey(r),glosses:[{gloss:'привет'}],mwe:[]}))},
    timing_gaps:native.table.rows.map(r=>({stable_row_id:r.stable_row_id,reason:'unverified-range'}))});
  assert.equal(released.manifest.context.covered_rows,2);
  assert.equal(released.manifest.timing.covered_rows,0,'finite ASR times alone do not certify playback');
  const select=(overrides={})=>Native.selectFirstSave({firstSave:stamp,isCurrent:()=>true,materialRepo:f.materialRepo,mediaRepo:f.mediaRepo,...overrides});
  const track=f.mediaRepo.getTrack;
  await assert.rejects(select({mediaRepo:{...f.mediaRepo,getTrack:async id=>{
    const row=await track(id);
    return id===f.target.track_id?{...row,parent_track_id:id}:row;
  }}}),{code:'FRESH_NATIVE_ANCESTRY'});
  const original=f.materialRepo.getMaterialByText;let n=0;
  await assert.rejects(select({materialRepo:{...f.materialRepo,getMaterialByText:async id=>{
    const row=await original(id);
    return ++n===2?{...row,current_table_revision_id:'table:new'}:row;
  }}}),{code:'FRESH_NATIVE_STALE'});
  const table=await f.materialRepo.getCurrentRevision(stamp.materialId);
  await f.materialRepo.commitRevision({material_id:stamp.materialId,base_table_revision_id:table.table_revision_id,
    rows:table.rows.map((r,i)=>i? r : {...r,ru:'Здравствуй.'})});
  await assert.rejects(select(),{code:'FRESH_NATIVE_MATERIAL'});
});

test('a failed private pin never turns a successful local save into a failed card',async t=>{
  const f=await nativeFixture(t);let calls=0;
  const result=await Save.commitCreate(f.ready,{...f.dependencies,captureFreshMediaFirstSave:async()=>{
    calls++;throw Error('NOT_PINNED');
  }});
  assert.equal(calls,1);
  assert.deepEqual(result.warnings,['fresh-media-evidence-not-pinned']);
  assert.equal(f.db.prepare('SELECT count(*) n FROM texts').get().n,1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM sentences').get().n,2);
});
