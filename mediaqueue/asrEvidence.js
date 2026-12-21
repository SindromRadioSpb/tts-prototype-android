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

// A decoder token may be whitespace only (e.g. a newline). This is not
// proof of acoustic silence: it merely cannot become a lexical study row.
// Fail closed unless the server's immutable, hashed decoder records establish
// exactly the same blank token(s) and interval. Punctuation, bidi controls and
// ordinary words do not qualify; no submitted lesson claim can authorize this.
const whitespace = s => typeof s==='string' && /^[\t\n\r ]+$/u.test(s);
const blankWord = w => w && whitespace(w.word) &&
  (w.text===undefined || whitespace(w.text)) &&
  Number.isFinite(w.start) && Number.isFinite(w.end) && ms(w.end)>ms(w.start);
const hash = b => createHash('sha256').update(b).digest('hex');
function verifiedBlankRows(zip,manifest,segmentsBytes,raw,limit) {
  if(!raw || !raw.length || raw.length>limit || manifest?.completed!==true ||
     manifest.processing_profile!=='windowed-review' || manifest.targeted_v1 ||
     manifest.segments!==raw.length || manifest.pcm?.sample_rate!==16000 ||
     !Number.isSafeInteger(manifest.pcm.samples) || manifest.pcm.samples<=0 ||
     !Number.isFinite(manifest.pcm.duration_seconds) ||
     Math.abs(manifest.pcm.samples/16000-manifest.pcm.duration_seconds)>.001)invalid();
  function member(name,max) {
    const e=zip.getEntry(name),r=manifest.files?.[name];
    if(!e || e.header.size>max || r?.bytes!==e.header.size)invalid();
    const b=e.getData();
    if(hash(b)!==r.sha256)invalid();
    return b;
  }
  if(manifest.files?.['raw/segments.json']?.bytes!==segmentsBytes.length ||
     manifest.files?.['raw/segments.json']?.sha256!==hash(segmentsBytes))invalid();
  const jsonl=member('raw/segments.jsonl',160*1024*1024).toString('utf8').trim().split(/\r?\n/).map(JSON.parse);
  if(JSON.stringify(jsonl)!==JSON.stringify(raw))invalid();
  const windows=new Map(), wb=member('raw/windows.jsonl',160*1024*1024);
  for(let p=0;p<wb.length;){
    const next=wb.indexOf(10,p),end=next<0?wb.length:next;
    if(end-p>8*1024*1024)invalid();
    const line=wb.toString('utf8',p,end).trim();p=end+1;
    if(!line)continue;
    const w=JSON.parse(line);
    if(!Number.isInteger(w.window_index)||w.window_index<0||windows.has(w.window_index))invalid();
    windows.set(w.window_index,w);
  }
  const omitted=[],segments=[],sourceIndices=[];
  for(let i=0;i<raw.length;i++){
    const r=raw[i];
    if(valid(r)){segments.push(r);sourceIndices.push(i);continue;}
    if(!r || !whitespace(r.text) || !Number.isFinite(r.start) || !Number.isFinite(r.end) ||
       r.start<0 || ms(r.end)<=ms(r.start) || ms(r.end)>ms(manifest.pcm.duration_seconds) ||
       !Array.isArray(r.words) || !r.words.length || r.words.length>800 ||
       !Array.isArray(r.word_provenance) || r.word_provenance.length!==r.words.length)invalid();
    for(let k=0;k<r.words.length;k++){
      const b=r.words[k],q=r.word_provenance[k],w=windows.get(q?.window_index);
      if(!blankWord(b)|| b.start<r.start || b.end>r.end ||
         (k && ms(b.start)<ms(r.words[k-1].end)) ||
         !Number.isInteger(q?.model_segment_index)||q.model_segment_index<0 ||
         !Number.isInteger(q?.model_word_index)||q.model_word_index<0 ||
         q.window_index!==r.source_window_index || q.model_segment_index!==r.source_model_segment_index ||
         !blankWord(q.raw_word)||JSON.stringify(q.raw_word)!==JSON.stringify(b) ||
         w?.status!=='decoded'||w.selected_by_vad!==true ||
         !Number.isSafeInteger(w.context_start_sample)||!Number.isSafeInteger(w.context_end_sample)||
         w.context_start_sample<0||w.context_end_sample<=w.context_start_sample||
         w.context_end_sample>manifest.pcm.samples||w.absolute_offset_seconds!==w.context_start_sample/16000)invalid();
      const absolute=w.model_segments_absolute?.[q.model_segment_index]?.words?.[q.model_word_index];
      const local=w.model_segments_local?.[q.model_segment_index]?.words?.[q.model_word_index];
      if(!blankWord(absolute)||!blankWord(local)||JSON.stringify(absolute)!==JSON.stringify(b)||
         local.word!==b.word||local.probability!==b.probability||
         ms(local.start+w.absolute_offset_seconds)!==ms(b.start)||
         ms(local.end+w.absolute_offset_seconds)!==ms(b.end)||
         ms(b.start)<ms(w.context_start_sample/16000)||ms(b.end)>ms(w.context_end_sample/16000))invalid();
    }
    if(ms(r.words[0].start)!==ms(r.start)||ms(r.words.at(-1).end)!==ms(r.end))invalid();
    omitted.push({source_index:i,start_ms:ms(r.start),end_ms:ms(r.end),kind:'decoder_whitespace_only'});
  }
  if(!segments.length||!omitted.length)invalid();
  return {segments,sourceIndices,omitted};
}

function readSource(bytes,{maxSegments=12000, maxBytes=16*1024*1024}={}) {
  let zip,segments,sourceIndices,omitted=[],targeted=false,editorial=[];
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
    const sourceBytes=entry.getData(),data=JSON.parse(sourceBytes.toString('utf8').replace(/^\uFEFF/,''));
    const raw=segmentArray(data);
    if(raw?.length && raw.every(valid)){
      segments=validatedSegments(data,maxSegments);
      sourceIndices=segments.map((_,i)=>i);
    }else{
      ({segments,sourceIndices,omitted}=verifiedBlankRows(zip,manifest,sourceBytes,raw,maxSegments));
    }
    if(targeted){const review=JSON.parse(zip.readAsText('review.json')).targeted_v1;
      if(!review||review.evidence_sha256!==manifest.targeted_v1.evidence_sha256)invalid();
      editorial=review.editorial_proposals||[];if(!Array.isArray(editorial)||editorial.length>60)invalid();
      const {digest}=require('./asrTargetedRevision');
      for(const q of editorial){if(!q||q.row_only!==true||!clean(q.display_text)||q.display_text===q.display_before||!segments.some(s=>digest(s)===q.source_row_sha256&&ms(s.start)===q.start_ms&&ms(s.end)===q.end_ms&&clean(s.text)===q.display_before))invalid();}
    }
  } catch { invalid(); }
  let index;
  return {segments,sourceIndices,omitted,editorial,targeted,windowFor(start,end,text) {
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
// Whitespace exception is deliberately narrower than repaired-source edits:
// every remaining lexical cue must still have its complete original interval
// represented in the learning table, not merely hidden in the raw track.
function matchesLexicalIntervals(source,rows){
  if(!Array.isArray(rows))return false;
  const intervals=new Map(), key=(a,b)=>JSON.stringify([a,b]);
  for(const r of rows){
    const k=key(r.start_ms,r.end_ms);
    intervals.set(k,(intervals.get(k)||0)+1);
  }
  return source.segments.every(s=>{
    const k=key(ms(s.start),ms(s.end)), n=intervals.get(k)||0;
    if(n<1)return false;
    intervals.set(k,n-1);
    return true;
  });
}
module.exports={validatedSegments,readSource,matchesRawSegments,matchesLexicalIntervals};
