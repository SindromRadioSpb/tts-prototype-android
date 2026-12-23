'use strict';

const {createEvidence}=require('./planEvidence');
const {createLearningPlans}=require('./learningPlans');
const {createRecommendations}=require('./planRecommendations');
const {createPlanTools}=require('./planTools');
const {PlanError,guard,snapshot,object,program,fail}=require('./planModel');

function mount({app,gate,limiter,selectionLimiter,json,db,origin,studyProfile,publicDirectory,guides}) {
  const recommendations=createRecommendations({publicDirectory,studyProfile});
  const measured=createEvidence({db,guides});
  const plans=createLearningPlans({db,evidence:recommendations.evidence,exercise:measured.exercise});
  const planTools=createPlanTools({plans,recommendations});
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
  app.get(api,limiter,handler(false,(user,req)=>plans.dashboard(user,{inspect:req.query.inspect,offer:req.query.offer})));
  app.post(api,limiter,json,handler(true,(user,req)=>plans.command(user,req.body)));
  app.get(api+'/review',limiter,handler(false,user=>measured.review(user)));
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
    const result=await recommendations.select(user,v,filters,origin(req));
    guard(snapshot(v),snapshot(await plans.ownerActive(user,plan)));
    return result;
  }));
  return {plans,planTools};
}
module.exports={mount};
