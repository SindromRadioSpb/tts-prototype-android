'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createCatalogWork } = require('../assistant/catalogWork');
const { cleanCatalog, deliveryMeta } = require('../assistant/catalogFields');
const migrations = ['020_identity.sql','023_learner_artifacts.sql','126_assistant_catalog.sql'];
const query = (db, method, ...args) => new Promise((resolve,reject) => db[method](...args,(e,r)=>e?reject(e):resolve(r)));
const issue = { publication:'כתב עת כוכב', issue:'7',year:2025 };
const fixtureMeta = () => ({ bibliography:{ ...issue, author:'שירי נבון',pages:'9–13',position:12 },intake:{ batch:'p-7' },
  collections:['Читаю'], source:{ audio:{ timing:[1,2] } } });
async function fixture(t) {
  const db = new sqlite3.Database(':memory:');
  t.after(()=>query(db,'close'));
  const mig = migrations.map(f=>fs.readFileSync(path.join(__dirname,'../migrations',f),'utf8')).join('\n');
  await query(db,'exec',"PRAGMA foreign_keys=ON;"+mig+"INSERT INTO users(id,role) VALUES('a','learner'),('b','learner');");
  let when=Date.UTC(2026,11,13), granted=true;
  const clock = ()=>when;
  const work = createCatalogWork({db, clock, artifacts:{hasConsentVersioned:async()=>({ ok:granted })}});
  const run = (...args)=>query(db,'run',...args);
  const all = (...args)=>query(db,'all',...args);
  const put = async (user,key,opts = {}) => {
    const txt = { text_key:key,id:'stable-'+key,title:'Lesson '+key,topic:'Литература', source_meta:fixtureMeta(),
      rows:[{ id:'row-1',he_plain:'שלום',russian:'Привет' }], ...opts };
    await run("INSERT OR REPLACE INTO learner_artifacts(user_id,artifact_key,updated_at,payload_json) VALUES(?,?,?,?)",
      [user,key,new Date(clock()).toISOString(), JSON.stringify({texts:[txt]})]);
  };
  return { db, work, put, all, run, expire:()=>{when+=16*60e3}, revoke:()=>{granted=false} };
}
test('new catalog asserts only known values, with separate delivery provenance',()=>{
  const input={ ...issue, author:'  תמר רז  ', pages:'9–13', genre:'סיפור', position:3,batch_id:'  p-7  ' };
  assert.deepEqual(deliveryMeta(input),{ bibliography:{ ...issue, author:'תמר רז',pages:'9–13',genre:'סיפור',position:3 },intake:{ batch:'p-7' } });
  assert.deepEqual(deliveryMeta(undefined),{});
  for (const bad of [null,[],{year:0},{position:1.5},{corpus:'public'},JSON.parse('{"__proto__":{}}'),{publication:'\n'},{author:'a\u202eb'}]) assert.equal(cleanCatalog(bad),null);
});

test('private exact issue+batch preview is inert; commit is idempotent and keeps text bundle bytes',async t=>{
  const {put,all,work}=await fixture(t);
  await put('a','one');
  await put('a','two',{source_meta:{...fixtureMeta(),bibliography:{...issue,year:2024}}});
  await put('a','public',{source_meta:{...fixtureMeta(),public_corpus:{slug:'public'}}});
  await put('b','secret',{title:'B private'});
  const before=await all('SELECT * FROM learner_artifacts ORDER BY artifact_key');
  const spec={selector:{issue:{...issue,publication:' כתב   עת כוכב '},batch_id:'p-7'},set:{topic:['סיפורת','עתיד'],add_collection:'Выборка'}};
  const p=await work.preview('a',spec);
  assert.equal(p.status,'awaiting_confirmation',JSON.stringify(p));
  assert.equal(p.count,1);
  assert.equal(p.entries[0].text_key,'one');
  assert.deepEqual(p.entries[0].changes,[{field:'catalog_path',before:null,after:['סיפורת','עתיד'],legacy_topic:['Литература']},
    {field:'collections',before:['Читаю'],after:['Читаю','Выборка']}]);
  assert.equal((await work.readPlan('b',p.plan_id)).error,'CATALOG_PLAN_NOT_FOUND');
  assert.equal((await work.commit('b',p.plan_id)).error,'CATALOG_PLAN_NOT_FOUND');
  assert.equal((await work.preview('a',{selector:{keys:['one','secret']},set:{add_collection:'x'}})).error,'CATALOG_SELECTION_NOT_FOUND');
  assert.deepEqual((await work.changes('a',0)).commits,[]);
  assert.equal((await work.commit('a',p.plan_id)).status,'committed');
  assert.equal((await work.commit('a',p.plan_id)).replay,true);
  const [c]=(await work.changes('a',0)).commits;
  assert.deepEqual(c.entries,[{text_key:'one',changes:p.entries[0].changes}]);
  assert.deepEqual((await work.changes('a',c.seq)).commits,[]);
  assert.deepEqual((await work.changes('b',0)).commits,[]);
  assert.deepEqual(await all('SELECT * FROM learner_artifacts ORDER BY artifact_key'),before);
  const original=before.find(r=>r.user_id==='a'&&r.artifact_key==='one').payload_json;
  const data=JSON.parse(await work.projectDownload('a','one',original)).texts[0];
  assert.deepEqual(data,{...JSON.parse(original).texts[0],source_meta:{...fixtureMeta(),catalog_path:['סיפורת','עתיד'],collections:['Читаю','Выборка'],_assistant_catalog_seq:c.seq}});
  assert.equal((await work.preview('a',spec)).status,'no_changes');
});

test('CAS rejects a racing plan or manual metadata and never applies half the choice',async t=>{
  const {put,run,work}=await fixture(t);
  await put('a','one'); await put('a','two');
  const spec={selector:{keys:['one','two']},set:{issue:{...issue,issue:'8'}}};
  const p=await work.preview('a',spec);
  const q=await work.preview('a',{selector:{keys:['one']},set:{topic:['Новая тема']}});
  assert.equal((await work.commit('a',q.plan_id)).status,'committed');
  assert.equal((await work.commit('a',p.plan_id)).error,'CATALOG_PLAN_STALE');
  const r=await work.preview('a',spec);
  await run(`UPDATE learner_artifacts SET payload_json=json_set(payload_json,'$.texts[0].source_meta.bibliography.issue','9')
    WHERE user_id='a' AND artifact_key='two'`);
  assert.equal((await work.commit('a',r.plan_id)).error,'CATALOG_PLAN_STALE');
  assert.equal((await work.changes('a',0)).commits.length,1);
});

test('move to a different issue clears only the old printed pages and contents position, in the preview', async t=>{
  const {put,all,work}=await fixture(t);
  await put('a','one',{source_meta:{...fixtureMeta(),bibliography:{...fixtureMeta().bibliography,genre:'סיפור'}}});
  const p=await work.preview('a',{selector:{keys:['one']},set:{issue:{...issue,issue:'8'}}});
  assert.deepEqual(p.entries[0].changes,[{field:'issue',before:'7',after:'8'},{field:'pages',before:'9–13',after:null},{field:'position',before:12,after:null}]);
  assert.equal((await work.commit('a',p.plan_id)).status,'committed');
  const original=(await all("SELECT payload_json FROM learner_artifacts"))[0].payload_json;
  const d=JSON.parse(await work.projectDownload('a','one',original)).texts[0].source_meta;
  assert.deepEqual(d.bibliography,{...issue,issue:'8',author:'שירי נבון',genre:'סיפור'});
});

test('manual return to the exact old catalog values is not overwritten after syncing an applied plan', async t=>{
  const {put,all,run,work}=await fixture(t);
  await put('a','one');
  const p=await work.preview('a',{selector:{keys:['one']},set:{topic:['Новая'],add_collection:'Пачка'}});
  assert.equal((await work.commit('a',p.plan_id)).status,'committed');
  const original=(await all('SELECT payload_json FROM learner_artifacts'))[0].payload_json;
  const edited=JSON.parse(await work.projectDownload('a','one',original));
  const meta=edited.texts[0].source_meta;
  assert.ok(meta._assistant_catalog_seq>0);
  assert.deepEqual(meta.catalog_path,['Новая']);
  assert.deepEqual(meta.collections,['Читаю','Пачка']);
  // Return exactly to the old values, not a value that the old CAS already rejected.
  delete meta.catalog_path;
  meta.collections=['Читаю'];
  const fresh=JSON.stringify(edited);
  await run("UPDATE learner_artifacts SET payload_json=? WHERE user_id='a' AND artifact_key='one'",[fresh]);
  assert.deepEqual(JSON.parse(await work.projectDownload('a','one',fresh)),edited);
  const newPlan=await work.preview('a',{selector:{keys:['one']},set:{topic:['Новая'],add_collection:'Пачка'}});
  assert.equal(newPlan.status,'awaiting_confirmation');
  assert.equal((await work.commit('a',newPlan.plan_id)).status,'committed');
  const latest=JSON.parse(await work.projectDownload('a','one',fresh)).texts[0].source_meta;
  assert.deepEqual(latest.catalog_path,['Новая']);
  assert.ok(latest._assistant_catalog_seq>meta._assistant_catalog_seq);
});

test('outstanding previews expire, are cancelled by source deletion, and respect consent',async t=>{
  const {put,run,work,expire,revoke}=await fixture(t);
  await put('a','one'); await put('a','two');
  const spec={selector:{keys:['one','two']},set:{add_collection:'Выпуск'}};
  const p=await work.preview('a',spec); expire();
  assert.equal((await work.commit('a',p.plan_id)).error,'CATALOG_PLAN_EXPIRED');
  const q=await work.preview('a',spec);
  await run("DELETE FROM learner_artifacts WHERE user_id='a' AND artifact_key='two'");
  assert.equal((await work.readPlan('a',q.plan_id)).status,'changed');
  assert.equal((await work.commit('a',q.plan_id)).error,'CATALOG_PLAN_STALE');
  revoke();
  assert.equal((await work.changes('a',0)).error,'CLOUD_CONSENT_REQUIRED');
});
