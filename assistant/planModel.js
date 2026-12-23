'use strict';
// All inputs crossing the browser / assistant boundary go through the same closed contract.
const Core = require('../public/plan/program');
const {createHash}=require('node:crypto');
const effort = ['easy','fit','hard','unrated'];
const outcomes = ['independent','hint','repeat','practised'];
const stages = ['review','practice','check'];
const limit = { goals: 12, lessons: 90, pending: 8, programBytes: 120000, maxMinutes: 180 };
const goalKeys = ['goal','profession','priority_skills','targets','level','target','topics','minutes','mode','weekdays','start','zone','locale','deadline','preferences'];
const lessonKeys = ['title','task','skill','keywords','minutes','module','source','link'];
const resultKeys = ['summary','advice','hypothesis','difficulties','next_step','effort','outcome','minutes','mode','revisit','material','link'];
const planPattern = /^lp_[0-9a-f]{32}$/;
const proposalPattern = /^lo_[0-9a-f]{32}$/;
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
function day(value){
  if(typeof value!=='string')fail('BAD_SCHEDULE',400,'start');
  try { return Core.dates(value,[0,1,2,3,4,5,6],1)[0]; } catch {fail('BAD_SCHEDULE',400,'start');}
}
function materialLink(value){
  try{return Core.materialLink(value);}catch{fail('BAD_MATERIAL_LINK');}
}
function validateLesson(x) {
  object(x,lessonKeys);
  const item={
    title:text(x.title,130,'title',true),task:text(x.task,700,'task',true),
    skill:one(x.skill,Core.skills,'skill'), keywords:values(x.keywords,8,50,'keywords'),
    source:text(x.source,160,'source'),module:text(x.module,90,'module'),link:materialLink(x.link)
  };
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
    weekdays:daysOfWeek(input.weekdays??[0,1,2,3,4,5,6]),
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
    revisit:values(input.revisit,10,80,'revisit'),material:text(input.material,180,'material'),link:materialLink(input.link)
  };
}
function checkpoint(input) {
  object(input,['stage','minutes','mode','resume','material','link','line']);
  const line=input.line;
  if(line!==undefined&&!Core.lineLink(input.link,line))fail('BAD_POSITION');
  return {...(line!==undefined?{line}:{}),stage:one(input.stage,stages,'stage'),resume:text(input.resume,400,'resume'),
    material:text(input.material,180,'material'),link:materialLink(input.link),minutes:integer(input.minutes,5,limit.maxMinutes,'minutes'),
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
    lessons:p.lessons.map(item=>Object.fromEntries(lessonKeys.filter(k=>item[k]!==undefined).map(k=>[k,item[k]])))};
}
// The public s1/s2 IDs identify a position in a revision for the MCP
// protocol. Course progress additionally needs a durable ID across reorders.
// Derive IDs locally; a model cannot supply one from another learner's plan.
function identities(planId,revision,p,previous=null) {
  const key=(type,...parts)=>type+'_'+createHash('sha256').update(JSON.stringify([planId,...parts])).digest('hex').slice(0,24);
  const content=x=>JSON.stringify(lessonKeys.map(k=>x[k]));
  const prior=previous?.program.lessons||[],used=new Set(),matches=new Map();
  const oldBody=prior.map(content),newBody=p.lessons.map(content);
  for(let i=0;i<(previous?.log.length||0);i++){used.add(i);matches.set(i,i);}
  for(const [i,body] of newBody.entries()){
    if(matches.has(i))continue;
    const index=oldBody.findIndex((b,j)=>b===body&&!used.has(j));
    if(index>=0){used.add(index);matches.set(i,index);}
  }
  for(const [i,x] of p.lessons.entries()){
    if(matches.has(i))continue;
    const byTitle=r=>r.title===x.title&&r.module===x.module;
    const before=prior.map((r,j)=>byTitle(r)&&!used.has(j)?j:-1).filter(j=>j!==-1);
    if(before.length===1&&p.lessons.filter((r,j)=>!matches.has(j)&&byTitle(r)).length===1){
      used.add(before[0]);matches.set(i,before[0]);
    }
  }
  return p.lessons.map((x,i)=>{
    const j=matches.get(i),original=previous?.identities?.[j];
    return {step_uid:original?.step_uid||key('step',revision,i),section_uid:x.module?key('section',x.module):null,
      step_revision:original?original.step_revision+Number(oldBody[j]!==newBody[i]):1};
  });
}
function makeView(row,results,now) {
  const p={profession:'',priority_skills:[],targets:{...Core.defaults},...JSON.parse(row.program_json)};
  const identity=p._identity||identities(row.id,0,p);
  delete p._identity;
  const log=results.map(r=>({...JSON.parse(r.result_json),lesson_id:r.lesson_id,at:r.completed_at,from:r.approved_from}));
  const next=p.lessons[log.length]||null;
  const state=row.state==='paused'?'paused':!p.lessons.length?'planning':next?'active':'completed';
  const checkpoint=row.checkpoint_json?JSON.parse(row.checkpoint_json):null;
  const today=Core.today(p.zone,now);
  const calibration_from=Math.min(log.length,row.calibration_from||0);
  return {id:row.id,revision:row.revision,state,calibration_from,created:row.created_at,updated:row.updated_at,from:row.approved_from,
    today,program:p,identities:identity,log,next,checkpoint,overdue:!!next&&next.date<today,
    budget:next?Core.budget(checkpoint?.minutes||next.minutes||p.minutes,checkpoint?.mode||p.mode,log.slice(calibration_from),p.targets):null};
}
module.exports={Core,PlanError,fail,object,integer,one,text,values,daysOfWeek,day,program,result,checkpoint,binding,
  materialLink,snapshot,same,guard,spec,makeView,identities,limit,planPattern,proposalPattern,effort,outcomes,stages,goalKeys,lessonKeys,resultKeys};
