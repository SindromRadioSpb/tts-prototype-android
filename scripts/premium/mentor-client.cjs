'use strict';
// End-to-end test adapter for a disposable local server only. No browser
// connection, bearer, redirect, or review-account credential is imported.
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const {Client,StreamableHTTPClientTransport}=require('@modelcontextprotocol/client');

async function authorize(context,base,name) {
  const origin=new URL(base);
  assert.equal(origin.hostname,'127.0.0.1');
  assert.equal(origin.origin,base);
  const redirect=base+'/fixture-callback';
  const cfg=await context.request.get(base+'/.well-known/oauth-protected-resource/mcp/assistant');
  assert.equal(cfg.status(),200);
  const resource=(await cfg.json()).resource;
  const registration=await context.request.post(base+'/assistant-oauth/register',{data:{
    client_name:name,redirect_uris:[redirect],token_endpoint_auth_method:'none'
  }});
  assert.equal(registration.status(),201);
  const {client_id}=await registration.json();
  const verifier=randomBytes(48).toString('base64url'),state=randomBytes(24).toString('hex');
  const params=new URLSearchParams({client_id,redirect_uri:redirect,state,resource,
    response_type:'code',code_challenge_method:'S256',scope:'orders',
    code_challenge:createHash('sha256').update(verifier).digest('base64url')});
  const page=await context.newPage();
  await page.route(redirect+'**',route=>route.fulfill({contentType:'text/html',body:'<title>Local callback</title>'}));
  try{
    await page.goto(base+'/assistant-oauth/authorize?'+params);
    await page.locator('#acAllow').waitFor();
    assert.ok((await page.locator('#acClient').textContent()).includes(name));
    // Study data is offered here too. These scenarios start without it: the learner takes every item off.
    await page.locator('#acStudy summary').click();
    for(const x of await page.locator('#acStudy input').all())if(await x.isEnabled())await x.uncheck();
    assert.equal(await page.locator('#acStudy li').count(),0);
    const done=page.waitForURL(redirect+'**');
    await page.locator('#acAllow').click();
    await done;
    const response=new URL(page.url());
    assert.ok(response.origin===base&&response.searchParams.get('state')===state);
    const code=response.searchParams.get('code');
    assert.ok(code);
    const exchange=async form=>{
      const res=await context.request.post(base+'/assistant-oauth/token',{form:{client_id,...form}});
      assert.equal(res.status(),200);
      const body=await res.json();
      assert.ok(body.access_token&&body.refresh_token&&body.scope==='orders');
      return body;
    };
    let tokens=await exchange({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect});
    let session;
    async function connect(){
      session=new Client({name,version:'1.0.0'},{capabilities:{}});
      const transport=new StreamableHTTPClientTransport(new URL(base+'/mcp/assistant'),{
        requestInit:{headers:{Authorization:'Bearer '+tokens.access_token}}
      });
      await session.connect(transport);
      const result=await session.listTools();
      const names=new Set(result.tools.map(x=>x.name));
      assert.equal(names.size,51);
      for(const k of ['read_learning_plan','propose_learning_plan','propose_learning_result','suggest_plan_materials'])assert.ok(names.has(k));
      assert.ok(session.getInstructions()?.includes('read_learning_plan'));
    }
    await connect();
    const call=async(name,args={})=>{
      const result=await session.callTool({name,arguments:args});
      assert.ok(result.structuredContent);
      return result.structuredContent;
    };
    const denied=await call('read_learning_plan');
    assert.equal(denied.error,'PLAN_ACCESS_REQUIRED');
    const connection=new URL(denied.settings_url).hash.match(/^#mentor=(acn_[A-Za-z0-9_-]+)$/);
    assert.ok(connection);call.id=connection[1];
    call.restart=async()=>{
      await session.close();
      tokens=await exchange({grant_type:'refresh_token',refresh_token:tokens.refresh_token});
      await connect();
    };
    call.close=()=>session.close();
    return call;
  }finally{await page.close();}
}
module.exports={authorize};
