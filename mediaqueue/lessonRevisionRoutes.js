'use strict';
const express=require('express');
const agentTools=require('./lessonRevisionTools');
const error=(code,status=403)=>Object.assign(new Error(code),{code,status});

function mountLessonRevisionRoutes(app,{service,requireUser,requireCsrf,editorAuth,ownerActor,limit,enabled=()=>false}){
  const ownerApi='/api/media-queue/lesson-revisions';
  const json=express.json({limit:'2mb',inflate:false});
  const wrap=fn=>async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{const result=await fn(req,res);if(!res.headersSent)res.json({ok:true,...result});}
    catch(e){if(!res.headersSent)res.status(Number(e?.status)>=400&&Number(e?.status)<500?Number(e.status):500).json({ok:false,error:Number(e?.status)>=400&&Number(e?.status)<500?e.code:'LESSON_REVISION_INTERNAL',detail:Number(e?.status)>=400&&Number(e?.status)<500?e.detail||null:null});}
  };
  const owner=fn=>wrap(async(req,res)=>{
    if(req.get('authorization'))throw error('LESSON_REVISION_DENIED');
    const auth=await requireUser(req,res);if(!auth)return;
    if(String(auth.user?.role).toLowerCase()!=='owner')throw error('LESSON_REVISION_DENIED');
    if(req.method!=='GET'){
      if(req.get('sec-fetch-site')==='cross-site'||req.get('origin')!==req.protocol+'://'+req.get('host'))throw error('LESSON_REVISION_ORIGIN');
      if(!requireCsrf(req,res,auth))return;
    }
    if(!enabled())throw error('LESSON_REVISION_DISABLED',409);
    return fn(service(),String(auth.user.id),req);
  });
  app.get(ownerApi,limit,owner((s,u,r)=>s.list(u,r.query)));
  app.post(ownerApi+'/start',limit,json,owner((s,u,r)=>s.start(u,r.body)));
  app.get(ownerApi+'/:id',limit,owner((s,u,r)=>s.detail(u,r.params.id,r.query)));
  for(const action of ['publish','reject','rollback'])app.post(ownerApi+'/:id/'+action,limit,json,owner((s,u,r)=>s[action](u,r.params.id,r.body)));
  const editorApi='/api/media-queue/editor/lesson-revisions/:method';
  // Reject a non-editor before parsing a large body. MCP uses its own authenticated
  // transport and routes its calls to the same service, never to the owner routes.
  const editor=async(req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    try{
      const who=await editorAuth().resolve(req);
      if(!who||who.via!=='bearer'||!req.get('authorization'))throw error('LESSON_REVISION_DENIED');
      if(!enabled())throw error('LESSON_REVISION_DISABLED',409);
      req.lessonRevisionActor={role:'editor',target:'editor:'+who.editor_id,user_id:String((await ownerActor()).id)};
      next();
    }catch(e){res.status(e.status||403).json({ok:false,error:e.code||'LESSON_REVISION_DENIED'});}
  };
  app.post(editorApi,limit,editor,json,wrap(async(req,res)=>{
    const result=await agentTools.call(service(),req.lessonRevisionActor,req.params.method,req.body||{});
    if(result.ok===false){res.status(result.error==='LESSON_REVISION_UNKNOWN_TOOL'?404:409).json(result);return;}
    return result;
  }));
}
module.exports={mountLessonRevisionRoutes};
