'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const sqlite=require('sqlite3');
const {createGuideWork,fromUrl}=require('../assistant/guideWork');
const key='assistant:ao_'+'1'.repeat(24), other='assistant:ao_'+'2'.repeat(24);
test('one owner can group chapters, change a section, undo it and resume an exercise independently',async t=>{
 const db=new sqlite.Database(':memory:');
 t.after(()=>db.close());
 const run=(sql,...p)=>new Promise((ok,no)=>db.run(sql,p,e=>e?no(e):ok()));
 const get=(sql,...p)=>new Promise((ok,no)=>db.get(sql,p,(e,r)=>e?no(e):ok(r)));
 for (const name of ['020_identity','023_learner_artifacts','050_learner_artifact_meta','127_assistant_study_guides']){
   await new Promise((ok,no)=>db.exec(fs.readFileSync(path.join(__dirname,'../migrations',name+'.sql'),'utf8'),e=>e?no(e):ok()));
 }
 await run('PRAGMA foreign_keys=ON');
 await run("INSERT INTO users(id,role) VALUES ('a','learner'),('b','learner')");
 const chapter={title:'הספרייה',source_name:'source',page:1,source_he:'ספר',translation:'Книга',goal:'Учиться',explanation:'Исходный разбор',example:'Пример',question:'?',choices:['A','B'],correct:2,feedback:'Верно'};
 for (const k of [key,other]){
   await run("INSERT INTO learner_artifacts(user_id,artifact_key,updated_at,payload_json) VALUES ('a',?,'now',?)",k,JSON.stringify({texts:[{text_key:k,source_meta:{study_chapter:chapter}}]}));
   await run("INSERT INTO learner_artifact_meta(user_id,artifact_key,title) VALUES('a',?,?)",k,chapter.title);
 }
 const guides=createGuideWork({db,cloudState:async()=> 'on',artifacts:{get:(u,k)=>get('SELECT * FROM learner_artifacts WHERE user_id=? AND artifact_key=?',u,k),payloadJsonFor:r=>r.payload_json}});
 const first=await guides.read('a',key);
 assert.equal(first.revision,0);
 assert.equal((await guides.read('b',key)).ok,false);
 assert.equal((await guides.attempt('b',key,{exercise:first.exercise,choice:2})).ok,false);
 const edit={action:'edit',version:first.version,field:'explanation',value:'Проще'};
 const both=await Promise.all([guides.change('a',key,edit),guides.change('a',key,edit)]);
 assert.deepEqual(both.map(v=>v.ok).sort(),[false,true]);
 const next=await guides.read('a',key);
 assert.equal(next.chapter.explanation,'Проще');
 assert.equal((await guides.attempt('a',key,{exercise:first.exercise,choice:2})).ok,true);
 assert.equal((await guides.change('a',key,{action:'undo',version:next.version,revision:1})).ok,true);
 const undone=await guides.read('a',key);
 assert.equal(undone.chapter.explanation,chapter.explanation);
 assert.equal(undone.attempt.solved,1);
 assert.equal((await guides.change('a',key,{action:'append',version:undone.version,otherKey:other})).ok,true);
 assert.deepEqual((await guides.read('a',other)).contents.map(r=>r.key),[key,other]);
 assert.equal((await guides.change('a',other,{action:'append',version:(await guides.read('a',other)).version,otherKey:key})).ok,false);
 assert.equal((await guides.attempt('a',key,{exercise:'old',choice:2})).ok,false);
 await run("DELETE FROM learner_artifacts WHERE user_id='a' AND artifact_key=?",key);
 assert.equal((await guides.read('a',other)).contents.length,0);
 assert.equal((await get('SELECT COUNT(*) n FROM assistant_chapter_attempts')).n,0);
});
test('guide links bind to the exact private Room origin and key',()=>{
 const url='https://example.com/library.html?open='+encodeURIComponent(key);
 assert.equal(fromUrl(url,'https://example.com'),key);
 assert.equal(fromUrl(url,'https://other.example'),null);
 assert.equal(fromUrl(url+'&open='+key,'https://example.com'),null);
});
