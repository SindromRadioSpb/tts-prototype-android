'use strict';
// Only the server's own ASR ZIP can supply evidence for a lesson row. Never
// accept window references or word times claimed in the submitted lesson.
const Zip = require('adm-zip');
const { createHash } = require('node:crypto');
const { MediaQueueError } = require('./mediaQueueRepo');
const { segmentArray } = require('../editor/mediaJob');
const invalid = () => { throw new MediaQueueError('MEDIA_REVIEW_ASR_UNAVAILABLE',409); };
const ms = n => Number.isFinite(n) ? Math.round(n*1000) : NaN;
const clean = s => typeof s==='string' ? s.normalize('NFC').replace(/\s+/g,' ').trim() : '';
const valid = s => s && typeof s==='object' && clean(s.text) && Number.isFinite(s.start) &&
  Number.isFinite(s.end) && s.start>=0 && ms(s.end)>ms(s.start);

function validatedSegments(value, limit=12000) {
  const raw=segmentArray(value);
  if(!raw || !raw.length || raw.length>limit || !raw.every(valid))invalid();
  return raw;
}

function readSource(bytes,{maxSegments=12000, maxBytes=16*1024*1024}={}) {
  let zip,segments,targeted=false,editorial=[];
  try {
    zip=new Zip(bytes);
    const manifestMember=zip.getEntry('manifest.json');
    const manifest=manifestMember?JSON.parse(manifestMember.getData().toString('utf8')):null;
    if(manifestMember&&(!manifest||typeof manifest!=='object'||Array.isArray(manifest)))invalid();
    targeted=!!manifest?.targeted_v1;
    // A legacy source may have no manifest at all. A detached targeted proof
    // is not a legacy source: fail closed rather than lose its revision rules.
    if(!targeted&&zip.getEntry('review.json')){let review;try{review=JSON.parse(zip.readAsText('review.json'));}catch{if(manifestMember)invalid();}
      if(review?.targeted_v1)invalid();}
    const entry=zip.getEntry('raw/segments.json');
    if(!entry || entry.header.size>maxBytes)invalid();
    segments=validatedSegments(JSON.parse(entry.getData().toString('utf8').replace(/^\uFEFF/,'')),maxSegments);
    if(targeted){const review=JSON.parse(zip.readAsText('review.json')).targeted_v1;
      if(!review||review.evidence_sha256!==manifest.targeted_v1.evidence_sha256)invalid();
      editorial=review.editorial_proposals||[];if(!Array.isArray(editorial)||editorial.length>60)invalid();
      const {digest}=require('./asrTargetedRevision');
      for(const q of editorial){if(!q||q.row_only!==true||!clean(q.display_text)||q.display_text===q.display_before||!segments.some(s=>digest(s)===q.source_row_sha256&&ms(s.start)===q.start_ms&&ms(s.end)===q.end_ms&&clean(s.text)===q.display_before))invalid();}
    }
  } catch { invalid(); }
  let index;
  return {segments,editorial,targeted,windowFor(start,end,text) {
    // A targeted revision has explicit canonical source changes; an editor may not
    // reintroduce a removed/replaced row through historical raw windows.
    if(targeted)return null;
    if(!index) {
      try {index=windowIndex(zip);}catch{invalid();}
    }
    return index.get(JSON.stringify([start,end,clean(text)])) || null;
  }};
}

function windowIndex(zip) {
  const matches=new Map(), entry=zip.getEntry('raw/windows.jsonl');
  if(!entry)return matches;
  const manifestEntry=zip.getEntry('manifest.json');
  if(!manifestEntry || manifestEntry.header.size>1024*1024 || entry.header.size>160*1024*1024) invalid();
  const m=JSON.parse(manifestEntry.getData().toString('utf8'));
  const record=m.files?.['raw/windows.jsonl'];
  if(!m.completed || m.processing_profile!=='windowed-review' || record?.bytes!==entry.header.size ||
      !Number.isFinite(m.pcm?.duration_seconds) || m.pcm?.sample_rate!==16000) invalid();
  const bytes=entry.getData();
  if(createHash('sha256').update(bytes).digest('hex')!==record.sha256)invalid();
  for(let p=0;p<bytes.length;){
    const next=bytes.indexOf(10,p), stop=next<0?bytes.length:next;
    if(stop-p>8*1024*1024)invalid();
    const line=bytes.toString('utf8',p,stop).trim();p=stop+1;
    if(!line)continue;
    const w=JSON.parse(line);
    if(w.status!=='decoded'||w.selected_by_vad!==true || !Number.isInteger(w.window_index) || w.window_index<0 ||
      !Array.isArray(w.model_segments_absolute) || !Array.isArray(w.model_segments_local) ||
      !Number.isSafeInteger(w.context_start_sample) || !Number.isSafeInteger(w.context_end_sample) ||
      w.context_start_sample<0 || w.context_end_sample<=w.context_start_sample) continue;
    const offset=w.context_start_sample/16000, limit=w.context_end_sample/16000;
    if(offset!==w.absolute_offset_seconds || ms(limit)>ms(m.pcm.duration_seconds))continue;
    w.model_segments_absolute.forEach((s,i)=>{
      const local=w.model_segments_local[i];
      if(!valid(s)||!valid(local)||s.start<offset || ms(s.end)>ms(limit) ||
        ms(offset+local.start)!==ms(s.start)||ms(offset+local.end)!==ms(s.end)||clean(s.text)!==clean(local.text)) return;
      const start=ms(s.start),end=ms(s.end),text=clean(s.text);
      const key=JSON.stringify([start,end,text]);
      const words=Array.isArray(s.words) && s.words.length<=800 && s.words.length===local.words?.length &&
        s.words.every((a,k)=>{
          const b=local.words[k];
          return a && b && clean(a.word) && clean(a.word)===clean(b.word) &&
            Number.isFinite(b.start) && Number.isFinite(b.end) && ms(offset+b.start)===ms(a.start) && ms(offset+b.end)===ms(a.end);
        }) ? s.words.map(a=>({w:clean(a.word),s:ms(a.start),e:ms(a.end)})) : [];
      if(matches.has(key)) {
        // Duplicate observations with incompatible timings support the line only.
        const prior=matches.get(key);
        if(JSON.stringify(prior.words)!==JSON.stringify(words))prior.words=[];
        return;
      }
      matches.set(key,{raw:{origin:'raw/windows.jsonl',window_index:w.window_index,model_segment_index:i,start,end,text},words});
    });
  }
  return matches;
}

// Every original interval/text must be present verbatim modulo normalization; any
// extra raw segment needs an exact decoded window in the trusted source ZIP.
function matchesRawSegments(source,segments) {
  if(!Array.isArray(segments)||segments.length<source.segments.length||segments.length>30000)return false;
  const key=(start,end,text)=>JSON.stringify([start,end,clean(text)]);
  const counts=new Map(), additions=new Set();
  for(const s of source.segments){
    const k=key(ms(s.start),ms(s.end),s.text);
    counts.set(k,(counts.get(k)||0)+1);
  }
  for(const s of segments){
    if(!Number.isSafeInteger(s?.start_ms)||!Number.isSafeInteger(s?.end_ms)||!clean(s.text))return false;
    const k=key(s.start_ms,s.end_ms,s.text),n=counts.get(k)||0;
    if(n>0)counts.set(k,n-1);
    else{
      if(additions.has(k)||!source.windowFor(s.start_ms,s.end_ms,s.text))return false;
      additions.add(k);
    }
  }
  return [...counts.values()].every(n=>n===0);
}
module.exports={validatedSegments,readSource,matchesRawSegments};
