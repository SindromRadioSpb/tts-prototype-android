'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const sqlite = require('sqlite3');
const { createYaelService } = require('./backend.cjs');

const migrationDir = path.resolve(__dirname,'../migrations');
const makeTestBank = require('./test-bank.cjs');
const open = url => new Promise((resolve,reject) => {
  const db = new sqlite.Database(url,e => e ? reject(e) : resolve(db));
});
const exec = (db,sql) => new Promise((resolve,reject) => db.exec(sql,e => e ? reject(e) : resolve()));
const close = db => new Promise((resolve,reject) => db.close(e => e ? reject(e) : resolve()));
const state = (row, answers = row.answers, essay = row.essay) => ({revision:row.revision, answers, essay});

// serverNow is the clock of each response, not part of the stored attempt.
const noClock = ({ serverNow, ...rest }) => rest;
test('SQLite practice attempts are isolated, resume exactly, and freeze scoring and the editorial version', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'lp-yael-tests-'));
  const file = path.join(folder,'staging.sqlite');
  let db;
  try {
    db = await open(file);
    const identitySql = await readFile(path.join(migrationDir,'020_identity.sql'),'utf8');
    const yaelSql = await readFile(path.join(migrationDir,'110_yael_attempts.sql'),'utf8') + await readFile(path.join(migrationDir,'113_yael_exams.sql'),'utf8');
    await exec(db,`PRAGMA foreign_keys=ON; ${identitySql} ${yaelSql}
      INSERT INTO users(id,role) VALUES ('learner-a','learner'),('learner-b','learner');`);
    let current = makeTestBank();
    const build = () => createYaelService({getDb:()=>db,loadBank:async()=>current});
    let service = build();

    const a = await service.create('learner-a',{withWriting:true});
    assert.equal(a.status,'draft');
    assert.equal(a.revision,0);
    assert.match(a.version,/^[0-9a-f]{64}$/);
    assert.equal(a.result,null);
    assert.deepEqual(Object.keys(a.bank).sort(),['blocks','id','specs','writing']);
    assert.deepEqual(Object.keys(a.bank.blocks[0].items[0]).sort(),['id','options','stem']);
    assert.deepEqual(Object.keys(a.bank.blocks[2].lines[0]).sort(),['he','id']);
    assert.deepEqual(Object.keys(a.bank.writing).sort(),['he','title']);
    const privateFields = /"(correct|why|skill|review|evidence|morph|aliases|ru|rubrics|angles|gloss|user_id)"\s*:/;
    assert.doesNotMatch(JSON.stringify(a), privateFields);
    for (const access of [
      () => service.read('learner-b',a.id),
      () => service.write('learner-b',a.id,state(a)),
      () => service.write('learner-b',a.id,state(a),true),
      () => service.read('learner-a','malformed-id'),
    ]) await assert.rejects(access,{code:'YAEL_NOT_FOUND',status:404});
    assert.deepEqual(await service.list('learner-b'),[]);
    await assert.rejects(service.create('learner-a',{withWriting:true,user_id:'learner-b'}),{code:'YAEL_INVALID_INPUT'});
    await assert.rejects(service.write('learner-a',a.id,state(a,JSON.parse('{"__proto__":1}'))),{code:'YAEL_INVALID_ANSWER'});
    await assert.rejects(service.write('learner-a',a.id,state(a,{C01:'1'})),{code:'YAEL_INVALID_ANSWER'});
    await assert.rejects(service.write('learner-a',a.id,state(a,{},'א'.repeat(8193))),{code:'YAEL_ESSAY_TOO_LONG'});

    const chosen = Object.fromEntries(current.blocks.flatMap(b=>b.items).map(q=>[q.id,q.correct]));
    chosen.C01 = (chosen.C01 + 1) % 4;
    delete chosen.G04;
    const essay = 'אני לומד באתר הזה.\nסימון ייחודי לשמירה.';
    const saved = await service.write('learner-a',a.id,state(a,chosen,essay));
    assert.equal(saved.revision,1);
    assert.deepEqual(saved.answers,chosen);
    await assert.rejects(service.write('learner-a',a.id,state(a)),{code:'YAEL_STALE'});

    await close(db);
    db = await open(file);
    await exec(db,'PRAGMA foreign_keys=ON;');
    service = build();
    assert.deepEqual(noClock(await service.read('learner-a',a.id)),noClock(saved));

    const oldLabel = current.blocks[0].items[0].why[0];
    current = structuredClone(current);
    current.blocks[0].items[0].why[0] = 'Правка для проверки версии';
    current.blocks[0].items[0].correct = chosen.C01;
    const [finished,retry] = await Promise.all([
      service.write('learner-a',a.id,state(saved),true),
      service.write('learner-a',a.id,state(saved),true),
    ]);
    assert.deepEqual(noClock(finished),noClock(retry));
    assert.equal(finished.revision,2);
    assert.equal(finished.version,a.version);
    assert.equal(finished.bank.blocks[0].items[0].why[0],oldLabel);
    assert.equal(finished.result.total,12);
    assert.equal(finished.result.correct,10);
    assert.equal(finished.result.wrong,1);
    assert.equal(finished.result.blank,1);
    assert.equal(finished.result.items.find(q=>q.id==='C01').status,'wrong');
    assert.equal(finished.result.items.find(q=>q.id==='G04').status,'blank');
    assert.equal(finished.essay,essay);
    await assert.rejects(service.write('learner-a',a.id,state(finished,{},'перезапись')),{code:'YAEL_SUBMITTED'});
    assert.deepEqual(noClock(await service.write('learner-a',a.id,state(finished,{},'перезапись'),true)),noClock(finished));

    const next = await service.create('learner-a',{withWriting:false});
    assert.notEqual(a.id,next.id);
    assert.notEqual(a.version,next.version);
    assert.equal(next.bank.writing,null);
    assert.equal(next.essay,'');
    await assert.rejects(service.write('learner-a',next.id,state(next,{},'пытаюсь')), {code:'YAEL_WRITING_DISABLED'});
    const results = await Promise.allSettled([
      service.write('learner-a',next.id,state(next,{C01:chosen.C01})),
      service.write('learner-a',next.id,state(next,{C01:0})),
    ]);
    assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(results.find(x=>x.status==='rejected').reason.code,'YAEL_STALE');
    const live = await service.read('learner-a',next.id);
    const nextFinished = await service.write('learner-a',next.id,state(live,{C01:chosen.C01}),true);
    assert.equal(nextFinished.result.correct,1);
    assert.equal(nextFinished.bank.blocks[0].items[0].why[0],'Правка для проверки версии');
    assert.deepEqual(noClock(await service.read('learner-a',a.id)),noClock(finished));
    assert.equal((await service.list('learner-a')).length,2);
    assert.doesNotMatch(JSON.stringify(await service.list('learner-a')),/essay|bank|answers|result/);
    await exec(db,"DELETE FROM users WHERE id='learner-a';");
    assert.deepEqual(await service.list('learner-a'),[]);
  } finally {
    if (db) await close(db);
    await rm(folder,{recursive:true,force:true});
  }
});

test('canonical migrations, bank de-duplication, and native account export/deletion omit answer keys', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'lp-yael-identity-'));
  const { initDb, getDb, closeDb } = require('../db/sqlite');
  try {
    await initDb(path.join(folder,'native.sqlite'));
    const {getMigrationsHealth, runMigrations} = require('../db/migrate');
    const identity = require('../db/identityRepo');
    const service = createYaelService({getDb,migrationsReady:()=>getMigrationsHealth().ok,loadBank:makeTestBank});
    await assert.rejects(service.list('native-a'),{code:'YAEL_DB_UNAVAILABLE',status:503});
    await runMigrations({migrationsDir:migrationDir});
    assert.equal(getMigrationsHealth().ok,true,getMigrationsHealth().error);
    await exec(getDb(), "INSERT INTO users(id,role) VALUES ('native-a','learner'),('native-b','learner');");
    const a = await service.create('native-a',{withWriting:true});
    const b = await service.create('native-b',{withWriting:true});
    const essay = 'עברית לחשבון הראשון בלבד.';
    await service.write('native-a',a.id,state(a,{G01:2},essay));
    const owner = await identity.exportUserData('native-a');
    assert.ok(owner.table_list.includes('yael_attempts'));
    assert.ok(!owner.table_list.includes('yael_content_versions'));
    assert.equal(owner.tables.yael_attempts.length,1);
    assert.equal(owner.tables.yael_attempts[0].essay,essay);
    assert.equal(owner.tables.yael_attempts[0].id,a.id);
    assert.equal(owner.tables.yael_attempts[0].version,a.version);
    assert.deepEqual(JSON.parse(owner.tables.yael_attempts[0].answers_json),{G01:2});
    assert.equal(owner.tables.yael_attempts[0].bank_json,undefined);
    const other = await identity.exportUserData('native-b');
    assert.deepEqual(other.tables.yael_attempts.map(r=>r.id),[b.id]);
    assert.equal(other.tables.yael_attempts[0].essay,'');
    const result = await identity.deleteUserData('native-a');
    assert.ok(result.tables.includes('yael_attempts'));
    assert.deepEqual(await service.list('native-a'),[]);
    assert.equal(await identity.countUserRows('native-a').then(r=>r.total),0);
    assert.equal((await service.read('native-b',b.id)).version,a.version);
    const rows = await new Promise((resolve,reject)=>getDb().all('SELECT version FROM yael_content_versions',[],(err,result)=>err?reject(err):resolve(result)));
    assert.deepEqual(rows,[{version:a.version}]);
  } finally {
    await closeDb();
    await rm(folder,{recursive:true,force:true});
  }
});
