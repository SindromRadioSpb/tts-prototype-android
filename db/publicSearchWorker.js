'use strict';
// This thread alone opens the discardable derivative. Its source connection is
// read-only. No learner tables, queries, answers or user identifiers in the index.
const {parentPort,workerData}=require('node:worker_threads');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {setImmediate:yieldTurn}=require('node:timers/promises');
const {projectMetadata}=require('./publicSearchMetadata');
const {withCurrentPublication}=require('./publicSearchIndex');
const {createMediathequeCatalogReader}=require('./mediathequeCatalogReader');
const {projection,indexOfRows,selectRows,example}=require('./spokenExamples');
const source=new DatabaseSync(workerData.filename,{readOnly:true});
source.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=2500; PRAGMA cache_size=-4096;');
const byId=source.prepare(`SELECT ei.snapshot_json FROM published_corpus_edition_items ei JOIN published_corpora c
  ON c.current_edition_id=ei.edition_id WHERE c.status='PUBLISHED' AND ei.public_read_allowed=1
  AND ei.edition_item_id=? AND ei.snapshot_sha256=?`);
const byWork=source.prepare(`SELECT ei.snapshot_json FROM published_corpora c JOIN published_corpus_edition_items ei
  ON c.current_edition_id=ei.edition_id WHERE c.status='PUBLISHED' AND ei.public_read_allowed=1
  AND c.slug=? AND ei.public_work_id=? AND ei.snapshot_sha256=?`);
const liveHashes=source.prepare(`SELECT DISTINCT ei.snapshot_sha256 AS digest
  FROM published_corpora c JOIN published_corpus_edition_items ei ON c.current_edition_id=ei.edition_id
  WHERE c.status='PUBLISHED' AND ei.public_read_allowed=1`);
function openCache(filename) {
  const db=new DatabaseSync(filename);
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      PRAGMA foreign_keys=ON; PRAGMA cache_size=-16384; PRAGMA temp_store=MEMORY;
      CREATE TABLE IF NOT EXISTS documents (
        doc INTEGER PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
        metadata TEXT NOT NULL, ready INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS terms (
        term TEXT NOT NULL, doc INTEGER NOT NULL REFERENCES documents(doc) ON DELETE CASCADE,
        hits BLOB NOT NULL, PRIMARY KEY(doc,term)
      ) WITHOUT ROWID;`);
    return db;
  } catch (e) {db.close();throw e;}
}
let index;
try {
  fs.mkdirSync(workerData.directory,{recursive:true,mode:0o700});
  index=openCache(path.join(workerData.directory,'public-search-v1.sqlite'));
} catch (_) {
  // Remain functional on read-only storage or after an interrupted deployment.
  index=openCache('');
  parentPort.postMessage({warning:'temporary-index'});
}
const get=index.prepare('SELECT doc,metadata,ready FROM documents WHERE digest=?');
const add=index.prepare('INSERT INTO documents(digest,metadata) VALUES (?,?) ON CONFLICT(digest) DO UPDATE SET metadata=excluded.metadata');
const finish=index.prepare('UPDATE documents SET ready=1 WHERE doc=?');
const addTerm=index.prepare('INSERT INTO terms(term,doc,hits) VALUES (?,?,?)');
// Arrange one edition contiguously on disk. Restrict lookups to the live
// working set. A clustered key makes both insertion and withdrawal sequential.
const byTerm=index.prepare('SELECT doc,hits FROM terms WHERE doc IN (SELECT doc FROM documents WHERE ready=1) AND term=?');
const forget=index.prepare('DELETE FROM documents WHERE digest=?');
const stats={reads:0,builds:0,reuses:0};
const retained=new Map();
let retainedBytes=0;
function textOf(raw,hash) {
  if (!raw?.snapshot_json) return null;
  stats.reads++;
  if (crypto.createHash('sha256').update(raw.snapshot_json).digest('hex')!==hash) throw new Error('SNAPSHOT_IDENTITY');
  return JSON.parse(raw.snapshot_json)?.library?.texts?.[0] || null;
}
function discard(hash) {
  const old=retained.get(hash);
  if (old) { retainedBytes-=old.size;retained.delete(hash); }
}
async function viewFor(item,keep) {
  const hash=item.snapshot_sha256;
  const hit=retained.get(hash);
  if (hit) {
    retained.delete(hash);retained.set(hash,hit);
    return hit.view;
  }
  const raw=byWork.get(item.slug,item.public_work_id,hash);
  const text=textOf(raw,hash);
  if (!text || !Array.isArray(text.rows)) return null;
  const view=await projection(text,item);
  if (keep) {
    const size=Buffer.byteLength(raw.snapshot_json);
    // Bound the hot working set independently of the number of publications.
    if (size<=workerData.maxHotBytes) {
      discard(hash);
      retained.set(hash,{size,view});retainedBytes+=size;
      while (retainedBytes>workerData.maxHotBytes || retained.size>48) discard(retained.keys().next().value);
    }
  }
  return view;
}

async function metadata(rows) {
  const out=[];
  for (const {edition_item_id:id,snapshot_sha256:hash} of rows) {
    const old=get.get(hash);
    let meta;
    if (old) {
      try {meta=JSON.parse(old.metadata);} catch (_) { /* regenerate below */ }
    }
    if (!meta?.catalog?.media || !meta.facets) {
      const text=textOf(byId.get(id,hash),hash);
      if (!text) continue;
      meta=projectMetadata(text);
      add.run(hash,JSON.stringify(meta));
      await yieldTurn();
    } else stats.reuses++;
    out.push({edition_item_id:id,snapshot_sha256:hash, ...meta});
  }
  return out;
}

const readCatalog=createMediathequeCatalogReader({
  all:(sql,params=[])=>source.prepare(sql).all(...params),
  maxEntries:4096, projectBatch:metadata
});
const current=()=>readCatalog({includeStream:true});

function pruneRevoked() {
  // This is a separate file containing only reconstructible public metadata.
  const live=new Set(liveHashes.all().map(x=>x.digest));
  for(const {digest} of index.prepare('SELECT digest FROM documents').all()) {
    if (!live.has(digest)) {forget.run(digest);discard(digest);}
  }
}

async function build(item) {
  const hash=item.snapshot_sha256;
  const old=get.get(hash);
  if (old?.ready===1) return;
  const view=await viewFor(item,false);
  if (!view || !old) return;
  const {postings,rank}=await indexOfRows(view,{pack:false});
  index.exec('BEGIN IMMEDIATE');
  try {
    // A second instance may have completed the identical snapshot.
    const doc=get.get(hash);
    if (doc && !doc.ready) {
      for (const term of Array.from(postings.keys()).sort()) {
        const entry=postings.get(term);
        if (!term || term.length>49) continue;
        const rows=typeof entry==='number' ? [entry] : entry;
        const bytes=Buffer.allocUnsafe(rows.length*6);
        for (let j=0;j<rows.length;j++) {
          bytes.writeUInt32LE(rows[j],j*6);
          bytes.writeUInt16LE(rank[rows[j]],j*6+4);
        }
        addTerm.run(term,doc.doc,bytes);
      }
      finish.run(doc.doc);
      stats.builds++;
    }
    index.exec('COMMIT');
  } catch (e) {index.exec('ROLLBACK');throw e;}
}

let running;
function prepare(rows) {
  if (!running) running=(async()=>{
    pruneRevoked();
    const ordered=rows.slice().sort((a,b)=>b.published_at.localeCompare(a.published_at));
    for (const item of ordered) {
      await build(item);
      await yieldTurn();
    }
  })().finally(()=>{running=null;});
  return running;
}
function readyMap() {
  return new Map(index.prepare('SELECT digest,doc FROM documents WHERE ready=1').all().map(x=>[x.digest,x.doc]));
}
async function search({items,terms,options}) {
  let ready=readyMap();
  const pending=items.some(it=>!ready.has(it.snapshot_sha256));
  if (pending) {
    const job=prepare(items);
    if (options.progressive) job.catch(()=>parentPort.postMessage({warning:'search-build'}));
    else {
      await job;
      ready=readyMap();
      // A publication may have arrived while the previous fill ran.
      if (items.some(it=>!ready.has(it.snapshot_sha256))) {await prepare(items);ready=readyMap();}
    }
  }
  const matches=new Map();
  for (const term of terms) {
    for (const row of byTerm.all(term)) {
      const doc=matches.get(row.doc) || {rank:Object.create(null),postings:new Map()};
      const ids=[], bytes=Buffer.from(row.hits.buffer,row.hits.byteOffset,row.hits.byteLength);
      for (let i=0;i<bytes.length;i+=6) {
        const n=bytes.readUInt32LE(i);
        ids.push(n);
        doc.rank[n]=bytes.readUInt16LE(i+4);
      }
      doc.postings.set(term,ids);
      matches.set(row.doc,doc);
    }
  }
  const empty={postings:new Map()};
  const {page,total,sources,coverage}=selectRows(items,terms,item=>{
    const doc=ready.get(item.snapshot_sha256);
    return doc==null ? null : matches.get(doc) || empty;
  },options);
  const examples=[];
  for (const {item,i} of page) {
    const view=await viewFor(item,true);
    if (view && i<view.count) examples.push(example(item,view,i,terms));
  }
  return {ok:true,query:terms[0],building:pending && options.progressive,examples,total,sources,coverage,
    available:items.length,next:options.offset+options.limit<total?options.offset+options.limit:null};
}

parentPort.on('message',async ({id,op,payload})=>{
  try {
    let value;
    if (op==='metadata') value=await metadata(payload);
    else if (op==='prepare') {const items=await current();await prepare(items);
      const ready=readyMap();value=items.filter(it=>ready.has(it.snapshot_sha256)).length;}
    else if (op==='search') value=await withCurrentPublication(current,items=>search({...payload,items}));
    else if (op==='stats') value={...stats,retainedBytes,retained:retained.size};
    else if (op==='close') {if(running)await running;index.close();source.close();}
    else throw new Error('BAD_OPERATION');
    parentPort.postMessage({id,value});
    if (op==='close') parentPort.close();
  } catch (e) {
    // Never pass provider text, a path or a data record to an API consumer.
    parentPort.postMessage({id,error:e.message==='SNAPSHOT_IDENTITY'?'EDITION_HASH_MISMATCH':'SEARCH_INDEX_FAILED'});
  }
});
