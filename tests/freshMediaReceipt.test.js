'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const mod=import('../public/db/fresh-media-receipt.mjs');
const id='fm-'+'b'.repeat(32);
function packet() {
 const manifest={schema:'personal-media-release-v1', material_id:'m', captions:{}, table:{},sha256:'a'.repeat(64),
   media:{duration_ms:1200,sha256:'c'.repeat(64),clock:'studio-media-elapsed-ms-v1'},
   context:{covered_rows:3},timing:{basis:'original-media-only',covered_rows:2,total_rows:3}};
 const lesson_rows=[0,1,2].map(i=>({ stable_row_id:'row:'+i, order_index:i, he_plain:'כן',he_niqqud:'כֵּן',
   translit:'ken',translit_ru:'кен',ru:'Да'}));
 manifest.rows=lesson_rows.map((r,i)=>({ stable_row_id:r.stable_row_id,order_index:i,
   range_ms:i===2?null:[i*300,i*300+150],timing_gap:i===2?'unverified-range':null }));
 const context_layer={schema:'word-gloss-ai-layer-v1', rows:lesson_rows.map((_,i)=>({order_index:i, glosses:[{gloss:'да'}]}))};
 return {manifest,lesson_rows,context_layer};
}
const ordered=(_,x)=>x!==null&&typeof x==='object'&&!Array.isArray(x)?
 Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x;
function make(payload=packet()) {
 return {ok:true,id,replay:false,revision:'rev:'+createHash('sha256').update(JSON.stringify(payload,ordered)).digest('hex'),payload};
}
test('receiver preserves repeated spoken rows and an unverified gap in the exact committed snapshot',async()=>{
 const r=make(),{validateFreshMediaReceipt}=await mod;
 const result=await validateFreshMediaReceipt(id,r);
 assert.deepEqual(JSON.parse(result.payloadJson),r.payload);
 assert.equal(result.revision,r.revision);
 assert.deepEqual(JSON.parse(result.payloadJson).manifest.rows.map(v=>v.range_ms),[[0,150],[300,450],null]);
});
test('rejects stale IDs, unexpected body fields, broken text/layer integrity and partial payload',async()=>{
 const {validateFreshMediaReceipt}=await mod;
 const cases=[{...make(),id:'fm-'+'e'.repeat(32)}, {...make(),owner:'account'}, {...make(),revision:'rev:'+'e'.repeat(64)}];
 const bad=make(); bad.payload.lesson_rows[1].ru='Нет'; cases.push(bad);
 const partial=packet(); partial.context_layer.rows.pop(); cases.push(make(partial));
 for(const c of cases) await assert.rejects(validateFreshMediaReceipt(id,c),{code:'INVALID_RELEASE_RECEIPT'});
});
test('rejects internally inconsistent timing and row identity even with matching transport checksum',async()=>{
 const {validateFreshMediaReceipt}=await mod;
 for(const mutate of [
   p=>{p.manifest.rows[2].timing_gap=null;},
   p=>{p.manifest.rows[0].range_ms=[0,1201];},
   p=>{p.manifest.rows[1].stable_row_id='row:0';},
   p=>{p.context_layer.rows[0].order_index=1;},
   p=>{p.manifest.timing.covered_rows=3;},
   p=>{p.audio='extra';},
 ]) {
   const p=packet();mutate(p);
   await assert.rejects(validateFreshMediaReceipt(id,make(p)),{code:'INVALID_RELEASE_RECEIPT'});
 }
});

test('durable receiver writes one complete snapshot and never overwrites a different release',async t=>{
 const {DatabaseSync}=require('node:sqlite');
 const {FRESH_MEDIA_LOCAL_SCHEMA,stageFreshMediaSnapshot,readFreshMediaSnapshot,removeFreshMediaGrant}=
   await import('../public/db/fresh-media-snapshot.mjs');
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(FRESH_MEDIA_LOCAL_SCHEMA);
 const run=async(sql,args)=>db.prepare(sql).run(...args);
 const query=async(sql,args)=>db.prepare(sql).all(...args);
 const withWriteTransaction=async(work,fence)=>{
   db.exec('BEGIN IMMEDIATE');
   try {
     const result=await work({run,query});
     fence();
     db.exec('COMMIT');
     return result;
   }catch(error){db.exec('ROLLBACK');throw error;}
 };
 const session={accountId:'a',grantId:'g1'};
 const other={accountId:'b',grantId:'g1'},newGrant={accountId:'a',grantId:'g2'};
 let current=true;
 const options={session,run,query,withWriteTransaction,isCurrent:()=>current,id};
 const old=make(),diff=packet();diff.lesson_rows[0].ru='Конечно';
 let writes=0;
 await assert.rejects(stageFreshMediaSnapshot({...options,receipt:{...old,revision:'rev:'+'f'.repeat(64)},
   withWriteTransaction:async()=>{writes++;}}),{code:'INVALID_RELEASE_RECEIPT'});
 assert.equal(writes,0);
 // Lose the route after SQLite executed INSERT but before it can commit.
 await assert.rejects(stageFreshMediaSnapshot({...options,receipt:old,withWriteTransaction:(work,fence)=>
   withWriteTransaction(({run,query})=>work({query,run:async(...args)=>{
     const changed=await run(...args);current=false;return changed;
   }}),fence)
 }),{code:'FRESH_MEDIA_CANCELLED'});
 assert.equal(db.prepare('SELECT count(*) AS n FROM lp_fresh_media_local').get().n,0);
 current=true;
 // Lose the route at the final commit fence after the SQL work finished.
 await assert.rejects(stageFreshMediaSnapshot({...options,receipt:old,withWriteTransaction:(work,fence)=>
   withWriteTransaction(work,()=>{current=false;fence();})
 }),{code:'FRESH_MEDIA_CANCELLED'});
 assert.equal(db.prepare('SELECT count(*) AS n FROM lp_fresh_media_local').get().n,0);
 current=true;
 assert.deepEqual(await stageFreshMediaSnapshot({...options,receipt:old}),{id,revision:old.revision});
 assert.deepEqual(await stageFreshMediaSnapshot({...options,receipt:old}),{id,revision:old.revision});
 await assert.rejects(stageFreshMediaSnapshot({...options,receipt:make(diff)}),{code:'FRESH_MEDIA_LOCAL_CONFLICT'});
 assert.deepEqual((await readFreshMediaSnapshot(options)).payload,old.payload);
 assert.equal(await readFreshMediaSnapshot({...options,session:other}),null);
 assert.equal(await readFreshMediaSnapshot({...options,session:newGrant}),null);
 await stageFreshMediaSnapshot({...options,session:newGrant,receipt:make(diff)});
 current=false;
 assert.equal(await readFreshMediaSnapshot(options),null);
 await assert.rejects(stageFreshMediaSnapshot({...options,receipt:old}),{code:'FRESH_MEDIA_CANCELLED'});
 current=true;
 await removeFreshMediaGrant({...session,run});
 assert.equal(await readFreshMediaSnapshot(options),null);
 assert.deepEqual((await readFreshMediaSnapshot({...options,session:newGrant})).payload,diff);
});

test('worker transaction installs only after the final navigation fence',async t=>{
 const {DatabaseSync}=require('node:sqlite');
 const {installFreshMediaInWorker,readFreshMediaSnapshot}=await import('../public/db/fresh-media-snapshot.mjs');
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 let current=true,txn=false;
 const args={id,session:{accountId:'a',grantId:'g'},receipt:make(),isCurrent:()=>current,
   query:async(sql,values)=>db.prepare(sql).all(...values),
   run:async(sql,values)=>db.prepare(sql).run(...values),inTransaction:()=>txn,
   exec:async sql=>{db.exec(sql);if(sql.startsWith('BEGIN'))txn=true;
     else if(/^(?:COMMIT|ROLLBACK)/.test(sql))txn=false;}};
 await assert.rejects(installFreshMediaInWorker({...args,beforeCommit:async()=>{current=false;}}),
   {code:'FRESH_MEDIA_CANCELLED'});
 assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='lp_fresh_media_local'").get().n,0);
 current=true;
 await args.exec('BEGIN;');
 await assert.rejects(installFreshMediaInWorker(args),{code:'FRESH_MEDIA_DB_BUSY'});
 await args.exec('ROLLBACK;');
 assert.deepEqual(await installFreshMediaInWorker(args),{id,revision:args.receipt.revision});
 assert.deepEqual((await readFreshMediaSnapshot(args)).payload,args.receipt.payload);
});
