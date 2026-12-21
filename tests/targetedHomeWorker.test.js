'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {stageTargetedRepair}=require('../scripts/media/home-worker-repair');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const c=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(c).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+c(v[k])).join(',')+'}';

async function fixture(t,{wrongScope=false,badReceipt=false,wrongParent=false}={}){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'targeted-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const vid='22IN4a3bWmc',audio=path.join(root,vid+'.m4a'),parent=path.join(root,'old.zip'),plan=path.join(root,'plan.json'),operations=path.join(root,'ops.json'),output=path.join(root,'out'),bridge=path.join(root,'bridge.py');
  await fs.mkdir(output);await fs.writeFile(audio,'fake audio fixture');await fs.writeFile(parent,'fake archive fixture');await fs.writeFile(bridge,'test bridge');
  const binding={video_id:vid,parent_archive_sha256:sha(await fs.readFile(parent)),source_audio_sha256:sha(await fs.readFile(audio)),pcm_sha256:'a'.repeat(64),sample_count:100,sample_rate:16000,parent_manifest_sha256:'b'.repeat(64),parent_segments_sha256:'c'.repeat(64),parent_segments_jsonl_sha256:'d'.repeat(64),parent_windows_sha256:'e'.repeat(64)};
  const scope=[{parent_row_index:1,before_row_sha256:'1'.repeat(64),issue_code:'test'}];
  const ops=[{operation_id:'test',kind:'replace',source_rows:[1],replacement:[],evidence_refs:['sample']}];
  await fs.writeFile(plan,JSON.stringify({schema:'lp-targeted-asr-plan-v1',binding,source_rows:scope}));await fs.writeFile(operations,JSON.stringify(ops));
  const e={schema:'lp-targeted-asr-evidence-v1',...binding,observations:[],operations:ops};const evidenceSha=sha(c(e));
  const {video_id,...parentClaim}=binding;
  const jobId='job-1234567890123456',requestId='request-1234567890123',routes=[];
  const claim={mode:'targeted_v1',job_id:jobId,request_id:requestId,status:'requested',video_id:vid,audio_sha256:binding.source_audio_sha256,previous_asr_sha256:binding.parent_archive_sha256,worker_generation:'worker-1234567890123456',scope:wrongScope?[]:scope,parent:wrongParent?{}:parentClaim};
  const fetchImpl=async(url,opts)=>{
    const route=url.split('/').pop();routes.push(route);
    if(route==='claim')return {ok:true,json:async()=>({ok:true,repair:claim})};
    assert.equal(route,'targeted-evidence');assert.equal(opts.headers['x-lp-asr-repair-lease'],claim.worker_generation);assert.equal(opts.headers['Idempotency-Key'],evidenceSha);
    return {ok:true,json:async()=>({ok:true,repair:{...claim,status:'staged',new_asr_sha256:'f'.repeat(64),evidence_sha256:evidenceSha,review_status:'review_pending'}})};
  };
  const run=async()=>{await fs.writeFile(path.join(output,'targeted-evidence.json'),JSON.stringify(e));return {stdout:'LP_ASR_TARGETED '+JSON.stringify({status:'evidence_prepared',evidence_sha256:badReceipt?'0'.repeat(64):evidenceSha})};};
  const args={origin:'https://example.invalid',key:'fixture-key',jobId,requestId,audio,parent,plan,operations,output,asrRoot:root,bridge,fetchImpl,run,shared:{asrPython:()=>'/fake/python',asrEnv:()=>({})}};
  return {args,routes};
}
test('targeted explicit worker uses only claim and evidence route; never review/standard candidate',async t=>{
  const {args,routes}=await fixture(t);const x=await stageTargetedRepair(args);assert.equal(x.staged,true);assert.equal(x.review_status,'review_pending');assert.deepEqual(routes,['claim','targeted-evidence']);
});
for(const [opt,code] of [['wrongScope','TARGETED_CLAIM_MISMATCH'],['wrongParent','TARGETED_CLAIM_MISMATCH'],['badReceipt','TARGETED_EVIDENCE_MISMATCH']]){
 test('targeted worker rejects '+opt,async t=>{const {args,routes}=await fixture(t,{[opt]:true});await assert.rejects(()=>stageTargetedRepair(args),{code});assert.deepEqual(routes,['claim']);});
}
