'use strict';
// A piece of a public video for today's minutes and level. The same answer serves the chat,
// the plan and the site. It carries a place and measurements, not the lines themselves: the
// assistant reads those with read_public_fragment, which checks the permission every time.
const {LEVELS,pace,clipSeconds}=require('../db/speechPassages');
const {CLOSING}=require('./mentorGuide');
const Life=require('./lifeProgram');
const FIELDS=['kind','query','minutes','level','limit','cursor'];
const clean=(s,n)=>String(s??'').normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,n);
const clock=ms=>{
  const s=Math.floor(ms/1000),h=Math.floor(s/3600),two=n=>String(n).padStart(2,'0');
  return (h?h+':'+two(Math.floor(s/60)%60):Math.floor(s/60))+':'+two(s%60);
};
const path=x=>'/library.html?'+new URLSearchParams({public_corpus:x.slug,public_work:x.work,public_snapshot:x.snapshot,at:String(x.from),to:String(x.to)});
const view=x=>({title:clean(x.title,160),source:clean(x.creator,100),path:path(x),
  from_line:x.from+1,to_line:x.to+1,start:clock(x.start),end:clock(x.end),seconds:Math.round((x.end-x.start)/1000),
  words_per_minute:x.speed,pace:pace(x.speed),common_words_pct:x.common,...(x.subject?{subject:x.subject}:{}),...(x.said===undefined?{}:{[x.situation?'situation_words':'topic_lines']:x.said})});
const bad={ok:false,error:'BAD_EXCERPT_REQUEST'};

const listen='Lead it like this: 1) one thing to listen for; 2) the learner watches once without reading the lines; 3) tells the gist in any language; ';
const WITH_TEXT='Before you start, read lines from_line to to_line: read_public_fragment with material_id, line=from_line, count up to 20, then next_line until to_line. '+
  'Use only what these lines say. The captions were recognized automatically: if a word does not fit, say so and trust the sound. Do not paste the transcript or reveal the content before the first viewing. '+
  listen+'4) check the gist against the lines with one or two questions; 5) explain up to five useful words or phrases, quoting only the line where each occurs, and let the learner watch again; 6) the learner retells in two or three Hebrew sentences and you give one correction. ';
const WITHOUT_TEXT='An item without material_id has no transcript for you: never retell, quote or guess what is said. '+
  listen+'4) watches again with the lines and sends you the ones that stayed unclear; 5) retells in two or three Hebrew sentences. ';

function createVideoExcerpts(passages,refs){
  async function find({minutes,level='alef_plus',query='',limit=3,skip=0,works}={}){
    if(!Number.isInteger(minutes)||minutes<5||minutes>180||!LEVELS.includes(level))return bad;
    // query=life-<theme> stands for the words of that situation.
    const words=/^life-/.test(query)?Life.clipWords(query):undefined;
    if(words===null)return bad;
    let r;
    try{r=await passages({seconds:clipSeconds(minutes),level,...(words?{words}:{query}),limit,skip,...(works?{works}:{})});}
    catch{return {ok:false,error:'EXCERPTS_UNAVAILABLE'};}
    if(!r?.ok)return r?.error==='BAD_PASSAGE_REQUEST'?bad:{ok:false,error:'EXCERPTS_UNAVAILABLE'};
    return {ok:true,minutes,level,total:r.total,items:r.items.map(x=>view({...x,situation:!!words})),clips:r.items.map(({slug,work,snapshot})=>({slug,work,snapshot})),next:skip+limit<r.total&&r.items.length===limit?skip+limit:null};
  }
  // search_public_materials with minutes. The fields are the ones the tool already has, plus two.
  async function tool(a,base){
    if(Object.keys(a).some(k=>!FIELDS.includes(k))||!['any','video',undefined].includes(a.kind)||
      a.cursor!==undefined&&!/^clip\.\d{1,3}$/.test(a.cursor)||a.limit!==undefined&&!(Number.isInteger(a.limit)&&a.limit>=1&&a.limit<=5))
      return {...bad,hint:'minutes works for videos: use it with kind=video and, if needed, query, level, limit, cursor.'};
    const r=await find({minutes:a.minutes,level:a.level,query:a.query,limit:a.limit,skip:Number(a.cursor?.slice(5)||0)});
    if(!r.ok)return r;
    let ids=[];
    try{ids=refs?await refs(r.clips):[];}catch{/* The place and the link are still useful. */}
    return {ok:true,scope:'public',minutes:r.minutes,level:r.level,...(a.level===undefined?{level_assumed:true}:{}),
      items:r.items.map(({path:p,...x},i)=>({kind:'video_excerpt',...(ids[i]?{material_id:ids[i]}:{}),...x,url:base+p})),next_cursor:r.next===null?null:'clip.'+r.next,
      instruction:r.items.length?'Offer the first item in one sentence: title, length, pace. Give its url unchanged: it opens the video at this place and stops at the end. '+
        (r.items.every((_,i)=>ids[i])?WITH_TEXT:ids.some(Boolean)?WITH_TEXT+WITHOUT_TEXT:WITHOUT_TEXT)+'Other examples of a word: find_spoken_examples. '+
        (r.items[0].situation_words===undefined?'':'The clip was chosen by words of today’s situation that are heard in it. It may be about something else: say so, and choose the useful phrases for the situation. Another clip: next_cursor with the same query. ')+
        'subject=public_affairs means politics, war or religion. It fits any level when this part is easy enough: offer it as usual and name the subject in the same sentence. Too hard: a lower level or fewer minutes. Another video: next_cursor. pace and common_words_pct compare clips inside this library and do not certify a level.'+
        (a.level===undefined?' The level was assumed: ask whether the first clip is comfortable.':'')+' '+CLOSING:
        'No public video mentions this topic. Say so and offer the same time without a topic, or a simpler word for it.'};
  }
  return {find,tool};
}
module.exports={createVideoExcerpts,clock,path};
