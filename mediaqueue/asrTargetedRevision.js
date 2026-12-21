'use strict';
// Targeted archives are generated only by the server from an immutable parent and
// the scoped worker's bounded observations. Model output is not human verification.
const Zip=require('adm-zip'),crypto=require('node:crypto');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const canonical=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const digest=v=>sha(Buffer.from(canonical(v)));
const isSha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fail=detail=>{throw Object.assign(new Error('MEDIA_ASR_TARGETED_INVALID: '+detail),{code:'MEDIA_ASR_TARGETED_INVALID',detail,status:422});};
const need=(ok,detail)=>{if(!ok)fail(detail);};
const clean=s=>typeof s==='string'?s.normalize('NFC').replace(/\s+/g,' ').trim():'';
const tokens=s=>clean(s).normalize('NFD').replace(/[\u0591-\u05c7\p{Cf}]/gu,'').match(/[\p{L}\p{N}]+/gu)||[];
const int=Number.isSafeInteger, sample=s=>Math.round(s*16000), ms=s=>Math.round(s*1000);
const SCOPE_CODES=new Set(['omission','lexical','timing','duplicate','segmentation','non_speech','other']);
const ID=/^[\w-]{1,96}$/;
const profiles={
 'full-v3':{id:'ivrit-ai/whisper-large-v3-ct2',commit:'e9ed4a4a98d761b0f617d668303de2c514236c66',assets:{'model.bin':'765965efd777190f76e8b337520056f00d68e48bb99b2f95d28670b2364a02ce','config.json':'806f7e8837f03fca9aedfefc226a2bf5a3eff974402962776a5b1ef574aa8afc','tokenizer.json':'6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca','vocabulary.json':'c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1'}},
 turbo:{id:'ivrit-ai/whisper-large-v3-turbo-ct2',commit:'72ad623a37947395efcc3933132353790e5a12f5',assets:{'model.bin':'db2a2265aa012c16c7db9edda3d699c99f984efdd3f2e22a72a8ce7e9720f3a2','config.json':'c805eff43fc2a1d00d5cfa315e4b2230895f34994257c185959808a116e7c4f0','tokenizer.json':'297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd','vocabulary.json':'c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1'}}
};
function readParent(bytes,videoId,audioSha){
 const z=new Zip(bytes),entries=z.getEntries(),names=new Set();let total=0;
 for(const e of entries){need(!names.has(e.entryName)&&!e.isDirectory&&!(e.header.flags&1),'member');names.add(e.entryName);total+=e.header.size;}
 need(total<=160*1024*1024,'size');
 const get=name=>{const e=z.getEntry(name);need(e,'missing '+name);return e.getData();};
 const mb=get('manifest.json'),sb=get('raw/segments.json'),sl=get('raw/segments.jsonl'),wb=get('raw/windows.jsonl');
 const m=JSON.parse(mb),data=JSON.parse(sb),rows=Array.isArray(data)?data:data.segments;
 need(m.completed===true&&m.processing_profile==='windowed-review'&&m.audio?.sha256===audioSha&&m.pcm?.belongs_to_audio_sha256===audioSha&&m.pcm.sample_rate===16000&&m.pcm.channels===1&&m.pcm.sample_format==='float32_le'&&int(m.pcm.samples)&&m.pcm.samples>0&&m.pcm.bytes===m.pcm.samples*4&&isSha(m.pcm.sha256),'identity');
 need(m.archive_name?.match(new RegExp('^'+videoId+'_ASR(?:_[0-9]+)?\\.zip$'))&&Math.abs(m.pcm.duration_seconds-m.pcm.samples/16000)<.001,'duration');
 for(const e of entries){if(e.entryName==='manifest.json')continue;let b=e.getData(),r=m.files?.[e.entryName];need(r?.bytes===b.length&&r.sha256===sha(b),'member hash');}
 need(Array.isArray(rows)&&rows.length===m.segments&&rows.length>0&&rows.length<=12000,'rows');
 const lines=sl.toString('utf8').trim().split(/\r?\n/).map(JSON.parse);
 need(canonical(lines)===canonical(rows),'jsonl');
 for(let i=0;i<rows.length;i++){const r=rows[i];need(r&&clean(r.text)&&Number.isFinite(r.start)&&Number.isFinite(r.end)&&r.start>=0&&ms(r.end)>ms(r.start)&&sample(r.end)<=m.pcm.samples+16&&(!i||r.start>=rows[i-1].start),'parent rows');}
 const pins={parent_archive_sha256:sha(bytes),source_audio_sha256:audioSha,pcm_sha256:m.pcm.sha256,sample_count:m.pcm.samples,sample_rate:16000,parent_manifest_sha256:sha(mb),parent_segments_sha256:sha(sb),parent_segments_jsonl_sha256:sha(sl),parent_windows_sha256:sha(wb)};
 return {z,m,data,rows,pins};
}
function view(r,index){return {parent_row_index:index,text:clean(r.text),start_ms:ms(r.start),end_ms:ms(r.end),words:(r.words||[]).map(w=>({word:clean(w.word),start_ms:ms(w.start),end_ms:ms(w.end)}))};}
function listRows(parent){return parent.rows.map((r,i)=>({...view(r,i),before_row_sha256:digest(r)}));}
function validateScope(parent,scope){
 need(Array.isArray(scope)&&scope.length&&scope.length<=12,'scope');let prev=-1;
 return scope.map(s=>{need(s&&int(s.parent_row_index)&&s.parent_row_index>prev&&s.parent_row_index<parent.rows.length&&SCOPE_CODES.has(s.issue_code)&&s.before_row_sha256===digest(parent.rows[s.parent_row_index]),'scope row');prev=s.parent_row_index;return {parent_row_index:prev,before_row_sha256:s.before_row_sha256,issue_code:s.issue_code};});
}
// Same-terminal nested duplicate across adjacent raw overlapping window observations.
// Validate each provenance word against immutable local/absolute source values, then
// require the complete retained utterance to be the lexical suffix of the wider
// second decoder observation. A repeated word elsewhere is not sufficient.
function nestedRawProof(parent,keep,drop){
  if(!Array.isArray(keep.words)||!Array.isArray(drop.words)||drop.words.length!==1||!keep.words.length||keep.words.length>8)return false;
  const wi=keep.source_window_index,di=drop.source_window_index;
  if(!int(wi)||!int(di)||Math.abs(wi-di)!==1)return false;
  const windows=new Map();for(const l of parent.z.readAsText('raw/windows.jsonl').trim().split(/\r?\n/)){const w=JSON.parse(l);if(windows.has(w.window_index))return false;windows.set(w.window_index,w);}
  function rowEvidence(row){
    const w=windows.get(row.source_window_index),idx=row.source_model_segment_index;
    if(!w||w.status!=='decoded'||w.selected_by_vad!==true||!int(w.context_start_sample)||!int(w.context_end_sample)||w.context_end_sample<=w.context_start_sample||!int(idx))return null;
    const a=w.model_segments_absolute?.[idx],l=w.model_segments_local?.[idx];
    if(!a||!l||!Array.isArray(a.words)||!Array.isArray(l.words)||a.words.length!==l.words.length||canonical(tokens(a.text))!==canonical(tokens(l.text))||sample(a.start)!==w.context_start_sample+sample(l.start)||sample(a.end)!==w.context_start_sample+sample(l.end))return null;
    if(!Array.isArray(row.word_provenance)||row.word_provenance.length!==row.words.length)return null;
    for(let i=0;i<row.words.length;i++){
      const p=row.word_provenance[i],word=row.words[i],n=p?.model_word_index,aw=a.words[n],lw=l.words[n];
      if(!p||p.window_index!==row.source_window_index||p.model_segment_index!==idx||!int(n)||!aw||!lw||canonical(p.raw_word)!==canonical(word)||canonical(aw)!==canonical(word)||canonical(tokens(aw.word))!==canonical(tokens(lw.word))||sample(aw.start)!==w.context_start_sample+sample(lw.start)||sample(aw.end)!==w.context_start_sample+sample(lw.end)||sample(aw.end)<=sample(aw.start))return null;
    }
    return {a,l,w};
  }
  const k=rowEvidence(keep),d=rowEvidence(drop);if(!k||!d)return false;
  const kt=tokens(keep.text),dt=tokens(drop.text),kw=keep.words.at(-1),dw=drop.words[0],all=tokens(d.a.text);
  if(kt.length<2||dt.length!==1||canonical(tokens(k.a.text))!==canonical(kt)||canonical(all.slice(-kt.length))!==canonical(kt)||canonical(tokens(kw.word))!==canonical(dt)||canonical(tokens(dw.word))!==canonical(dt))return false;
  if(sample(k.a.start)!==sample(keep.start)||sample(k.a.end)!==sample(keep.end)||sample(d.a.end)!==sample(drop.end)||sample(drop.start)!==sample(dw.start)||sample(drop.end)!==sample(dw.end)||sample(kw.start)>sample(dw.start)||sample(kw.end)!==sample(dw.end)||sample(dw.end)-sample(dw.start)<1600)return false;
  const last=d.a.words.at(-1),dropProv=drop.word_provenance[0];if(dropProv.model_word_index!==d.a.words.length-1||canonical(last)!==canonical(dw))return false;
  // Require preceding matching lexical word to occupy the same physical occurrence.
  const priorK=keep.words.at(-2),priorD=d.a.words.slice(0,-1).filter(x=>tokens(x.word).length).at(-1);
  return !!priorD&&canonical(tokens(priorK.word))===canonical(tokens(priorD.word))&&sample(priorK.start)===sample(priorD.start)&&Math.abs(sample(priorK.end)-sample(priorD.end))<=1600&&sample(priorD.end)<=sample(dw.start);
}
function project(parent,videoId,scope,e){
 validateScope(parent,scope);
 need(e&&e.schema==='lp-targeted-asr-evidence-v1'&&e.video_id===videoId&&Buffer.byteLength(JSON.stringify(e))<=2*1024*1024,'envelope');
 for(const [k,v] of Object.entries(parent.pins))need(e[k]===v,'pin '+k);
 need(Array.isArray(e.observations)&&e.observations.length<=24&&Array.isArray(e.operations)&&e.operations.length&&e.operations.length<=6,'limits');
 const obs=new Map();let covered=0;const spans=[];
 for(const o of e.observations){
  const p=profiles[o?.method];need(p&&typeof o.id==='string'&&ID.test(o.id)&&!obs.has(o.id)&&o.model?.id===p.id&&o.model.commit===p.commit&&o.model.compute==='float16'&&canonical(o.asset_sha256)===canonical(p.assets)&&isSha(o.clip_sha256),'observation model');
  need(int(o.window_start_sample)&&int(o.window_end_sample)&&o.window_start_sample>=0&&o.window_end_sample>o.window_start_sample&&o.window_end_sample<=parent.pins.sample_count&&o.window_end_sample-o.window_start_sample<=60*16000,'observation window');
  spans.push([o.window_start_sample,o.window_end_sample]);covered+=o.window_end_sample-o.window_start_sample;need(covered<=240*16000,'scope duration');
  need(typeof o.raw_payload_json==='string'&&sha(Buffer.from(o.raw_payload_json))===o.raw_sha256,'raw observation hash');
  let raw;try{raw=JSON.parse(o.raw_payload_json);}catch{fail('raw parse');}
  need(Array.isArray(raw.segments)&&raw.segments.length<=100,'observation segments');
  const rows=raw.segments.map(s=>{
   need(s&&clean(s.text)&&Buffer.byteLength(s.text)<=8000&&Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.start>=0&&sample(s.end)>sample(s.start)&&sample(s.end)<=o.window_end_sample-o.window_start_sample,'observed segment');
   const start=(o.window_start_sample+sample(s.start))/16000,end=(o.window_start_sample+sample(s.end))/16000;
   let words=[],last=sample(s.start),good=Array.isArray(s.words)&&s.words.length>0&&s.words.length<=400;
   if(good){for(const w of s.words){if(!w||!clean(w.word)||!Number.isFinite(w.start)||!Number.isFinite(w.end)||sample(w.start)<last||sample(w.end)<=sample(w.start)||sample(w.end)>sample(s.end)){good=false;break;}
    last=sample(w.end);words.push({word:w.word,start:(o.window_start_sample+sample(w.start))/16000,end:(o.window_start_sample+sample(w.end))/16000,...(Number.isFinite(w.probability)?{probability:w.probability}:{})});}
   }
   if(!good||canonical(tokens(words.map(w=>w.word).join(' ')))!==canonical(tokens(s.text)))words=[];
   return {start,end,text:s.text,words};
  });
  obs.set(o.id,{o,rows});
 }
 let union=0,edge=-1;for(const [a,b] of spans.sort((a,b)=>a[0]-b[0])){union+=Math.max(0,b-Math.max(edge,a));edge=Math.max(edge,b);}need(union<=60*16000,'union duration');
 const scopeSet=new Set(scope.map(s=>s.parent_row_index)),scopeCodes=new Map(scope.map(s=>[s.parent_row_index,s.issue_code])),used=new Set(),changeIds=new Set(),patch=new Map(),changes=[],usedObs=new Set(),usedRefs=new Set();let allAuto=true;
 for(const op of e.operations){
  need(op&&typeof op.operation_id==='string'&&ID.test(op.operation_id)&&!changeIds.has(op.operation_id)&&Array.isArray(op.source_rows)&&op.source_rows.length&&op.source_rows.length<=8&&Array.isArray(op.replacement)&&op.replacement.length<=8&&Array.isArray(op.evidence_refs)&&op.evidence_refs.length&&op.evidence_refs.length<=12,'operation');changeIds.add(op.operation_id);
  const ix=op.source_rows;need(ix.every((n,i)=>scopeSet.has(n)&&!used.has(n)&&(!i||n===ix[i-1]+1)),'operation scope');ix.forEach(n=>used.add(n));
  const codes={dedup:['duplicate'],drop:['non_speech'],insert:['omission'],replace:['lexical','timing'],merge:['segmentation'],split:['segmentation']};
  need(codes[op.kind]&&ix.every(i=>codes[op.kind].includes(scopeCodes.get(i))||scopeCodes.get(i)==='other'),'operation not authorized by issue code');
  const first=ix[0],last=ix.at(-1),before=ix.map(i=>parent.rows[i]);
  const refs=op.evidence_refs.map(id=>{need(obs.has(id),'evidence ref');usedObs.add(id);return obs.get(id);});
  need(new Set(op.evidence_refs).size===refs.length,'duplicate evidence');
  // Evidence must cover the disputed interval (not simply a distant occurrence).
  const start=sample(before[0].start),end=sample(before.at(-1).end);need(refs.some(x=>x.o.window_start_sample<=start&&x.o.window_end_sample>=end),'evidence coverage');
  let after=[],auto=false;
  const replace=()=>op.replacement.map(ref=>{need(ref&&op.evidence_refs.includes(ref.observation_id)&&int(ref.segment_index),'replacement ref');const key=ref.observation_id+':'+ref.segment_index;need(!usedRefs.has(key),'reused observation');usedRefs.add(key);const r=obs.get(ref.observation_id)?.rows[ref.segment_index];need(r,'segment reference');return r;});
  if(op.kind==='dedup'){
   need(ix.length===2&&ix.includes(op.retain_row)&&op.replacement.length===0,'dedup shape');
   const keep=parent.rows[op.retain_row],drop=parent.rows[ix.find(i=>i!==op.retain_row)],kt=tokens(keep.text),dt=tokens(drop.text);
   need(sample(keep.start)<=sample(drop.start)&&sample(keep.end)>=sample(drop.end)&&dt.length&&dt.length<=kt.length,'not nested');
   const matching=kt.some((_,i)=>canonical(kt.slice(i,i+dt.length))===canonical(dt));need(matching,'not same speech');
   // Only exact matching lexical duplicate with identical word intervals can be automatically treated as structural.
   const kw=keep.words||[],dw=drop.words||[];
   const exact=dw.length>0&&dw.length===dt.length&&dw.every((w,i)=>{const a=kw.find(k=>sample(k.start)===sample(w.start)&&sample(k.end)===sample(w.end));return a&&canonical(tokens(a.word))===canonical(tokens(w.word))&&sample(w.end)>sample(w.start)&&(i===0||sample(dw[i-1].end)<=sample(w.start));});
   auto=(exact&&refs.some(x=>x.rows.some(r=>sample(r.start)===sample(keep.start)&&sample(r.end)===sample(keep.end)&&canonical(tokens(r.text))===canonical(kt)))||nestedRawProof(parent,keep,drop));
   after=[keep];
  }else if(op.kind==='drop'){
   need(ix.length===1&&op.replacement.length===0&&op.classification==='no_lexical_speech','drop classification');
   need(refs.every(x=>x.rows.every(r=>sample(r.end)<=start||sample(r.start)>=end)),'observed lexical speech');
  }else if(op.kind==='insert'){
   need(ix.length===2&&op.insert_after_row===first&&op.replacement.length>=1,'insert shape');
   const ins=replace();need(ins.every(r=>sample(r.start)>=sample(before[0].end)&&sample(r.end)<=sample(before[1].start)),'insert gap');after=[before[0],...ins,before[1]];
  }else{
   need(['replace','merge','split'].includes(op.kind)&&op.replacement.length>=1,'kind');
   need(op.kind==='replace'?ix.length===1&&op.replacement.length===1:op.kind==='merge'?ix.length>=2&&op.replacement.length===1:ix.length===1&&op.replacement.length>=2,'replacement shape');after=replace();
  }
  const lower=first?sample(parent.rows[first-1].end):0,upper=last+1<parent.rows.length?sample(parent.rows[last+1].start):parent.pins.sample_count;
  need(after.every((r,i)=>sample(r.start)>=lower&&sample(r.end)<=upper&&(!i||sample(r.start)>=sample(after[i-1].end))),'neighbor overlap');
  if(op.kind!=='insert'&&op.kind!=='dedup'&&op.kind!=='drop')need(after.some(r=>sample(r.end)>start&&sample(r.start)<end),'disjoint replacement');
  need(canonical(before)!==canonical(after),'no change');patch.set(first,{last,after});allAuto=allAuto&&auto;
  changes.push({operation_id:op.operation_id,kind:op.kind,before:before.map((r,i)=>view(r,ix[i])),after:after.map(r=>view(r)),reason:typeof op.reason==='string'?op.reason.slice(0,240):op.kind,evidence_refs:op.evidence_refs,review_required:!auto});
 }
 need(used.size===scopeSet.size&&usedObs.size===obs.size,'unused scope/evidence');
 const rows=[];for(let i=0;i<parent.rows.length;i++){const p=patch.get(i);if(p){rows.push(...p.after);i=p.last;}else rows.push(parent.rows[i]);}
 need(rows.length&&rows.length<=12000,'output');
 return {rows,changes,review_gate:allAuto?'exact_duplicate':'human_audio',evidence_sha256:digest(e),observations:e.observations.map(o=>({id:o.id,method:o.method,model:o.model,window_start_sample:o.window_start_sample,window_end_sample:o.window_end_sample,raw_sha256:o.raw_sha256}))};
}
function createCandidate(parent,e,result){
 const z=new Zip(),files={};const put=(name,b)=>{b=Buffer.isBuffer(b)?b:Buffer.from(b);z.addFile(name,b);z.getEntry(name).header.time=new Date(2000,0,1);files[name]={bytes:b.length,sha256:sha(b)};};
 const rows=result.rows;const clock=(v,sep=',')=>{const n=ms(v),h=Math.floor(n/3600000),m=Math.floor(n/60000)%60,s=Math.floor(n/1000)%60;return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}${sep}${String(n%1000).padStart(3,'0')}`;};
 const parentReview=JSON.parse(parent.z.readAsText('review.json'));
 for(const en of parent.z.getEntries())if(!['manifest.json','raw/segments.json','raw/segments.jsonl','transcript.txt','transcript.srt','transcript.vtt','review.json','qc.json','report.txt','README.txt','run.log'].includes(en.entryName)||en.entryName==='raw/windows.jsonl')put(en.entryName,en.getData());
 put('raw/segments.json',JSON.stringify(Array.isArray(parent.data)?rows:{...parent.data,segments:rows}));put('raw/segments.jsonl',rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
 put('transcript.txt',rows.map(r=>clean(r.text)).join('\n')+'\n');put('transcript.srt',rows.map((r,i)=>`${i+1}\n${clock(r.start)} --> ${clock(r.end)}\n${clean(r.text)}\n`).join('\n'));
 put('transcript.vtt','WEBVTT\n\n'+rows.map(r=>`${clock(r.start,'.')} --> ${clock(r.end,'.')}\n${clean(r.text)}\n`).join('\n'));
 put('review.json',JSON.stringify({targeted_v1:{schema:'lp-targeted-asr-candidate-v1',parent_archive_sha256:parent.pins.parent_archive_sha256,evidence_sha256:result.evidence_sha256,policy:result.review_gate,accuracy_validated:false,envelope:e},parent_review:parentReview,skipped_regions:parentReview.skipped_regions||[]}));
 put('qc.json',JSON.stringify({targeted_v1:true,accuracy_validated:false,segments:rows.length}));
 put('README.txt','Server-generated targeted revision; original raw windows byte-identical. Original archive retained. Not standard preflight.\n');
 const manifest={...parent.m,accuracy_validated:false,execution_kind:'server_targeted_projection',archive_state:'targeted_candidate',timings:{},validation:{raw_json_jsonl_equal:true,projection_verified:true,whole_source_audio_verified:false},segments:rows.length,words:rows.reduce((n,r)=>n+(r.words||[]).length,0),files,targeted_v1:{parent_archive_sha256:parent.pins.parent_archive_sha256,evidence_sha256:result.evidence_sha256,policy:result.review_gate}};
 z.addFile('manifest.json',Buffer.from(JSON.stringify(manifest)));z.getEntry('manifest.json').header.time=new Date(2000,0,1);
 return z.toBuffer();
}
module.exports={readParent,listRows,validateScope,project,createCandidate,digest,canonical,sha};
