'use strict';
// Only first-party pages can request these facts. They never grade a word,
// change the exercise or submit the learner's answers on their behalf.
const {createHash}=require('node:crypto');
const {dbGet}=require('../db/newsRepo');
const {materialLink}=require('./planModel');
const Evidence=require('./adaptiveEvidence');
const {fromUrl}=require('./guideWork');
const week=7*86400000;
const visibleKey=k=>typeof k==='string'&&!/^(?:at1|ft1|sent):/.test(k);
const safeWord=x=>typeof x==='string'&&x.length<=80&&/^[\u0591-\u05f4 '"-]+$/u.test(x)&&/[א-ת]/u.test(x);
function createEvidence({db,guides,graph=require('../db/learnerGraphRepo'),display=require('../db/keyingService').displayForItemKey,now=Date.now}){
  const d=()=>typeof db==='function'?db():db;
  async function exercise(user,link){
    if(!link||!guides)return null;
    const base='https://linguistpro.kolosei.com';
    const key=fromUrl(base+materialLink(link),base);
    if(!key)return null;
    const g=await guides.load(user,key);
    if(!g?.ok)return null;
    // The product keeps a cumulative solved bit per exact question revision.
    // It does not prove a correct first response, nor a correct latest response.
    const r=await dbGet(d(),`SELECT solved,updated_at FROM assistant_chapter_attempts
      WHERE user_id=? AND artifact_key=? AND exercise_hash=?`,[user,key,g.exercise]);
    if(!r||![0,1].includes(r.solved)||!Number.isFinite(Date.parse(r.updated_at)))return null;
    const stamp=createHash('sha256').update(JSON.stringify([user,key,g.exercise,r.solved,r.updated_at])).digest('hex').slice(0,32);
    return {stamp,kind:'study_guide',solved:!!r.solved,recorded_at:r.updated_at};
  }
  async function review(user){
    const at=now();
    // The graph excludes ignored/dismissed and annulled failures using the
    // current word identities. Never treat a due word as a failed exercise.
    const [projection,history,practice]=await Promise.allSettled([
      graph.getCoverageProjection(user,{nowMs:at}),
      graph.getRecentStruggles(user,{sinceMs:at-week,minFails:2,limit:20}),
      graph.getPlanPractice?.(user,{nowMs:at})
    ]);
    const p=projection.status==='fulfilled'?projection.value:null;
    const difficult=history.status==='fulfilled'?history.value.filter(x=>visibleKey(x.item_key)):null;
    const known=[],fresh=[],due=[];
    for(const [key,mark] of Object.entries(p?.manual||{})){
      if(!visibleKey(key))continue;
      if(mark==='known')known.push(key);
      if(mark==='new')fresh.push(key);
    }
    for(const r of p?.scheduled||[]){
      if(visibleKey(r.item_key)&&Number.isFinite(r.due_ms)&&r.due_ms<=at&&p.manual[r.item_key]!=='ignore')due.push(r);
    }
    due.sort((a,b)=>a.due_ms-b.due_ms);
    async function labelled(keys){
      const words=[];
      for(const key of keys.slice(0,18)){
        let word;
        try{word=await display(key);}catch{continue;}
        if(!safeWord(word)||words.includes(word))continue;
        words.push(word);
        if(words.length>=8)break;
      }
      return {count:keys.length,examples:words};
    }
    const out={ok:true,as_of:new Date(at).toISOString(),profile:null,struggles:null};
    if(p){
      out.profile={known:await labelled(known),marked_new:await labelled(fresh),due:await labelled(due.map(x=>x.item_key))};
      const observed=practice.status==='fulfilled'?practice.value:null;
      const prepared=Evidence.prepare({...p,plan_practice:observed?.practice});
      if(prepared){
        const keys=new Set([...Object.keys(p.manual),...prepared.scheduled].filter(Evidence.wordKey));
        const summary=Evidence.summarize(Array.from(keys,key=>({key,count:1})),prepared,{total:keys.size});
        if(summary)out.profile.activity={distinct:summary.distinct,practice:summary.practice,
          partial:!!observed?.partial};
      }
    }
    if(difficult)out.struggles=(await labelled(difficult.map(x=>x.item_key))).examples;
    return out;
  }
  return {exercise,review};
}
module.exports={createEvidence};
