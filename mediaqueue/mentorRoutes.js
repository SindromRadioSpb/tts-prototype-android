'use strict';
const express=require('express');
const { tools, call }=require('./mentorTools');
const { MediaQueueError }=require('./mediaQueueRepo');
function mountMentorRoutes(app,{service,requireUser,requireCsrf,editorAuth,ownerActor,limit,uploadLimit,oauth}){
  const api='/api/mentor-archive', json=express.json({limit:'256kb'});
  const fail=(code,status=400)=>{throw new MediaQueueError('MENTOR_'+code,status);};
  const wrap=fn=>async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try {
      const data=await fn(req,res);
      if(!res.headersSent)res.json({ok:true,...data});
    }catch(e){
      if(!res.headersSent)res.status(e instanceof MediaQueueError?e.status:500).json({ok:false,error:e instanceof MediaQueueError?e.code:'MENTOR_INTERNAL',detail:e instanceof MediaQueueError?e.detail:null});
    }
  };
  const user=fn=>wrap(async(req,res)=>{
    if(req.get('authorization'))fail('DENIED',403);
    const auth=await requireUser(req,res,'account'); if(!auth)return;
    if(req.method!=='GET'){
      if(req.get('sec-fetch-site')==='cross-site'||req.get('origin')!==req.protocol+'://'+req.get('host'))fail('ORIGIN',403);
      if(!requireCsrf(req,res,auth))return;
    }
    const uid=String(auth.user.id), lib=service();
    await lib.access(uid);
    return fn(lib,uid,req,res);
  });
  const person=user_id=>({user_id,role:'user'});
  app.get(api+'/library',limit,user(async(l,u,r)=>({...await l.options(u),items:await l.catalog(person(u),r.query),...await l.overview(u)})));
  app.get(api+'/tasks',limit,user(async(l,u)=>({...await l.overview(u),targets:await l.taskOptions(u)})));
  app.post(api+'/tasks/handoff',limit,json,user((l,u,r)=>l.handoffTask(u,r.body)));
  app.get(api+'/batch/:id',limit,user(async(l,u,r)=>({...await l.detail(u,r.params.id),targets:await l.taskOptions(u)})));
  app.post(api+'/pair',limit,json,user((l,u,r)=>l.link(u,r.body.fingerprint)));
  app.post(api+'/from-queue',limit,json,user((l,u,r)=>l.fromQueue(u,r.body?.cursor)));
  app.post(api+'/revoke',limit,json,user((l,u,r)=>l.revoke(u,r.body.device_id)));
  app.post(api+'/grant',limit,json,user((l,u,r)=>l.grant(u,r.body.ids,r.body.target)));
  app.post(api+'/preview',limit,json,user((l,u,r)=>l.preview(person(u),r.body)));
  app.post(api+'/personalize',limit,json,user((l,u,r)=>l.personalize(u,r.body.batch_id)));
  app.post(api+'/start',limit,json,user((l,u,r)=>l.start(u,r.body.batch_id,r.body.rights,r.body.best_available)));
  app.post(api+'/review',limit,json,user((l,u,r)=>l.review(u,r.body.task_id,r.body.action,r.body.sha,r.body.review_token)));
  const ingress=api+'/targeted-ingress';
  app.get(ingress,limit,user(async(l,u)=>({items:await l.targetedIngress.list(u),model_reviewers:await l.targetedIngress.modelReviewers(u)})));
  app.post(ingress,limit,json,user(async(l,u,r)=>({ingress:await l.targetedIngress.request(u,r.body)})));
  app.get(ingress+'/:id',limit,user(async(l,u,r)=>({ingress:await l.targetedIngress.status(u,r.params.id)})));
  app.post(ingress+'/:id/review',limit,json,user(async(l,u,r)=>({ingress:await l.targetedIngress.review(u,r.params.id,r.body)})));
  app.post(ingress+'/:id/confirm',limit,json,user(async(l,u,r)=>({ingress:await l.targetedIngress.confirm(u,r.params.id,r.body)})));
  app.post(ingress+'/:id/cancel',limit,json,user(async(l,u,r)=>({ingress:await l.targetedIngress.cancel(u,r.params.id,r.body)})));
  app.get(api+'/zip/:id',limit,user(async(l,u,r,res)=>{
    const asset=await l.download(u,r.params.id);
    res.type('application/zip').attachment(asset.video_id+'_ASR.zip').send(asset.archive);
  }));
  // The desktop credential never authorizes any read of raw archives, orders or publication.
  const desktop=async(req,res,next)=>{
    try{
      const match=/^Bearer (lppl_[a-f0-9]{64})$/.exec(req.get('authorization')||'');
      if(!match)fail('PAIR',401);
      req.playlists=await service().device(match[1]);next();
    }catch(e){res.status(e.status||401).json({ok:false,error:e.code||'MENTOR_PAIR'});}
  };
  app.post(api+'/device/status',uploadLimit,desktop,json,wrap(async r=>({
    ...await service().receipts(r.playlists,r.body.playlist_id),
    capabilities:{handoff_operation_v1:true,...(await service().canBestAvailable?.(r.playlists.user_id)?{best_available_v1:true}:{}),...(service().targetedIngress?.enabled?{targeted_ingress_v1:true}:{})},
    ...(service().targetedIngress?.enabled?{device_id:r.playlists.device_id,targeted_ingress:await service().targetedIngress.deviceList(r.playlists,r.body.playlist_id)}:{}),
  })));
  app.post(api+'/device/handoff',uploadLimit,desktop,json,wrap(r=>service().handoff(r.playlists,r.body)));
  // Old binaries do not mount this path, so a keyed retry cannot silently
  // degrade into an unkeyed duplicate during a rolling rollback.
  app.post(api+'/device/handoff-v1',uploadLimit,desktop,json,wrap(r=>service().handoff(r.playlists,r.body,{requireOperation:true})));
  const deviceIngress=api+'/device/targeted-ingress/:id';
  app.get(deviceIngress,uploadLimit,desktop,wrap(async r=>({ingress:await service().targetedIngress.deviceStatus(r.playlists,r.params.id)})));
  app.put(deviceIngress+'/source',uploadLimit,desktop,express.raw({type:'application/zip',limit:'50mb',inflate:false}),wrap(async r=>({ingress:await service().targetedIngress.uploadSource(r.playlists,r.params.id,r.body,r.get('x-media-queue-preflight'))})));
  app.put(deviceIngress+'/evidence',uploadLimit,desktop,express.json({limit:'2mb',inflate:false}),wrap(async r=>({ingress:await service().targetedIngress.uploadEvidence(r.playlists,r.params.id,r.body)})));
  app.post(api+'/device/archive',uploadLimit,desktop,express.raw({type:'application/zip',limit:'50mb',inflate:false}),wrap(r=>{
    let meta;try{meta=JSON.parse(Buffer.from(r.get('x-lp-archive')||'','base64url').toString('utf8'));}catch{fail('SOURCE');}
    if(!meta || typeof meta!=='object')fail('SOURCE');
    return service().ingest(r.playlists,meta,r.body);
  }));
  // A model reviewer is a specifically assigned editor credential, not the
  // browser owner nor the paired device. No credentials enter the ledger.
  const modelReviewActor=async req=>{
    if(!req.get('authorization'))fail('DENIED',403);
    const who=await editorAuth().resolve(req);
    if(who?.via==='bearer')return {uid:String((await ownerActor()).id),reviewer:'editor:'+who.editor_id};
    const p=await oauth?.verifyBearer(req,{scope:'editor'});if(!p||p.scope!=='editor')fail('DENIED',403);
    return {uid:String(p.user_id),reviewer:'editor:'+require('../news/newsEditorAuth').connectionEditorId(p.connection_id)};
  };
  const modelReviewRoute=api+'/editor/targeted-review/:kind/:id';
  const requireModelReviewer=async(req,res,next)=>{try{req.modelReviewer=await modelReviewActor(req);next();}catch(e){res.set('Cache-Control','private, no-store');res.status(e instanceof MediaQueueError?e.status:403).json({ok:false,error:e instanceof MediaQueueError?e.code:'MENTOR_DENIED'});}};
  app.get(modelReviewRoute,limit,requireModelReviewer,wrap(async req=>{const a=req.modelReviewer;return {review:await service().targetedModelReview.get(req.params.kind,req.params.id,a.uid,a.reviewer)};}));
  app.post(modelReviewRoute,limit,requireModelReviewer,express.json({limit:'2mb',inflate:false}),wrap(async req=>{const a=req.modelReviewer;return {review:await service().targetedModelReview.submit(req.params.kind,req.params.id,a.uid,a.reviewer,req.body)};}));
  app.get(api+'/source/:token',limit,wrap(async(req,res)=>{
    const ed=await editorAuth().resolve(req);
    let actor;
    if(ed?.via==='bearer')actor={role:'editor',target:'editor:'+ed.editor_id,user_id:String((await ownerActor()).id)};
    else {
      const p=await oauth?.verifyBearer(req,{scope:'editor'})||await oauth?.verifyBearer(req);
      if(!p)fail('DENIED',403);
      actor=p.scope==='editor'?{role:'editor',target:'editor:'+require('../news/newsEditorAuth').connectionEditorId(p.connection_id),user_id:String(p.user_id)}:
        {role:'assistant',target:'assistant:'+p.connection_id,user_id:String(p.user_id)};
    }
    const asset=await service().redeem(actor,req.params.token);
    if(asset.editor_asr_binding){res.set('X-LP-ASR-SHA256',asset.editor_asr_binding.asrSha);res.set('X-LP-ASR-Lease',asset.editor_asr_binding.generation);}
    res.type('application/zip').attachment(asset.video_id+'_ASR.zip').send(asset.archive);
  }));
  const methods=new Set(tools(true).map(x=>x.name));
  const mentorEditorBody=async(req,res,next)=>{if(req.params.method!=='mentor_model_review_submit')return json(req,res,next);try{const who=await editorAuth().resolve(req);if(!who||who.via!=='bearer')fail('DENIED',403);req.modelSubmitEditor=who;return express.json({limit:'2mb',inflate:false})(req,res,next);}catch(e){res.status(e.status||403).json({ok:false,error:e.code||'MENTOR_DENIED'});}};
  app.post('/api/media-queue/editor/mentor/:method',limit,mentorEditorBody,wrap(async(req,res)=>{
    const who=req.modelSubmitEditor||await editorAuth().resolve(req);
    if(!who||who.via!=='bearer')fail('DENIED',403);
    if(!methods.has(req.params.method))fail('NOT_FOUND',404);
    return call(service(),{role:'editor',target:'editor:'+who.editor_id,user_id:String((await ownerActor()).id)},req.params.method,req.body||{});
  }));
}
module.exports={mountMentorRoutes};
