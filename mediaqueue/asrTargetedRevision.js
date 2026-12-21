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
const only=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
const observationKeys=['id','method','model','asset_sha256','clip_sha256','window_start_sample','window_end_sample','raw_payload_json','raw_sha256','parameters'];
const profiles={
 'full-v3':{id:'ivrit-ai/whisper-large-v3-ct2',commit:'e9ed4a4a98d761b0f617d668303de2c514236c66',assets:{'model.bin':'765965efd777190f76e8b337520056f00d68e48bb99b2f95d28670b2364a02ce','config.json':'806f7e8837f03fca9aedfefc226a2bf5a3eff974402962776a5b1ef574aa8afc','tokenizer.json':'6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca','vocabulary.json':'c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1'}},
 turbo:{id:'ivrit-ai/whisper-large-v3-turbo-ct2',commit:'72ad623a37947395efcc3933132353790e5a12f5',assets:{'model.bin':'db2a2265aa012c16c7db9edda3d699c99f984efdd3f2e22a72a8ce7e9720f3a2','config.json':'c805eff43fc2a1d00d5cfa315e4b2230895f34994257c185959808a116e7c4f0','tokenizer.json':'297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd','vocabulary.json':'c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1'}}
};
const CTC_MODEL={id:'krut42/voice-gigaam-he-ctc-int8',engine:'sherpa_onnx',version:'2.0.4',compute:'int8'};
const CTC_ASSETS={'model.int8.onnx':'ddca78a9cac8eb80e0dd30fa9f099d45050d5e915f535dbc2b29b2245d83e200','tokens.txt':'9d0174ecf30074cf5fe7e05da1c4402e09f50beec816b94e4e4369e146b4c728'};
function readCtc(o,pins){
 need(only(o,observationKeys)&&typeof o.id==='string'&&ID.test(o.id)&&o.method==='gigaam-he-ctc'&&canonical(o.model)===canonical(CTC_MODEL)&&canonical(o.asset_sha256)===canonical(CTC_ASSETS)&&isSha(o.clip_sha256),'CTC model');
 need(int(o.window_start_sample)&&int(o.window_end_sample)&&o.window_start_sample>=0&&o.window_end_sample>o.window_start_sample&&o.window_end_sample<=pins.sample_count&&o.window_end_sample-o.window_start_sample<=60*16000,'CTC window');
 need(typeof o.raw_payload_json==='string'&&sha(Buffer.from(o.raw_payload_json))===o.raw_sha256,'CTC raw hash');let r;try{r=JSON.parse(o.raw_payload_json);}catch{fail('CTC JSON');}
 need(r&&typeof r.text==='string'&&Object.keys(r).length===1&&Buffer.byteLength(r.text)<=24000,'CTC text only');
 return {o,rows:[],ctc:r.text};
}
// Explicit closed list of conventional Hebrew full/defective orthographies.
// Never delete tokens, normalize names, stem, or apply edit-distance matching.
const spelling=new Map(Object.entries({'אימא':'אמא','אמא':'אמא','הכול':'הכל','הכל':'הכל','תוכנית':'תכנית','תכנית':'תכנית','ביטחון':'בטחון','בטחון':'בטחון','מייד':'מיד','מיד':'מיד','ביחד':'ביחד'}));
const normSpell=x=>spelling.get(x)||x;
function lexicalMatch(a,b,{allowSpelling=true,allowSpacing=false}={}){
 const x=tokens(a),y=tokens(b);if(canonical(x)===canonical(y))return {classification:'exact',differences:[]};
 if(allowSpelling&&x.length===y.length&&x.every((t,i)=>normSpell(t)===normSpell(y[i])))return {classification:'known_spelling',differences:x.map((t,i)=>({index:i,primary:t,ctc:y[i]})).filter(d=>d.primary!==d.ctc)};
 // CTC may coalesce Hebrew token boundaries. The entire sequence of letters
 // must match exactly; neither omission nor reordering is permitted. It is not
 // a claim that CTC supplied the segmentation, which remains primary evidence.
 const names=t=>t.join(' ').replace(/(?:^| )בוב ספוג(?= |$)/g,m=>m.replace('בוב ספוג','בובספוג')).replace(/(?:^| )סקוויד וורד(?= |$)/g,m=>m.replace('סקוויד וורד','סקווידוורד'));
 if(allowSpacing&&names(x)===names(y))return {classification:'known_name_spacing',differences:[{primary:x,ctc:y}]};
 return null;
}
function nativeIndex(parent){
 if(parent.nativeIndex)return parent.nativeIndex;
 const windows=parent.z.readAsText('raw/windows.jsonl').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse),exact=new Set(),byRef=new Map();
 for(const w of windows){if(w.status!=='decoded'||w.selected_by_vad!==true||!int(w.context_start_sample)||!int(w.context_end_sample)||w.context_start_sample<0||w.context_end_sample>parent.pins.sample_count||!Array.isArray(w.model_segments_absolute)||!Array.isArray(w.model_segments_local))continue;
  for(let i=0;i<w.model_segments_absolute.length;i++){
   const a=w.model_segments_absolute[i],l=w.model_segments_local[i];if(!a||!l||!Number.isFinite(a.start)||!Number.isFinite(a.end)||sample(a.start)!==w.context_start_sample+sample(l.start)||sample(a.end)!==w.context_start_sample+sample(l.end)||canonical(tokens(a.text))!==canonical(tokens(l.text)))continue;
   exact.add(canonical([sample(a.start),sample(a.end),tokens(a.text)]));byRef.set(w.window_index+':'+i,{w,a,l});
  }
 }
 return parent.nativeIndex={windows,exact,byRef};
}
function nativeRowProof(parent,row){
 const idx=nativeIndex(parent);if(idx.exact.has(canonical([sample(row.start),sample(row.end),tokens(row.text)])))return true;
 const ref=idx.byRef.get(row.source_window_index+':'+row.source_model_segment_index);if(!ref)return false;const {w,a,l}=ref;
 if(!Array.isArray(row.word_provenance)||!Array.isArray(row.words)||!row.words.length||row.word_provenance.length!==row.words.length||!Array.isArray(a.words)||!Array.isArray(l.words))return false;
 const ok=row.words.every((word,k)=>{const p=row.word_provenance[k],n=p?.model_word_index,aw=a.words[n],lw=l.words[n];return p&&int(n)&&p.window_index===w.window_index&&p.model_segment_index===row.source_model_segment_index&&aw&&lw&&canonical(word)===canonical(p.raw_word)&&canonical(word)===canonical(aw)&&canonical(tokens(aw.word))===canonical(tokens(lw.word))&&sample(aw.start)===w.context_start_sample+sample(lw.start)&&sample(aw.end)===w.context_start_sample+sample(lw.end)&&sample(aw.end)>sample(aw.start);});
 return ok&&canonical(tokens(row.words.map(x=>x.word).join(' ')))===canonical(tokens(row.text))&&sample(row.words[0].start)===sample(row.start)&&sample(row.words.at(-1).end)===sample(row.end);
}
// Audit core-owned lexical observations, not duplicate context. A genuinely
// uncovered original speech interval or extra repeated word prevents broad
// model-only approval. Only explicitly revised spans are exempt from this
// original-hypothesis comparison; their independent operation gate is separate.
// Only an exact, previously represented observation may be explained by
// a scoped source edit. A different native word within the same interval is
// not thereby accounted for (it may be real additional speech).
function matchesPriorObservation(changes,s,e,text){
 const words=tokens(text);if(!words.length)return false;
 const same=(a,b)=>Math.abs(s-a*16)<=8&&Math.abs(e-b*16)<=8;
 return changes.some(c=>c.kind!=='editorial'&&c.before.some(row=>(same(row.start_ms,row.end_ms)&&canonical(tokens(row.text))===canonical(words))||row.words.some(w=>same(w.start_ms,w.end_ms)&&canonical(tokens(w.word))===canonical(words))));
}
function auditCoreSpeech(parent,rows,changes){
 const index=nativeIndex(parent);let lastCore=0;
 const sorted=rows.map(r=>({r,start:sample(r.start),end:sample(r.end),t:tokens(r.text).map(normSpell)}));
 const exempt=(s,e,text)=>matchesPriorObservation(changes,s,e,text);
 for(const w of index.windows){
  const coreStart=Number.isFinite(w.core_start)?sample(w.core_start):w.core_start_sample,coreEnd=Number.isFinite(w.core_end)?sample(w.core_end):w.core_end_sample;
  if(!int(coreStart)||!int(coreEnd)||coreStart!==lastCore||coreEnd<=coreStart||coreEnd>parent.pins.sample_count)return false;lastCore=coreEnd;
  if(w.status!=='decoded'){if(w.selected_by_vad===false)continue;return false;}
  if(!Array.isArray(w.model_segments_absolute))return false;
  const progress=new Map();let cursor=0;
  for(const a of w.model_segments_absolute){if(!a||!clean(a.text))continue;
   if(!Array.isArray(a.words)||!a.words.length){const s=sample(a.start),e=sample(a.end);if((s+e)/2<coreStart||(s+e)/2>=coreEnd||exempt(s,e,a.text))continue;while(cursor<sorted.length&&sorted[cursor].end<=s)cursor++;if(!sorted.slice(cursor,cursor+3).some(q=>q.start<e&&q.end>s&&canonical(tokens(a.text).map(normSpell))===canonical(q.t)))return false;continue;}
   for(const word of a.words){const t=tokens(word.word).map(normSpell);if(!t.length)continue;const s=sample(word.start),e=sample(word.end),mid=(s+e)/2;if(mid<coreStart||mid>=coreEnd||exempt(s,e,word.word))continue;if(!int(s)||!int(e)||s>=e)return false;
    while(cursor<sorted.length&&sorted[cursor].end<=s)cursor++;let matched=false;for(let k=cursor;k<sorted.length&&sorted[k].start<e;k++){const q=sorted[k];if(q.end<=s)continue;const from=progress.get(k)||0;for(let j=from;j<=q.t.length-t.length;j++){if(canonical(q.t.slice(j,j+t.length))===canonical(t)){progress.set(k,j+t.length);matched=true;break;}}if(matched)break;}if(!matched)return false;
   }
  }
 }
 return lastCore===parent.pins.sample_count;
}
function fullCoverage(parent,rows,coverage,changes,editorial){
 if(coverage===undefined)return {verified:false,gate:null,reason:'not_provided'};
 need(Array.isArray(coverage)&&coverage.length>0&&coverage.length<=200,'full coverage limit');
 const prior=new Set(parent.rows),display=new Map(editorial.map(q=>[q.source_row,q.display_text])),seen=new Set(),findings=[];let edge=0,index=0,allExact=true,valid=true;
 // Parent and projected primary row bindings are verified before the CTC layer;
 // every row (including untouched rows) must have genuine native provenance.
 for(const o of coverage){const c=readCtc(o,parent.pins);need(!seen.has(o.id)&&o.window_start_sample===edge,'full coverage discontinuity');seen.add(o.id);edge=o.window_end_sample;const clip=[];
  while(index<rows.length&&sample(rows[index].start)<edge){const r=rows[index];if(sample(r.start)<o.window_start_sample||sample(r.end)>edge||(clip.length&&sample(r.start)<sample(clip.at(-1).end)))valid=false;
   if(prior.has(r)&&!nativeRowProof(parent,r))valid=false;clip.push(r);index++;
  }
  const match=lexicalMatch(clip.map(r=>display.get(r)||r.text).join(' '),c.ctc,{allowSpelling:true,allowSpacing:true});if(!match)valid=false;else if(match.classification!=='exact')allExact=false;
  findings.push({id:o.id,start_sample:o.window_start_sample,end_sample:edge,raw_sha256:o.raw_sha256,clip_sha256:o.clip_sha256,primary_rows:clip.length,classification:match?.classification||'substantive_difference',differences:match?.differences||[]});
 }
 need(edge===parent.pins.sample_count&&index===rows.length,'full coverage incomplete');
 if(!auditCoreSpeech(parent,rows,changes))valid=false;
 return {verified:valid,gate:valid?(allExact?'full_source_independent_ctc':'full_source_model_review'):null,reviewer:'server-independent-ctc-policy-v1',findings,reason:valid?null:'source_provenance_or_lexical_disagreement'};
}
// Every referenced observation must agree; a single convenient CTC result
// cannot erase a conflicting independent or primary result on that scope.
const negationToken=t=>/^[ושכלבמ]{0,2}(?:לא|אין|אל|בלי|בלתי|אינו|אינה|אינם|אינן|אף|מעולם)$/.test(t);
const sensitiveTokenChange=(a,b)=>a!==b&&(negationToken(a)||negationToken(b)||/\p{N}/u.test(a+b));
const fillerToken=t=>/^(?:אה+|אמ+|המ+|ממ+|הא+|אהמ+)$/.test(t);
const phoneticGroups=['אעה','טת','כק','חכ','סש','בו','יי','םמ','ןנ','ףפ','ךכ','ץצ'];
const phoneticPair=(a,b)=>a===b||phoneticGroups.some(g=>g.includes(a)&&g.includes(b));
const softLetter=c=>/[אהוי ע]/.test(c);
function phoneticDistance(a,b){
 let row=Array.from({length:b.length+1},(_,i)=>i===0?0:Infinity);for(let j=1;j<=b.length;j++)row[j]=row[j-1]+(softLetter(b[j-1])?1:Infinity);
 for(let i=1;i<=a.length;i++){const next=[row[0]+(softLetter(a[i-1])?1:Infinity)];for(let j=1;j<=b.length;j++)next[j]=Math.min(row[j]+(softLetter(a[i-1])?1:Infinity),next[j-1]+(softLetter(b[j-1])?1:Infinity),row[j-1]+(a[i-1]===b[j-1]?0:phoneticPair(a[i-1],b[j-1])?1:Infinity));row=next;}
 return row[b.length];
}
function nonmaterialKinds(x,y){
 if(x.some(negationToken)||y.some(negationToken)||[...x,...y].some(t=>/\p{N}/u.test(t)))return [];
 const all=[...x,...y],kinds=[];
 if(all.length&&all.every(fillerToken)&&Math.max(x.length,y.length)<=2)kinds.push('minor_filler');
 if(!x.length||!y.length||x.length>3||y.length>3||!all.every(t=>/^[א-ת]+$/.test(t)))return kinds;
 if(x.join('')===y.join('')&&canonical(x)!==canonical(y))kinds.push('word_join');
 if(x.length===y.length&&x.reduce((n,t,i)=>n+phoneticDistance(t,y[i]),0)<=2&&canonical(x)!==canonical(y))kinds.push('phonetic_spelling','name_representation');
 return kinds;
}
function corroboratesClip(primary,refs,primaryTexts,ctcText,{allowSpacing=false}={}){
 const opts={allowSpelling:true,allowSpacing};
 return refs.some(x=>x.ctc!==undefined)&&refs.every(x=>{
  if(x.o.clip_sha256!==primary.o.clip_sha256||x.o.window_start_sample!==primary.o.window_start_sample||x.o.window_end_sample!==primary.o.window_end_sample)return false;
  if(x.ctc!==undefined)return !!lexicalMatch(ctcText,x.ctc,opts);
  const actual=x.rows.map(q=>q.text).join(' ');return primaryTexts.some(text=>!!lexicalMatch(text,actual,opts));
 });
}
function independentlyMatchedReplacement(parent,before,after,op,refs,scopeSet,first,last){
 if(op.kind!=='replace'||before.length!==1||after.length!==1||first===0||last+1>=parent.rows.length||scopeSet.has(first-1)||scopeSet.has(last+1))return false;
 const a=before[0],b=after[0],x=tokens(a.text),y=tokens(b.text);if(!x.length||x.length!==y.length||x.filter((t,i)=>t!==y[i]).length>1)return false;
 if(x.some((t,i)=>sensitiveTokenChange(t,y[i])))return false;
 if(Math.abs(sample(a.start)-sample(b.start))>8000||Math.abs(sample(a.end)-sample(b.end))>8000)return false;
 const l=parent.rows[first-1],r=parent.rows[last+1],same=(p,q)=>canonical(tokens(p.text))===canonical(tokens(q.text))&&Math.abs(sample(p.start)-sample(q.start))<=1600&&Math.abs(sample(p.end)-sample(q.end))<=1600;
 const primary=refs.find(z=>z.o.id===op.replacement[0]?.observation_id);if(!primary||primary.ctc!==undefined)return false;
 if(!primary.rows.some(z=>same(z,l))||!primary.rows.some(z=>same(z,r)))return false;
 const full=primary.rows.map(z=>z.text).join(' ');
 return corroboratesClip(primary,refs,[full],full);
}
function readParent(bytes,videoId,audioSha,{allowVerifiedWhitespace=false}={}){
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
 // Used solely for best-available ingress; targeted revisions still require
 // every parent record to contain a valid ordinary source row.
 let omitted=new Set();
 if(allowVerifiedWhitespace && !m.targeted_v1 && rows.some(r=>!clean(r?.text))){
   try {omitted=new Set(require('./asrEvidence').readSource(bytes,{maxSegments:12000,maxBytes:160*1024*1024}).omitted.map(r=>r.source_index));}
   catch {fail('parent rows');}
 }
 for(let i=0;i<rows.length;i++){const r=rows[i];need(r&&(clean(r.text)||omitted.has(i))&&Number.isFinite(r.start)&&Number.isFinite(r.end)&&r.start>=0&&ms(r.end)>ms(r.start)&&sample(r.end)<=m.pcm.samples+16&&(!i||r.start>=rows[i-1].start),'parent rows');}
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
function project(parent,videoId,scope,e,{modelReview=false}={}){
 validateScope(parent,scope);
 need(only(e,['schema','video_id',...Object.keys(parent.pins),'observations','operations','full_source_coverage'])&&e.schema==='lp-targeted-asr-evidence-v1'&&e.video_id===videoId&&Buffer.byteLength(JSON.stringify(e))<=2*1024*1024,'envelope');
 for(const [k,v] of Object.entries(parent.pins))need(e[k]===v,'pin '+k);
 need(Array.isArray(e.observations)&&e.observations.length<=24&&Array.isArray(e.operations)&&e.operations.length&&e.operations.length<=6,'limits');
 const obs=new Map();let covered=0;const spans=[];
 for(const o of e.observations){
  if(o?.method==='gigaam-he-ctc'){const c=readCtc(o,parent.pins);need(!obs.has(o.id),'duplicate observation');spans.push([o.window_start_sample,o.window_end_sample]);covered+=o.window_end_sample-o.window_start_sample;need(covered<=240*16000,'scope duration');obs.set(o.id,c);continue;}
  const p=profiles[o?.method];need(only(o,observationKeys)&&p&&only(o.model,['id','commit','compute'])&&typeof o.id==='string'&&ID.test(o.id)&&!obs.has(o.id)&&o.model?.id===p.id&&o.model.commit===p.commit&&o.model.compute==='float16'&&canonical(o.asset_sha256)===canonical(p.assets)&&isSha(o.clip_sha256),'observation model');
  need(int(o.window_start_sample)&&int(o.window_end_sample)&&o.window_start_sample>=0&&o.window_end_sample>o.window_start_sample&&o.window_end_sample<=parent.pins.sample_count&&o.window_end_sample-o.window_start_sample<=60*16000,'observation window');
  spans.push([o.window_start_sample,o.window_end_sample]);covered+=o.window_end_sample-o.window_start_sample;need(covered<=240*16000,'scope duration');
  need(typeof o.raw_payload_json==='string'&&sha(Buffer.from(o.raw_payload_json))===o.raw_sha256,'raw observation hash');
  let raw;try{raw=JSON.parse(o.raw_payload_json);}catch{fail('raw parse');}
  need(only(raw,['segments'])&&Array.isArray(raw.segments)&&raw.segments.length<=100,'observation segments');
  if(o.parameters!==undefined)need(only(o.parameters,['beam_size','condition_on_previous_text','hotwords','initial_prompt','language','max_new_tokens','temperature','vad_filter','word_timestamps'])&&o.parameters.language==='he'&&o.parameters.word_timestamps===true&&o.parameters.vad_filter===false&&o.parameters.condition_on_previous_text===false&&o.parameters.initial_prompt===null&&o.parameters.hotwords===null,'observation parameters');
  const rows=raw.segments.map(s=>{
   need(only(s,['start','end','text','words'])&&clean(s.text)&&Buffer.byteLength(s.text)<=8000&&Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.start>=0&&sample(s.end)>sample(s.start)&&sample(s.end)<=o.window_end_sample-o.window_start_sample,'observed segment');
   const start=(o.window_start_sample+sample(s.start))/16000,end=(o.window_start_sample+sample(s.end))/16000;
   let words=[],last=sample(s.start),good=Array.isArray(s.words)&&s.words.length>0&&s.words.length<=400;
   if(good){for(const w of s.words){if(!only(w,['start','end','word','probability'])||!clean(w.word)||!Number.isFinite(w.start)||!Number.isFinite(w.end)||sample(w.start)<last||sample(w.end)<=sample(w.start)||sample(w.end)>sample(s.end)){good=false;break;}
    last=sample(w.end);words.push({word:w.word,start:(o.window_start_sample+sample(w.start))/16000,end:(o.window_start_sample+sample(w.end))/16000,...(Number.isFinite(w.probability)?{probability:w.probability}:{})});}
   }
   if(!good||canonical(tokens(words.map(w=>w.word).join(' ')))!==canonical(tokens(s.text)))words=[];
   return {start,end,text:s.text,words};
  });
  obs.set(o.id,{o,rows});
 }
 let union=0,edge=-1;for(const [a,b] of spans.sort((a,b)=>a[0]-b[0])){union+=Math.max(0,b-Math.max(edge,a));edge=Math.max(edge,b);}need(union<=60*16000,'union duration');
 const editorial=[];const scopeSet=new Set(scope.map(s=>s.parent_row_index)),scopeCodes=new Map(scope.map(s=>[s.parent_row_index,s.issue_code])),used=new Set(),changeIds=new Set(),patch=new Map(),changes=[],usedObs=new Set(),usedRefs=new Set();let allAuto=true,independentAuto=false;
 for(const op of e.operations){
  need(only(op,['operation_id','kind','source_rows','replacement','evidence_refs','retain_row','insert_after_row','classification','reason','display_text','word_refs','editorial_kind'])&&typeof op.operation_id==='string'&&ID.test(op.operation_id)&&!changeIds.has(op.operation_id)&&Array.isArray(op.source_rows)&&op.source_rows.length&&op.source_rows.length<=8&&Array.isArray(op.replacement)&&op.replacement.length<=8&&Array.isArray(op.evidence_refs)&&op.evidence_refs.length&&op.evidence_refs.length<=12,'operation');changeIds.add(op.operation_id);
  const ix=op.source_rows;need(ix.every((n,i)=>scopeSet.has(n)&&!used.has(n)&&(!i||n===ix[i-1]+1)),'operation scope');ix.forEach(n=>used.add(n));
  const codes={dedup:['duplicate'],drop:['non_speech'],insert:['omission'],replace:['lexical','timing'],merge:['segmentation'],split:['segmentation'],editorial:['lexical','segmentation']};
  need(codes[op.kind]&&ix.every(i=>codes[op.kind].includes(scopeCodes.get(i))),'operation not authorized by issue code');
  const first=ix[0],last=ix.at(-1),before=ix.map(i=>parent.rows[i]);
  const refs=op.evidence_refs.map(id=>{need(obs.has(id),'evidence ref');usedObs.add(id);return obs.get(id);});
  need(new Set(op.evidence_refs).size===refs.length,'duplicate evidence');
  // Evidence must cover the disputed interval (not simply a distant occurrence).
  const start=sample(before[0].start),end=sample(before.at(-1).end);need(refs.some(x=>x.o.window_start_sample<=start&&x.o.window_end_sample>=end),'evidence coverage');
  let after=[],auto=false,display=null,displayProof=null,modelReviewEligible=false;
  const replace=()=>op.replacement.map(ref=>{need(ref&&op.evidence_refs.includes(ref.observation_id)&&int(ref.segment_index),'replacement ref');const key=ref.observation_id+':'+ref.segment_index;need(!usedRefs.has(key),'reused observation');usedRefs.add(key);const r=obs.get(ref.observation_id)?.rows[ref.segment_index];need(r,'segment reference');return r;});
  if(op.kind==='editorial'){
   need(ix.length===1&&op.replacement.length===0&&typeof op.display_text==='string'&&clean(op.display_text)===op.display_text&&Buffer.byteLength(op.display_text)<=8000&&(['spelling','spacing','lexical_observed'].includes(op.classification)||(modelReview&&op.classification==='editorial_model_review')),'editorial shape');
   const row=before[0],x=tokens(row.text),y=tokens(op.display_text);need(y.length&&canonical(x)!==canonical(y),'editorial change');
   const equiv=lexicalMatch(row.text,op.display_text,{allowSpelling:true,allowSpacing:true});
   if(op.classification==='spelling')need(equiv?.classification==='known_spelling','editorial spelling');
   if(op.classification==='spacing')need(equiv?.classification==='known_name_spacing','editorial spacing');
   if(op.classification==='editorial_model_review'){
    // A separately assigned editor may reconcile a bounded nonmaterial
    // representation; never replace canonical ASR bytes or claim human audio.
    let left=0,right=0;while(left<x.length&&left<y.length&&x[left]===y[left])left++;while(right<x.length-left&&right<y.length-left&&x[x.length-1-right]===y[y.length-1-right])right++;
    const bx=x.slice(left,x.length-right),by=y.slice(left,y.length-right),allowed=nonmaterialKinds(bx,by);
    need(allowed.includes(op.editorial_kind)&&bx.length&&by.length&&nativeRowProof(parent,row),'model editorial nonmaterial scope');
    const primary=refs.find(o=>o.ctc===undefined&&o.rows.some(q=>Math.abs(sample(q.start)-start)<=1600&&Math.abs(sample(q.end)-end)<=1600&&(canonical(tokens(q.text))===canonical(x)||canonical(tokens(q.text))===canonical(y))));
    need(primary&&refs.some(z=>z.ctc!==undefined)&&refs.every(z=>z.o.clip_sha256===primary.o.clip_sha256&&z.o.window_start_sample===primary.o.window_start_sample&&z.o.window_end_sample===primary.o.window_end_sample),'model editorial exact clip');
    // Phonetic proximity alone does not support an invented word. Require the
    // full proposed corrected lexical row in an actual same-clip observation.
    const hasExactSequence=(text,sequence)=>{const a=tokens(text);return a.some((_,i)=>canonical(a.slice(i,i+sequence.length))===canonical(sequence));};
    const exactObserved=refs.some(z=>z.ctc!==undefined?hasExactSequence(z.ctc,y):z.rows.some(q=>Math.abs(sample(q.start)-start)<=1600&&Math.abs(sample(q.end)-end)<=1600&&canonical(tokens(q.text))===canonical(y)));
    need(exactObserved,'model editorial corrected text unobserved');
    displayProof='independent_editorial_review_required';modelReviewEligible=true;
   }else if(op.classification==='lexical_observed'){
    need(x.length===y.length&&x.filter((t,i)=>t!==y[i]).length===1,'editorial lexical scope');
    const k=x.findIndex((t,i)=>t!==y[i]);let o,contextual=false;
    const knownContext=(x[k]==='אשור'&&y[k]==='אסור'&&x[k+1]==='לי'&&x[k+2]==='לאכול')||(x[k]==='קרב'&&y[k]==='קראב'&&x[k-1]==='מר');
    if(Array.isArray(op.word_refs)&&op.word_refs.length===1){const ref=op.word_refs[0];o=obs.get(ref?.observation_id);need(o&&o.ctc===undefined&&op.evidence_refs.includes(ref.observation_id)&&int(ref.segment_index)&&int(ref.word_index),'editorial word reference');
      const observed=o.rows[ref.segment_index]?.words[ref.word_index];need(observed&&canonical(tokens(observed.word))===canonical([y[k]])&&sample(observed.start)>=start&&sample(observed.end)<=end,'editorial word evidence');
      const original=row.words?.filter(w=>tokens(w.word).length===1);need(original&&original.length===x.length&&canonical(tokens(original[k].word))===canonical([x[k]])&&sample(original[k].start)<sample(observed.end)&&sample(original[k].end)>sample(observed.start),'editorial word overlap');
    }else{need(op.word_refs===undefined||Array.isArray(op.word_refs)&&!op.word_refs.length,'editorial word refs');
      // Exact native row-level observation can prove display wording even if
      // its word timing layer was rejected. Preserve the established row clock.
      o=refs.find(q=>q.ctc===undefined&&q.rows.some(a=>Math.abs(sample(a.start)-start)<=1600&&Math.abs(sample(a.end)-end)<=1600&&canonical(tokens(a.text))===canonical(y)));
      if(!o&&knownContext){o=refs.find(q=>q.ctc===undefined&&q.rows.some(a=>Math.abs(sample(a.start)-start)<=1600&&Math.abs(sample(a.end)-end)<=1600&&canonical(tokens(a.text))===canonical(x)));contextual=!!o;}
      need(o,'editorial row evidence');
    }
    const sensitive=sensitiveTokenChange(x[k],y[k]);
    // Primary full clip and independent CTC must agree (not just one token).
    const whole=o.rows.map(r=>r.text).join(' ');let expectedWhole=whole;
    if(contextual){const tt=tokens(whole),matches=[];for(let i=0;i<=tt.length-x.length;i++)if(canonical(tt.slice(i,i+x.length))===canonical(x))matches.push(i);need(matches.length===1,'ambiguous contextual phrase');tt.splice(matches[0],x.length,...y);expectedWhole=tt.join(' ');}
    const corroborated=corroboratesClip(o,refs,[whole,expectedWhole],expectedWhole);
    // Support the exact corrected row in the measured interval; no inferred karaoke.
    const rowObserved=o.rows.filter(q=>sample(q.start)>=start-1600&&sample(q.end)<=end+1600&&sample(q.end)>start&&sample(q.start)<end);
    const prev=parent.rows[first-1],next=parent.rows[first+1],near=(a,b)=>a&&canonical(tokens(a.text))===canonical(tokens(b.text))&&Math.abs(sample(a.start)-sample(b.start))<=1600&&Math.abs(sample(a.end)-sample(b.end))<=1600;
    displayProof=contextual?'finite_context_and_independent_ctc':'native_exact_and_independent_ctc';
    auto=!sensitive&&corroborated&&prev&&next&&!scopeSet.has(first-1)&&!scopeSet.has(first+1)&&canonical(tokens(rowObserved.map(q=>q.text).join(' ')))===canonical(contextual?x:y)&&o.rows.some(q=>near(prev,q))&&o.rows.some(q=>near(next,q));
   }else{
    // Make a conventional spelling/name-spacing display correction only when
    // the original utterance is itself traceable and independent CTC agrees.
    const primary=refs.find(o=>o.ctc===undefined&&o.rows.some(q=>Math.abs(sample(q.start)-start)<=1600&&Math.abs(sample(q.end)-end)<=1600&&lexicalMatch(q.text,row.text,{allowSpacing:true})));
    if(primary){displayProof='finite_orthography_and_independent_ctc';const whole=primary.rows.map(q=>q.text).join(' ');auto=nativeRowProof(parent,row)&&corroboratesClip(primary,refs,[whole],whole,{allowSpacing:true});}
   }
   after=[row];display={source_row:row,source_row_index:first,source_row_sha256:digest(row),start_ms:ms(row.start),end_ms:ms(row.end),display_before:clean(row.text),display_text:op.display_text,row_only:true,classification:op.classification,proof_basis:displayProof||'review_required',operation_id:op.operation_id};editorial.push(display);if(auto)independentAuto=true;
  }else if(op.kind==='dedup'){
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
   need(refs.every(x=>x.ctc!==undefined?!tokens(x.ctc).length:x.rows.every(r=>sample(r.end)<=start||sample(r.start)>=end)),'observed lexical speech');
  }else if(op.kind==='insert'){
   need(ix.length===2&&op.insert_after_row===first&&op.replacement.length>=1,'insert shape');
   const ins=replace();need(ins.every(r=>sample(r.start)>=sample(before[0].end)&&sample(r.end)<=sample(before[1].start)),'insert gap');after=[before[0],...ins,before[1]];
  }else{
   need(['replace','merge','split'].includes(op.kind)&&op.replacement.length>=1,'kind');
   need(op.kind==='replace'?ix.length===1&&op.replacement.length===1:op.kind==='merge'?ix.length>=2&&op.replacement.length===1:ix.length===1&&op.replacement.length>=2,'replacement shape');after=replace();
  }
  const lower=first?sample(parent.rows[first-1].end):0,upper=last+1<parent.rows.length?sample(parent.rows[last+1].start):parent.pins.sample_count;
  need(after.every((r,i)=>sample(r.start)>=lower&&sample(r.end)<=upper&&(!i||sample(r.start)>=sample(after[i-1].end))),'neighbor overlap');
  if(op.kind!=='insert'&&op.kind!=='dedup'&&op.kind!=='drop'&&op.kind!=='editorial')need(after.some(r=>sample(r.end)>start&&sample(r.start)<end),'disjoint replacement');
  need(display||canonical(before)!==canonical(after),'no change');
  if(independentlyMatchedReplacement(parent,before,after,op,refs,scopeSet,first,last)){auto=true;independentAuto=true;}
  if(modelReview&&!auto&&['replace','merge','split'].includes(op.kind)&&canonical(tokens(before.map(q=>q.text).join(' ')))===canonical(tokens(after.map(q=>q.text).join(' ')))){modelReviewEligible=true;after=after.map(q=>({...q,words:[]}));}
  if(modelReview&&display&&!auto&&op.classification!=='editorial_model_review'){modelReviewEligible=op.classification==='spelling'||op.classification==='spacing';}
  patch.set(first,{last,after});allAuto=allAuto&&auto;
  changes.push({operation_id:op.operation_id,kind:op.kind,before:before.map((r,i)=>view(r,ix[i])),after:after.map(r=>view(r)),reason:typeof op.reason==='string'?op.reason.slice(0,240):op.kind,evidence_refs:op.evidence_refs,review_required:!auto,model_review_eligible:!!(auto||modelReviewEligible),...(display?{display_before:display.display_before,display_after:display.display_text,row_only:true,classification:display.classification,proof_basis:display.proof_basis,editorial_kind:op.editorial_kind||null}:{})});
 }
 need(used.size===scopeSet.size&&usedObs.size===obs.size,'unused scope/evidence');
 const rows=[];for(let i=0;i<parent.rows.length;i++){const p=patch.get(i);if(p){rows.push(...p.after);i=p.last;}else rows.push(parent.rows[i]);}
 need(rows.length&&rows.length<=12000,'output');
 // Carry forward earlier reviewed display-only corrections whenever their exact
 // immutable source row survives. A later source revision may retire one only
 // by explicitly targeting that old row.
 if(parent.m.targeted_v1){const previous=JSON.parse(parent.z.readAsText('review.json')).targeted_v1?.editorial_proposals||[];need(Array.isArray(previous)&&previous.length<=60,'prior editorial');
  for(const q of previous){const index=parent.rows.findIndex(r=>digest(r)===q.source_row_sha256&&ms(r.start)===q.start_ms&&ms(r.end)===q.end_ms);need(index>=0&&q.row_only===true&&clean(q.display_text),'prior editorial binding');const row=parent.rows[index];
   if(editorial.some(e=>e.source_row===row))continue;
   if(rows.includes(row))editorial.push({...q,source_row:row,source_row_index:index});
   else {need(scopeSet.has(index),'unscoped editorial loss');const c=changes.find(x=>x.before.some(a=>a.parent_row_index===index));if(c)c.retired_editorial_display=q.display_text;}
  }
 }
 need(editorial.length<=60,'editorial limit');
 const coverage=fullCoverage(parent,rows,e.full_source_coverage,changes,editorial);
 if(e.full_source_coverage!==undefined&&!coverage.verified)allAuto=false;
 const proposals=editorial.map(({source_row,...q})=>q);
 return {rows,changes,editorial_proposals:proposals,review_gate:allAuto?(independentAuto?'independent_ctc':'exact_duplicate'):'human_audio',full_source_coverage:coverage,evidence_sha256:digest(e),observations:e.observations.map(o=>({id:o.id,method:o.method,model:o.model,window_start_sample:o.window_start_sample,window_end_sample:o.window_end_sample,raw_sha256:o.raw_sha256}))};
}
function createCandidate(parent,e,result){
 const z=new Zip(),files={};const put=(name,b)=>{b=Buffer.isBuffer(b)?b:Buffer.from(b);z.addFile(name,b);z.getEntry(name).header.time=new Date(2000,0,1);files[name]={bytes:b.length,sha256:sha(b)};};
 const rows=result.rows;const clock=(v,sep=',')=>{const n=ms(v),h=Math.floor(n/3600000),m=Math.floor(n/60000)%60,s=Math.floor(n/1000)%60;return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}${sep}${String(n%1000).padStart(3,'0')}`;};
 const parentReview=JSON.parse(parent.z.readAsText('review.json'));
 for(const en of parent.z.getEntries())if(!['manifest.json','raw/segments.json','raw/segments.jsonl','transcript.txt','transcript.srt','transcript.vtt','review.json','qc.json','report.txt','README.txt','run.log'].includes(en.entryName)||en.entryName==='raw/windows.jsonl')put(en.entryName,en.getData());
 put('raw/segments.json',JSON.stringify(Array.isArray(parent.data)?rows:{...parent.data,segments:rows}));put('raw/segments.jsonl',rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
 put('transcript.txt',rows.map(r=>clean(r.text)).join('\n')+'\n');put('transcript.srt',rows.map((r,i)=>`${i+1}\n${clock(r.start)} --> ${clock(r.end)}\n${clean(r.text)}\n`).join('\n'));
 put('transcript.vtt','WEBVTT\n\n'+rows.map(r=>`${clock(r.start,'.')} --> ${clock(r.end,'.')}\n${clean(r.text)}\n`).join('\n'));
 put('review.json',JSON.stringify({targeted_v1:{schema:'lp-targeted-asr-candidate-v1',parent_archive_sha256:parent.pins.parent_archive_sha256,evidence_sha256:result.evidence_sha256,policy:result.review_gate,accuracy_validated:false,editorial_proposals:result.editorial_proposals,envelope:e},parent_review:parentReview,skipped_regions:parentReview.skipped_regions||[]}));
 put('qc.json',JSON.stringify({targeted_v1:true,accuracy_validated:false,segments:rows.length}));
 put('README.txt','Server-generated targeted revision; original raw windows byte-identical. Original archive retained. Not standard preflight.\n');
 const manifest={...parent.m,accuracy_validated:false,execution_kind:'server_targeted_projection',archive_state:'targeted_candidate',timings:{},validation:{raw_json_jsonl_equal:true,projection_verified:true,whole_source_audio_verified:false},segments:rows.length,words:rows.reduce((n,r)=>n+(r.words||[]).length,0),files,targeted_v1:{parent_archive_sha256:parent.pins.parent_archive_sha256,evidence_sha256:result.evidence_sha256,policy:result.review_gate}};
 z.addFile('manifest.json',Buffer.from(JSON.stringify(manifest)));z.getEntry('manifest.json').header.time=new Date(2000,0,1);
 return z.toBuffer();
}
module.exports={readParent,listRows,validateScope,project,createCandidate,digest,canonical,sha,tokens,lexicalMatch,nativeRowProof,nativeIndex,readCtc,sample,nonmaterialKinds,negationToken,matchesPriorObservation};
