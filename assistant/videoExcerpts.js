'use strict';
// A piece of a public video for today's minutes and level. The same answer serves the chat,
// the plan and the site. It carries a place and measurements, never the transcript: most
// videos give no permission to quote their text to an assistant.
const {LEVELS,pace,clipSeconds}=require('../db/speechPassages');
const FIELDS=['kind','query','minutes','level','limit','cursor'];
const clean=(s,n)=>String(s??'').normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,n);
const clock=ms=>{
  const s=Math.floor(ms/1000),h=Math.floor(s/3600),two=n=>String(n).padStart(2,'0');
  return (h?h+':'+two(Math.floor(s/60)%60):Math.floor(s/60))+':'+two(s%60);
};
const path=x=>'/library.html?'+new URLSearchParams({public_corpus:x.slug,public_work:x.work,public_snapshot:x.snapshot,at:String(x.from),to:String(x.to)});
const view=x=>({title:clean(x.title,160),source:clean(x.creator,100),path:path(x),
  from_line:x.from+1,to_line:x.to+1,start:clock(x.start),end:clock(x.end),seconds:Math.round((x.end-x.start)/1000),
  words_per_minute:x.speed,pace:pace(x.speed),common_words_pct:x.common,...(x.said===undefined?{}:{topic_lines:x.said})});
const bad={ok:false,error:'BAD_EXCERPT_REQUEST'};

function createVideoExcerpts(passages){
  async function find({minutes,level='alef_plus',query='',limit=3,skip=0,works}={}){
    if(!Number.isInteger(minutes)||minutes<5||minutes>180||!LEVELS.includes(level))return bad;
    let r;
    try{r=await passages({seconds:clipSeconds(minutes),level,query,limit,skip,...(works?{works}:{})});}
    catch{return {ok:false,error:'EXCERPTS_UNAVAILABLE'};}
    if(!r?.ok)return r?.error==='BAD_PASSAGE_REQUEST'?bad:{ok:false,error:'EXCERPTS_UNAVAILABLE'};
    return {ok:true,minutes,level,total:r.total,items:r.items.map(view),next:skip+limit<r.total&&r.items.length===limit?skip+limit:null};
  }
  // search_public_materials with minutes. The fields are the ones the tool already has, plus two.
  async function tool(a,base){
    if(Object.keys(a).some(k=>!FIELDS.includes(k))||!['any','video',undefined].includes(a.kind)||
      a.cursor!==undefined&&!/^clip\.\d{1,3}$/.test(a.cursor)||a.limit!==undefined&&!(Number.isInteger(a.limit)&&a.limit>=1&&a.limit<=5))
      return {...bad,hint:'minutes works for videos: use it with kind=video and, if needed, query, level, limit, cursor.'};
    const r=await find({minutes:a.minutes,level:a.level,query:a.query,limit:a.limit,skip:Number(a.cursor?.slice(5)||0)});
    if(!r.ok)return r;
    return {ok:true,scope:'public',minutes:r.minutes,level:r.level,...(a.level===undefined?{level_assumed:true}:{}),
      items:r.items.map(({path:p,...x})=>({kind:'video_excerpt',...x,url:base+p})),next_cursor:r.next===null?null:'clip.'+r.next,
      instruction:r.items.length?'Offer the first item in one sentence: title, length, pace. Give its url unchanged: it opens the video at this place and stops at the end. '+
        'You have no transcript, so never retell, quote or guess what is said. Lead it like this: 1) one thing to listen for; 2) the learner watches once without reading the lines; 3) tells the gist in any language; '+
        '4) watches again with the lines and sends you the ones that stayed unclear; 5) retells in two or three Hebrew sentences. Explain unclear words with find_spoken_examples. '+
        'Too hard: a lower level or fewer minutes. Another video: next_cursor. pace and common_words_pct compare clips inside this library and do not certify a level.'+
        (a.level===undefined?' The level was assumed: ask whether the first clip is comfortable.':''):
        'No public video mentions this topic. Say so and offer the same time without a topic, or a simpler word for it.'};
  }
  return {find,tool};
}
module.exports={createVideoExcerpts,clock,path};
