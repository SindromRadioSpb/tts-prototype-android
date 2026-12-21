'use strict';
// Model-only review is a distinct, owner-scoped judgment by another authenticated
// editor. The server proves completeness and identity of the evidence ledger,
// not the reviewer's linguistic judgment. No raw PCM is stored or transmitted.
const T=require('./asrTargetedRevision');
const need=(ok,detail)=>{if(!ok)throw Object.assign(new Error('MEDIA_ASR_MODEL_REVIEW_INVALID: '+detail),{code:'MEDIA_ASR_MODEL_REVIEW_INVALID',detail,status:422});};
const sample=T.sample,eq=(a,b)=>T.canonical(a)===T.canonical(b),clean=t=>String(t||'').normalize('NFC').replace(/\s+/g,' ').trim();
const sorted=a=>[...new Set(a)].sort();
function diffGroups(x,y){
 need(x.length<=600&&y.length<=600,'clip token limit');const n=x.length,m=y.length,d=Array.from({length:n+1},()=>new Uint16Array(m+1));
 for(let i=n;i>=0;i--)for(let j=m;j>=0;j--){if(i===n)d[i][j]=m-j;else if(j===m)d[i][j]=n-i;else d[i][j]=x[i]===y[j]?d[i+1][j+1]:1+Math.min(d[i+1][j+1],d[i+1][j],d[i][j+1]);}
 let i=0,j=0,group=null;const out=[];const flush=()=>{if(group){if(group.primary.length===group.observed.length&&group.primary.length>1){for(let k=0;k<group.primary.length;k++)out.push({primary:[group.primary[k]],observed:[group.observed[k]],primary_index:group.primary_index+k,observed_index:group.observed_index+k});}else out.push(group);group=null;}};
 while(i<n||j<m){if(i<n&&j<m&&x[i]===y[j]){flush();i++;j++;continue;}if(!group)group={primary:[],observed:[],primary_index:i,observed_index:j};
  if(i<n&&j<m&&d[i][j]===1+d[i+1][j+1]){group.primary.push(x[i++]);group.observed.push(y[j++]);}
  else if(i<n&&d[i][j]===1+d[i+1][j])group.primary.push(x[i++]);else group.observed.push(y[j++]);
 }flush();return out;
}
const addHash=(id,data,refs,allowed)=>{const item={id,...data,reference_ids:sorted(refs),allowed_classifications:[...sorted(allowed),'unresolved']};return {...item,item_sha256:T.digest(item)};};
function makeLedger(parent,projected,envelope,candidateSha){
 const blockers=[],rows=[],gaps=[],mismatches=[],operations=[],clips=[],raw=projected.rows,idx=T.nativeIndex(parent);
 const block=(code,detail)=>{if(blockers.length<200)blockers.push({code,detail});};
 need(parent.pins.sample_count<=600*16000&&raw.length<=1000,'model review source limit (10 minutes/1000 rows)');
 const editorial=new Map(projected.editorial_proposals.map(q=>[q.source_row_sha256,q]));
 const coverage=envelope.full_source_coverage;
 if(!Array.isArray(coverage)||!coverage.length){block('FULL_CTC_COVERAGE_MISSING','Complete independent CTC evidence not supplied');}
 let edge=0;const seenClips=new Set();
 for(const o of coverage||[]){const c=T.readCtc(o,parent.pins);need(!seenClips.has(o.id)&&o.window_start_sample===edge,'full CTC coverage continuity');seenClips.add(o.id);edge=o.window_end_sample;clips.push({id:'ctc:'+o.id,start_sample:o.window_start_sample,end_sample:edge,clip_sha256:o.clip_sha256,raw_sha256:o.raw_sha256,text:c.ctc});}
 if(edge!==parent.pins.sample_count)block('FULL_CTC_COVERAGE_INCOMPLETE','Independent CTC clips do not cover the entire source');
 const clipRefs=(s,e)=>clips.filter(c=>c.start_sample<e&&c.end_sample>s).map(c=>c.id);
 const nativeRefs=row=>{const out=[];
  for(const [id,{w,a}] of idx.byRef){if(sample(a.start)===sample(row.start)&&sample(a.end)===sample(row.end)&&eq(T.tokens(a.text),T.tokens(row.text)))out.push('native:'+id);}
  if(T.nativeRowProof(parent,row)&&Number.isSafeInteger(row.source_window_index)&&Number.isSafeInteger(row.source_model_segment_index)&&idx.byRef.has(row.source_window_index+':'+row.source_model_segment_index))out.push('native:'+row.source_window_index+':'+row.source_model_segment_index);
  return sorted(out);
 };
 const scopeChange=(row)=>projected.changes.find(c=>c.after.some(a=>a.start_ms===Math.round(row.start*1000)&&a.end_ms===Math.round(row.end*1000)&&a.text===clean(row.text)));
 const rowViews=[];let priorEnd=0;
 for(let i=0;i<raw.length;i++){
  const row=raw[i],s=sample(row.start),e=sample(row.end),hash=T.digest(row),q=editorial.get(hash),c=scopeChange(row),r=nativeRefs(row),refs=[...r,...clipRefs(s,e),...(c?c.evidence_refs.map(id=>'observation:'+id):[])];
  const native=T.nativeRowProof(parent,row),changed=!!c&&c.kind!=='editorial'&&c.model_review_eligible===true,ctc=clips.find(z=>z.start_sample<=s&&z.end_sample>=e);
  if(!native&&!changed)block('ROW_PRIMARY_UNVERIFIED',`row ${i}`);
  if(!ctc)block('ROW_CTC_UNCOVERED',`row ${i}`);
  if(s<priorEnd)block('OVERLAPPING_CANONICAL_ROWS',`row ${i}`);
  if(e>parent.pins.sample_count)block('ROW_OUT_OF_BOUNDS',`row ${i}`);
  priorEnd=Math.max(priorEnd,e);rowViews.push({index:i,row,s,e,display:q?.display_text||clean(row.text),refs,native,changed});
  rows.push(addHash('r:'+i,{row_index:i,row_sha256:hash,start_sample:s,end_sample:e,raw_text:clean(row.text),display_text:q?.display_text||clean(row.text),row_only:!!q||!row.words?.length},refs,native||changed?[q?'confirmed_editorial':native?'confirmed_native':'confirmed_observed']:[]));
 }
 // Every gap is an actual interval in the same PCM. Include core observations,
 // even if they conflict with the candidate. Unaccounted lexical speech blocks
 // a PASS, never relabelled as silence by an independent model-reviewer.
 const intervalGaps=[];let pos=0;for(const q of rowViews){if(q.s>pos)intervalGaps.push({s:pos,e:q.s,words:[],refs:[]});pos=Math.max(pos,q.e);}if(pos<parent.pins.sample_count)intervalGaps.push({s:pos,e:parent.pins.sample_count,words:[],refs:[]});
 const group=new Map();let lastCore=0;
 const approvedChanges=projected.changes.filter(c=>!c.review_required&&c.kind!=='editorial');
 const windowIds=new Set();
 for(const w of idx.windows){const a=Number.isFinite(w.core_start)?sample(w.core_start):w.core_start_sample,b=Number.isFinite(w.core_end)?sample(w.core_end):w.core_end_sample;
  if(!Number.isSafeInteger(w.window_index)||windowIds.has(w.window_index))block('NATIVE_CORE_WINDOW_ID',String(w.window_index));windowIds.add(w.window_index);
  if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a!==lastCore||b<=a||b>parent.pins.sample_count){block('NATIVE_CORE_COVERAGE',`window ${w.window_index}`);continue;}lastCore=b;
  for(const g of intervalGaps)if(a<g.e&&b>g.s)g.refs.push('window:'+w.window_index);
  if(w.status!=='decoded'){if(w.selected_by_vad!==false)block('NATIVE_CORE_UNDECODED',`window ${w.window_index}`);continue;}
  if(!Array.isArray(w.model_segments_absolute)){block('NATIVE_CORE_UNDECODED',`window ${w.window_index}`);continue;}
  for(let si=0;si<w.model_segments_absolute.length;si++){
   const s=w.model_segments_absolute[si],local=w.model_segments_local?.[si],hasWords=Array.isArray(s.words)&&s.words.length,words=hasWords?s.words:[{word:s.text,start:s.start,end:s.end}];
   if(!idx.byRef.has(w.window_index+':'+si)){if(T.tokens(s.text).length)block('NATIVE_SEGMENT_BINDING',`${w.window_index}:${si}`);continue;}
   for(let wi=0;wi<words.length;wi++){const z=words[wi],tt=T.tokens(z.word);if(!tt.length)continue;const ws=sample(z.start),we=sample(z.end),mid=(ws+we)/2;if(mid<a||mid>=b)continue;
    const l=hasWords?local?.words?.[wi]:{word:local?.text,start:local?.start,end:local?.end};
    if(!Number.isSafeInteger(ws)||!Number.isSafeInteger(we)||we<=ws||!l||!eq(T.tokens(z.word),T.tokens(l.word))||ws!==w.context_start_sample+sample(l.start)||we!==w.context_start_sample+sample(l.end)){block('NATIVE_WORD_INTERVAL',`window ${w.window_index}:${si}:${wi}`);continue;}
    if(T.matchesPriorObservation(approvedChanges,ws,we,z.word))continue;
    const id='native:'+w.window_index+':'+si+(hasWords?':'+wi:'');
    const owner=rowViews.find(r=>r.s<=mid&&r.e>mid);
    if(!owner){const gap=intervalGaps.find(g=>g.s<=mid&&g.e>mid);if(gap){gap.words.push({text:clean(z.word),start_sample:ws,end_sample:we,ref:id});gap.refs.push(id);}else block('NATIVE_SPEECH_UNMAPPED',id);continue;}
    const key=owner.index+':'+w.window_index,rec=group.get(key)||{owner,a,b,tokens:[],refs:[]};rec.tokens.push(...tt);rec.refs.push(id);group.set(key,rec);
   }
  }
 }
 if(lastCore!==parent.pins.sample_count)block('NATIVE_CORE_COVERAGE','Native core coverage incomplete');
 for(let i=0;i<intervalGaps.length;i++){const g=intervalGaps[i],refs=sorted([...g.refs,...clipRefs(g.s,g.e)]),ctc=clips.some(c=>c.start_sample<g.e&&c.end_sample>g.s);if(g.words.length)block('UNCOVERED_NATIVE_LEXICAL_SPEECH',`gap ${i}`);if(!ctc)block('GAP_CTC_UNCOVERED',`gap ${i}`);gaps.push(addHash('g:'+i,{start_sample:g.s,end_sample:g.e,native_lexical_observations:g.words},refs,ctc&&!g.words.length?['no_lexical_speech']:[]));}
 const addMismatch=(source,id,diff,refs,context)=>{const allowed=T.nonmaterialKinds(diff.primary,diff.observed);const known=T.lexicalMatch(diff.primary.join(' '),diff.observed.join(' '),{allowSpacing:true});if(known?.classification==='known_spelling'&&!allowed.includes('phonetic_spelling'))allowed.push('phonetic_spelling');if(known?.classification==='known_name_spacing'&&!allowed.includes('word_join'))allowed.push('word_join');
  if(!allowed.length)block('SUBSTANTIVE_MISMATCH',id);mismatches.push(addHash(id,{source,...diff,context},refs,allowed));};
 for(const c of clips){const inside=rowViews.filter(r=>r.s>=c.start_sample&&r.e<=c.end_sample),expected=inside.flatMap(r=>T.tokens(r.display)),ctc=T.tokens(c.text),context={clip_id:c.id,row_ids:inside.map(r=>'r:'+r.index),primary_text:inside.map(r=>r.display).join(' '),observed_text:c.text};
  const refs=[c.id,...inside.flatMap(r=>r.refs)];for(const [n,d] of diffGroups(expected,ctc).entries())addMismatch('ctc',`m:ctc:${c.id.slice(4)}:${n}`,d,refs,context);
 }
 for(const [key,g] of group){const row=g.owner.row;let expected;
  if(Array.isArray(row.words)&&row.words.length)expected=row.words.filter(w=>{const mid=(sample(w.start)+sample(w.end))/2;return mid>=g.a&&mid<g.b;}).flatMap(w=>T.tokens(w.word));
  else if(g.owner.s>=g.a&&g.owner.e<=g.b)expected=T.tokens(row.text);
  else {block('NATIVE_PARTIAL_ROW_UNVERIFIED',key);continue;}
  for(const [n,d] of diffGroups(expected,g.tokens).entries())addMismatch('native_core',`m:native:${key}:${n}`,d,[...g.refs,...g.owner.refs],{row_id:'r:'+g.owner.index,primary_text:row.text,observed_text:g.tokens.join(' ')});
 }
 for(const c of projected.changes){let allowed=[];if(!c.review_required)allowed=['confirmed_scope'];else if(c.model_review_eligible)allowed=c.kind==='editorial'?['confirmed_nonmaterial_editorial']:['confirmed_row_only_structure'];else block('OPERATION_REQUIRES_AUDIO',c.operation_id);operations.push(addHash('o:'+c.operation_id,{operation_id:c.operation_id,kind:c.kind,before:c.before,after:c.after,display_before:c.display_before||null,display_after:c.display_after||null,row_only:c.kind==='editorial'||c.model_review_eligible===true&&c.review_required===true},c.evidence_refs.map(id=>'observation:'+id),allowed));}
 const references={};
 const needed=sorted([...rows,...gaps,...mismatches,...operations].flatMap(q=>q.reference_ids));
 for(const ref of needed){
  if(ref.startsWith('ctc:')){const c=clips.find(x=>x.id===ref);if(c)references[ref]={kind:'independent_ctc',clip_sha256:c.clip_sha256,raw_sha256:c.raw_sha256,start_sample:c.start_sample,end_sample:c.end_sample,text:c.text};}
  else if(ref.startsWith('observation:')){const o=envelope.observations.find(x=>ref==='observation:'+x.id);if(o)references[ref]={kind:o.method,model:o.model,asset_sha256:o.asset_sha256,clip_sha256:o.clip_sha256,raw_sha256:o.raw_sha256,start_sample:o.window_start_sample,end_sample:o.window_end_sample,raw_payload_json:o.raw_payload_json};}
  else if(ref.startsWith('native:')){const [,wi,si,word]=ref.split(':'),w=idx.windows.find(q=>String(q.window_index)===wi),abs=w?.model_segments_absolute?.[Number(si)],local=w?.model_segments_local?.[Number(si)];if(abs&&local){const a=word===undefined?abs:abs.words?.[Number(word)],l=word===undefined?local:local.words?.[Number(word)];if(a&&l)references[ref]={kind:'native_window',window_index:Number(wi),model_segment_index:Number(si),model_word_index:word===undefined?null:Number(word),context_start_sample:w.context_start_sample,context_end_sample:w.context_end_sample,absolute:a,local:l,raw_sha256:T.digest({absolute:a,local:l})};}}
  else if(ref.startsWith('window:')){const w=idx.windows.find(q=>ref==='window:'+q.window_index);if(w)references[ref]={kind:'native_core_window',window_index:w.window_index,core_start:w.core_start??null,core_end:w.core_end??null,core_start_sample:w.core_start_sample??null,core_end_sample:w.core_end_sample??null,status:w.status,selected_by_vad:w.selected_by_vad,raw_sha256:T.digest(w)};}
  if(!references[ref])block('UNRESOLVED_REFERENCE',ref);
 }
 const ledger={schema:'lp-editorial-model-ledger-v1' ,parent_sha256:parent.pins.parent_archive_sha256,candidate_sha256:candidateSha,evidence_sha256:projected.evidence_sha256,rows,gaps,mismatches,operations,clips,references,blockers,counts:{rows:rows.length,gaps:gaps.length,mismatches:mismatches.length,operations:operations.length}};
 need(Buffer.byteLength(JSON.stringify(ledger))<=2*1024*1024,'model ledger size');return ledger;
}
function validateReview(ledger,reviewer,input){
 need(input&&Object.keys(input).every(k=>['request_id','parent_sha256','candidate_sha256','evidence_sha256','ledger_sha256','verdict','decisions'].includes(k))&&typeof input.request_id==='string'&&/^[\w-]{16,96}$/.test(input.request_id)&&['pass','hold'].includes(input.verdict)&&input.parent_sha256===ledger.parent_sha256&&input.candidate_sha256===ledger.candidate_sha256&&input.evidence_sha256===ledger.evidence_sha256&&input.ledger_sha256===T.digest(ledger),'review binding');
 const items=[...ledger.rows,...ledger.gaps,...ledger.mismatches,...ledger.operations],byId=new Map(items.map(x=>[x.id,x]));need(byId.size===items.length&&Array.isArray(input.decisions)&&input.decisions.length===items.length,'review coverage');
 if(input.verdict==='pass')need(ledger.blockers.length===0,'unresolved source blocker');
 const seen=new Set(),decisions=[];
 for(const d of input.decisions){const item=byId.get(d?.id);need(item&&Object.keys(d).every(k=>['id','item_sha256','classification','reason','reference_ids'].includes(k))&&!seen.has(d.id)&&d.item_sha256===item.item_sha256&&typeof d.reason==='string'&&d.reason.trim()&&d.reason.length<=500&&Array.isArray(d.reference_ids)&&eq(sorted(d.reference_ids),item.reference_ids)&&d.reference_ids.length===item.reference_ids.length&&item.allowed_classifications.includes(d.classification),'review item binding');seen.add(d.id);if(input.verdict==='pass')need(d.classification!=='unresolved','unresolved review item');decisions.push({id:d.id,item_sha256:d.item_sha256,classification:d.classification,reference_ids:item.reference_ids,reason:d.reason.trim()});}
 decisions.sort((a,b)=>a.id.localeCompare(b.id));
 return {request_id:input.request_id,reviewer,evidence_type:'editorial_model_review',verdict:input.verdict,human_audio_verified:false,full_source_model_reviewed:input.verdict==='pass'&&ledger.blockers.length===0,full_source_audio_reviewed:false,full_source_independent_verified:false,parent_sha256:ledger.parent_sha256,candidate_sha256:ledger.candidate_sha256,evidence_sha256:ledger.evidence_sha256,ledger_sha256:input.ledger_sha256,counts:ledger.counts,checked_item_ids:decisions.map(d=>d.id),checked_change_ids:ledger.operations.map(o=>o.operation_id),decisions};
}
function summary(ledger){return ledger?{ledger_sha256:T.digest(ledger),counts:ledger.counts,blockers:ledger.blockers}:null;}
module.exports={makeLedger,validateReview,summary};
