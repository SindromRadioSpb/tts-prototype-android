'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {stageExplicitRepair}=require('../scripts/media/home-worker-repair');
const sha=b=>createHash('sha256').update(b).digest('hex');
const vid='01234567890',jobId='mj_test-1234567890',requestId='repair-test-12345',generation='fixture-relay-token';
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'repair-worker-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const audio=path.join(dir,vid+'.m4a'),bridge=path.join(dir,'preflight.py');
 const a=Buffer.from('synthetic audio bytes'),bytes=Buffer.from('synthetic archive bytes');
 await fs.writeFile(audio,a);await fs.writeFile(bridge,'# fixture only, never executed');
 const proof={audio_sha256:sha(a),zip_sha256:sha(bytes),video_id:vid};
 const out={bytes,attestation:Buffer.from(JSON.stringify(proof)).toString('base64url')};
 let calls=[],runs=0,status='ready',targetSha=sha(a);
 const reply=(repair)=>({ok:true,status:200,json:async()=>({ok:true,repair})});
 const claim={job_id:jobId,request_id:requestId,status:'requested',video_id:vid,previous_asr_sha256:'a'.repeat(64),worker_generation:generation};
 const opts={audio,bridge,origin:'https://example.invalid',key:'fixture',jobId,requestId,asrRoot:dir,
   shared:{asrPython:()=> 'fixture-python',asrEnv:()=> ({}),
    parsePreflightReceipt:()=>({status,archive_sha256:sha(bytes)}),reviewedAsrBytes:()=>out},
   run:async(command,args)=>{runs++;assert.equal(command,'fixture-python');assert.deepEqual(args.slice(0,5),[bridge,'--audio',audio,'--video-id',vid]);return {stdout:'fixture'};},
   fetchImpl:async(url,opt)=>{
     calls.push([new URL(url).pathname,opt]);
     assert.equal(opt.redirect,'error');
     if(url.endsWith('/claim'))return reply({...claim,audio_sha256:targetSha});
     return reply({...claim,status:'staged',new_asr_sha256:sha(bytes)});
   }};
 return {opts,calls,out,bytes,setStatus:s=>status=s,setSha:s=>targetSha=s,runs:()=>runs};
}
test('explicit repair adapter sends only a ready candidate to the invited relay request',async t=>{
 const h=await fixture(t);
 const out=await stageExplicitRepair(h.opts);
 assert.deepEqual(out,{status:'staged',staged:true,job_id:jobId,request_id:requestId,candidate_asr_sha256:sha(h.bytes)});
 assert.equal(h.runs(),1);assert.equal(h.calls.length,2);
 assert.equal(h.calls[0][0],'/api/media-queue/worker/jobs/'+jobId+'/asr-repairs/'+requestId+'/claim');
 assert.equal(h.calls[1][0],'/api/media-queue/worker/jobs/'+jobId+'/asr-repairs/'+requestId+'/candidate');
 assert.equal(h.calls[1][1].headers['x-lp-asr-repair-lease'],generation);
 assert.equal(h.calls[1][1].headers['x-media-queue-preflight'],h.out.attestation);
 assert.deepEqual(h.calls[1][1].body,h.bytes);
});
test('repair adapter never runs inference for wrong cached source, never uploads a hold or an unverified candidate',async t=>{
 const h=await fixture(t);h.setSha('c'.repeat(64));
 await assert.rejects(stageExplicitRepair(h.opts),{code:'REPAIR_SOURCE_MISMATCH'});
 assert.equal(h.runs(),0);assert.equal(h.calls.length,1);
 h.setSha(JSON.parse(Buffer.from(h.out.attestation,'base64url')).audio_sha256);h.setStatus('review_required');
 assert.deepEqual(await stageExplicitRepair(h.opts),{status:'review_required',staged:false});
 assert.equal(h.calls.length,2);
 h.setStatus('ready');h.out.bytes=Buffer.from('not the attested bytes');
 await assert.rejects(stageExplicitRepair(h.opts),{code:'REPAIR_PREFLIGHT_UNVERIFIED'});
 assert.equal(h.calls.length,3);
});
test('before the shared preflight adapter is installed, exact repair fails closed without a network request',async t=>{
 const h=await fixture(t);
 await assert.rejects(stageExplicitRepair({...h.opts,shared:{}}),{code:'REPAIR_PREFLIGHT_ADAPTER_REQUIRED'});
 assert.equal(h.calls.length,0);
});

test('exact-repair relay consumes the actual shared preflight receipt verifier and sidecars',async t=>{
 const h=await fixture(t), shared=require('../mediaqueue/homeWorkerCore');
 assert.equal(typeof shared.parsePreflightReceipt,'function');
 assert.equal(typeof shared.reviewedAsrBytes,'function');
 const a=await fs.readFile(h.opts.audio),folder=path.dirname(h.opts.audio),name=vid+'_ASR.zip',zip=path.join(folder,name);
 const captions=Buffer.from('WEBVTT\nKind: captions\nLanguage: iw\n\n00:00:00.000 --> 00:00:01.000\nשלום\n');
 await fs.writeFile(zip,h.bytes);
 await fs.writeFile(zip+'.original.iw-orig.vtt',captions);
 await fs.writeFile(zip+'.preflight.json',JSON.stringify({schema_version:1,status:'ready',archive_sha256:sha(h.bytes),
    source_audio_sha256:sha(a),unresolved_issue_indices:[],vtt:{state:'ok',language:'iw-orig',url:'https://www.youtube.com/watch?v='+vid,sha256:sha(captions)}}));
 const receipt={schema_version:1,status:'ready',video_id:vid,archive:name,archive_sha256:sha(h.bytes),unresolved:0};
 const actual={...shared,asrPython:h.opts.shared.asrPython,asrEnv:h.opts.shared.asrEnv};
 const input={...h.opts,shared:actual,run:async()=>({stdout:'LP_ASR_PREFLIGHT '+JSON.stringify(receipt)})};
 assert.equal((await stageExplicitRepair(input)).status,'staged');
 const proof=JSON.parse(Buffer.from(h.calls[1][1].headers['x-media-queue-preflight'],'base64url'));
 assert.equal(proof.captions_sha256,sha(captions));
 await fs.appendFile(zip+'.original.iw-orig.vtt','tampered synthetic sidecar');
 await assert.rejects(stageExplicitRepair(input),{code:'REPAIR_PREFLIGHT_UNVERIFIED'});
 assert.equal(h.calls.length,3); // a new claim was read, no second upload
});
