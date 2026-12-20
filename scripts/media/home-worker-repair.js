'use strict';
const fs=require('node:fs/promises');
const {createReadStream}=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const exec=promisify(execFile);
const id=/^[A-Za-z0-9_-]{16,96}$/;
const video=/^[A-Za-z0-9_-]{11}$/;
const digest=/^[a-f0-9]{64}$/;
const sha=b=>createHash('sha256').update(b).digest('hex');
async function shaFile(file){const h=createHash('sha256');for await(const chunk of createReadStream(file))h.update(chunk);return h.digest('hex');}
const fail=code=>{throw Object.assign(new Error(code),{code});};

// Explicit one-job, one-request invocation. This worker does not read the ordinary
// queue, re-download audio, fall back to unchecked ASR, approve a candidate or publish.
async function stageExplicitRepair({origin,key,jobId,requestId,audio,asrRoot,
  bridge=path.join(__dirname,'playlist-studio','home-worker-preflight.py'),ytDlp='yt-dlp',
  fetchImpl=fetch,run=exec,shared=require('../../mediaqueue/homeWorkerCore')}){
  const u=new URL(origin);
  if(u.username||u.password||u.origin!==origin || (u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','localhost'].includes(u.hostname))))fail('REPAIR_ORIGIN');
  if(!id.test(jobId)||!id.test(requestId)||typeof key!=='string'||!key||!audio||!asrRoot)fail('REPAIR_INPUT');
  if(typeof shared.parsePreflightReceipt!=='function'||typeof shared.reviewedAsrBytes!=='function')fail('REPAIR_PREFLIGHT_ADAPTER_REQUIRED');
  if(!(await fs.stat(bridge).catch(()=>null))?.isFile())fail('REPAIR_PREFLIGHT_ADAPTER_REQUIRED');
  const file=path.resolve(audio),stat=await fs.lstat(file);
  if(!stat.isFile()||path.extname(file).toLowerCase()!=='.m4a')fail('REPAIR_AUDIO_NOT_FILE');
  const vid=path.basename(file).slice(0,-4);
  if(!video.test(vid))fail('REPAIR_AUDIO_NAME');
  const oldAudioSha=await shaFile(file);
  const base='/api/media-queue/worker/jobs/'+encodeURIComponent(jobId)+'/asr-repairs/'+encodeURIComponent(requestId);
  const call=async (route,options)=>{
    const res=await fetchImpl(origin+base+route,{...options,redirect:'error',
      headers:{authorization:'Bearer '+key,...options.headers},signal:AbortSignal.timeout(120000)});
    const data=await res.json().catch(()=>null);
    if(!res.ok||!data?.ok||!data.repair)fail(typeof data?.error==='string'&&/^[A-Z0-9_]+$/.test(data.error)?data.error:'REPAIR_HTTP_'+res.status);
    return data.repair;
  };
  const p=await call('/claim',{method:'POST'});
  if(p.job_id!==jobId||p.request_id!==requestId||p.status!=='requested'||p.video_id!==vid||
    p.audio_sha256!==oldAudioSha||!digest.test(p.previous_asr_sha256||'')||!id.test(p.worker_generation||''))fail('REPAIR_SOURCE_MISMATCH');
  const {stdout}=await run(shared.asrPython(asrRoot),[bridge,'--audio',file,'--video-id',vid,'--yt-dlp',ytDlp],{
    cwd:asrRoot,env:shared.asrEnv(asrRoot),windowsHide:true,timeout:45*60*1000,maxBuffer:1024*1024
  });
  const receipt=shared.parsePreflightReceipt(stdout,vid);
  if(!receipt||receipt.status!=='ready')return {status:receipt?.status||'invalid',staged:false};
  const output=shared.reviewedAsrBytes(path.dirname(file),vid,receipt);
  if(!output?.bytes||!output.attestation||sha(output.bytes)!==receipt.archive_sha256||
     await shaFile(file)!==oldAudioSha)fail('REPAIR_PREFLIGHT_UNVERIFIED');
  const proof=JSON.parse(Buffer.from(output.attestation,'base64url').toString('utf8'));
  if(proof.audio_sha256!==oldAudioSha||proof.zip_sha256!==receipt.archive_sha256||proof.video_id!==vid)fail('REPAIR_PREFLIGHT_SOURCE_MISMATCH');
  const staged=await call('/candidate',{method:'PUT',body:output.bytes,headers:{
    'content-type':'application/zip','x-lp-asr-repair-lease':p.worker_generation,'x-media-queue-preflight':output.attestation
  }});
  if(staged.status!=='staged'||staged.job_id!==jobId||staged.request_id!==requestId||staged.new_asr_sha256!==receipt.archive_sha256)fail('REPAIR_STAGE_NOT_VERIFIED');
  return {status:'staged',staged:true,job_id:jobId,request_id:requestId,candidate_asr_sha256:staged.new_asr_sha256};
}
async function main(){
  const args=process.argv.slice(2),opt=n=>{const i=args.indexOf(n);return i<0?undefined:args[i+1];};
  const push=opt('--push'),keyFile=opt('--key-file'),jobId=opt('--job'),requestId=opt('--request'),audio=opt('--audio'),asrRoot=opt('--asr-root');
  if([push,keyFile,jobId,requestId,audio,asrRoot].some(v=>!v))fail('REPAIR_USAGE');
  const key=(await fs.readFile(path.resolve(keyFile),'utf8')).trim();
  const out=await stageExplicitRepair({origin:new URL(push).origin,key,jobId,requestId,audio,asrRoot,ytDlp:opt('--yt-dlp')});
  console.log(JSON.stringify(out));
  if(!out.staged)process.exitCode=2;
}
if(require.main===module)main().catch(e=>{
  console.error(typeof e.code==='string'&&/^[A-Z0-9_]+$/.test(e.code)?e.code:'REPAIR_WORKER_FAILED');
  process.exitCode=1;
});
module.exports={stageExplicitRepair};
