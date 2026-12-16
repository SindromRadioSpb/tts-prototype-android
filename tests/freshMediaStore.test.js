'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const {createFreshMediaStore}=require('../assistant/freshMediaStore');

function fixture(t,extra={}) {
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  sqlite.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY);
    INSERT INTO users VALUES ('a'),('b');
    CREATE TABLE consent_records(id TEXT PRIMARY KEY, user_id TEXT, consent_key TEXT,
      granted INTEGER, consent_version TEXT, created_at TEXT, purged_at TEXT);
    INSERT INTO consent_records VALUES (1,'a','cloud_texts',1,'v1','1',NULL),
      (2,'b','cloud_texts',1,'v1','1',NULL);
    CREATE TABLE learner_artifacts(id TEXT);
    INSERT INTO learner_artifacts VALUES ('old');`);
  sqlite.exec(fs.readFileSync(require.resolve('../migrations/131_fresh_private_media_pilot.sql'),'utf8'));
  const binding=values=>Object.fromEntries(values.map((v,i)=>[String(i+1),v]));
  const db=()=>({
    get(sql,args,cb) {try {cb(null,sqlite.prepare(sql).get(binding(args)));} catch(e){cb(e);}},
    run(sql,args,cb) {try {const r=sqlite.prepare(sql).run(binding(args));cb.call(r,null);} catch(e){cb(e);}}
  });
  const store=createFreshMediaStore({db,consentVersion:'v1',validateRelease:async v=>
    v.lesson_rows[0]?.text===v.context_layer.rows[0]?.text,...extra});
  const proof=text=>({manifest:{schema:'personal-media-release-v1',sha256:'a'.repeat(64)},
    lesson_rows:[{text}],context_layer:{schema:'word-gloss-ai-layer-v1',rows:[{text}]}});
  return {sqlite,store,proof,a:{ownerId:'a',grantId:'1'},b:{ownerId:'b',grantId:'2'}};
}

test('one owner-private immutable record, replay within quota, old table untouched',async t=>{
  const {sqlite,store,proof,a,b}=fixture(t,{ownerCount:1});
  const first=await store.publish(a,proof('כן'));
  assert.equal(first.ok,true);
  const {manifest,lesson_rows,context_layer}=proof('כן');
  assert.deepEqual(await store.publish(a,{context_layer,lesson_rows,manifest}),{...first,replay:true});
  assert.equal((await store.publish(a,proof('לא'))).error,'NO_GRANT_OR_QUOTA');
  assert.deepEqual((await store.read({...a},first.id)).payload,proof('כן'));
  assert.equal(await store.read(b,first.id),null);
  assert.equal(await store.read({...a,grantId:'2'},first.id),null);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM assistant_fresh_media').get().n,1);
  assert.equal(sqlite.prepare('SELECT id FROM learner_artifacts').get().id,'old');
});

test('checks bytes, matching components, forbidden extra audio and corrupt stored bytes',async t=>{
  const {sqlite,store,proof,a}=fixture(t,{maxBytes:1024});
  const mix=proof('א'); mix.context_layer=proof('ב').context_layer;
  assert.equal((await store.publish(a,mix)).error,'INVALID_RELEASE');
  assert.equal((await store.publish(a,{...proof('א'),audio:'AAAA'})).error,'INVALID_RELEASE');
  assert.equal((await store.publish(a,proof('א'.repeat(1000)))).error,'SIZE_LIMIT');
  const good=await store.publish(a,proof('שלום'));assert.equal(good.ok,true);
  sqlite.prepare("UPDATE assistant_fresh_media SET payload_json=replace(payload_json,'שלום','אחדים')").run();
  assert.equal(await store.read(a,good.id),null);
});

test('new grant does not revive old data; pending cleanup stays closed',async t=>{
  const {sqlite,store,proof,a}=fixture(t);
  const old=await store.publish(a,proof('א'));
  sqlite.exec("INSERT INTO consent_records VALUES(3,'a','cloud_texts',0,'v1','2',NULL),(4,'a','cloud_texts',1,'v1','3',NULL)");
  const fresh={ownerId:'a',grantId:'4'};
  assert.equal(await store.read(a,old.id),null);
  assert.equal((await store.publish(fresh,proof('ב'))).error,'CONSENT_REQUIRED');
  assert.deepEqual(await store.purgeBeforeRevocation('a','3'),{removed:0});
  assert.equal((await store.publish(fresh,proof('б'))).error,'CONSENT_REQUIRED');
  sqlite.exec("UPDATE consent_records SET purged_at='4' WHERE id=3");
  assert.equal(await store.read(fresh,old.id),null);
  assert.equal((await store.publish(fresh,proof('ב'))).ok,true);
});

test('revocation during awaited validation wins the atomic admission gate',async t=>{
  let resume,enter;
  const entered=new Promise(r=>{enter=r;});
  const gate=new Promise(r=>{resume=r;});
  const {sqlite,store,proof,a}=fixture(t,{validateRelease:async()=>{enter();await gate;return true;}});
  const pending=store.publish(a,proof('כן'));
  await entered;
  sqlite.exec("INSERT INTO consent_records VALUES(3,'a','cloud_texts',0,'v1','2',NULL)");
  resume();
  assert.equal((await pending).error,'NO_GRANT_OR_QUOTA');
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM assistant_fresh_media').get().n,0);
});

test('two concurrent candidates do not exceed quota',async t=>{
  const {sqlite,store,proof,a}=fixture(t,{ownerCount:1});
  const result=await Promise.all([store.publish(a,proof('א')),store.publish(a,proof('ב'))]);
  assert.equal(result.filter(r=>r.ok).length,1);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM assistant_fresh_media').get().n,1);
});


test('delayed revocation cleanup never deletes a newer grant, other owner or old learner tables',async t=>{
  const {sqlite,store,proof,a,b}=fixture(t);
  const first=await store.publish(a,proof('א'));
  const separate=await store.publish(b,proof('נ'));
  sqlite.exec('DROP TRIGGER assistant_fresh_media_cloud_revoke'); // model retrying old orphaned rows
  sqlite.exec("INSERT INTO consent_records VALUES(3,'a','cloud_texts',0,'v1','1','done'),(4,'a','cloud_texts',1,'v1','1',NULL)");
  const fresh={ownerId:'a',grantId:'4'};
  const second=await store.publish(fresh,proof('ב'));
  assert.equal(second.ok,true);
  for(const [owner,id] of [['b','3'],['a','1'],['a','missing']]){
    assert.deepEqual(await store.purgeBeforeRevocation(owner,id),{removed:0});
  }
  assert.deepEqual(await store.purgeBeforeRevocation('a','3'),{removed:1});
  assert.deepEqual(await store.purgeBeforeRevocation('a','3'),{removed:0});
  assert.deepEqual(sqlite.prepare('SELECT id FROM assistant_fresh_media ORDER BY id').all().map(x=>x.id),
    [second.id,separate.id].sort());
  assert.equal(await store.read(fresh,first.id),null);
  assert.equal((await store.read(fresh,second.id)).ok,true);
  assert.equal(sqlite.prepare('SELECT id FROM learner_artifacts').get().id,'old');
});

test('same-millisecond opaque consent IDs use append order; revoke atomically erases only this owner',async t=>{
  const {sqlite,store,proof,b}=fixture(t);
  sqlite.exec(`UPDATE consent_records SET id='c_zzzz' WHERE user_id='a'`);
  const a={ownerId:'a',grantId:'c_zzzz'};
  assert.equal(await store.currentGrant('a'),a.grantId);
  const old=await store.publish(a,proof('ישן'));
  const separate=await store.publish(b,proof('נפרד'));
  // Lexically the revoke sorts before the older grant, but it was appended later.
  sqlite.exec(`INSERT INTO consent_records VALUES ('c_0000','a','cloud_texts',0,'v1','1',NULL)`);
  assert.equal(await store.currentGrant('a'),null);
  assert.equal(await store.read(a,old.id),null);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM assistant_fresh_media WHERE user_id='a'").get().n,0);
  assert.equal((await store.read(b,separate.id)).ok,true);
  sqlite.exec(`UPDATE consent_records SET purged_at='1' WHERE id='c_0000';
    INSERT INTO consent_records VALUES ('c_1111','a','cloud_texts',1,'v1','1',NULL)`);
  const next=await store.currentGrant('a');
  assert.equal(next,'c_1111');
  assert.equal(await store.read({ownerId:'a',grantId:next},old.id),null);
  assert.equal((await store.publish({ownerId:'a',grantId:next},proof('חדש'))).ok,true);
  assert.equal(sqlite.prepare('SELECT id FROM learner_artifacts').get().id,'old');
});
