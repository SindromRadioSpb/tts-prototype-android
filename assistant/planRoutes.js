'use strict';

const {createEvidence}=require('./planEvidence');
const {createLearningPlans}=require('./learningPlans');
const {createRecommendations}=require('./planRecommendations');
const {createPlanTools}=require('./planTools');
const {createToday}=require('./todaySession');
const {createSessionFacts,memory}=require('./studyJournal');
const Lessons=require('./mentorLessons');
const Grammar=require('./grammarTopics');
const Audio=require('./grammarAudio');
const Chapters=require('./grammarChapters');
const {createGrammarReports}=require('./grammarReports');
const Course=require('./grammarCourse');
const Life=require('./lifeProgram');
const {limit:limits,integer,PlanError,guard,snapshot,object,program,materialLink,fail}=require('./planModel');

function mount({app,gate,limiter,selectionLimiter,json,db,origin,studyProfile,publicDirectory,guides,videoExcerpts,spokenForms}) {
  const recommendations=createRecommendations({publicDirectory,studyProfile,videoExcerpts});
  const measured=createEvidence({db,guides});
  const currentPublic=async (id,link)=>{
    const base='https://linguistpro.kolosei.com';
    const items=await publicDirectory.currentPlanItems([{material_id:id,url:base+link,fragment_available:true}],base);
    return items.has(id);
  };
  const plans=createLearningPlans({db,exercise:measured.exercise,sourceDetails:studyProfile.details,currentPublic,
    sessionFacts:createSessionFacts({db,studyProfile})});
  const today=createToday({studyProfile,spokenForms});
  const planTools=createPlanTools({plans,recommendations,today});
  const api='/api/me/learning-plan';
  function handler(write,action){
    return async(req,res)=>{
      res.set('Cache-Control','private, no-store').set('Referrer-Policy','no-referrer');
      // The website also binds reads to the session it loaded. A second tab
      // changing account cannot populate the first tab with another learner's plan.
      const auth=await gate(req,res,{write:write||!!req.get('X-LP-CSRF')});
      if(!auth)return;
      try {
        const out=await action(auth.user.id,req);
        return res.json(out);
      }catch(e){
        if(!(e instanceof PlanError))throw e;
        return res.status(e.status).json({ok:false,error:e.code,...(e.field?{field:e.field}:{})});
      }
    };
  }
  app.get(api,limiter,handler(false,(user,req)=>plans.dashboard(user,{inspect:req.query.inspect,offer:req.query.offer,draft:req.query.draft,version:req.query.version})));
  app.post(api,limiter,json,handler(true,(user,req)=>plans.command(user,req.body,req.get('X-LP-Operation'),req.get('X-LP-Plan-Audience')??null)));
  app.get(api+'/today',limiter,handler(false,async(user,req)=>{
    const {minutes}=req.query;
    const time=minutes===undefined?undefined:integer(Number(minutes),5,limits.maxMinutes,'minutes');
    const {plan,journal,waiting}=await plans.ownerState(user);
    return {ok:true,...(waiting?{waiting:waiting.id}:{}),...await today.site({user,plan,minutes:time,memory:memory(plan,journal,Date.now()),brief:req.query.brief==='1'})};
  }));
  const ready=({id,level,title,title_he,goal})=>({id,level,title,title_he,goal});
  // Public study content for a session without a chat: the same cards and lessons that assistants use.
  app.get(api+'/practice',limiter,handler(false,async(user,req)=>{
    const {lesson}=req.query;
    const theme=typeof lesson==='string'&&Life.page(lesson);
    if(theme){
      const {plan,journal}=await plans.ownerState(user),adjust=Life.adjust(memory(plan,journal,Date.now()).list);
      return {ok:true,lesson:theme,adjust,hears:Life.hears(plan?.program.level,adjust)};
    }
    if(lesson!==undefined){
      const found=Lessons.lessons.find(l=>l.id===lesson);
      if(!found)fail('PRACTICE_NOT_FOUND',404);
      const {id,level,title,title_he,goal,grammar,stages}=found;
      return {ok:true,lesson:{id,level,title,title_he,goal,stages,grammar:grammar.map(Lessons.topic)}};
    }
    fail('PRACTICE_NOT_FOUND',404);
  }));
  // The whole list with the learner's own place in it. Levels go from the simplest, inside a level the usual order holds.
  const LEVELS=['alef','alef_plus','bet','bet_plus'];
  app.get(api+'/lessons',limiter,handler(false,async user=>{
    const {plan,journal}=await plans.ownerState(user);
    const {done,open}=memory(plan,journal,Date.now()).lessons;
    return {ok:true,lessons:[...Lessons.lessons].sort((x,y)=>LEVELS.indexOf(x.level)-LEVELS.indexOf(y.level)).map(l=>{
      const topic=Lessons.map.topics.find(x=>x.id===l.grammar[0]),state=open?.id===l.id?'open':done.includes(l.id)?'done':null;
      return {...ready(l),minutes:Lessons.total(l),topic:{id:topic.id,title:topic.title_ru,title_he:topic.title_he},state,from:state==='open'?open.next:1,of:l.stages.length};
    })};
  }));
  // The whole grammar as a plan: its stages with the learner's progress, and the program of one stage to approve.
  app.get(api+'/course',limiter,handler(false,async(user,req)=>{
    const {stage,minutes='30',from,weekdays,zone,locale,start}=req.query,reads=req.query.reads==='1';
    const time=integer(Number(minutes),5,limits.maxMinutes,'minutes'),rows=await plans.passed(user);
    if(from!==undefined&&!Course.STAGES.includes(from))fail('BAD_PLAN_INPUT',400,'from');
    const {stages,next}=Course.course({rows,from,minutes:time,reads});
    const {plan}=await plans.ownerState(user);
    const running=plan?.next&&plan.program.lessons.some(x=>Course.units(x.link).length)?plan.program.level:null;
    const out={ok:true,topics:Lessons.map.topics.length,next,running,stages:stages.map(({steps,...x})=>({...x,sessions:steps.length}))};
    if(stage===undefined)return out;
    if(!Course.STAGES.includes(stage))fail('BAD_PLAN_INPUT',400,'stage');
    const days=weekdays===undefined?undefined:String(weekdays).split(',').map(Number);
    const made=Course.program({rows,stage,minutes:time,reads,weekdays:days,zone,locale,start,now:Date.now()});
    return {...out,program:made?program(made.program,Date.now()):null,left:made?.left||0};
  }));
  // «Иврит для жизни и учёбы» with the chosen days and time. Passed days are not planned again.
  app.get(api+'/life',limiter,handler(false,async(user,req)=>{
    const {minutes='25',level='alef_plus',weekdays,long_days,long_minutes='50',zone,locale,start}=req.query;
    const days=x=>x?String(x).split(',').map(Number):[],done=Course.covered(await plans.passed(user)),{plan}=await plans.ownerState(user);
    const made=weekdays?Life.program({done,level,yael:req.query.yael==='1',minutes:Number(minutes),weekdays:days(weekdays),long_days:days(long_days),long_minutes:Number(long_minutes),zone,locale,start,now:Date.now()}):null;
    return {ok:true,...Life.progress(done),outline:Life.outline().map(x=>({...x,passed:Life.get(x.id).stages.every((_,i)=>done.has(Life.unit(x.id,i+1)))})),
      running:!!plan?.next&&plan.program.goal===Life.TITLE,program:made?program(made,Date.now()):null};
  }));
  // The grammar pages are open to everyone and hold no learner data.
  const said=he=>({he,plain:Chapters.spell(he),audio:Audio.url(he)});
  // An answer without vowel marks is right in the full spelling too.
  const asked=k=>!k.answer?k:({...k,plain:[k.answer,...(k.also||[])].map(Chapters.full),audio:Chapters.voiced(k.answer)?Audio.url(k.answer):null});
  const contents=Lessons.map.topics.map(t=>({id:t.id,level:t.level,title:t.title_ru,title_he:t.title_he,find:Grammar.words(t.id),
    lesson:Lessons.lessons.some(l=>l.grammar.includes(t.id)),parts:Chapters.chapters.get(t.id)?.parts.length||0}));
  const chapterOf=id=>{
    const c=Chapters.chapters.get(id);
    return c?{intro:c.intro_ru,parts:c.parts.map(s=>({id:s.id,level:s.level,title:s.title_ru,title_he:s.title_he,goal:s.goal_ru}))}:undefined;
  };
  const forms=v=>Object.entries(v.cells).map(([cell,he])=>({cell,label:Grammar.label(cell),he,plain:Chapters.spell(he)}));
  const listen=he=>'/speaking.html#'+new URLSearchParams({q:he.normalize('NFD').replace(/[\u0591-\u05c7]/g,'')});
  // «прошедшее, я» → «я» when the whole table is about one tense.
  const short=(label,rows)=>new Set(rows.map(r=>r.split('-')[0])).size===1?label.replace(/^[^,]+, /,''):label;
  const block=(c,b)=>b.examples?{examples:b.examples.map(x=>({...x,...said(x.he)}))}:
    b.forms?.by==='verb'?{forms:{caption:b.forms.caption_ru,columns:b.forms.rows.map(r=>({label:Grammar.label(r)})),
      rows:b.forms.verbs.map(v=>({word:c.verbs[v].word,cells:b.forms.rows.map(r=>said(c.verbs[v].cells[r]))}))}}:
    b.forms?{forms:{caption:b.forms.caption_ru,columns:b.forms.verbs.map(v=>({word:c.verbs[v].word,meaning:c.verbs[v].meaning_ru})),
      rows:b.forms.rows.map((r,i,all)=>({label:short(Grammar.label(r),all),cells:b.forms.verbs.map(v=>said(c.verbs[v].cells[r]))}))}}:
    b.verbs?{verbs:{title:b.verbs.title_ru,items:b.verbs.items.map(([v,meaning])=>({...said(c.verbs[v].word),meaning,listen:listen(Chapters.full(c.verbs[v].word))}))}}:
    b.trainer?{trainer:{cells:b.trainer.cells,verbs:Object.values(c.verbs).map(v=>({word:v.word,meaning:v.meaning_ru,forms:forms(v)}))}}:b;
  const parts=new Map([...Chapters.chapters.values()].flatMap(c=>c.parts.map((s,i)=>{
    const t=contents.find(x=>x.id===c.id),near=x=>x?{id:x.id,title:x.title_ru,title_he:x.title_he}:null;
    return [c.id+'#'+s.id,{ok:true,topic:{id:t.id,title:t.title,title_he:t.title_he,level:t.level},
      part:{...near(s),goal:s.goal_ru,number:i+1,of:c.parts.length,previous:near(c.parts[i-1]),next:near(c.parts[i+1]),body:s.body.map(b=>block(c,b)),
        tasks:s.tasks.map(k=>{
          const {verb,cell,part:from,conjugate,sort,hear,answers,...x}=Chapters.task(c,k);
          if(conjugate)return {ask_ru:x.ask_ru,grid:conjugate.cells.map((r,i,all)=>({label:short(Grammar.label(r),all),...said(answers[i]),...(/^(PERF-2mp|P-[23]mp)$/.test(r)?{also:answers[i].replace(/ם$/,'ן')}:{})})),forms:forms(c.verbs[verb])};
          if(sort)return {...x,groups:sort.groups,items:sort.items.map(([he,group])=>({...said(he),group}))};
          if(hear)return {...asked(x),hear:Audio.url(hear)};
          return {...asked(x),...(from?{from:near(c.parts.find(p=>p.id===from))}:{}),...(verb?{forms:forms(c.verbs[verb])}:{})};
        })}}];
  })));
  const pages=new Map(Lessons.map.topics.map((t,i)=>{
    const card=Grammar.read({id:t.id}),near=x=>x&&{id:x.id,title:x.title,title_he:x.title_he};
    return [t.id,{ok:true,topic:{...card.topic,number:i+1,of:contents.length,
      requires:t.requires.map(id=>near(contents.find(x=>x.id===id))),previous:near(contents[i-1])||null,next:near(contents[i+1])||null,
      examples:t.examples.map(x=>({...x,...said(x.he)})),
      forms:card.topic.forms.map(f=>({...f,table:Object.entries(f.table).map(([label,he])=>({label,...said(he)}))})),
      tasks:t.tasks.map(asked),chapter:chapterOf(t.id),
      lessons:Lessons.lessons.filter(l=>l.grammar.includes(t.id)).map(ready),sources:card.sources}}];
  }));
  app.get('/api/grammar',limiter,(req,res)=>{
    const {topic,part}=req.query;
    res.set('Cache-Control','public, max-age=300');
    if(topic===undefined)return res.json({ok:true,topics:contents});
    const page=typeof topic==='string'&&(part===undefined?pages.get(topic):typeof part==='string'&&parts.get(topic+'#'+part));
    return page?res.json(page):res.status(404).json({ok:false,error:'GRAMMAR_TOPIC_NOT_FOUND'});
  });
  // A piece of a public video for the time and level at hand. Open to everyone, like the video itself.
  app.get('/api/video-excerpts',limiter,async(req,res)=>{
    const {minutes,level,q='',skip='0'}=req.query;
    res.set('Cache-Control','no-store');
    const good=[minutes,q,skip].every(x=>typeof x==='string')&&/^\d{1,3}$/.test(minutes)&&/^\d{1,3}$/.test(skip);
    const out=!good?{ok:false,error:'BAD_EXCERPT_REQUEST'}:!videoExcerpts?{ok:false,error:'EXCERPTS_UNAVAILABLE'}:
      (({clips,...rest})=>rest)(await videoExcerpts.find({minutes:Number(minutes),level,query:q,skip:Number(skip)}));
    return res.status(out.ok?200:out.error==='BAD_EXCERPT_REQUEST'?400:503).json(out);
  });
  const reports=createGrammarReports({db,known:(topic,part)=>part?parts.has(topic+'#'+part):pages.has(topic)});
  app.post('/api/grammar/reports',selectionLimiter,json,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const out=await reports(req.body);
    return res.status(out.ok?200:out.error==='REPORTS_FULL'?429:400).json(out);
  });
  // The learner's own marks for these pages, from confirmed sessions only.
  app.get(api+'/topics',limiter,handler(false,async user=>{
    const {plan,journal}=await plans.ownerState(user);
    return {ok:true,marks:memory(plan,journal,Date.now()).topics.map(({id,status,at,mistake})=>({id,status,at,...(mistake?{mistake}:{})}))};
  }));
  app.get(api+'/facts',limiter,handler(false,async user=>({ok:true,facts:await plans.facts(user)})));
  app.get(api+'/recipients',limiter,handler(false,user=>plans.recipients(user)));
  app.get(api+'/review',limiter,handler(false,user=>measured.review(user)));
  app.post(api+'/position',limiter,json,handler(true,async(user,req)=>{
    object(req.body,['plan','link']);
    const {plan,link}=req.body;
    const v=await plans.ownerActive(user,plan);
    if(!v.next)fail('WRONG_LESSON',409);
    const point=await studyProfile.savedPosition(user,materialLink(link));
    await plans.ownerActive(user,plan);
    return {ok:true,position:point};
  }));
  app.post(api+'/exercise',limiter,json,handler(true,async(user,req)=>{
    object(req.body,['plan','link']);
    const {plan,link}=req.body;
    await plans.ownerActive(user,plan);
    const attempt=await measured.exercise(user,link);
    await plans.ownerActive(user,plan);
    return {ok:true,attempt};
  }));
  app.post(api+'/suggestions',selectionLimiter,json,handler(true,async(user,req)=>{
    object(req.body,['plan','filters','draft']);
    const {plan,filters={},draft}=req.body;
    if(draft!==undefined){
      // Owner-only preview of a single proposed step. No plan, result, or draft is written.
      if(plan!==undefined)fail('BAD_PLAN_INPUT');
      object(draft,['goal','level','topics','title','skill','keywords','profession','priority_skills','targets']);
      const name=draft.title||draft.goal;
      const p=program({goal:draft.goal||name,profession:draft.profession,priority_skills:draft.priority_skills,
        targets:draft.targets,level:draft.level,target:draft.level,topics:draft.topics,
        mode:filters?.mode,minutes:filters?.minutes,
        lessons:[{title:draft.title||String(name||'').slice(0,130),task:name,skill:draft.skill,keywords:draft.keywords}]},Date.now());
      return recommendations.select(user,{id:'draft',revision:0,program:p,next:p.lessons[0],log:[]},filters,origin(req));
    }
    const v=await plans.ownerActive(user,plan);
    const samples=[];
    const result=await recommendations.select(user,v,filters,origin(req),{collect:x=>samples.push(x)});
    if(samples.length)await plans.recordSamples(user,plan,samples);
    else guard(snapshot(v),snapshot(await plans.ownerActive(user,plan)));
    return result;
  }));
  return {plans,planTools};
}
module.exports={mount};
