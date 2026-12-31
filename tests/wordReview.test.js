'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const sqlite=require('../db/sqlite');
const {dbRun}=require('../db/newsRepo');
const {createStudyProfile}=require('../assistant/studyProfile');
const {createWordReview,chosen}=require('../assistant/wordReview');
const {createToday}=require('../assistant/todaySession');
const base='https://lp.test';
const mig=f=>fs.readFileSync(path.join(__dirname,'../migrations',f+'.sql'),'utf8');
const day=86400000;
const vocabulary=[['לָקוֹחַ','клиент',true],['הוֹדָעָה','сообщение; объявление'],['פְּגִישָׁה','встреча'],['לִקְנוֹת','покупать'],['לְדַבֵּר','говорить, разговаривать'],
  ['מִסְמָךְ','документ'],['רַכֶּבֶת','поезд'],['תַּחֲנָה','станция, остановка'],['חוֹלֶה','больной'],['לִשְׁלֹחַ','отправлять, посылать'],['דִּבּוּר','речь',true]];
const keying={
  glossForItemKey:async k=>{const v=vocabulary[Number(k.slice(4))];return v?{sense_id:k.slice(4),gloss:v[1],decisive:true,strictSafe:!!v[2]}:null;},
  senseInfo:async()=>null,
  displayForItemKey:async k=>vocabulary[Number(k.slice(4))]?.[0]||k
};
async function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'lp-words-'));
  t.after(async()=>{await sqlite.closeDb();fs.rmSync(root,{recursive:true,force:true});});
  await sqlite.initDb(path.join(root,'app.db'));
  const db=sqlite.getDb();
  for(const f of ['020_identity','021_cloud_event_log','022_srs_projections','023_learner_artifacts','122_assistant_orders','153_my_library','123_assistant_oauth',
    '124_assistant_display_name','125_assistant_connection_scope','143_assistant_study_access','144_learning_plans','147_word_review'])await sqlite._exec(db,mig(f));
  for(const f of fs.readdirSync(path.join(__dirname,'../migrations')).filter(x=>x.endsWith('.sql')&&/ALTER TABLE srs_projections/.test(mig(x.slice(0,-4)))))await sqlite._exec(db,mig(f.slice(0,-4)));
  await sqlite._exec(db,"INSERT INTO users(id,role) VALUES('ua','learner'),('ub','learner')");
  for(const [c,u] of [['a','ua'],['a2','ua'],['b','ub']])
    await dbRun(db,"INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,scope,created_at) VALUES(?,?,?,'ChatGPT','orders','2026-12-01')",[c,u,c]);
  const log=require('../db/learnerLogRepo'),projection=require('../db/learnerProjectionRepo');
  const learnt=new Date(Date.now()-40*day);
  const rows=vocabulary.flatMap((_,i)=>[0,1].map(n=>({id:'review:'+i+':'+n,item_key:'pid:'+i,kind:'review',grade:3,source:'room-recall',channel:'read:mc',
    reviewed_at:new Date(learnt.getTime()+n*3*day+i*1000).toISOString()})));
  const seeded=await log.ingestBatch('ua','device',{idempotency_key:'seed',review_log:rows});
  assert.equal(seeded.review_log.new,rows.length);
  await projection.recomputeForKeys('ua',vocabulary.map((_,i)=>'pid:'+i));
  const profile=createStudyProfile({db,currentGrant:async()=>null});
  const access=async(connection='a',review=true,user='ua')=>{
    const seen=(await profile.settings(user)).connections.find(c=>c.id===connection);
    return profile.update(user,{connection,expected:seen.expected,catalog:false,words:false,progress:false,review});
  };
  const review=createWordReview({db,studyProfile:profile,keying});
  const who=(connection='a',user='ua')=>({user_id:user,connection_id:connection,scope:'orders'});
  const call=(name,args={},p=who())=>review.call(p,name,args,base);
  const journal=()=>sqlite._all(db,"SELECT * FROM review_log WHERE user_id='ua' AND source LIKE 'agent:%' ORDER BY reviewed_at");
  return {db,profile,access,call,who,journal,projection};
}
const right=w=>w.kind==='choose'?w.coach_only.answer.slice(0,1):w.coach_only.answer.replace(/[\u0591-\u05c7]/g,'');
const wrong=w=>w.kind==='choose'?String(Number(w.coach_only.answer[0])%4+1):'שולחן';

test('word review needs its own permission and records nothing when it starts',async t=>{
  const h=await setup(t);
  assert.equal((await h.call('start_word_review')).error,'WORD_REVIEW_ACCESS_REQUIRED');
  assert.equal((await h.access()).ok,true);
  const r=await h.call('start_word_review',{count:10});
  assert.equal(r.words.length,10);
  assert.equal((await h.journal()).length,0);
  assert.equal((await h.call('start_word_review',{},h.who('a2'))).error,'WORD_REVIEW_ACCESS_REQUIRED');
  for(const w of r.words){
    if(w.kind==='choose'){assert.equal(w.options.length,4);assert.ok(w.options.includes(w.coach_only.answer));}
    else assert.ok(!w.ask.includes(w.coach_only.answer));
  }
  assert.ok(r.words.some(w=>w.kind==='recall'));
  assert.doesNotMatch(JSON.stringify(r),/pid:/);
});

test('the server grades first attempts, moves the schedule and never records twice',async t=>{
  const h=await setup(t);await h.access();
  const r=await h.call('start_word_review',{count:10});
  const recall=r.words.find(w=>w.kind==='recall'),pick=r.words.filter(w=>w.kind==='choose');
  const answers=[{n:recall.n,answer:right(recall)},{n:pick[0].n,answer:right(pick[0])},{n:pick[1].n,answer:wrong(pick[1])},
    {n:pick[2].n,dont_know:true},{n:pick[3].n,answer:right(pick[3]),hint:true}];
  const saved=await h.call('save_word_review',{review_id:r.review_id,answers});
  assert.equal(saved.recorded,5);assert.equal(saved.correct,3);
  const rows=await h.journal();
  assert.equal(rows.length,5);
  const grade=n=>rows.find(x=>x.item_key===key(n)).grade;
  const key=n=>'pid:'+vocabulary.findIndex(v=>v[0]===saved.results.find(x=>x.n===n).word);
  assert.equal(grade(recall.n),3);
  // The last review was over a month ago: a correct choice may be a guess.
  assert.equal(grade(pick[0].n),2);assert.equal(JSON.parse(rows.find(x=>x.item_key===key(pick[0].n)).meta_json).raw_grade,3);
  assert.equal(grade(pick[1].n),1);assert.equal(grade(pick[2].n),1);assert.equal(grade(pick[3].n),2);
  assert.ok(rows.every(x=>x.source==='agent:chat'&&/^(reverse|read):as$/.test(x.channel)));
  assert.doesNotMatch(JSON.stringify(rows),/שולחן/);
  assert.ok(Date.parse((await h.projection.getProjection('ua',key(pick[0].n))).due)>Date.now());
  const again=await h.call('save_word_review',{review_id:r.review_id,answers:[{n:pick[1].n,answer:right(pick[1])}]});
  assert.equal(again.results[0].already_saved,true);assert.equal(again.results[0].correct,false);
  assert.equal((await h.journal()).length,5);
});

test('unclear answers and spelling variants are not mistakes',async t=>{
  const h=await setup(t);await h.access();
  const r=await h.call('start_word_review',{count:11});
  const speech=r.words.find(w=>w.kind==='recall'&&/речь/.test(w.ask)),pick=r.words.find(w=>w.kind==='choose');
  const s=await h.call('save_word_review',{review_id:r.review_id,answers:[{n:speech.n,answer:'דיבור'},{n:pick.n,answer:'что-то другое'}]});
  assert.deepEqual(s.results.map(x=>x.reason),['SPELLING_VARIANT','UNCLEAR_ANSWER']);
  assert.equal((await h.journal()).length,0);
  assert.equal((await h.call('save_word_review',{review_id:r.review_id,answers:[{n:pick.n,answer:right(pick)}]})).recorded,1);
});

test('undo returns the previous schedule, and other connections and learners are refused',async t=>{
  const h=await setup(t);await h.access();await h.access('a2');await h.access('b',true,'ub');
  const r=await h.call('start_word_review',{count:5});
  const w=r.words[0],key='pid:'+vocabulary.findIndex(v=>w.ask.includes(v[0])||w.ask.includes('«'+v[1]+'»'));
  const before=await h.projection.getProjection('ua',key);
  const args={review_id:r.review_id,answers:[{n:1,answer:wrong(w)},{n:2,dont_know:true}]};
  for(const p of [h.who('a2'),h.who('b','ub')])assert.equal((await h.call('save_word_review',args,p)).error,'REVIEW_NOT_FOUND');
  // Two identical calls at once still leave one row for each word.
  await Promise.all([h.call('save_word_review',args),h.call('save_word_review',args)]);
  assert.equal((await h.journal()).length,2);
  assert.notEqual((await h.projection.getProjection('ua',key)).due,before.due);
  assert.equal((await h.call('undo_word_review',{review_id:r.review_id,n:1})).cancelled,1);
  assert.equal((await h.projection.getProjection('ua',key)).due,before.due);
  assert.equal((await h.call('undo_word_review',{review_id:r.review_id})).cancelled,1);
  assert.equal((await h.call('undo_word_review',{review_id:r.review_id})).cancelled,0);
  await h.access('a',false);
  assert.equal((await h.call('save_word_review',args)).error,'WORD_REVIEW_ACCESS_REQUIRED');
});

test('malformed answers are refused as a whole',async t=>{
  const h=await setup(t);await h.access();
  const r=await h.call('start_word_review',{count:5});
  for(const answers of [[],[{n:1}],[{n:1,answer:'1',dont_know:true}],[{n:1,answer:'1'},{n:1,answer:'2'}],[{n:1,answer:'1',grade:4}],[{n:1.5,answer:'1'}]])
    assert.equal((await h.call('save_word_review',{review_id:r.review_id,answers})).error,'BAD_REVIEW_ANSWERS');
  assert.equal((await h.call('save_word_review',{review_id:r.review_id,answers:[{n:9,answer:'1'}]})).error,'REVIEW_NOT_FOUND');
  assert.equal((await h.call('start_word_review',{count:40})).error,'BAD_REVIEW_REQUEST');
});

test('meanings are shown without emoji and vulgar senses, and the options share a part of speech',async t=>{
  const words=[['כּוֹתֶרֶת','венец, диадема; головка (полового члена)','noun'],['כֶּלֶב','🐕 собака, пес','noun'],['קָקִי','💩 кал, экскременты (вульг.); дрянь, дерьмо (грубо)','noun'],
    ['גֶּשֶׁם','дождь','noun'],['עֵץ','дерево','noun'],['שֻׁלְחָן','стол','noun'],['נוּ','ну! (разг.)','interjection'],['אֵיזֶה','какой','pronoun']];
  const kept=[keying.glossForItemKey,keying.displayForItemKey,keying.senseInfo];
  t.after(()=>{[keying.glossForItemKey,keying.displayForItemKey,keying.senseInfo]=kept;});
  const at=k=>words[Number(k.slice(4))];
  keying.glossForItemKey=async k=>at(k)?{sense_id:k.slice(4),gloss:at(k)[1],decisive:true,strictSafe:false}:null;
  keying.displayForItemKey=async k=>at(k)?.[0]||k;
  keying.senseInfo=async id=>({niqqud:null,pos:words[id][2]});
  const h=await setup(t);await h.access();
  const r=await h.call('start_word_review',{count:15}),text=JSON.stringify(r);
  assert.doesNotMatch(text,/\p{Extended_Pictographic}|вульг|полов|экскр|дерьм/u);
  assert.match(text,/венец, диадема/);
  for(const w of r.words.filter(w=>/собака|дождь|дерево|стол|венец/.test(w.coach_only.answer)))
    assert.doesNotMatch(w.options.join(),/ну!|какой/);
});

test('a choice is understood by number or by one meaning only',()=>{
  const o=['говорить, разговаривать','встреча','поезд','станция, остановка'];
  assert.equal(chosen('2',o),1);assert.equal(chosen('3) поезд',o),2);assert.equal(chosen('Остановка',o),3);
  assert.equal(chosen('встреча, поезд',o),null);assert.equal(chosen('7',o),null);
});

test('the session offers word review only with permission',async()=>{
  const profile=review=>({read:async()=>({ok:false}),active:async()=>({allowed:{review}})});
  const run=review=>createToday({studyProfile:profile(review)}).compose({principal:{},base,view:null,minutes:10});
  assert.equal((await run(true)).word_review.arguments.count,6);
  assert.equal((await run(false)).word_review,undefined);
});
