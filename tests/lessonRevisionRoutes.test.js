'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {mountLessonRevisionRoutes}=require('../mediaqueue/lessonRevisionRoutes');
const tools=require('../mediaqueue/lessonRevisionTools');
const base='/api/media-queue/lesson-revisions';
const edit='/api/media-queue/editor/lesson-revisions/';
async function fixture(t,enabled=true){
  const app=express(),events=[];
  const service=new Proxy({}, {get(_,k){return async(...a)=>{events.push([k,...a]);return {marker:k};};}});
  const requireUser=async(req,res)=>{let role=req.get('x-test-role');if(!role){res.status(401).json({ok:false});return null;}return {user:{id:'owner',role}};};
  const requireCsrf=(req,res)=>{if(req.get('x-csrf-token')==='safe')return true;res.status(403).json({ok:false});return false;};
  const editorAuth=()=>({resolve:async req=>req.get('authorization')==='Bearer fixture'?{via:'bearer',editor_id:'neutral'}:null});
  mountLessonRevisionRoutes(app,{service:()=>service,requireUser,requireCsrf,editorAuth,ownerActor:async()=>({id:'owner'}),limit:(_q,_s,n)=>n(),enabled:()=>enabled});
  const server=await new Promise(resolve=>{let s=app.listen(0,'127.0.0.1',()=>resolve(s));}); t.after(()=>new Promise(r=>server.close(r)));
  const origin='http://127.0.0.1:'+server.address().port;
  const req=(path,{method='GET',headers={},body}={})=>fetch(origin+path,{method,headers:{...headers,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const owner={'x-test-role':'owner','x-csrf-token':'safe',origin};
  return {req,owner,events};
}
test('read/start/publish owner gates, no owner session for editor',async t=>{
  const f=await fixture(t);assert.equal((await f.req(base)).status,401);
  assert.equal((await f.req(base,{headers:{'x-test-role':'learner'}})).status,403);
  assert.equal((await f.req(base,{headers:{...f.owner,authorization:'Bearer fixture'}})).status,403);
  assert.equal((await f.req(base+'/start',{method:'POST',headers:{...f.owner,origin:'https://outside.invalid'},body:{job_id:'fixture'}})).status,403);
  assert.equal((await f.req(base+'/x/publish',{method:'POST',headers:{...f.owner,'x-csrf-token':'bad'},body:{}})).status,403);
  assert.equal(f.events.length,0);
  assert.equal((await f.req(base+'/start',{method:'POST',headers:f.owner,body:{job_id:'fixture'}})).status,200);
  assert.equal((await f.req(base+'/x/publish',{method:'POST',headers:f.owner,body:{approval:true}})).status,200);
  assert.deepEqual(f.events.map(x=>x[0]),['start','publish']);
});
test('assigned editor can only list/read/stage, never approve',async t=>{
  const f=await fixture(t);assert.equal((await f.req(edit+'lesson_revision_read',{method:'POST',body:{id:'fixture'}})).status,403);
  const h={authorization:'Bearer fixture'};
  assert.equal((await f.req(edit+'lesson_revision_read',{method:'POST',headers:h,body:{id:'fixture',offset:1}})).status,200);
  assert.equal((await f.req(edit+'lesson_revision_publish',{method:'POST',headers:h,body:{id:'fixture'}})).status,404);
  assert.equal((await f.req(edit+'lesson_revision_stage',{method:'POST',headers:h,body:{id:'fixture',rows:[]}})).status,200);
  assert.deepEqual(f.events.map(x=>x[0]),['readAssigned','stage']);
  assert.deepEqual(f.events[0][1],{role:'editor',target:'editor:neutral',user_id:'owner'});
  assert.ok(tools.tools.every(x=>!/(publish|rollback|start|reject)$/.test(x.name)));
});
test('feature is gated on both owner and editor routes until continuity is ready',async t=>{
  const f=await fixture(t,false);
  assert.equal((await f.req(base,{headers:f.owner})).status,409);
  assert.equal((await f.req(edit+'lesson_revision_assignments',{method:'POST',headers:{authorization:'Bearer fixture'},body:{}})).status,409);
  assert.equal(f.events.length,0);
});
