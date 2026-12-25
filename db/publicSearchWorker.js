'use strict';
// This thread alone opens the discardable derivative. Its source connection is
// read-only. No learner tables, queries, answers or user identifiers in the index.
const {parentPort,workerData}=require('node:worker_threads');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {setImmediate:yieldTurn}=require('node:timers/promises');
const {projectMetadata}=require('./publicSearchMetadata');
const Keys=require('./spokenWordKeys');
const {withCurrentPublication}=require('./publicSearchIndex');
const {createMediathequeCatalogReader}=require('./mediathequeCatalogReader');
const {projection,indexOfRows,selectRows,example}=require('./spokenExamples');
const Passages=require('./speechPassages');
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
    db.exec('PRAGMA busy_timeout=5000;');
    if (filename && db.prepare('PRAGMA journal_mode').get().journal_mode!=='wal')db.exec('PRAGMA journal_mode=WAL;');
    db.exec(`PRAGMA synchronous=NORMAL;
      PRAGMA foreign_keys=ON; PRAGMA cache_size=-16384; PRAGMA temp_store=MEMORY;
      CREATE TABLE IF NOT EXISTS documents (
        doc INTEGER PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
        metadata TEXT NOT NULL, ready INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS terms (
        term TEXT NOT NULL, doc INTEGER NOT NULL REFERENCES documents(doc) ON DELETE CASCADE,
        hits BLOB NOT NULL, PRIMARY KEY(doc,term)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS lexical (
        doc INTEGER PRIMARY KEY REFERENCES documents(doc) ON DELETE CASCADE
      );
      -- pace, without a version, was the form before the subject of a line was counted.
      CREATE TABLE IF NOT EXISTS pace_v2 (
        doc INTEGER PRIMARY KEY REFERENCES documents(doc) ON DELETE CASCADE, lines BLOB NOT NULL
      );`);
    return db;
  } catch (e) {db.close();throw e;}
}
// Two processes may cold-start after a missing or new derivative version.
// SQLite can reject a simultaneous WAL upgrade immediately, without invoking
// busy_timeout. Retry opening only on this worker, before serving any reads.
function openShared(filename) {
  const pause=new Int32Array(new SharedArrayBuffer(4));
  for(let attempt=0;;attempt++) {
    try {return openCache(filename);}
    catch(e) {
      const code=(Number(e.errcode)||Number(e.errno))&255;
      if (attempt>=5 || (code!==5 && code!==6 && !/busy|locked/i.test(e.message)))throw e;
      Atomics.wait(pause,0,0,20*2**attempt);
    }
  }
}
let index;
try {
  fs.mkdirSync(workerData.directory,{recursive:true,mode:0o700});
  index=openShared(path.join(workerData.directory,'public-search-v1.sqlite'));
} catch (_) {
  // Remain functional on read-only storage or after an interrupted deployment.
  index=openCache('');
  parentPort.postMessage({warning:'temporary-index'});
}
const get=index.prepare(`SELECT doc,metadata,ready,
  EXISTS(SELECT 1 FROM lexical l WHERE l.doc=documents.doc) AS layered,
  EXISTS(SELECT 1 FROM pace_v2 p WHERE p.doc=documents.doc) AS paced
  FROM documents WHERE digest=?`);
const layered=index.prepare('INSERT INTO lexical(doc) VALUES(?)');
const addPace=index.prepare('INSERT OR IGNORE INTO pace_v2(doc,lines) VALUES(?,?)');
const paceOf=index.prepare('SELECT lines FROM pace_v2 WHERE doc=?');
const termsFrom=index.prepare('SELECT hits FROM terms WHERE doc=? AND term>=? AND term<?');
const readingQuery=index.prepare(`SELECT doc,term,length(hits)/6 AS n FROM terms
  WHERE doc IN (SELECT doc FROM lexical) AND term>=? AND term<?`);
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
// Ten real popular hits can occupy 30+ MiB of source JSON, evicting one
// another from the document cache on every request. Keep a separate small
// in-memory row cache. A Buffer detaches strings from their source snapshot.
// Each response still goes through example() with the current stream grant.
const hotRows=new Map();
let rowBytes=0;
function evictRow(key) {
  const b=hotRows.get(key);
  if (b) {rowBytes-=b.length; hotRows.delete(key);}
}
function cached(key,view,i) {
  let bytes=hotRows.get(key);
  if (bytes) {
    const [videoId,row]=JSON.parse(bytes.toString('utf8'));
    hotRows.delete(key);hotRows.set(key,bytes);
    return {videoId,at:()=>row};
  }
  if (!view || i>=view.count) return null;
  const row=view.at(i);
  bytes=Buffer.from(JSON.stringify([view.videoId,row]));
  if (bytes.length<=workerData.maxRowBytes) {
    hotRows.set(key,bytes);rowBytes+=bytes.length;
    while (rowBytes>workerData.maxRowBytes || hotRows.size>4096) evictRow(hotRows.keys().next().value);
  }
  return {videoId:view.videoId,at:()=>row};
}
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
  for (const key of hotRows.keys()) if (!live.has(key.slice(0,64))) evictRow(key);
  for(const {digest} of index.prepare('SELECT digest FROM documents').all()) {
    if (!live.has(digest)) {forget.run(digest);discard(digest);}
  }
}

async function build(item) {
  const hash=item.snapshot_sha256;
  const old=get.get(hash);
  if (old?.ready===1 && old.layered && old.paced) return;
  const view=await viewFor(item,false);
  if (!view || !old) return;
  if (!old.paced) addPace.run(old.doc,Passages.pack(view));
  if (old.ready===1 && old.layered) return;
  const {postings,rank}=await indexOfRows(view,{pack:false,layerOnly:!!old.ready});
  index.exec('BEGIN IMMEDIATE');
  try {
    // A second instance may have completed the identical snapshot.
    const doc=get.get(hash);
    if (doc && !doc.layered && (!old.ready || doc.ready)) {
      for (const term of Array.from(postings.keys()).sort()) {
        const entry=postings.get(term);
        if (!term || term.length>(Keys.isExtra(term)?180:49) || (doc.ready&&!Keys.isExtra(term)))continue;
        const rows=typeof entry==='number' ? [entry] : entry;
        const bytes=Buffer.allocUnsafe(rows.length*6);
        for (let j=0;j<rows.length;j++) {
          bytes.writeUInt32LE(rows[j],j*6);
          bytes.writeUInt16LE(rank[rows[j]],j*6+4);
        }
        addTerm.run(term,doc.doc,bytes);
      }
      if (!doc.ready) finish.run(doc.doc);
      layered.run(doc.doc);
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
function readyMap(extra=false) {
  const clause=extra?' AND doc IN (SELECT doc FROM lexical)':'';
  return new Map(index.prepare('SELECT digest,doc FROM documents WHERE ready=1'+clause).all().map(x=>[x.digest,x.doc]));
}
async function inventory(items,{queries}) {
  let ready=readyMap(true);
  if(items.some(it=>!ready.has(it.snapshot_sha256))){
    await prepare(items);
    ready=readyMap(true);
  }
  const allowed=new Map();
  for(const item of items) {
    const doc=ready.get(item.snapshot_sha256);
    if(doc)allowed.set(doc,(allowed.get(doc)||0)+1);
  }
  const variants=[];
  for(const form of queries) {
    const counts=new Map();
    for(const row of readingQuery.all('V'+form+':','V'+form+';')){
      const n=allowed.get(row.doc);
      if(!n)continue;
      const token=Keys.split(row.term);
      if(!token||!Keys.pointed(token.reading))continue;
      const stats=counts.get(row.term)||{...token,lines:0,sources:0};
      stats.lines+=Number(row.n)*n;stats.sources+=n;
      counts.set(row.term,stats);
    }
    variants.push(...counts.values());
  }
  return variants.sort((a,b)=>b.lines-a.lines||a.reading.localeCompare(b.reading,'he'));
}
function linesWith(doc,variants) {
  const found=new Set();
  for (const [from,to] of variants) for (const {hits} of termsFrom.all(doc,from,to)) {
    const bytes=Buffer.from(hits.buffer,hits.byteOffset,hits.byteLength);
    for (let i=0;i<bytes.length;i+=6) found.add(bytes.readUInt32LE(i));
  }
  return [...found];
}
// Lines of one document that mention the topic. Every topic word has to occur somewhere in it.
function mentions(doc,topic) {
  const each=topic.map(variants=>linesWith(doc,variants));
  return each.every(x=>x.length) ? [...new Set(each.flat())] : null;
}
let measuredAt=0;
async function passages({items,topic,titles,words,works,options}) {
  const paced=()=>new Map(index.prepare('SELECT digest,p.doc FROM documents JOIN pace_v2 p ON p.doc=documents.doc').all().map(x=>[x.digest,x.doc]));
  let ready=paced();
  // The first fill reads every publication once. Meanwhile the videos already measured are offered.
  // A publication that cannot be read stays unmeasured and is not read again on every request.
  if (items.some(it=>!ready.has(it.snapshot_sha256)) && (!ready.size || Date.now()-measuredAt>600000)) {
    measuredAt=Date.now();
    const job=prepare(items);
    if (ready.size) job.catch(()=>parentPort.postMessage({warning:'search-build'}));
    else {await job;ready=paced();}
  }
  const wanted=works && new Set(works), docs=[];
  for (const item of items) {
    const doc=ready.get(item.snapshot_sha256);
    if (doc==null || item.public_stream_allowed!==1 || (wanted && !wanted.has(item.snapshot_sha256))) continue;
    const name=String(item.title+' '+(item.creator||'')).toLowerCase().replace(/ё/g,'е');
    const titled=topic.length>0 && titles.every(t=>name.includes(t));
    const hits=topic.length ? mentions(doc,topic) : null;
    if (topic.length && !hits && !titled) continue;
    const heard=words?.map(variants=>linesWith(doc,variants));
    if (heard && !heard.some(x=>x.length)) continue;
    const {lines}=paceOf.get(doc);
    docs.push({item,titled,hits,...(heard?{words:heard}:{}),rows:Passages.unpack(Buffer.from(lines.buffer,lines.byteOffset,lines.byteLength))});
  }
  const {total,items:found}=Passages.choose(docs,{...options,topic:topic.length>0||!!words});
  return {ok:true,total,available:items.length,measured:items.filter(it=>ready.has(it.snapshot_sha256)).length,
    items:found.map(({item,from,to,start,end,words,speed,common,said,about})=>({slug:item.slug,work:item.public_work_id,snapshot:item.snapshot_sha256,
      title:item.title,creator:item.creator,from,to,start,end,words,speed,common,subject:Passages.subject(about),...(topic.length||words?{said}:{})}))};
}
async function search({items,terms,options}) {
  const extra=terms.some(Keys.isExtra);
  let ready=readyMap(extra);
  const pending=items.some(it=>!ready.has(it.snapshot_sha256));
  if (pending) {
    const job=prepare(items);
    if (options.progressive) job.catch(()=>parentPort.postMessage({warning:'search-build'}));
    else {
      await job;
      ready=readyMap(extra);
      // A publication may have arrived while the previous fill ran.
      if (items.some(it=>!ready.has(it.snapshot_sha256))) {await prepare(items);ready=readyMap(extra);}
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
  // Read all hits before loading misses, so inserting the first new item on a
  // page cannot evict the still-needed final item.
  const slots=page.map(({item,i})=>{
    const key=item.snapshot_sha256+':'+i;
    const row=cached(key,retained.get(item.snapshot_sha256)?.view,i);
    return {key,item,i,row};
  });
  for (const {key,item,i,row} of slots) {
    const view=row || cached(key,await viewFor(item,true),i);
    if (view) examples.push(example(item,view,i,terms));
  }
  return {ok:true,query:Keys.queryOf(terms),building:pending && options.progressive,examples,total,sources,coverage,
    available:items.length,next:options.offset+options.limit<total?options.offset+options.limit:null};
}

parentPort.on('message',async ({id,op,payload})=>{
  try {
    let value;
    if (op==='metadata') value=await metadata(payload);
    else if (op==='prepare') {const items=await current();await prepare(items);
      const ready=readyMap();value=items.filter(it=>ready.has(it.snapshot_sha256)).length;}
    else if (op==='forms') value=await withCurrentPublication(current,items=>inventory(items,payload));
    else if (op==='search') value=await withCurrentPublication(current,items=>search({...payload,items}));
    else if (op==='passages') value=await withCurrentPublication(current,items=>passages({...payload,items}));
    else if (op==='stats') value={...stats,retainedBytes,retained:retained.size,rowBytes,rows:hotRows.size};
    else if (op==='close') {if(running)await running;index.close();source.close();}
    else throw new Error('BAD_OPERATION');
    parentPort.postMessage({id,value});
    if (op==='close') parentPort.close();
  } catch (e) {
    // Never pass provider text, a path or a data record to an API consumer.
    parentPort.postMessage({id,error:e.message==='SNAPSHOT_IDENTITY'?'EDITION_HASH_MISMATCH':'SEARCH_INDEX_FAILED'});
  }
});
