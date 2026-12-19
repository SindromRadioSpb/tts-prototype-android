'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const vm=require('node:vm'),sqlite=require('sqlite3'),os=require('node:os'),path=require('node:path');
const source=require.resolve('../scripts/premium/approved-discovery.cjs');
const Writer=require(source);
const dbCall=(db,sql)=>new Promise((ok,no)=>db.exec(sql,e=>e?no(e):ok()));
const select=(db,sql)=>new Promise((ok,no)=>db.all(sql,[],(e,rows)=>e?no(e):ok(rows)));
const close=db=>new Promise(ok=>db.close(ok));
test('discovery is a frozen, owner-only, idempotent cohort of cards. A denial or changed edition prevents writes',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-discovery-'));
  const file=path.resolve(dir,'sample.db'),db=new sqlite.Database(file);
  t.after(async()=>{await close(db);fs.rmSync(dir,{recursive:true,force:true});});
  await dbCall(db,`
    CREATE TABLE users(id,role); INSERT INTO users VALUES('owner-a','owner');
    CREATE TABLE published_corpora(slug,current_edition_id,status);
    CREATE TABLE published_corpus_editions(edition_id,manifest_sha256);
    CREATE TABLE published_corpus_edition_items(edition_id,edition_item_id,public_work_id,snapshot_sha256,public_read_allowed);
    CREATE TABLE dot_corpus_volumes(pub_slug,volume_no,corpus_id);
    CREATE TABLE dot_corpora(corpus_id,status);
    CREATE TABLE dot_corpus_materials(corpus_id,volume_no,public_work_id,status);
    CREATE TABLE published_corpus_agent_rights_facts(fact_seq INTEGER PRIMARY KEY, fact_id,edition_id,target_kind,target_id,use_class,allowed,basis,asserted_at,asserted_by,created_at);
    CREATE TABLE publication_agent_rights_events(event_id,edition_id,actor_user_id,event_type,idempotency_key,fact_count,detail_json,occurred_at);
    CREATE TABLE publication_agent_rights_idempotency(actor_user_id,operation,idempotency_key,request_sha256,result_json,created_at);
    BEGIN;
  `);
  const items=[];
  for(let i=0;i<20;i++) {
    const dot=i===0;
    const slug=dot?'dot-0c0237ae62ac-v1':'media-'+i.toString().padStart(20,'0');
    await dbCall(db,"INSERT INTO published_corpora VALUES('"+slug+"','e"+i+"','PUBLISHED');INSERT INTO published_corpus_editions VALUES('e"+i+"','manifest')");
    if (dot) await dbCall(db,"INSERT INTO dot_corpora VALUES('c','live');INSERT INTO dot_corpus_volumes VALUES('"+slug+"',1,'c')");
    for(let j=0;j<(dot?9:i===1?260:1);j++){
      const id='item'+i+'_'+j;
      await dbCall(db,"INSERT INTO published_corpus_edition_items VALUES('e"+i+"','"+id+"','"+id+"','hash',1)");
      if (dot)await dbCall(db,"INSERT INTO dot_corpus_materials VALUES('c',1,'"+id+"','live')");
      items.push({slug,edition_id:'e'+i,manifest_sha256:'manifest',edition_item_id:id,public_work_id:id,snapshot_sha256:'hash',allowed:null});
    }
  }
  await dbCall(db,"COMMIT");
  items.sort((a,b)=>a.slug<b.slug?-1:a.slug>b.slug?1:a.edition_item_id<b.edition_item_id?-1:1);
  const sample=Writer.plan(items);
  assert.equal(sample.summary.media,278);assert.equal(sample.summary.yael,9);
  assert.throws(()=>Writer.check(sample),/PLAN_MOVED/);
  assert.throws(()=>Writer.plan([{...items[0],allowed:0}]),/PERMISSION_ALREADY_DENIED/);
  await assert.rejects(Writer.run([file,'--apply='+sample.fingerprint]),/ARGUMENTS_REQUIRED/);
  // Inject a different digest only in this test VM. There is no runtime
  // environment flag, argument or file that can replace the approved hash.
  const output=[],mod={exports:{}};
  vm.runInNewContext(fs.readFileSync(source,'utf8').replace(/const APPROVED='[0-9a-f]{64}';/,"const APPROVED='"+sample.fingerprint+"';"),
    {require,module:mod,console:{log:line=>output.push(JSON.parse(line))}});
  const run=mod.exports.run;
  await run([file]);assert.equal(output.at(-1).added,0);
  const args=[file,'--apply='+sample.fingerprint];
  await run(args);
  assert.equal(output.at(-1).added,287);assert.equal(output.at(-1).after,287);
  await run(args);assert.equal(output.at(-1).added,0);
  assert.deepEqual(await select(db,'SELECT target_kind,use_class,allowed,count(*) AS n FROM published_corpus_agent_rights_facts GROUP BY 1,2,3'),
    [{target_kind:'EDITION_ITEM',use_class:'DISCOVER',allowed:1,n:287}]);
  await dbCall(db,"UPDATE dot_corpora SET status='hidden'");
  await assert.rejects(run(args),/PLAN_MOVED/);
});
