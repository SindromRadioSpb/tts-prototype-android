'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const {setup,spec,mig}=require('./helpers/learningPlanFixture.cjs');
const {createPlanTools}=require('../assistant/planTools');
const {createToday,lessonStage,lifeStage}=require('../assistant/todaySession');
const {createToolUsage}=require('../assistant/toolUsage');
const Lessons=require('../assistant/mentorLessons');
const Guide=require('../assistant/mentorGuide');
const base='https://example.org';
const letters=s=>s.replace(/[\u0591-\u05c7]/g,'').replace(/[^א-ת ]/g,'').replace(/ +/g,' ').trim();
const paradigms=new Map(Object.values(JSON.parse(zlib.gunzipSync(fs.readFileSync(
  path.join(__dirname,'../public/data/inflection/pealim-infl-v12.json.gz')))).paradigms).map(p=>[String(p.pealim_id),p]));

test('essentials of the connection guide work alone and the whole text is not cut by a client',()=>{
  assert.ok(Guide.CORE.length<=Guide.CORE_LIMIT,String(Guide.CORE.length));
  for(const playlists of [false,true]){
    const text=Guide.instructions(playlists);
    assert.ok(text.startsWith(Guide.CORE));
    assert.ok(text.length<=Guide.LIMIT,String(text.length));
    assert.equal(text.includes('mentor_take_private'),playlists);
  }
  for(const name of ['read_learning_plan','search_public_materials','read_study_profile'])assert.ok(Guide.CORE.includes(name));
  assert.ok(Guide.instructions().indexOf('Never send the learner’s answers')<900);
  const known=new Set([...require('../assistant/mcp').TOOL_NAMES,...require('../mediaqueue/mentorTools').tools(false).map(t=>t.name)]);
  const words=Guide.instructions(true).match(/\b(?:read|search|propose|suggest|find|start|create|mentor)_[a-z_]+/g);
  for(const w of words)assert.ok(known.has(w),w);
});

test('every lesson is complete, traceable and its verb tables match the conjugation dictionary',()=>{
  assert.ok(Lessons.lessons.length);
  for(const l of Lessons.lessons){
    const text=JSON.stringify(l);
    assert.ok(l.grammar.length&&l.coach_rules.length>3&&l.stages.length>=5,l.id);
    assert.ok(Lessons.total(l)>=20&&Lessons.total(l)<=35);
    for(const id of [...l.grammar,...l.supports])assert.ok(Lessons.topics.has(id),id);
    for(const id of l.grammar)assert.ok(Lessons.topics.get(id).lessons.includes(l.id));
    let forms=0;
    for(const s of l.stages){
      assert.ok(s.learner.task&&s.coach_only,s.id);
      for(const v of s.coach_only.forms||[])for(const [cell,he] of Object.entries(v.cells)){
        assert.equal(he.normalize('NFC'),paradigms.get(v.pealim_id).cells[cell].he.normalize('NFC'),v.verb+' '+cell);forms++;
        assert.ok(s.coach_only.cell_labels[cell]);
      }
      // Each question has a key, and no answer is visible to the learner in the same stage.
      const items=s.learner.items||s.learner.questions||[];
      if(items.length)assert.deepEqual(items.map(x=>x.id),Object.keys(s.coach_only.answers));
      if(s.learner.items){
        const shown=letters(s.learner.items.map(x=>x.he||'').join(' '));
        for(const a of Object.values(s.coach_only.answers))for(const answer of a.accept||[])
          assert.ok(!(' '+shown+' ').includes(' '+letters(answer)+' '),answer);
      }
    }
    assert.ok(forms>=15,l.id);
    assert.ok(!text.includes('undefined'));
  }
  for(const t of Lessons.topics.values()){
    assert.match(t.id,/^grammar:hebrew\.[a-z.-]+$/);
    assert.ok(t.sources.length&&t.requires.every(k=>Lessons.topics.has(k)));
  }
});

test('a lesson about a situation has two sessions of fifteen minutes, and the first one ends with a talk',()=>{
  const Audio=require('../assistant/grammarAudio'),Life=require('../assistant/lifeProgram');
  const list=Lessons.lessons.filter(l=>l.half);
  const alef=['alef-at-the-shop','alef-find-the-way','alef-my-day','alef-nice-to-meet-you','alef-order-at-a-cafe','alef-whose-is-it'];
  assert.deepEqual(list.map(l=>l.id).sort(),[...alef,'alef-plus-agree-on-time','alef-plus-allowed-or-not','alef-plus-ask-again','bet-understand-the-task'].sort());
  for(const l of list){
    assert.deepEqual(Lessons.halves(l),[15,15],l.id);
    assert.deepEqual(l.stages.slice(0,l.half).map(s=>s.id),['warmup','listening','grammar','speaking']);
    assert.deepEqual(Lessons.reach(l,15),{until_offset:4,minutes:15,complete:false});
    assert.deepEqual(Lessons.reach(l,15,5),{until_offset:8,minutes:15,complete:true});
    // A beginner gets one more easy recording instead of a video.
    if(l.level==='alef')assert.ok(l.more&&!l.clip,l.id);else assert.ok(Life.clipWords(l.clip),l.clip);
    // In a chat the dialogue is heard first: its text waits with the answers.
    const heard=Lessons.stage(l,2,base),lines=l.stages[1].learner.listen;
    assert.match(heard.learner.recording,/^https:\/\/example\.org\/data\/grammar\/he-v1-[0-9a-f]{24}\.mp3$/);
    assert.equal(heard.learner.listen,undefined);assert.equal(heard.coach_only.lines.length,heard.coach_only.translation.length);
    assert.ok(!letters(JSON.stringify(heard.learner)).includes(letters(lines[0].he)));
    assert.deepEqual(new Set(lines.map(x=>x.voice)),new Set(['f','m']));
    assert.match(lessonStage(4,null,{},l.id,base).instruction,/ready_lesson с этапом 4; вторую половину \(15 минут\)/);
    assert.doesNotMatch(lessonStage(3,null,{},l.id,base).instruction,/половин/);
    assert.equal(Lessons.stage(l,8,base).clip?.arguments.query,l.clip);
    // The page has a recording for every line that is spoken to the learner.
    const page=Lessons.page(l);
    for(const s of page.stages){
      for(const x of [...(s.learner.he||[]),...(s.learner.listen||[])])if(s.id!=='check')assert.ok(x.audio,x.he);
      if(s.coach_only.opening){assert.ok(s.coach_only.audio.every(Boolean));assert.ok(s.coach_only.follow_up.every(q=>q.audio.every(Boolean)));}
      // Someone who is addressed as a man has a line for a woman too.
      for(const q of s.coach_only.follow_up||[])if(/ לְךָ|אַתָּה /.test(' '+q.m))assert.notEqual(q.m,q.f,q.m);
    }
    assert.ok(page.stages[1].learner.recording);
  }
  const old=Lessons.lessons.find(l=>l.id==='bet-tomorrow-meeting');
  assert.equal(Lessons.halves(old),null);assert.equal(Lessons.page(old).half,undefined);assert.doesNotMatch(lessonStage(4,null,{},old.id,base).instruction,/половин/);
});

test('a beginner reads with help, may answer in Russian letters and hears easy recordings in every lesson',()=>{
  const url=/^https:\/\/example\.org\/data\/grammar\/he-v1-[0-9a-f]{24}\.mp3$/;
  for(const l of Lessons.lessons.filter(l=>l.level==='alef')){
    assert.match(Lessons.stage(l,1,base).coach_rules.at(-1),/русскими буквами принимай/);
    const read=Lessons.stage(l,5,base),more=Lessons.stage(l,8,base).more;
    assert.match(read.learner.recording,url);assert.equal(read.learner.voices,undefined);
    assert.match(more.recording,url);assert.equal(more.coach_only.lines.length,more.coach_only.translation.length);
    assert.ok(!/[א-ת]/.test(JSON.stringify([more.title,more.task,more.questions])),l.id);
    assert.deepEqual(Object.keys(more.coach_only.answers),more.questions.map(q=>q.id));
    assert.match(lessonStage(8,null,{},l.id,base).instruction,/ещё одну простую запись из more/);
    const page=Lessons.page(l),text=page.stages[4].learner;
    assert.equal(text.read.length,text.text.length);
    for(const x of [...text.read,...page.stages[1].learner.listen,...page.more.listen]){assert.ok(x.audio,x.he||x.translit);assert.match(x.translit,/^[^א-תa-z]+$/i);}
    for(const x of text.read)assert.doesNotMatch(x.translit,/:/);
    for(const s of [page.stages[5],page.stages[7]])for(const a of Object.values(s.coach_only.answers))if(a.accept)assert.equal(a.sounds.length,a.accept.length);
    // The dialogue, the text and the extra recording are short lines.
    for(const x of [...l.stages[1].learner.listen,...l.more.listen])assert.ok(x.he.split(' ').length<=11,x.he);
  }
  const other=Lessons.page(Lessons.lessons.find(l=>l.id==='alef-plus-agree-on-time'));
  assert.equal(other.more,undefined);assert.equal(other.stages[5].coach_only.answers.g1.sounds,undefined);
});

test('a program day names the ready lesson with a similar title, so that one is not taught for the other',()=>{
  const day=lifeStage('life-meet-time',1,{minutes:25},base);
  assert.deepEqual(day.ready_lessons.map(x=>x.lesson),['alef-plus-agree-on-time']);assert.match(day.instruction,/^Это день программы.*а не готовый урок/);
  assert.equal(lifeStage('life-ask-again',1,{minutes:25},base).ready_lessons.length,2);
  for(const id of ['life-check-start','life-get-there']){const d=lifeStage(id,1,{minutes:25},base);assert.equal(d.ready_lessons,undefined);assert.match(d.instruction,/^Проведи части/);}
});

test('one-word answers of every lesson are known forms, and learners see vowels',()=>{
  const all=new Set(['אֵין','זֹאת']); // function words without a paradigm
  for(const p of paradigms.values())for(const c of Object.values(p.cells))if(c?.he)all.add(c.he.normalize('NFC').replace(/־$/,'')); // construct forms end with a maqaf
  // Inflected prepositions come from their chapter.
  for(const c of require('../assistant/grammarChapters').chapters.values())for(const w of Object.values(c.own||{}))for(const he of [w.word,...Object.values(w.cells)])all.add(he.normalize('NFC'));
  for(const l of Lessons.lessons){
    const by=Object.fromEntries(l.stages.map(s=>[s.id,s]));
    for(const [id,a] of Object.entries(by.guided.coach_only.answers)){
      const he=a.accept[0].normalize('NFC');
      if(!he.includes(' '))assert.ok(all.has(he),l.id+' '+id+' '+he);
      for(const e of Object.keys(a.errors||{}))assert.ok(!a.accept.some(x=>letters(x)===letters(e)),l.id+' '+e);
    }
    const seen=[...by.warmup.learner.he.map(x=>x.he),...by.reading.learner.text,...by.reading.learner.questions.map(x=>x.he)];
    for(const line of seen)for(const w of line.split(/[^\u0591-\u05f2]+/))if(letters(w).length>2)assert.match(w,/[\u05b0-\u05bc]/,l.id+' '+w);
    assert.equal(by.reading.learner.text.length,by.reading.coach_only.translation.length,l.id);
  }
});
test('single-verb answers of the lesson are attested future forms',()=>{
  const all=new Set();
  for(const p of paradigms.values())if(p.pos==='verb')for(const [k,c] of Object.entries(p.cells))if(k.startsWith('IMPF'))all.add(c.he.normalize('NFC'));
  const l=Lessons.lessons.find(x=>x.id==='bet-tomorrow-meeting');
  const guided=l.stages.find(s=>s.id==='guided').coach_only.answers;
  for(const id of ['g1','g2','g3','g4'])for(const he of guided[id].accept)assert.ok(all.has(he.normalize('NFC')),he);
  for(const he of ['אֲאַחֵר','נַתְחִיל','תִּקְרָא','יָבִין','אֶקְנֶה','יְאַחֵר','יַתְחִילוּ','אֶתְקַשֵּׁר','נָבוֹא','תִּקְנִי','תַּעֲשֶׂה','תַּעֲשִׂי','אֶקְרָא']){
    assert.ok(all.has(he.normalize('NFC')),he);assert.ok(JSON.stringify(l).includes(he),he);
  }
});

const day='2026-12-20T00:00:00Z';
async function world(t){
  const h=await setup(t,{graph:{getAgentAccessReviewAggregates:async()=>({scheduled_total:9,due_total:7,urgent_total:6}),manualStatusMap:async()=>({})}});
  const add=async(user,key,title,{line=null,finished=false,at=day}={})=>{
    const payload={texts:[{text_key:key,title,source_meta:{},progress:{last_row_idx:line,...(finished?{finished_at:at}:{})},rows:[]}]};
    await h.run(`INSERT INTO learner_artifacts(user_id,kind,artifact_key,payload_json,updated_at,ingested_at)
      VALUES(?,'text_bundle',?,?,?,?)`,[user,key,JSON.stringify(payload),at,at]);
    await h.run(`INSERT INTO learner_artifact_meta(user_id,kind,artifact_key,title,rows_count) VALUES(?,'text_bundle',?,?,?)`,[user,key,title,40]);
  };
  const tools=createPlanTools({plans:h.plans,recommendations:{},today:createToday({studyProfile:h.profile})});
  const call=(args={},id='a',user='ua')=>tools.call({user_id:user,connection_id:id,scope:'orders'},'read_learning_plan',args,base);
  return {...h,add,call};
}

test('without a plan one call returns a ready session, only with fields this connection may see',async t=>{
  const h=await world(t);
  await h.add('ua','k1','Старый текст',{line:4});
  await h.add('ua','k2','Свежий текст',{line:11,at:'2026-12-22T00:00:00Z'});
  await h.add('ua','k3','Прочитанный',{line:30,finished:true,at:'2026-12-23T00:00:00Z'});
  await h.add('ub','k4','Чужой текст',{line:9,at:'2026-12-23T00:00:00Z'});
  await h.access('a',true);
  let r=await h.call({minutes:20});
  assert.equal(r.status,'NO_ACTIVE_PLAN');
  assert.equal(r.session.offer.kind,'lesson');
  assert.deepEqual(r.session.ready_lessons.map(x=>x.lesson),Lessons.lessons.map(l=>l.id));
  assert.equal(r.session.offer.level_unknown,true);
  assert.deepEqual(r.session.offer.start,{tool:'read_learning_plan',arguments:{offset:1}});
  assert.ok(r.session.offer.today.minutes<=20&&!r.session.offer.today.complete);
  assert.doesNotMatch(JSON.stringify(r),/текст"|Прочитанный|"due"/);
  assert.equal((await h.access('a',true,{catalog:true,progress:true})).ok,true);
  r=await h.call({minutes:20});
  assert.equal(r.session.offer.kind,'continue_material');
  assert.equal(r.session.offer.title,'Свежий текст');
  assert.equal(r.session.offer.line,12);
  assert.match(r.session.offer.url,/^https:\/\/example\.org\/library\.html\?open=plan%3Apm_[a-f0-9]{32}$/);
  assert.equal(r.session.alternatives[0].kind,'lesson');
  assert.equal(r.session.review.due,7);
  assert.doesNotMatch(JSON.stringify(r),/Чужой|k2/);
});

test('an assigned plan step stays first, level and completed lessons are respected',async t=>{
  const h=await world(t);
  await h.access('a',true);
  await h.create(spec());
  let r=await h.call();
  assert.equal(r.session.offer.kind,'plan_step');
  assert.equal(r.session.offer.title,'Step 1');
  assert.equal(r.session.alternatives[0].kind,'lesson');
  assert.equal(r.session.alternatives[0].level_unknown,undefined);
  assert.equal((await h.call({view:'program'})).session,undefined);
  assert.equal(Lessons.choose({level:'alef'}).id,'alef-nice-to-meet-you');
  assert.equal(Lessons.choose({level:'alef',done:Lessons.lessons.filter(l=>l.level==='alef').map(l=>l.id)}).level,'alef_plus');
  assert.equal(Lessons.choose({level:'bet',done:Lessons.lessons.map(l=>l.id)}),null);
  assert.equal(Lessons.choose({}).id,'bet-tomorrow-meeting');
  assert.equal(Lessons.choose({level:'alef_plus'}).level,'alef_plus');
  assert.equal(Lessons.choose({level:'alef_plus',done:Lessons.lessons.filter(l=>l.level==='alef_plus').map(l=>l.id)}).level,'bet');
  assert.equal(Lessons.choose({level:'bet',done:['bet-tomorrow-meeting']}).id,'bet-sorry-i-mixed-up');
});

test('without permission the lesson is open, the plan and the library are not',async t=>{
  const h=await world(t);
  await h.create(spec());await h.add('ua','k1','Личный текст',{line:4});
  const r=await h.call();
  assert.equal(r.error,'PLAN_ACCESS_REQUIRED');
  assert.equal(r.session.offer.kind,'lesson');
  assert.equal(r.session.review,undefined);
  assert.doesNotMatch(JSON.stringify(r),/Fixture goal|Step 1|Личный/);
  const first=await h.call({offset:1});
  assert.equal(first.status,'LESSON');
  assert.ok(first.lesson.coach_rules.length&&first.lesson.grammar[0].id.startsWith('grammar:hebrew.'));
});

test('a session follows all lesson stages and rejects a wrong position',async t=>{
  const h=await world(t);await h.access('a',true);
  let offset=1;const seen=[];
  while(offset){const r=await h.call({offset});seen.push(r.lesson.stage.id);offset=r.lesson.next_offset;}
  assert.deepEqual(seen,Lessons.lessons[0].stages.map(s=>s.id));
  assert.equal((await h.call({offset:seen.length+1})).error,'BAD_PLAN_INPUT');
  assert.equal((await h.call({offset:1,extra:true})).error,'BAD_PLAN_INPUT');
  assert.equal(lessonStage(99),null);
  // A lesson chosen from a grammar card stays chosen on the next stage.
  const card=require('../assistant/grammarTopics').read({id:'grammar:hebrew.binyan.hitpael'});
  const chosen=await h.call(card.ready_lessons[0].start.arguments);
  assert.equal(chosen.lesson.lesson_id,'bet-sorry-i-mixed-up');assert.match(chosen.instruction,/offset=2 и lesson=bet-sorry-i-mixed-up/);
  assert.equal((await h.call({lesson:'none'})).error,'BAD_PLAN_INPUT');
});

test('a failed review count does not hide the stopping place',async()=>{
  const studyProfile={read:async(_p,a)=>{
    if(a.section==='summary')throw new Error('unavailable');
    return {ok:true,allowed:{catalog:true,progress:true},items:[{title:'Текст',kind:'text',last_line:5,rows:9,finished:false,url:base+'/x'}],next_offset:null};
  }};
  const s=await createToday({studyProfile}).compose({principal:{},base,view:null,minutes:15});
  assert.equal(s.offer.kind,'continue_material');assert.equal(s.review,undefined);
});

test('a material read to its last line is not offered again',async()=>{
  const done={title:'До конца',kind:'video',last_line:1000,rows:1000,finished:false,url:base+'/done'};
  const half={title:'Середина',kind:'text',last_line:5,rows:9,finished:false,url:base+'/half'};
  const run=items=>createToday({studyProfile:{read:async(_p,a)=>a.section==='summary'?{ok:false}:
    {ok:true,allowed:{catalog:true,progress:true},items,next_offset:null}}}).compose({principal:{},base,view:null,minutes:20});
  assert.equal((await run([done,half])).offer.title,'Середина');
  assert.equal((await run([done])).offer.kind,'lesson');
});

test('usage keeps daily totals only and survives odd error values',async t=>{
  const h=await setup(t);
  await h.exec(mig('146_mentor_tool_usage'));
  const count=createToolUsage({db:h.db,now:()=>Date.parse('2026-12-24T10:00:00Z')});
  await count('read_learning_plan','ok');await count('read_learning_plan','ok');
  await count('read_learning_plan','PLAN_ACCESS_REQUIRED');await count('read_learning_plan','שלום ua@x');
  const rows=await h.all('SELECT * FROM mentor_tool_usage ORDER BY outcome');
  assert.deepEqual(rows.map(r=>[r.outcome,r.calls]),[['ERROR',1],['PLAN_ACCESS_REQUIRED',1],['ok',2]]);
  assert.deepEqual(Object.keys(rows[0]).sort(),['calls','day','outcome','tool']);
});
