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
function rowTime(r, source, o, row) {
  const hasTiming=own(r,'timing'), hasWords=own(r,'words');
  if (!hasTiming && !hasWords) return null;
  if (!source) fail('ORDER_VIDEO_SOURCE_REQUIRED',hasTiming?'timing':'words');
  const [start,end]=spanOf(r.timing);
  if (start==null || end==null || end<=start || Math.round((start+source.offset_seconds)*1000)<0)
    fail('ORDER_VIDEO_TIMING_INVALID','timing');
  const entry={o,t:start,end,end_o:o+1};
  if (!hasWords) return {entry};
  if (!Array.isArray(r.words) || r.words.length > MAX_WORDS) fail('ORDER_VIDEO_WORDS_INVALID','words');
  const words=[]; let priorStart=start, priorEnd=start;
  for (const item of r.words) {
    const [s,e]=spanOf(item);
    if (!item || typeof item.word!=='string' || !item.word.trim() || item.word.length>150 ||
        s==null || e==null || s<priorStart || e<priorEnd || e<=s || e>end) fail('ORDER_VIDEO_WORDS_INVALID','words');
    words.push({w:item.word.trim(),s:Math.round(s*1000),e:Math.round(e*1000)});
    priorStart=s; priorEnd=e;
  }
  if (!words.length) return {entry};
  const word=RowWordTiming.buildVerifiedRow(o,row.hebrew_plain,row.hebrew_niqqud,words);
  return {entry,...(word?{word}:{word_mismatch:true})};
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
      current:{video_id:source.video_id,basis_sha256:basis},previous:null},
    ...(words.length ? {word_timing:{schema:RowWordTiming.SCHEMA,rows:words}} : {})
  };
}
function timingCoverage(times) {
  const timed=times.filter(Boolean), highlighted=timed.filter(t=>t.word);
  return {rows_total:times.length,rows_with_timing:timed.length,rows_with_word_timing:highlighted.length,
    words_with_timing:highlighted.reduce((sum,t)=>sum+t.word.w.length/2,0),
    rows_without_word_timing:times.length-highlighted.length};
}
module.exports={cleanYoutube,rowTime,mediaMeta,timingCoverage};
