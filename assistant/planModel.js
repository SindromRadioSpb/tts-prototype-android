'use strict';
// All inputs crossing the browser / assistant boundary go through the same closed contract.
const Core = require('../public/plan/program');
const Lessons=require('./mentorLessons');
const Life=require('./lifeProgram');
const {createHash}=require('node:crypto');
const effort = ['easy','fit','hard','unrated'];
const outcomes = ['independent','hint','repeat','practised'];
const stages = ['review','practice','check'];
const limit = { goals: 12, lessons: 90, pending: 8, journal: 1000, programBytes: 120000, maxMinutes: 180 };
const goalKeys = ['goal','profession','priority_skills','targets','level','target','topics','minutes','mode','weekdays','long_days','long_minutes','start','zone','locale','deadline','preferences'];
const lessonKeys = ['title','task','skill','keywords','minutes','module','source','link'];
const resultKeys = ['summary','advice','hypothesis','difficulties','next_step','effort','outcome','minutes','mode','revisit','material','link','topics','ready_lesson','probes'];
const planPattern = /^lp_[0-9a-f]{32}$/;
const proposalPattern = /^lo_[0-9a-f]{32}$/;
const entryPattern = /^lj_[0-9a-f]{32}$/;
class PlanError extends Error {
  constructor(code, status=400, field) {
    super(code);this.code=code;this.status=status;this.field=field;
  }
}
function fail(...args){ throw new PlanError(...args); }
function object(x, keys) {
  if(!x || typeof x!=='object'||Array.isArray(x)||Object.getPrototypeOf(x)!==Object.prototype||
    Object.keys(x).some(k=>!keys.includes(k)))fail('BAD_PLAN_INPUT');
}
function integer(value,min,max,key) {
  if(!Number.isSafeInteger(value)||value<min||value>max)fail('BAD_PLAN_INPUT',400,key);
  return value;
}
function one(value,allowed,key) {
  if(!allowed.includes(value))fail('BAD_PLAN_INPUT',400,key);
  return value;
}
function text(value,max,key,required=false) {
  if(value===undefined&&!required)return '';
  if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))
    fail('BAD_PLAN_INPUT',400,key);
  const s=value.normalize('NFC').replace(/\s+/gu,' ').trim();
  if((required&&!s)||s.length>max)fail('BAD_PLAN_INPUT',400,key);
  return s;
}
function values(input,maxCount,maxChars,key){
  if(input===undefined)return [];
  if(!Array.isArray(input)||input.length>maxCount)fail('BAD_PLAN_INPUT',400,key);
  return [...new Set(input.map(x=>text(x,maxChars,key,true)))];
}
function daysOfWeek(days) {
  if(!Array.isArray(days)||!days.length||days.length>7)fail('BAD_PLAN_INPUT',400,'weekdays');
  return [...new Set(days.map(n=>integer(n,0,6,'weekdays')))].sort();
}
// Longer weekdays, for example the days without classes. Without them the program has no such fields.
function longDays(input){
  if(!input.long_days?.length)return {};
  return {long_days:daysOfWeek(input.long_days),long_minutes:integer(input.long_minutes,5,limit.maxMinutes,'long_minutes')};
}
// An edit that does not name the longer days keeps them. An empty list removes them together with their time.
function keepLongDays(program,input,before){
  if(input.long_days!==undefined||!before.long_days?.length)return;
  Object.assign(program,longDays({long_days:before.long_days,long_minutes:input.long_minutes??before.long_minutes}));
}
function day(value){
  if(typeof value!=='string')fail('BAD_SCHEDULE',400,'start');
  try { return Core.dates(value,[0,1,2,3,4,5,6],1)[0]; } catch {fail('BAD_SCHEDULE',400,'start');}
}
function materialLink(value){
  try{return Core.materialLink(value);}catch{fail('BAD_MATERIAL_LINK');}
}
function validateLesson(x) {
  object(x,[...lessonKeys,'step_uid']);
  if(x.step_uid!=null&&(typeof x.step_uid!=='string'||!/^step_[a-f0-9]{24}$/.test(x.step_uid)))fail('BAD_STEP_ID');
  const item={
    title:text(x.title,130,'title',true),task:text(x.task,700,'task',true),
    skill:one(x.skill,Core.skills,'skill'), keywords:values(x.keywords,8,50,'keywords'),
    source:text(x.source,160,'source'),module:text(x.module,90,'module'),link:materialLink(x.link)
  };
  if(x.step_uid!==undefined)item.step_uid=x.step_uid;
  if(x.minutes!==undefined)item.minutes=integer(x.minutes,5,limit.maxMinutes,'minutes');
  return item;
}
function targets(input){
  if(input===undefined)return {...Core.defaults};
  object(input,Core.modes);
  const result=Object.fromEntries(Core.modes.map(k=>[k,integer(input[k],50,99,'targets')]));
  if(result.comfort<=result.balanced||result.balanced<=result.challenge)fail('BAD_TARGETS');
  return result;
}
function program(input,now,approvedDeadline='') {
  object(input,[...goalKeys,'lessons']);
  const zone=text(input.zone,64,'zone')||'Asia/Jerusalem';
  let localDay;
  try {localDay=Core.today(zone,now);}catch{fail('BAD_SCHEDULE',400,'zone');}
  const p={
    goal:text(input.goal,240,'goal',true),
    profession:text(input.profession,150,'profession'),
    priority_skills:values(input.priority_skills,6,24,'priority_skills').map(x=>one(x,Core.skills,'priority_skills')),
    targets:targets(input.targets),
    level:one(input.level,Core.levels,'level'),target:one(input.target,Core.levels,'target'),
    topics:values(input.topics,10,60,'topics'),
    minutes:integer(input.minutes,5,limit.maxMinutes,'minutes'),
    mode:one(input.mode??'balanced',Core.modes,'mode'),
    weekdays:daysOfWeek(input.weekdays??[0,1,2,3,4,5,6]),...longDays(input),
    start:day(input.start===undefined?localDay:input.start),zone,
    locale:one(input.locale??'ru',Core.langs,'locale'),
    deadline:input.deadline?day(input.deadline):'',
    preferences:text(input.preferences,360,'preferences')
  };
  if(p.deadline && p.deadline<p.start&&p.deadline!==approvedDeadline)fail('BAD_SCHEDULE',400,'deadline');
  if(!Array.isArray(input.lessons))fail('BAD_PLAN_INPUT',400,'lessons');
  const count=integer(input.lessons.length,0,limit.lessons,'lessons');
  const dates=count?Core.dates(p.start,p.weekdays,count):[];
  if(count&&!dates[count-1].startsWith('20'))fail('BAD_SCHEDULE',400,'start');
  const lessons=input.lessons;
  p.lessons=lessons.map((x,i)=>({...validateLesson(x),id:'s'+(i+1),date:dates[i]}));
  if(Buffer.byteLength(JSON.stringify(p))>limit.programBytes)fail('PLAN_TOO_LARGE',413);
  return p;
}
// Topics come from the grammar map with their permanent ids. The status is the tutor's observation
// that the learner confirms, not a score.
function topics(input){
  if(input===undefined)return {};
  if(!Array.isArray(input)||input.length>6)fail('BAD_PLAN_INPUT',400,'topics');
  const list=input.map(x=>{
    object(x,['id','status','mistake']);
    const t=Lessons.topics.get(x.id);
    if(!t)fail('BAD_PLAN_INPUT',400,'topics');
    const mistake=text(x.mistake,160,'mistake');
    return {id:t.id,title:t.title_ru,title_he:t.title_he,status:one(x.status,['ok','again'],'status'),...(mistake?{mistake}:{})};
  });
  if(new Set(list.map(x=>x.id)).size!==list.length)fail('BAD_PLAN_INPUT',400,'topics');
  return list.length?{topics:list}:{};
}
function readyLesson(input){
  if(input===undefined)return {};
  object(input,['id','stage']);
  const l=Life.find(input.id);
  if(!l)fail('BAD_PLAN_INPUT',400,'ready_lesson');
  return {ready_lesson:{id:l.id,title:l.title,stage:integer(input.stage,1,l.stages.length,'ready_lesson'),of:l.stages.length}};
}
// Points of an entry check. They are compared with the learner's own earlier check and never become a level.
function probes(input){
  if(input===undefined)return {};
  object(input,Object.keys(Life.PROBES));
  const list=Object.keys(Life.PROBES).filter(k=>input[k]!==undefined);
  return list.length?{probes:Object.fromEntries(list.map(k=>[k,integer(input[k],0,Life.PROBES[k],'probes')]))}:{};
}
// A session outside a plan step. Time is optional because nobody may have measured it.
function entry(input){
  object(input,resultKeys);
  const {minutes,...rest}=result({...input,minutes:input.minutes??1,mode:input.mode??'balanced'});
  delete rest.mode;
  return {...rest,...(input.minutes!==undefined?{minutes}:{})};
}
function result(input) {
  object(input,resultKeys);
  return {
    summary:text(input.summary,800,'summary',true),
    advice:text(input.advice,560,'advice'),hypothesis:text(input.hypothesis,360,'hypothesis'),
    difficulties:values(input.difficulties,8,100,'difficulties'),next_step:text(input.next_step,400,'next_step'),
    effort:one(input.effort??'unrated',effort,'effort'),
    outcome:one(input.outcome??'practised',outcomes,'outcome'),
    minutes:integer(input.minutes,1,360,'minutes'),
    mode:one(input.mode,Core.modes,'mode'),
    revisit:values(input.revisit,10,80,'revisit'),material:text(input.material,180,'material'),link:materialLink(input.link),
    ...topics(input.topics),...readyLesson(input.ready_lesson),...probes(input.probes)
  };
}
function checkpoint(input) {
  object(input,['stage','minutes','mode','resume','material','link','line']);
  const line=input.line,link=materialLink(input.link);
  if(line!==undefined&&!Core.lineLink(link,line))fail('BAD_POSITION');
  return {...(line!==undefined?{line}:{}),stage:one(input.stage,stages,'stage'),resume:text(input.resume,400,'resume'),
    material:text(input.material,180,'material'),link,minutes:integer(input.minutes,5,limit.maxMinutes,'minutes'),
    mode:one(input.mode,Core.modes,'mode')};
}
function binding(value) {
  if(value===null)return null;
  object(value,['id','revision']);
  if(typeof value.id!=='string'||!planPattern.test(value.id))fail('BAD_PLAN_INPUT');
  return {id:value.id,revision:integer(value.revision,1,Number.MAX_SAFE_INTEGER,'revision')};
}
function snapshot(row) {
  return row?{id:row.id,revision:row.revision}:null;
}
function same(a,b) {return a===null||b===null?a===b:a.id===b.id&&a.revision===b.revision;}
function guard(a,b){if(!same(a,b))fail('PLAN_STALE',409);}
function spec(p) {
  return {...Object.fromEntries(goalKeys.map(k=>[k,p[k]])),
    lessons:p.lessons.map(item=>Object.fromEntries([...lessonKeys,'step_uid'].filter(k=>item[k]!==undefined).map(k=>[k,item[k]])))};
}
// The public s1/s2 IDs identify a position in a revision for the MCP
// protocol. Course progress additionally needs a durable ID across reorders.
// Derive IDs locally; a model cannot supply one from another learner's plan.
function identities(planId,revision,p,previous=null,restoring=null) {
  const key=(type,...parts)=>type+'_'+createHash('sha256').update(JSON.stringify([planId,...parts])).digest('hex').slice(0,24);
  const content=x=>JSON.stringify(lessonKeys.map(k=>x[k]));
  const existing=new Map(),reserved=new Set(),pointers=new Map();
  // A historical ID can be referenced only by an explicit restoration of the
  // owner's selected version. New assignments must not inherit a same-title ID.
  for(const source of [restoring,previous]){
    if(!source)continue;
    source.program.lessons.forEach((step,i)=>{
      const identity=source.identities[i];
      existing.set(identity.step_uid,{identity,content:content(step)});
    });
  }
  for(const [i,x] of p.lessons.entries()){
    if(x.step_uid==null)continue;
    if(!existing.has(x.step_uid)||reserved.has(x.step_uid))fail('BAD_STEP_ID',409);
    reserved.add(x.step_uid);pointers.set(i,x.step_uid);
  }
  return p.lessons.map((x,i)=>{
    const body=content(x);
    let uid=pointers.get(i);
    // Older clients only retain an ID on an exact, unambiguous content match.
    // The current editor explicitly marks additions with null.
    if(x.step_uid===undefined&&previous){
      const found=previous.identities.filter(e=>!reserved.has(e.step_uid)&&existing.get(e.step_uid).content===body);
      if(found.length===1){uid=found[0].step_uid;reserved.add(uid);}
    }
    const old=existing.get(uid);
    return {step_uid:uid||key('step',revision,i),section_uid:x.module?key('section',x.module):null,
      step_revision:old?old.identity.step_revision+Number(old.content!==body):1};
  });
}
function unchanged(v,p,ids){
  return goalKeys.every(k=>k==='start'&&p.lessons.length||JSON.stringify(v.program[k])===JSON.stringify(p[k]))&&
    p.lessons.length===v.program.lessons.length&&p.lessons.every((x,i)=>x.date===v.program.lessons[i].date&&
      ids[i].step_uid===v.identities[i].step_uid&&ids[i].step_revision===v.identities[i].step_revision);
}
function makeView(row,results,now) {
  const p={profession:'',priority_skills:[],targets:{...Core.defaults},...JSON.parse(row.program_json)};
  const identity=p._identity||identities(row.id,0,p);
  delete p._identity;
  p.lessons.forEach((x,i)=>{x.step_uid=identity[i].step_uid;});
  const log=results.map((r,i)=>{
    const {_checkpoint_before,...result}=JSON.parse(r.result_json);
    const planned=result.planned_minutes||p.lessons[i].minutes||p.minutes;
    p.lessons[i].minutes=planned;
    return {...result,channel:result.channel||Core.channel(p.lessons[i].skill,result.sample?.kind),
      planned_minutes:planned,lesson_id:r.lesson_id,at:r.completed_at,from:r.approved_from};
  });
  const next=p.lessons[log.length]||null;
  const state=row.state==='paused'?'paused':!p.lessons.length?'planning':next?'active':'completed';
  const checkpoint=row.checkpoint_json?JSON.parse(row.checkpoint_json):null;
  const today=Core.today(p.zone,now);
  const calibration_from=Math.min(log.length,row.calibration_from||0);
  return {id:row.id,revision:row.revision,state,calibration_from,created:row.created_at,updated:row.updated_at,from:row.approved_from,
    today,program:p,identities:identity,log,next,checkpoint,overdue:!!next&&next.date<today,
    budget:next?Core.budget(checkpoint?.minutes||next.minutes||Core.dayMinutes(p,today),checkpoint?.mode||p.mode,log.slice(calibration_from),p.targets,
      Core.channel(next.skill,checkpoint?.sample?.kind)):null};
}
module.exports={keepLongDays,Core,PlanError,fail,object,integer,one,text,values,daysOfWeek,day,program,result,entry,entryPattern,checkpoint,binding,
  materialLink,snapshot,same,guard,spec,makeView,identities,unchanged,limit,planPattern,proposalPattern,effort,outcomes,stages,goalKeys,lessonKeys,resultKeys};
