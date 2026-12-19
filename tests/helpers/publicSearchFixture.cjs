'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const sqlite=require('sqlite3');
const {createPublicationRepo}=require('../../db/publicationRepo');
const {createPublicSearchIndex}=require('../../db/publicSearchIndex');
const Timing=require('../../public/js/row-word-timing');
const {rowGlossKey}=require('../../publication/glossRowKey');

const run=(db,sql,args=[])=>new Promise((yes,no)=>db.run(sql,args,e=>e?no(e):yes()));
const all=(db,sql,args=[])=>new Promise((yes,no)=>db.all(sql,args,(e,x)=>e?no(e):yes(x)));
const close=db=>new Promise((yes,no)=>db.close(e=>e?no(e):yes()));
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
function publication(n,lines=4) {
  const base=['שלום עולם','היום יש עבודה','תודה על העזרה','מחר אני בחיפה','שלום שלום','ביום ראשון נחזור לעבודה'];
  const ru=['Привет, мир','Сегодня есть работа','Спасибо за помощь','Завтра я в Хайфе','Привет, привет','В воскресенье вернёмся на работу'];
  const entries=[],timings=[],rows=[],glosses=[];
  for(let i=0;i<lines;i++) {
    const t=2*i;
    const phrase=base[(i+n)%base.length];
    const row={order_index:i,hebrew_plain:phrase,hebrew_niqqud:phrase,russian:ru[(i+n)%base.length],translation_provider:i%2?'gemini':'assistant'};
    const tokens=phrase.split(' ');
    rows.push(row);
    entries.push({o:i,t,end:t+1.9});
    timings.push(Timing.buildVerifiedRow(i,phrase,phrase,tokens.map((w,j)=>({w,s:t*1000+j*350,e:t*1000+j*350+310}))));
    glosses.push({order_index:i,key:rowGlossKey(row),glosses:tokens.map(w=>({gloss:w==='שלום'?'привет':'другое'})),mwe:[]});
  }
  const videoId='demo'+String(n).padStart(7,'0');
  return {rows,topic:'Разговор',tags:['речь','тема '+n],level:'1',
    source_meta:{source:{audio:{video:{videoId,author:'Fixture'},durationSec:lines*2,timing:{entries}}},word_timing:{schema:Timing.SCHEMA,rows:timings}},
    word_gloss_ai_layer:{schema:'word-gloss-ai-layer-v1',rows:glosses},source_text:'UNLISTED_SOURCE_FIELD_'+n};
}
async function fixture() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-open-search-'));
  const filename=path.join(dir,'fixture.db');
  const db=new sqlite.Database(filename);
  const sql=(s,p)=>run(db,s,p);
  const query=(s,p)=>all(db,s,p);
  await sql('PRAGMA journal_mode=WAL');
  await sql('CREATE TABLE published_corpora (slug TEXT PRIMARY KEY,corpus_id TEXT,title TEXT,description TEXT,status TEXT,current_edition_id TEXT)');
  await sql('CREATE TABLE published_corpus_editions (edition_id TEXT PRIMARY KEY,published_at TEXT,manifest_sha256 TEXT,edition_number INTEGER,item_count INTEGER, asset_count INTEGER,asset_missing INTEGER,package_complete INTEGER)');
  await sql('CREATE TABLE published_corpus_edition_items (edition_item_id TEXT PRIMARY KEY,edition_id TEXT,public_work_id TEXT,snapshot_sha256 TEXT,title TEXT,creator TEXT,position_no INTEGER,package_download_allowed INTEGER,public_read_allowed INTEGER,public_stream_allowed INTEGER,snapshot_json TEXT,rights_basis TEXT,rights_asserted_at TEXT,expected_audio_count INTEGER,included_audio_count INTEGER,asset_missing INTEGER,package_complete INTEGER,UNIQUE(edition_id,public_work_id))');
  await sql('CREATE TABLE publication_mediatheque_pointer (edition_id TEXT,singleton INTEGER)');
  await sql('CREATE TABLE publication_mediatheque_editions (edition_id TEXT)');
  await sql("INSERT INTO published_corpora VALUES ('s','cid','Series','','PUBLISHED','e')");
  await sql("INSERT INTO published_corpus_editions VALUES ('e','2026-12-01',?,1,0,0,0,1)",['a'.repeat(64)]);
  async function insert(n,text=publication(n),edition='e') {
    const raw=JSON.stringify({library:{texts:[text]}}), hash=digest(raw);
    await sql('INSERT INTO published_corpus_edition_items VALUES(?,?,?,?,?,?,?,1,1,1,?,NULL,NULL,0,0,0,1)',
      ['item-'+n,edition,'work-'+n,hash,'Материал '+n,'Телеканал',n+1,raw]);
    await sql('UPDATE published_corpus_editions SET item_count=item_count+1 WHERE edition_id=?',[edition]);
    return {hash,bytes:Buffer.byteLength(raw)};
  }
  const original=createPublicationRepo({db,dataDir:dir});
  const workers=new Set();
  function open(extra={}) {
    const index=createPublicSearchIndex({filename,dataDir:dir,...extra});
    workers.add(index);
    return {index,repo:createPublicationRepo({db,dataDir:dir,searchIndex:index})};
  }
  const stop=async index=>{await index.close();workers.delete(index);};
  const dispose=async()=>{
    for(const w of workers) await stop(w);
    await close(db);
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});
  };
  return {sql,query,db,dir,filename,insert,original,open,stop,dispose};
}
module.exports={fixture,publication};
