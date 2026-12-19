'use strict';
// Agent-supplied times live in the source clock; the playback binding applies offset once.
const Playback = require('../public/js/playback-source.js');
const RowWordTiming = require('../public/js/row-word-timing.js');
const MAX_SECONDS = 86400;
const MAX_WORDS = 256;
const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
function fail(code, field) { throw Object.assign(new Error(code), { code, detail: { field } }); }
function seconds(value, {signed=false, max=MAX_SECONDS}={}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < (signed ? -max : 0) || value > max) return null;
  return Math.round(value * 1000) / 1000 || 0;
}
function cleanYoutube(s) {
  if (!s || s.kind !== 'youtube') return null;
  const id = Playback.parseVideoId(s.url);
  if (!id || new URL(s.url.trim()).protocol !== 'https:') fail('ORDER_YOUTUBE_SOURCE_INVALID','source.url');
  const offset = own(s,'offset_seconds') ? seconds(s.offset_seconds,{signed:true,max:10800}) : 0;
  if (offset == null) fail('ORDER_YOUTUBE_OFFSET_INVALID','source.offset_seconds');
  let start;
  try { start=Playback.parseStartSeconds(s.url,{strict:true}); }
  catch(e) { if(e.code==='PLAYBACK_START_INVALID')fail('ORDER_YOUTUBE_URL_TIME_INVALID','source.url');throw e; }
  return { kind:'youtube', url: 'https://www.youtube.com/watch?v='+id, video_id:id,
    offset_seconds:offset, ...(start != null ? {start_seconds:start} : {}) };
}
const spanOf=(v)=>v&&typeof v==='object'&&!Array.isArray(v) ? [seconds(v.start),seconds(v.end)] : [];
function reviewKey(row,entry) {
  const words=require('../public/js/reader-morph').words(row.hebrew_plain??row.he_plain??'');
  return JSON.stringify([words.map(RowWordTiming.skeleton),entry.t,entry.end]);
}
function rowTime(r, source, o, row) {
  const hasTiming=own(r,'timing'), hasWords=own(r,'words');
  if (!hasTiming && !hasWords) return null;
  if (!source) fail('ORDER_VIDEO_SOURCE_REQUIRED',hasTiming?'timing':'words');
  const [start,end]=spanOf(r.timing);
  if (start==null || end==null || end<=start || Math.round((start+source.offset_seconds)*1000)<0)
    fail('ORDER_VIDEO_TIMING_INVALID','timing');
  const entry={o,t:start,end,end_o:o+1};
  let review;
  if(r.audio_review!==undefined){
    const a=r.audio_review;
    if(!a||typeof a.row!=='boolean'||typeof a.words!=='boolean'||typeof a.note!=='string'||!a.note.trim()||a.note.length>2000)fail('ORDER_AUDIO_REVIEW_INVALID','audio_review');
    review={...a,key:reviewKey(row,entry)};
  }
  const base={entry,...(review?{audio_review:review}:{})};
  if (!hasWords) return base;
  if (!Array.isArray(r.words) || r.words.length > MAX_WORDS) fail('ORDER_VIDEO_WORDS_INVALID','words');
  const words=[]; let priorStart=start, priorEnd=start;
  for (const item of r.words) {
    const [s,e]=spanOf(item);
    if (!item || typeof item.word!=='string' || !item.word.trim() || item.word.length>150 ||
        s==null || e==null || s<priorStart || e<priorEnd || e<=s || e>end) fail('ORDER_VIDEO_WORDS_INVALID','words');
    words.push({w:item.word.trim(),s:Math.round(s*1000),e:Math.round(e*1000)});
    priorStart=s; priorEnd=e;
  }
  if (!words.length) return base;
  const word=RowWordTiming.buildVerifiedRow(o,row.hebrew_plain,row.hebrew_niqqud,words);
  return {...base,...(word?{word}:{word_mismatch:true,
    ...(words.some(w=>Math.round(w.e/10)<=Math.round(w.s/10))?{word_reason:'WORD_DURATION_LOST_IN_STORAGE'}:{})})};
}
async function mediaMeta(source, times, at, rows) {
  if (!source) return {};
  const entries=times.filter(Boolean).map(t=>t.entry);
  if (entries.some((e,i)=>i&&e.t<entries[i-1].t)) fail('ORDER_VIDEO_TIMING_CONFLICT','timing');
  const words=times.filter(t=>t&&t.word).map(t=>t.word);
  const audio={v:1,video:{platform:'youtube',videoId:source.video_id,url:source.url}};
  if(entries.length) {
    audio.timing={entries};
    audio.timingSource='assistant-video-timing';
    audio.timingMap={source:'assistant-video-timing',row_seg_idx:times.map((t,i)=>t?i:null)};
  }
  const basis=await Playback.timingBasis(audio,rows);
  const playback=Playback.append(null,{url:source.url,offset_ms:Math.round(source.offset_seconds*1000)},{now:at,basis_sha256:basis});
  return {
    playback_source:playback,
    source:{audio},
    assistant_video_timing:{schema:'assistant-video-timing-v1',playback_revision:playback.revision,
      current:{video_id:source.video_id,basis_sha256:basis,
        audio_reviews:times.flatMap((t,i)=>t?.audio_review?[{order_index:i,...t.audio_review}]:[])},previous:null},
    ...(words.length ? {word_timing:{schema:RowWordTiming.SCHEMA,rows:words}} : {})
  };
}
function timingCoverage(times) {
  const timed=times.filter(Boolean), highlighted=timed.filter(t=>t.word);
  return {rows_total:times.length,rows_with_timing:timed.length,rows_with_word_timing:highlighted.length,
    words_with_timing:highlighted.reduce((sum,t)=>sum+t.word.w.length/2,0),
    rows_without_word_timing:times.length-highlighted.length};
}
// Recheck against the final row after multipart replacement/editorial merges.
// Raw evidence is retained only in staged order parts, never reconstructed by guessing.
function finalTimes(times,rows,source) {
  return rows.map((row,i)=>{
    const t=times[i];if(!t)return null;
    if(t.word_evidence){
      return rowTime({timing:{start:t.entry.t,end:t.entry.end},words:t.word_evidence,
        ...(t.audio_review?.key===reviewKey(row,t.entry)?{audio_review:t.audio_review}:{})},source,i,row);
    }
    if(t.word){
      const morph=require('../public/js/reader-morph');
      const plain=morph.words(row.hebrew_plain??row.he_plain??'');
      const display=RowWordTiming.rowWords(plain,morph.words(row.hebrew_niqqud??row.he_niqqud??''));
      const layer={schema:RowWordTiming.SCHEMA,rows:[t.word]};
      const spans=display&&RowWordTiming.wordsFor(layer,i,display);
      if(spans?.some(p=>p[1]<=p[0]))return {entry:t.entry,word_mismatch:true,word_reason:'WORD_ZERO_DURATION'};
      const verified=spans&&RowWordTiming.buildVerifiedRow(i,row.hebrew_plain??row.he_plain??'',row.hebrew_niqqud??row.he_niqqud??'',
        plain.map((w,k)=>({w,s:spans[k]?.[0],e:spans[k]?.[1]})));
      if(!verified)return {entry:t.entry,word_mismatch:true,word_reason:'WORD_TEXT_OR_DURATION_INVALID'};
      if(spans.some(p=>p[0]<Math.round(t.entry.t*1000)||p[1]>Math.round(t.entry.end*1000)))return {entry:t.entry,word_mismatch:true,word_reason:'WORD_OUTSIDE_ROW'};
    }
    return t;
  });
}
function qualityReport(times,rows,gloss=[],contextRequired=true) {
  const {rowGlossInput,rowGlossKey}=require('../publication/glossRowKey');
  const coverage=timingCoverage(times), without=[],contextMissing=[],diagnostics=[];
  let contextRows=0,contextWords=0,contextCovered=0;
  const hints=new Map(gloss.map(g=>[g.order_index,g]));
  const meaningful=x=>typeof x==='string'&&/[\p{L}\p{N}]/u.test(x);
  rows.forEach((row,i)=>{
    const t=times[i];
    const reasons=[];
    let first=null,last=null;
    if(t?.word){
      const morph=require('../public/js/reader-morph');
      const display=RowWordTiming.rowWords(morph.words(row.hebrew_plain??row.he_plain??''),morph.words(row.hebrew_niqqud??row.he_niqqud??''));
      const spans=display&&RowWordTiming.wordsFor({rows:[t.word]},i,display);
      if(spans?.length){first=spans[0][0]/1000;last=spans.at(-1)[1]/1000;
        if(first-t.entry.t>0.75)reasons.push('ROW_START_BEFORE_DISPLAYED_WORDS');
        if(t.entry.end-last>0.75)reasons.push('ROW_END_AFTER_DISPLAYED_WORDS');
      }
    }
    if(t?.word_mismatch)reasons.push(t.word_reason||'WORD_TEXT_MISMATCH');
    const reviewed=!!t?.audio_review&&t.audio_review.key===reviewKey(row,t.entry)&&t.audio_review.row===true;
    diagnostics.push({order_index:i,row_number:i+1,reasons,row_timing:t?{start:t.entry.t,end:t.entry.end}:null,
      first_word_start:first,last_word_end:last,words_available:!!t?.word,
      audio_review:reviewed?'agent_reported':'not_reviewed',
      boundary_review_required:(reasons.some(r=>r.startsWith('ROW_'))||!!t?.word_mismatch)&&!reviewed});
    if(!t?.word)without.push({order_index:i,reason:!t?'NO_ROW_TIMING':t.word_reason||(t.word_mismatch?'WORD_TEXT_MISMATCH':'NO_WORD_TIMING')});
    const input=rowGlossInput(row);if(!input)return;
    contextRows++;contextWords+=input.words.length;
    const g=hints.get(i),valid=g?.key===rowGlossKey(row)&&Array.isArray(g.glosses)&&g.glosses.length===input.words.length;
    const missing=[];
    for(let k=0;k<input.words.length;k++){
      const covered=valid&&(meaningful(g.glosses[k]?.gloss)||(g.mwe||[]).some(m=>Number.isInteger(m.from)&&Number.isInteger(m.to)&&m.from>=0&&m.to<input.words.length&&m.from<=k&&k<=m.to&&meaningful(m.gloss)));
      if(covered)contextCovered++;else missing.push(k);
    }
    if(missing.length)contextMissing.push({order_index:i,reason:valid?'CONTEXT_WORDS_MISSING':'CONTEXT_LAYER_MISSING_OR_STALE',word_indices:missing});
  });
  return {...coverage,full_word_timing:coverage.rows_with_word_timing===rows.length,
    verification:'Structural text/time checks only. Audio review is an agent report, not independently verified listening.',
    row_diagnostics:diagnostics,rows_needing_boundary_review:diagnostics.filter(d=>d.boundary_review_required).map(d=>d.row_number),
    rows_without_reliable_words:without,context:{required:contextRequired,rows_total:contextRows,
      rows_complete:contextRows-contextMissing.length,words_total:contextWords,words_covered:contextCovered,
      complete:!contextMissing.length,missing:contextMissing}};
}
module.exports={cleanYoutube,rowTime,mediaMeta,timingCoverage,finalTimes,qualityReport};
