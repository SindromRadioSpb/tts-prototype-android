'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const express=require('express'),{createHash}=require('node:crypto');
const {install}=require('../assistant/routes');
const {setup,spec,outcome}=require('./helpers/learningPlanFixture.cjs');

async function server(t){
  const h=await setup(t);
  const app=express();
  let base;
  for(const [user,connection] of [['ua','a'],['ua','a2'],['ua','b'],['ub','c'],['ua','e']]){
    await h.run("INSERT INTO assistant_tokens(token_sha256,connection_id,user_id,kind,expires_at) VALUES(?,?,?,'access','2090-01-01T00:00:00.000Z')",
      [createHash('sha256').update(connection).digest('hex'),connection,user]);
  }
  install(app,{
    db:h.db,origin:()=>base,
    requireUser:async(req,res)=>{
      const id=req.get('x-fixture');
      if(!id){res.status(401).json({ok:false});return null;}
      return {user:{id},session:{csrf:'csrf-'+id}};
    },
    requireCsrf:(req,res,a)=>req.get('x-lp-csrf')===a.session.csrf?true:(res.status(403).json({ok:false}),false),
    artifacts:{CONSENT_KEY:'cloud_texts',REQUIRED_CONSENT_VERSION:'v2',hasConsentVersioned:async()=>({ok:false})},
    mentor:()=>({}), publicDirectory:{
      planCandidates:async()=>({items:[],unavailable:[]}),currentPlanItems:async()=>new Set()
    }
  });
  const srv=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
  t.after(()=>new Promise(r=>srv.close(r)));
  base='http://127.0.0.1:'+srv.address().port;
  async function web(user='ua',body,query='',csrf='csrf-'+user,api='/api/me/learning-plan',seen){
    const audience=seen===undefined&&body&&api==='/api/me/learning-plan'?(await h.plans.recipients(user)).audience:seen;
    const r=await fetch(base+api+query,{method:body?'POST':'GET',headers:{
      'content-type':'application/json','x-fixture':user,'x-lp-csrf':csrf,...(audience?{'X-LP-Plan-Audience':audience}:{})},body:body?JSON.stringify(body):undefined});
    assert.match(r.headers.get('cache-control'),/no-store/);
    return {status:r.status,...await r.json()};
  }
  async function rpc(connection,name,args={}){
    const r=await fetch(base+'/mcp/assistant',{method:'POST',headers:{authorization:'Bearer '+connection,
      accept:'application/json, text/event-stream','content-type':'application/json','mcp-protocol-version':'2025-11-25'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:name?'tools/call':'tools/list',params:name?{name,arguments:args}:{}})});
    if(r.status!==200)return {status:r.status};
    const raw=await r.text(),data=raw.startsWith('event:')?raw.split(/\r?\n/).find(x=>x.startsWith('data:')).slice(5):raw;
    const obj=JSON.parse(data);
    return name?obj.result.structuredContent:obj.result.tools;
  }
  const allow=async(connection,plan=true)=>{
    const path='/api/me/assistant/study-access';
    const {expected}=(await web('ua',null,'','csrf-ua',path)).connections.find(x=>x.id===connection);
    return web('ua',{connection,expected,catalog:false,words:false,progress:false,plan},'','csrf-ua',path);
  };
  return {...h,rpc,web,allow,base};
}

test('HTTP session, CSRF, cross-account guards, closed command schema and private no-store responses',async t=>{
  const h=await server(t);
  assert.equal((await h.web('')).status,401);
  assert.equal((await h.web('ua',{action:'create',current:null,program:spec()},'','missing')).status,403);
  assert.equal((await h.web('ua',{action:'create',current:null,program:spec(),user:'ub'})).status,400);
  assert.equal((await h.web()).active,null);
  const preview='/api/me/learning-plan/suggestions';
  const draft={goal:'Plan',level:'alef',title:'Test',skill:'speaking'};
  const filters={minutes:15,mode:'comfort'};
  const send=data=>h.web('ua',data,'','csrf-ua',preview);
  assert.equal((await send({draft,filters})).budget.minutes,15);
  assert.equal((await send({draft,filters,plan:null})).status,400);
  assert.equal((await send({draft:{...draft,user_id:'ub'},filters})).status,400);
  assert.equal((await h.web()).items.length,0);
  const created=await h.web('ua',{action:'create',current:null,program:spec()});
  assert.ok(created.plan.id);
  const query='?inspect='+created.plan.id;
  assert.equal((await h.web('ub',null,query)).status,404);
  assert.equal((await h.web('ub',{action:'pause',plan:created.plan})).status,404);
  assert.equal((await h.web('ua',null,query)).plan.program.goal,'Fixture goal');
  assert.equal((await h.web('ua',{action:'pause',plan:created.plan})).ok,true);
  assert.equal((await h.web()).active,null);
});

test('four plan tools, verified bearer only, no editor crossover or order activity',async t=>{
  const h=await server(t);
  const list=await h.rpc('a');
  assert.equal(list.length,51);
  for(const name of ['read_learning_plan','propose_learning_plan','suggest_plan_materials','propose_learning_result']){
    const item=list.find(x=>x.name===name);
    assert.deepEqual(item.annotations,{readOnlyHint:!name.startsWith('propose'),destructiveHint:false,openWorldHint:false});
    assert.equal(item.inputSchema.additionalProperties,false);
    assert.equal((await h.rpc('e',name)).status,401);
    const denial=await h.rpc('a',name);
    assert.equal(denial.error,'PLAN_ACCESS_REQUIRED');assert.match(denial.instruction,/another LinguistPro account/);
    assert.equal(denial.settings_url,h.base+'/assistant.html?plan_access=2#mentor=a');
  }
  await h.allow('a');
  assert.equal((await h.rpc('a','read_learning_plan')).status,'NO_ACTIVE_PLAN');
  assert.equal((await h.rpc('a','read_learning_plan',{user_id:'ub'})).error,'BAD_PLAN_INPUT');
  assert.equal((await h.rpc('a','read_study_profile')).error,'STUDY_ACCESS_REQUIRED');
  assert.equal((await h.rpc('a','propose_learning_plan',{program:spec(),approve:true})).error,'BAD_PLAN_INPUT');
  assert.equal((await h.web()).offers.length,0);
});

test('new chat, new authorized assistant and plan review work end to end over HTTP',async t=>{
  const h=await server(t);
  await h.allow('a');
  const draft=await h.rpc('a','propose_learning_plan',{program:spec()});
  assert.equal(draft.status,'pending');
  const link=new URL(draft.review_url);
  assert.equal(link.origin,h.base);
  const preview=await h.web('ua',null,link.search);
  assert.equal(preview.plan,null);
  assert.equal(preview.offer.client,'ChatGPT');
  assert.equal((await h.web('ub',null,link.search)).status,404);
  const approval={action:'create',current:null,offer:preview.offer.id,program:spec()};
  assert.equal((await h.web('ua',approval)).ok,true);
  assert.equal((await h.web('ua',approval)).status,404);
  const first=await h.rpc('a','read_learning_plan',{minutes:15});
  assert.equal(first.budget.minutes,15);
  assert.equal(first.next.id,'s1');
  assert.equal((await h.rpc('a','suggest_plan_materials',{expected:first.expected})).items.length,0);
  assert.equal((await h.rpc('a2','read_learning_plan')).error,'PLAN_ACCESS_REQUIRED');
  const report=await h.rpc('a','propose_learning_result',{expected:first.expected,lesson_id:first.next.id,result:outcome({minutes:15})});
  assert.equal(report.status,'pending');
  const nextPreview=(await h.web('ua',null,new URL(report.review_url).search)).offer;
  assert.equal((await h.rpc('a','read_learning_plan')).completed,0);
  await h.web('ua',{action:'finish',plan:first.expected,lesson_id:'s1',result:nextPreview.payload.result,offer:nextPreview.id});
  await h.allow('b');
  const resumed=await h.rpc('b','read_learning_plan');
  assert.equal(resumed.next.id,'s2');
  assert.equal(resumed.last.summary,'Observation');
  assert.equal(resumed.last.minutes,15);
  assert.equal(resumed.budget.minutes,30);
  assert.equal(resumed.last.advice,'Recommendation');
  assert.equal((await h.rpc('b','read_learning_plan',{view:'program'})).program.length,3);
  assert.equal((await h.rpc('b','read_learning_plan',{view:'results'})).results.length,1);
  assert.equal((await h.rpc('b','suggest_plan_materials',{expected:first.expected})).error,'PLAN_STALE');
  assert.equal((await h.rpc('c','read_learning_plan')).error,'PLAN_ACCESS_REQUIRED');
  await h.allow('b',false);
  assert.equal((await h.rpc('b','read_learning_plan')).error,'PLAN_ACCESS_REQUIRED');
  assert.equal((await h.rpc('a','read_learning_plan')).completed,1);
  assert.equal((await h.get('SELECT count(*) AS n FROM assistant_orders')).n,0);
});

test('old forms cannot overwrite newer study grants or publish a plan without a matching audience',async t=>{
  const h=await server(t),path='/api/me/assistant/study-access';
  const grant=()=>h.web('ua',null,'','csrf-ua',path);
  const options={connection:'a',plan:true,catalog:false,words:false,progress:false};
  const base=(await h.web()).audience;
  await h.allow('a');
  const visible=(await grant()).connections.find(x=>x.id==='a');
  const write=(expected,extra={})=>h.web('ua',{...options,expected,...extra},'','csrf-ua',path);
  const save=seen=>h.web('ua',{action:'create',current:null,program:spec()},'','csrf-ua','/api/me/learning-plan',seen);
  for(const audience of [null,base]){
    const r=await save(audience);
    assert.equal(r.status,409);assert.equal(r.error,'PLAN_AUDIENCE_CHANGED');
  }
  assert.equal((await h.web()).active,null);
  assert.equal((await write(visible.expected,{plan:false})).status,200);
  assert.equal((await write(visible.expected,{words:true})).status,409);
  assert.equal((await write(undefined)).status,409);
  assert.equal((await h.rpc('a','read_learning_plan')).error,'PLAN_ACCESS_REQUIRED');
  const latest=(await h.web()).audience;
  assert.equal((await save(latest)).status,200);
});