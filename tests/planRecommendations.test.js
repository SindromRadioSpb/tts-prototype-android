'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {setup,spec,outcome}=require('./helpers/learningPlanFixture.cjs');
const {Core,snapshot}=require('../assistant/planModel');
const {subject,analyze,createRecommendations,score}=require('../assistant/planRecommendations');
const {rowGlossKey}=require('../publication/glossRowKey');
const origin='https://test.example';
const material=(n,title,extra={})=>({material_id:'pub.'+String(n).padStart(32,'0'),
  title,source:'Fixture',kind:'video',fragment_available:true,
  url:origin+'/library.html?public_corpus=media-test&public_work=w'+n,...extra});
const items=[material(1,'Work A'),material(2,'Work B'),material(3,'Work C')];
const graph={getCoverageProjection:async()=>({manual:{'שלום#noun':'known'},scheduled:[],version:'fixture'})};
const hebrew='אחת שתיים שלוש ארבע חמש שש שבע שמונה תשע עשר';
function sources(candidates=items,options={}){
  const d={
    planCandidates:async({kind,score})=>({items:candidates.filter(x=>kind==='any'||kind===x.kind).sort((a,b)=>score(b)-score(a)),unavailable:[]}),
    planEvidence:async id=>{
      const n=Number(id.split('.')[1]);
      return {rows:[{hebrew_plain:hebrew+' '+n}],total:5,duration_seconds:235,gloss:[]};
    },
    currentPlanItems:async rows=>new Set(rows.map(x=>x.material_id)),
    ...options
  };
  return d;
}
const calculate=async rows=>({status:'AVAILABLE',recorded_familiar_pct_lower_bound:({1:95,2:85,3:72,4:85})[rows[0].he.at(-1)],
  rank_eligible:true,counts:{explicit_new:1,untracked:1,unresolved:0},
  top_unknown:[{lemma:'שלום',gloss_ru:'привет',knowledge:'unmarked'},{lemma:'עבודה',gloss_ru:'работа',knowledge:'marked_new'}]});
const create=(opts={})=>createRecommendations({publicDirectory:sources(),graph,calculate,...opts});
test('mode and time affect order without inventing a proficiency result',async t=>{
  const h=await setup(t);await h.create();
  const plan=await h.load(), api=create();
  for(const [mode,name,target] of [['comfort','Work A',95],['balanced','Work B',85],['challenge','Work C',72]]){
    const r=await api.select('ua',plan,{mode,minutes:20},origin);
    assert.equal(r.items.length,3);
    assert.equal(r.items[0].title,name);
    assert.equal(r.items[0].familiar_min_pct,target);
    assert.equal(r.items[0].duration_seconds,235);
    assert.equal(r.items[0].minutes,4);
    assert.equal(r.items[0].sample_lines,1);
    assert.equal(r.items[0].total_lines,5);
    assert.equal(r.items[0].marked_new,1);
    assert.equal(r.items[0].unmarked,1);
    assert.equal(r.items[0].vocabulary[0].he,'עבודה');
    assert.equal(r.items[0].vocabulary[0].related,true);
    assert.ok(r.items[0].reasons.includes('near_target'));
    assert.ok(!JSON.stringify(r).includes(hebrew));
    const more=await api.select('ua',plan,{mode,exclude:[r.items[0].id]},origin);
    assert.equal(more.items.length,2);
    assert.notEqual(more.items[0].title,name);
  }
  assert.deepEqual(await h.load(),plan);
  assert.equal((await api.select('ua',plan,{minutes:5},origin)).items[0].reasons.includes('time_tight'),true);
  const tooLong=score({topic:{points:5},duration_seconds:1900,kind:'video'},plan,plan.budget);
  assert.ok(tooLong.reasons.includes('excerpt_only'));
  for(const input of [{mode:'guess'},{minutes:0},{kind:'practice'},{notes:'private'},{exclude:['id']}])
    await assert.rejects(api.select('ua',plan,input,origin),{code:'BAD_PLAN_INPUT'});
});
test('missing and uncertain word profiles remain distinct from measured zero',async t=>{
  const h=await setup(t);await h.create();
  const plan=await h.load();
  const empty=create({graph:{getCoverageProjection:async()=>({manual:{},scheduled:[]})}});
  const report=await empty.select('ua',plan,{},origin);
  assert.ok(report.warnings.includes('no_profile'));
  assert.ok(report.items.every(x=>x.familiar_min_pct===undefined&&x.reasons.includes('no_estimate')));
  const uncertain=create({calculate:async()=>({status:'AVAILABLE_LIMITED',rank_eligible:false,recorded_familiar_pct_lower_bound:0})});
  assert.ok((await uncertain.select('ua',plan,{},origin)).items.every(x=>x.limited&&!('familiar_min_pct'in x)));
  const zero=create({calculate:async()=>({status:'AVAILABLE',rank_eligible:true,recorded_familiar_pct_lower_bound:0})});
  assert.ok((await zero.select('ua',plan,{},origin)).items.every(x=>x.familiar_min_pct===0));
});
test('feedback is bounded by mode, recent entries and learner-reported difficulty',()=>{
  const logs=Array.from({length:8},()=>outcome({effort:'easy'}));
  assert.deepEqual(Core.calibration('balanced',logs),{mode:'balanced',samples:6,base:85,delta:-6,target:79,easy:6,hard:0});
  assert.equal(Core.calibration('comfort',logs).samples,0);
  logs.push(...Array.from({length:6},()=>outcome({effort:'hard'})));
  assert.equal(Core.calibration('balanced',logs).target,91);
  assert.equal(Core.calibration('balanced',[outcome({effort:'unrated'})]).target,85);
  for(const duration of [5,10,17,90,180]){
    const b=Core.budget(duration,'comfort',logs);
    assert.equal(b.review+b.practice+b.check,duration);
    assert.ok(Math.min(b.review,b.practice,b.check,b.terms)>0);
  }
});
test('topics, recent material, title and synonyms change the short list',async t=>{
  const h=await setup(t);
  await h.create(spec({goal:'Собеседование инженера',topics:[]}));
  const v=await h.load(),lookup=subject(v);
  assert.ok(lookup('ראיון עם מהנדס').points>lookup('Фильм').points);
  const d=sources([material(3,'Unrelated'),material(2,'סרט אחר'),material(4,'An engineering interview'),material(1,'Past')]);
  const p=create({publicDirectory:d});
  const r=await p.select('ua',v,{},origin);
  assert.equal(r.items[0].title,'An engineering interview');
  await h.finish(v,outcome({material:'An engineering interview'}));
  const next=await p.select('ua',await h.load(),{},origin);
  assert.ok(!next.items.some(x=>x.title==='An engineering interview'));
  assert.notEqual(snapshot(v).revision,(await h.load()).revision);
});
test('private content, personal word lists and stale rights do not escape during selection',async t=>{
  const h=await setup(t);
  await h.create();
  const v=await h.load();
  const row={title:'Work D',internalKey:'secret-key',kind:'video',stamp:'secret',duration_seconds:80};
  const personal={items:[row],selection:true,inspect:async()=>({rows:[{he:hebrew+' 1'}],total:1,gloss:[]}),live:async()=>true,check:async()=>true};
  let calls=0;
  const profile={active:async()=>({revision:'grant',allowed:{plan:true,words:true,progress:true}}),forPlan:async()=>{calls++;return personal;}};
  const p=create({studyProfile:profile,publicDirectory:sources(items,{currentPlanItems:async()=>new Set()})});
  assert.equal((await p.select('ua',v,{},origin,{connection:'a'})).items.length,0);
  assert.equal(calls,0);
  const r=await p.select('ua',v,{sources:'all'},origin,{connection:'a'});
  assert.equal(r.items.length,1);
  assert.equal(r.items[0].source,'personal');
  assert.equal(r.items[0].familiar_min_pct,95);
  assert.doesNotMatch(JSON.stringify(r),/secret|שלום|עבודה|אחת|internalKey|stamp/);
  personal.live=async()=>false;
  assert.equal((await p.select('ua',v,{sources:'personal'},origin)).items.length,0);
  personal.check=async()=>false;
  await assert.rejects(p.select('ua',v,{sources:'all'},origin),{code:'PLAN_ACCESS_CHANGED'});
});
test('concurrency is bounded and a failed recommendation releases the lock',async t=>{
  const h=await setup(t);await h.create();const plan=await h.load();
  let unblock; const gate=new Promise(r=>{unblock=r;});
  const p=create({calculate:async()=>{await gate;throw Error('unavailable');}});
  const running=p.select('ua',plan,{},origin);
  await assert.rejects(p.select('ua',plan,{},origin),{code:'PLAN_BUSY'});
  unblock();
  assert.ok((await running).warnings.includes('partial_analysis'));
  assert.equal((await p.select('ua',plan,{},origin)).items.length,3);
});
test('only aligned expression annotations can be shown; no free text or personal phrases leak',async()=>{
  const line={hebrew_plain:hebrew,russian:'untrusted'};
  const entry={order_index:0,key:rowGlossKey(line),mwe:[{from:0,to:1,gloss:'pair'},{from:0,to:777,gloss:'bad'}]};
  const options={projection:null,privateItem:false,match:()=>({points:0}),budget:{terms:5},calculate};
  const r=await analyze({rows:[line],total:1,gloss:[entry]},options);
  assert.equal(r.expressions.length,1);
  assert.equal(r.expressions[0].he,'אחת שתיים');
  assert.doesNotMatch(JSON.stringify(r),/untrusted|bad/);
  assert.equal((await analyze({rows:[line],total:1,gloss:[{...entry,key:'old'}]},options)).expressions.length,0);
  assert.ok(!('expressions'in await analyze({rows:[line],total:1,gloss:[entry]},{...options,privateItem:true})));
});


test('verified sample follows its confirmed material only, never an assistant assertion',async t=>{
  const h=await setup(t);await h.access();
  const v0=await h.create(),v=await h.load(),api=create();
  const {createLearningPlans}=require('../assistant/learningPlans');
  const samples=[];
  const [chosen]=(await api.select('ua',v,{},origin,{collect:x=>samples.push(x)})).items;
  await h.plans.recordSamples('ua',v0,samples);
  const plans=createLearningPlans({db:h.db,now:h.now});
  const link=chosen.link.slice(origin.length);
  const data={stage:'practice',minutes:20,mode:'balanced',link,material:chosen.title};
  assert.equal((await h.all("SELECT * FROM learning_plan_samples WHERE user_id='ub'")).length,0);
  assert.equal((await h.all('SELECT * FROM learning_plan_samples')).length,3);
  assert.doesNotMatch(JSON.stringify(await h.all('SELECT * FROM learning_plan_samples')),/Work A|שלום|public_corpus|private/);
  await assert.rejects(plans.command('ua',{action:'checkpoint',plan:v0,lesson_id:'s1',checkpoint:{...data,sample:{familiar_min_pct:100}}}),{code:'BAD_PLAN_INPUT'});
    assert.match(chosen.sample_ref,/^lm_[a-f0-9]{32}$/);
  await plans.command('ua',{action:'checkpoint',plan:v0,lesson_id:'s1',checkpoint:data,sample_ref:chosen.sample_ref});
  const current=await h.load();
  assert.equal(current.checkpoint.sample.familiar_min_pct,chosen.familiar_min_pct);
  await plans.command('ua',{action:'finish',plan:snapshot(current),lesson_id:'s1',
    result:outcome({material:chosen.title,link})});
  const saved=await h.load();
  assert.equal(saved.log[0].sample.familiar_min_pct,85);
  assert.ok(!JSON.stringify(saved.log).includes('שלום מה'));
  const chat=require('../assistant/planTools').viewForChat(saved,{view:'results'},origin);
  assert.equal(chat.results[0].sample,undefined);assert.equal(chat.last.sample,undefined);
});
test('when timing permits, a topic match beats unrelated vocabulary coverage',async t=>{
  const h=await setup(t);
  await h.create(spec({goal:'Проверка оборудования',topics:['Транспорт']}));
  const v=await h.load();
  const d=sources([material(2,'Unrelated'),material(3,'תחבורה')]);
  const r=await create({publicDirectory:d}).select('ua',v,{},origin);
  assert.equal(r.items[0].title,'תחבורה');
  await assert.rejects(create().select('ua',v,{query:' '.repeat(110)},origin),{code:'BAD_PLAN_INPUT'});
});
test('a changed permission during the comparison suppresses the entire response',async t=>{
  const h=await setup(t);await h.create();
  let revoked=false;
  const a=create({studyProfile:{active:async()=>revoked?null:{allowed:{plan:true,words:true,progress:true},revision:'ok'}},
    calculate:async rows=>{revoked=true;return calculate(rows);}});
  await assert.rejects(a.select('ua',await h.load(),{},origin,{connection:'a'}),{code:'PLAN_ACCESS_CHANGED'});
});

test('a time filter refuses partial estimates, unknown duration and clips exceeding the main activity',async t=>{
  const h=await setup(t);await h.create();const plan=await h.load();
  const pool=[
    material(1,'Partial sample',{kind:'literature'}),
    material(2,'Video without duration'),
    material(3,'Whole video'),
    material(4,'Long video')];
  const d=sources(pool,{planEvidence:async id=>{
    const n=Number(id.split('.')[1]);
    return {rows:[{hebrew_plain:hebrew+' '+n}],total:n===1?5:1,duration_seconds:n===3?60:n===4?1800:null};
  }});
  const r=await create({publicDirectory:d}).select('ua',plan,{within_time:true},origin);
  assert.deepEqual(r.items.map(i=>i.title),['Whole video']);
  const empty=await create({publicDirectory:d}).select('ua',plan,{within_time:true,exclude:[r.items[0].id]},origin);
  assert.equal(empty.items.length,0);assert.ok(empty.warnings.includes('time_filter'));
});
test('an explicit revisit allows an already confirmed material and does not hide a different source with the same title',async t=>{
  const h=await setup(t);await h.create();
  const link='/library.html?public_corpus=media-test&public_work=w2';
  await h.finish(await h.load(),outcome({link,material:'Work B'}));
  const v=await h.load(),api=create();
  assert.ok(!(await api.select('ua',v,{},origin)).items.some(i=>i.link===origin+link));
  assert.ok((await api.select('ua',v,{include_previous:true},origin)).items.some(i=>i.link===origin+link));
  const different=create({publicDirectory:sources([material(4,'Work B')])});
  assert.equal((await different.select('ua',v,{},origin)).items.length,1);
  for(const args of [{within_time:1},{include_previous:'true'}])await assert.rejects(api.select('ua',v,args,origin),{code:'BAD_PLAN_INPUT'});
});
test('lexical samples use an eligible denominator and do not report tiny numeric results',async t=>{
  const h=await setup(t);await h.create();const v=await h.load();
  const known=count=>create({calculate:async()=>({status:'AVAILABLE',rank_eligible:true,recorded_familiar_pct_lower_bound:75,
    counts:{eligible_denominator:count,familiar:count*.75},top_unknown:[]})});
  const tooFew=await known(4).select('ua',v,{},origin);
  assert.ok(tooFew.items.every(i=>i.too_short&&i.familiar_min_pct===undefined));
  const short=await known(8).select('ua',v,{},origin);
  assert.ok(short.items.every(i=>i.assessed_tokens===8&&i.familiar_tokens===6&&i.short_sample));
});

test('a long video without permission to quote it is offered as an excerpt for today, never as a whole or with its text',async t=>{
  const h=await setup(t);await h.create();const plan=await h.load();
  const snap='a'.repeat(64);
  const long=material(1,'Work A',{fragment_available:false,duration_seconds:2400,url:origin+'/library.html?public_corpus=media-test&public_work=w1&public_snapshot='+snap});
  const asked=[];
  const videoExcerpts={find:async o=>{asked.push(o);return {ok:true,items:[{title:'x',source:'y',path:'/library.html?public_corpus=media-test&public_work=w1&public_snapshot='+snap+'&at=4&to=9',
    from_line:5,to_line:10,start:'1:00',end:'4:00',seconds:180,pace:'slow',words_per_minute:90,common_words_pct:80}]};}};
  const api=create({publicDirectory:sources([long]),videoExcerpts});
  const {items:[x]}=await api.select('ua',plan,{minutes:20},origin);
  assert.deepEqual(asked,[{minutes:20,level:plan.program.level,limit:1,works:[snap]}]);
  assert.match(x.link,/&at=4&to=9$/);assert.equal(x.excerpt.path,undefined);assert.equal(x.excerpt.start,'1:00');
  assert.equal(x.minutes,3);assert.ok(x.reasons.includes('excerpt_ready'));assert.ok(!x.reasons.includes('excerpt_only'));
  assert.equal((await api.select('ua',plan,{minutes:20,within_time:true},origin)).items.length,0);
  assert.equal(Core.materialLink(new URL(x.link).pathname+new URL(x.link).search),new URL(x.link).pathname+new URL(x.link).search);
  const down=create({publicDirectory:sources([long]),videoExcerpts:{find:async()=>({ok:false})}});
  assert.ok((await down.select('ua',plan,{minutes:20},origin)).items[0].reasons.includes('excerpt_only'));
});

test('a long readable video keeps its excerpt, and its words are measured in that excerpt, not in the opening lines',async t=>{
  const h=await setup(t);await h.create();const plan=await h.load();
  const snap='a'.repeat(64),starts=[];
  const film=material(1,'Work A',{url:origin+'/library.html?public_corpus=media-test&public_work=w1&public_snapshot='+snap});
  const evidence=seconds=>async(id,_base,_entries,o)=>{starts.push(o?.start);
    return {rows:[{hebrew_plain:hebrew+(o?.start===5?' 2':' 1')}],first:o?.start||1,total:400,duration_seconds:seconds,gloss:[]};};
  let asked=0;
  const videoExcerpts={find:async()=>{asked++;return {ok:true,items:[{title:'x',source:'y',path:'/library.html?public_corpus=media-test&public_work=w1&public_snapshot='+snap+'&at=4&to=9',
    from_line:5,to_line:10,start:'1:00',end:'4:00',seconds:180}]};}};
  const {items:[x]}=await create({publicDirectory:sources([film],{planEvidence:evidence(2400)}),videoExcerpts}).select('ua',plan,{minutes:20},origin);
  assert.deepEqual(starts,[1,5]);
  assert.equal(x.familiar_min_pct,85);assert.equal(x.workload,undefined);
  assert.match(x.link,/&at=4&to=9$/);assert.ok(x.reasons.includes('excerpt_ready'));
  // A clip that fits today is taken whole.
  const {items:[y]}=await create({publicDirectory:sources([film],{planEvidence:evidence(200)}),videoExcerpts}).select('ua',plan,{minutes:20},origin);
  assert.equal(asked,1);assert.equal(y.excerpt,undefined);assert.ok(y.reasons.includes('fits'));
});
