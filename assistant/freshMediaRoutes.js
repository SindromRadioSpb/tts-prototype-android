'use strict';

const BASE='/api/me/fresh-media/v1/releases';
const SCOPE='/api/me/fresh-media/v1/scope';
const PRINCIPAL_ID=/^[A-Za-z0-9._~:-]{1,200}$/;
const ID=/^fm-[a-f0-9]{32}$/;
const WRITE_PATH=/^\/api\/me\/fresh-media\/v1\/releases\/?$/i;
const HEADERS={
  'Cache-Control':'private, no-store',
  'Cross-Origin-Resource-Policy':'same-origin',
  'X-Content-Type-Options':'nosniff',
  'X-Robots-Tag':'noindex, nofollow',
  'Vary':'Cookie, Origin',
};
const response=(res,status,error)=>res.status(status).json({ok:false,error});
const statusFor={
  UNAUTHORIZED:401,CONSENT_REQUIRED:403,INVALID_RELEASE:422,SIZE_LIMIT:413,NO_GRANT_OR_QUOTA:409,
};

// Unmounted until a real producer supplies trusted evidence and the consent-purge
// sequence includes this store. No MCP, editor bearer, legacy material IDs, or audio.
function installFreshMediaRoutes(app,{store,requireUser,requireCsrf,currentGrant,canonicalOrigin,jsonParser,readLimit,writeLimit}) {
  const callables=[store?.publish,store?.read,requireUser,requireCsrf,currentGrant,canonicalOrigin,jsonParser,readLimit,writeLimit];
  if(!callables.every(f=>typeof f==='function')) throw new TypeError('Fresh media route dependencies required');

  function privateHeaders(_req,res,next) {res.set(HEADERS);return next();}
  function handle(fn) {
    return async(req,res)=>{
      try {return await fn(req,res);}
      catch (_) {if(!res.headersSent) return response(res,500,'FRESH_MEDIA_UNAVAILABLE');}
    };
  }
  async function principal(req,res,write) {
    const auth=await requireUser(req,res,'account');
    if(!auth) return null;
    if(write&&!requireCsrf(req,res,auth)) return null;
    const ownerId=auth.user.id;
    const grantId=await currentGrant(ownerId);
    if(!grantId) {response(res,403,'CONSENT_REQUIRED');return null;}
    if(typeof ownerId!=='string'||typeof grantId!=='string'||
       !PRINCIPAL_ID.test(ownerId)||!PRINCIPAL_ID.test(grantId)) {
      response(res,500,'FRESH_MEDIA_UNAVAILABLE');return null;
    }
    return {ownerId,grantId};
  }

  app.get(SCOPE,privateHeaders,readLimit,handle(async(req,res)=>{
    const owner=await principal(req,res,false);
    if(!owner)return;
    return res.json({ok:true,account_id:owner.ownerId,grant_id:owner.grantId});
  }));

  app.post(BASE,privateHeaders,writeLimit,handle(async(req,res)=>{
    const origin=req.get('origin');
    if(!origin||origin!==canonicalOrigin(req)) return response(res,403,'BAD_ORIGIN');
    if(!req.is('application/json')) return response(res,415,'JSON_REQUIRED');
    const owner=await principal(req,res,true);
    if(!owner) return;
    // Fail closed if upstream mistakenly admitted this path to its global JSON parser.
    if(req.body!==undefined) return response(res,500,'FRESH_MEDIA_PARSER_ORDER');
    const error=await new Promise(resolve=>jsonParser(req,res,err=>resolve(err||null)));
    if(error) return response(res,error.status===413?413:400,'FRESH_MEDIA_UPLOAD_INVALID');
    const result=await store.publish(owner,req.body);
    return result.ok ? res.status(result.replay?200:201).json(result)
      : response(res,statusFor[result.error]||500,statusFor[result.error]?result.error:'FRESH_MEDIA_UNAVAILABLE');
  }));
  app.get(BASE+'/:id',privateHeaders,readLimit,handle(async(req,res)=>{
    const owner=await principal(req,res,false);
    if(!owner) return;
    if(typeof req.params.id!=='string'||!ID.test(req.params.id)) return response(res,404,'RELEASE_NOT_FOUND');
    // A receiving browser captured this scope before loading the envelope.
    // Require the current cookie-authenticated scope to match; the headers
    // do not grant access and cannot select someone else's account/grant.
    if(req.get('x-lp-fresh-account')!==owner.ownerId||req.get('x-lp-fresh-grant')!==owner.grantId)
      return response(res,403,'FRESH_MEDIA_SCOPE_CHANGED');
    const result=await store.read(owner,req.params.id);
    return result ? res.json(result) : response(res,404,'RELEASE_NOT_FOUND');
  }));
}
module.exports={BASE,SCOPE,WRITE_PATH,installFreshMediaRoutes};
