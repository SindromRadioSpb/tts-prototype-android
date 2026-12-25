'use strict';
// Which part of a public video suits this learner today: minutes, level, optional topic.
// Works on clocks and word counts only. No transcript leaves this module, no learner data
// comes in. «Easier» means slower speech with more of the words that are frequent in the
// same library. It is an order inside this library, never a certified language level.
// The subject counts too: slow speech about elections is still a hard start for a beginner.
const LEVELS=['start','alef','alef_plus','bet','bet_plus','gimel','dalet','he','vav'];
const list=require('../content/hebrew-spoken-frequency-v1.json').forms.split(' ');
const rankOf=new Map(list.map((w,i)=>[w,i]));
const bare=w=>String(w||'').normalize('NFC').replace(/[\u0591-\u05c7]/g,'').replace(/['’]/g,'׳').replace(/"/g,'״');
// One or two attached letters (ו, ה, ב, כ, ל, מ, ש) do not make a frequent word rare.
function rank(word){
  const w=bare(word);
  let best=rankOf.get(w)??Infinity;
  for(let k=1;k<=2&&w.length-k>=2&&/^[ובהכלמש]+$/.test(w.slice(0,k));k++)best=Math.min(best,(rankOf.get(w.slice(k))??Infinity)+100);
  return best;
}
// Politics, war, religion as a subject, academic talk. A name for what the lines are about.
const affairs=new Set(Object.values(require('../content/hebrew-public-affairs-words-v1.json').groups).join(' ').split(' '));
function aboutAffairs(word){
  const w=bare(word);
  for(let k=0;k<=3&&w.length-k>=2;k++){
    if(k&&!'ובהכלמש'.includes(w[k-1]))return false;
    if(affairs.has(w.slice(k)))return true;
  }
  return false;
}
const COMMON=1500,SIZE=12,PAUSE=1200;
const ends=s=>/[.?!…]["״”»)\]]*\s*$/u.test(s);

// 12 bytes per line: start and end in ms, words, common words, flags (1 a sentence ends here, 2 not clean Hebrew), words of public affairs.
const unclear=s=>/\[[^\]]*\]|לא ברור/u.test(s)||(s.match(/[a-z]{2,}/giu)||[]).length>2;
function pack(view){
  const out=Buffer.alloc(view.count*SIZE);
  for(let i=0;i<view.count;i++){
    const r=view.at(i),words=r.p.filter(w=>/[א-ת]/u.test(w)),at=i*SIZE;
    if(r.range&&r.range[1]<2**32){out.writeUInt32LE(Math.round(r.range[0]),at);out.writeUInt32LE(Math.round(r.range[1]),at+4);}
    out[at+8]=Math.min(255,words.length);
    out[at+9]=Math.min(255,words.filter(w=>rank(w)<COMMON).length);
    out[at+10]=(ends(r.plain)?1:0)|(unclear(r.plain)?2:0);
    out[at+11]=Math.min(255,words.filter(aboutAffairs).length);
  }
  return out;
}
function unpack(buf){
  const rows=[];
  for(let at=0;at+SIZE<=buf.length;at+=SIZE)rows.push({s:buf.readUInt32LE(at),e:buf.readUInt32LE(at+4),w:buf[at+8],c:buf[at+9],end:!!(buf[at+10]&1),bad:!!(buf[at+10]&2),a:buf[at+11]});
  return rows;
}
// Every stretch of about `seconds` that begins after a finished sentence or a pause and ends with one.
function windows(rows,seconds){
  const goal=seconds*1000,found=[];
  // Captions without punctuation have no visible sentence ends. Any line may then open or close an excerpt.
  const loose=rows.filter(r=>r.end).length<rows.length*.1;
  for(let i=0;i<rows.length;i++){
    if(!rows[i].e||!loose&&i&&rows[i-1].e&&!rows[i-1].end&&rows[i].s-rows[i-1].e<PAUSE)continue;
    let words=0,common=0,affairs=0,idle=0,best=null;
    for(let k=i;k<rows.length;k++){
      const r=rows[k];
      if(!r.e||r.bad||k>i&&r.s<rows[k-1].s)break;
      words+=r.w;common+=r.c;affairs+=r.a;
      if(k>i)idle+=Math.max(0,r.s-rows[k-1].e-1500);
      const long=r.e-rows[i].s;
      if(long>goal*1.25)break;
      const closes=loose||r.end||k===rows.length-1||rows[k+1].s-r.e>=PAUSE;
      if(!closes||long<goal*.6&&k<rows.length-1)continue;
      const off=Math.abs(long-goal);
      if(!best||off<best.off)best={off,to:k,long,words,common,affairs,idle};
    }
    // Music, credits and silence are not listening practice.
    if(!best||best.words<12||best.long<20000||best.words/(best.long/60000)<45)continue;
    if(best.long<goal*.6&&i>0)continue; // The tail of a long video, not a short video.
    const speed=best.words/((best.long-best.idle)/60000),share=best.common/best.words;
    found.push({from:i,to:best.to,start:rows[i].s,end:rows[best.to].e,words:best.words,speed:Math.round(speed),common:Math.round(share*100),affairs:best.affairs/best.words*100,
      load:(speed-117)/48-(share*100-71)/14});
  }
  return found;
}
// The load each level asks for. Measured on the public library in December 2026: half of its
// two-minute windows lie between -0.4 and 0.3, and the easiest three percent below -1.3.
const AIM={start:-1.9,alef:-1.4,alef_plus:-.9,bet:-.45,bet_plus:-.2,gimel:.05,dalet:.3,he:.5,vav:.75};
// Percent of public-affairs words that a level takes without a loss of place. In half of the library's
// videos it is under 1.1, in every fourth above 3.7. From gimel on the subject does not count.
const CALM={start:.4,alef:.6,alef_plus:.8,bet:1.8,bet_plus:3};
// Captivity, killing, a crisis line: the words are simple, the subject is not one to start a lesson with unasked.
// Only the title tells it.
const GRAVE=/плен[ау]?(?![а-яё])|погиб|заложни|7 октября|трагеди|убий|насили|выживш|террор|теракт|смерт|умира|опозна|ранени|(?<!д)войн|боях|[ов] деле |(?<![а-яё])(?:эран|газ[аеуы])(?![а-яё])/iu;
// docs: [{item,rows,hits?}] — hits are the line numbers where the topic is mentioned.
function choose(docs,{seconds,level='alef_plus',limit=3,skip=0,topic=false}){
  const all=[];
  for(const doc of docs){
    // One calm minute does not turn a political interview into small talk: the whole video counts.
    const sum=doc.rows.reduce((n,r)=>({a:n.a+r.a,w:n.w+r.w}),{a:0,w:0}),whole=sum.w?sum.a/sum.w*100:0;
    const grave=GRAVE.test(String(doc.item.title||''));
    for(const w of windows(doc.rows,seconds)){
      const said=doc.hits?doc.hits.filter(n=>n>=w.from&&n<=w.to).length:0;
      if(topic&&!said&&!doc.titled)continue;
      all.push({...w,item:doc.item,said,titled:!!doc.titled,about:Math.max(w.affairs,whole),grave});
    }
  }
  if(!all.length)return {total:0,items:[]};
  const want=AIM[level]??AIM.alef_plus;
  // Too easy is a smaller mistake than too hard. Several mentions of the topic outweigh a small difference.
  // A learner who named the subject has chosen it: then only speech is compared.
  const calm=topic?Infinity:CALM[level]??Infinity;
  const score=x=>(x.load>want?1:.4)*Math.abs(x.load-want)+Math.max(0,x.about-calm)*.3+(x.grave&&calm<Infinity?.8:0)-Math.min(3,x.said)*.35-(x.titled?.5:0);
  all.sort((a,b)=>score(a)-score(b)||String(b.item.published_at).localeCompare(String(a.item.published_at)));
  // One place per video, and the same programme does not take the whole page.
  const seen=new Set(),picked=[],shows=new Map();
  for(const x of all){
    const key=x.item.slug+':'+x.item.public_work_id;
    if(seen.has(key))continue;
    const show=x.item.slug,n=shows.get(show)||0;
    seen.add(key);shows.set(show,n+1);
    picked.push({...x,turn:n});
  }
  picked.sort((a,b)=>Math.floor(a.turn/2)-Math.floor(b.turn/2)||score(a)-score(b));
  return {total:picked.length,items:picked.slice(skip,skip+limit)};
}
const subject=about=>about>=3.7?'public_affairs':about<1.1?'everyday':'mixed';
const pace=speed=>speed<95?'slow':speed<130?'medium':'fast';
// Two full viewings, then words and a retelling, take about five times the length of the clip.
const clipSeconds=minutes=>Math.max(40,Math.min(300,Math.round(minutes*12)));
module.exports={LEVELS,rank,pack,unpack,windows,choose,pace,subject,aboutAffairs,clipSeconds,SIZE};
