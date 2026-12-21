'use strict';
// The sequence uses the user's explicit known marks. Encountering a word in the
// plan is useful for spacing repetitions but never changes the learner's record.
const crypto = require('node:crypto');
const { MediaQueueError, inspectAsrZip } = require('./mediaQueueRepo');
const { segmentsFromAsrZip, asrWordsFromZip } = require('../editor/mediaJob');
const AdmZip = require('adm-zip');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const fail = (detail) => { throw new MediaQueueError('MENTOR_BAD_ARCHIVE', 422, detail); };
const clean = s => String(s || '').normalize('NFD').replace(/[\u0591-\u05c7]/gu, '');
const words = text => clean(text).match(/[א-ת]+/gu) || [];
const allowed = new Set(['manifest.json','raw/segments.json','raw/segments.jsonl','raw/windows.jsonl','transcript.txt',
  'transcript.srt','transcript.vtt','review.json','qc.json','README.txt','report.txt','run.log']);
const pct = n => Math.round(100 * n);
const finiteSeconds = n => Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;

function inspect(bytes, meta, {allowTargeted=false,allowVerifiedWhitespace=false}={}) {
  inspectAsrZip(bytes, { maxUnpacked: 160 * 1024 * 1024 });
  if (sha(bytes) !== meta.sha256) fail('hash');
  const z = new AdmZip(bytes), seen = new Set();
  const manifest = JSON.parse(z.readAsText('manifest.json'));
  if (manifest.targeted_v1 && !allowTargeted) fail('targeted_owner_only');
  if (manifest.processing_profile !== 'windowed-review' || manifest.status !== 'completed' ||
      manifest.effective_transcribe_options?.language !== 'he' ||
      !/^[a-f0-9]{64}$/.test(manifest.audio?.sha256 || '') ||
      manifest.pcm?.belongs_to_audio_sha256 !== manifest.audio.sha256 ||
      !new RegExp('^' + meta.video_id + '_ASR(?:_[0-9]+)?\\.zip$').test(manifest.archive_name)) fail('source');
  for (const e of z.getEntries()) {
    if (!allowed.has(e.entryName) || seen.has(e.entryName) || e.isDirectory) fail('files');
    seen.add(e.entryName);
    if (e.entryName === 'manifest.json') continue;
    const file = manifest.files?.[e.entryName];
    if (!file || file.bytes !== e.header.size || sha(e.getData()) !== file.sha256) fail('file_hash');
  }
  for (const file of ['raw/segments.json','raw/windows.jsonl','review.json','qc.json']) if (!seen.has(file)) fail('missing');
  const duration = manifest.pcm.duration_seconds;
  if (!Number.isFinite(duration) || duration < .1 || duration > 43200 ||
      (meta.duration_sec && Math.abs(meta.duration_sec - duration) > Math.max(4, duration * .01))) fail('duration');
  const data = segmentsFromAsrZip(bytes), timed = asrWordsFromZip(bytes);
  let omitted=[];
  // The normal projector drops whitespace-only decoder rows. An explicitly
  // admitted held source may retain those immutable records in its ASR ZIP,
  // but only the already strict, hash- and native-window-bound evidence gate
  // can account for the difference. Never relax ordinary/targeted admission.
  if (allowVerifiedWhitespace && !manifest.targeted_v1 && data.segments.length !== manifest.segments) {
    try {
      const evidence=require('./asrEvidence').readSource(bytes,{maxSegments:12000,maxBytes:160*1024*1024});
      if(evidence.segments.length===data.segments.length &&
         evidence.segments.length+evidence.omitted.length===manifest.segments)
        omitted=evidence.omitted;
    } catch { fail('segments'); }
  }
  if (data.segments.some(s => s.start_ms < 0 || s.end_ms > duration * 1000 + 150) ||
      !data.audio || data.segments.length > 30000 || data.segments.length + omitted.length !== manifest.segments) fail('segments');
  const tokens = data.segments.flatMap(s => words(s.text));
  if (!tokens.length || tokens.length > 150000) fail('no_hebrew');
  const freq = new Map();
  for (const t of tokens) freq.set(t, (freq.get(t) || 0) + 1);
  const shingles = new Set();
  for (let i=0; i+4 < tokens.length; i++) shingles.add(sha(tokens.slice(i,i+5).join(' ')).slice(0,16));
  const review = JSON.parse(z.readAsText('review.json')), retry = review.gap_retry?.attempts || [];
  let covered = 0, prev = 0;
  for (const s of data.segments) { covered += Math.max(0,s.end_ms-Math.max(prev,s.start_ms)); prev=Math.max(s.end_ms,prev); }
  const metrics = { words:tokens.length, unique:freq.size, wpm:Math.round(60*tokens.length/duration),
    speech_percent:pct(covered/(duration*1000)), segments:data.segments.length, timed_words:timed.length,
    gaps:data.gaps.length, retries:retry.length, unresolved:retry.filter(a => a.status !== 'recovered').length,
    model:manifest.targeted_v1?'targeted_revision':String(manifest.model?.id || '').slice(0,100), language:'he', accuracy_validated:false,
    asr_seconds:finiteSeconds(manifest.timings?.asr_generator_seconds), retry_seconds:finiteSeconds(meta.retry_seconds),
    total_seconds:finiteSeconds(manifest.timings?.wall_through_validation_seconds), ...(omitted.length?{decoder_whitespace_rows:omitted.length}:{}) };
  return { audio:manifest.audio.sha256, seconds:Math.max(1, Math.round(duration)), profile:manifest.processing_profile,
    metrics, features:{ words:[...freq], phrases:[...shingles].sort().slice(0,2048) } };
}

async function knownSet(manual, vocabulary, keying) {
  const keys = new Set(Object.entries(manual || {}).filter(([,v]) => v === 'known').map(([k])=>k));
  const known = new Set(), plain = new Set();
  for (const k of keys) if (/^[א-ת]+(?:#.*)?$/.test(k)) plain.add(k.split('#')[0]);
  const pending = [];
  for (const w of vocabulary) if (plain.has(w)) known.add(w); else pending.push(w);
  if (keying && [...keys].some(k=>k.startsWith('pid:'))) {
    const n = keying.MAX_WORDS || 100;
    for(let i=0;i<pending.length;i+=n) {
      const resolved = await keying.resolveWords(pending.slice(i,i+n).map(surface=>({surface})));
      for(const v of resolved.results) if(!v.ambiguous && v.keyable && keys.has(v.item_key)) known.add(v.surface);
      await new Promise(resolve=>setImmediate(resolve));
    }
  }
  return { known, hasMarks:keys.size>0 };
}

// A shorter clip may be inside a compilation. Five-word sequences provide evidence,
// never a deletion rule. A sample of long texts bounds the memory spent on comparisons.
function rank(items, known, { course=false, count=30, order='playlist', avoid_repeats=course }={}) {
  const candidates = items.map(x=>{
    const { words:freq, phrases } = x.features;
    const total = Math.max(1,x.metrics.words);
    const familiar = freq.reduce((n,[w,c]) => n + (known.has(w) ? c : 0),0);
    const fresh = freq.filter(([w])=>!known.has(w)).map(([w])=>w);
    const novelty = 1-familiar/total;
    const score = Math.round(100*(.43*novelty + .23*Math.min(1,x.metrics.wpm/185) +
      .18*Math.min(1, fresh.length/80) + .10*Math.min(1,x.seconds/600) +
      .06*Math.min(1,x.metrics.unresolved/3)));
    return { ...x, fresh, phrases, score, known_percent:pct(familiar/total), unfamiliar:fresh.length };
  });
  candidates.sort((a,b)=>(course ? a.score-b.score : order==='short' ? a.seconds-b.seconds :
    order==='long' ? b.seconds-a.seconds : order==='title' ? a.title.localeCompare(b.title,'he',{numeric:true}) : 0) ||
    a.position-b.position || a.asset_id.localeCompare(b.asset_id));
  const rows=[], excluded=[], seen=new Map(), videos=new Set();
  for(const x of candidates) {
    if(videos.has(x.video_id)) continue;
    const counts=new Map();
    for(const p of x.phrases) for(const i of seen.get(p)||[]) counts.set(i,(counts.get(i)||0)+1);
    let overlap=0, match=null;
    for(const [i,n] of counts) {
      const ratio=n/Math.max(1,Math.min(x.phrases.length,rows[i].sample));
      if(n>=4 && ratio>overlap){overlap=ratio;match=rows[i].asset_id;}
    }
    // Never discard a long episode because one very short clip appears inside it.
    if(avoid_repeats && overlap>=.72 && (counts.get(rows.findIndex(r=>r.asset_id===match))||0)>=x.phrases.length*.62) {
      excluded.push({asset_id:x.asset_id,reason:'overlap',similar_to:match,overlap:pct(overlap)});continue;
    }
    const i=rows.length;
    for(const p of x.phrases) { if (!seen.has(p)) seen.set(p,[]); seen.get(p).push(i); }
    videos.add(x.video_id);
    const {features, phrases, ...view}=x;
    rows.push({...view,sample:phrases.length,overlap:pct(overlap),similar_to:match});
    if(!course && rows.length>=count) break;
  }
  // Take one lesson per ascending band instead of returning N nearly identical
  // easy clips. Prefer vocabulary recurring in the last four lessons and fewer
  // unresolved ASR gaps. The first lesson is always the most accessible one.
  const size=Math.min(rows.length,count),chosen=[],encountered=new Set(),recent=[];
  for(let i=0;i<size;i++){
    const start=Math.floor(i*rows.length/size),end=Math.floor((i+1)*rows.length/size);
    const review=new Set(recent.flat());
    const utility=x=>{
      const repeat=x.fresh.filter(w=>review.has(w)).length;
      return Math.min(8,repeat)*2-Math.min(x.metrics.unresolved,8)*2-x.overlap/12-x.score/30;
    };
    let best=rows[start];
    if(i>0) for(let j=start+1;j<end;j++)if(utility(rows[j])>utility(best))best=rows[j];
    const {sample,fresh,...x}=best;
    const practice=fresh.filter(w=>review.has(w));
    const newWords=fresh.filter(w=>!encountered.has(w));
    chosen.push({...x,ordinal:i+1,repeated:fresh.length-newWords.length,new_in_course:newWords.length,
      ...(course?{focus:newWords.slice(0,5),revisit:practice.slice(0,5)}:{})});
    recent.push(fresh);if(recent.length>4)recent.shift();
    for(const w of fresh)encountered.add(w);
  }
  return {rows:chosen,excluded,seconds:chosen.reduce((s,x)=>s+x.seconds,0)};
}
module.exports={inspect,rank,knownSet,sha};
