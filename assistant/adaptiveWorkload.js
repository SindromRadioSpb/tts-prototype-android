'use strict';
// The load model is an aid to selecting a passage. No overall language level
// or comprehension percentage is predicted. Its inputs are bounded observations.
const Reader=require('../public/js/reader-morph');
const {Core}=require('./planModel');
const speeds=[20,28,35,45,55,65,80,95,115];
const rates={comfort:.54,balanced:.76,challenge:1};
const strategies={comfort:'guided',balanced:'staged',challenge:'independent'};
const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
const connectors=new Set(['אבל','אולם','כאשר','מפני','מכיוון','משום','כדי','למרות','אשר','אילו','בעוד','אלא','מאחר','לפיכך','לכן','שהרי','בתנאי']);
const media=kind=>['video','audio','song'].includes(kind);
const wordsPerMinute=level=>speeds[Math.max(0,Core.levels.indexOf(level))];

function structure(rows,details,units){
  const lines=[],forms=new Set(),fresh=new Set(),practice=new Set(),scaffold=new Set();
  let total=0,clauses=0,longest=0,joins=0,peak=0,hits=0,streak=0,first=0;
  const timings=[];
  for(let i=0;i<rows.length;i++){
    const s=rows[i].he||rows[i].he_niqqud;
    const tokens=Reader.words(s).map(Reader.stripNiqqud).filter(w=>/[א-ת]/u.test(w));
    if(!tokens.length)continue;
    const parts=s.split(/[.?!;:׃…،,\n—]+/u).map(x=>Reader.words(x).filter(w=>/[א-ת]/u.test(w)).length).filter(Boolean);
    const length=Math.max(0,...parts);
    const join=tokens.filter(x=>connectors.has(x)).length;
    clauses+=parts.length;longest=Math.max(longest,length);joins+=join;
    const before=fresh.size+practice.size,helpBefore=scaffold.size,priorNew=fresh.size,priorReview=practice.size;
    let weak=0,newUses=0;
    for(const w of tokens)forms.add(w.normalize('NFC'));
    for(const word of units?.[i]||[]){
      if(!word.key||word.tentative){streak=0;continue;}
      if(word.state==='markedNew'||word.state==='needsReview'||word.struggle&&word.state!=='ignore'){
        (word.state==='markedNew'?fresh:practice).add(word.key);
        if(word.state==='markedNew')newUses++;
        weak++;hits++;streak++;peak=Math.max(peak,streak);
      }else{
        if(word.state!=='ignore'&&word.state!=='markedKnown'&&!word.delayed&&
          (word.assisted||word.state==='learning'))scaffold.add(word.key);
        streak=0;
      }
    }
    const pos=details[i]?.line;
    const timing=details[i]?.timing;
    const n=tokens.length;
    lines.push({n,length,join,distinct:fresh.size+practice.size-before,weak,scaffold:scaffold.size-helpBefore,
      newUses,newWords:fresh.size-priorNew,reviewWords:practice.size-priorReview,
      line:Number.isSafeInteger(pos)?pos:i+1,timing});
    if(timing)timings.push(timing);
    total+=n;if(!first)first=lines.at(-1).line;
  }
  if(!total)return null;
  const clock=timings.length===lines.length&&timings.every((x,i)=>Number.isFinite(x.start)&&
    Number.isFinite(x.end)&&x.start>=0&&x.end>x.start&&x.end<=86400&&
    (!i||x.start>=timings[i-1].end&&lines[i-1].line+1===lines[i].line));
  const elapsed=clock?timings.at(-1).end-timings[0].start:0;
  // Word density of actual captions, pauses included, never audio fluency.
  const density=clock&&elapsed>=10&&total>=12&&lines.length>=2?Math.round(total*60/elapsed):null;
  const facts={lines:lines.length,words:total,from:first,to:lines.at(-1).line,
    clauses,longest_phrase:longest,connectors:joins,repeated_forms:total-forms.size};
  if(density&&density<=480)facts.caption_words_per_minute=density;
  if(units)facts.focus={distinct_new:fresh.size,distinct_review:practice.size,with_support:scaffold.size,
    encounters:hits,longest_cluster:peak};
  return {lines,facts,clock};
}

function dose(shape,{kind,level,budget,duration,totalLines,expressions=0}){
  if(!shape)return null;
  const f={...shape.facts},lines=shape.lines;
  const mode=budget.fit.mode,timed=media(kind);
  const clock=timed&&shape.clock&&(!duration||lines.at(-1).timing.end<=duration+.5);
  if(!clock)delete f.caption_words_per_minute;
  const speed=wordsPerMinute(level);
  const factor=budget.adjustment?.direction;
  const adjustment=factor==='extend'?1.08:(factor==='support'||factor==='shorten' ? .90 : 1);
  const proportion=Math.min(1,rates[mode]*adjustment);
  const targetSeconds=Math.max(1,Math.floor(budget.practice*60*proportion));
  const baseWords=Math.max(1,Math.floor(speed*targetSeconds/60));
  const phraseGoal=clamp(Math.round(speed/4),5,18);
  const focus=f.focus;
  const congestion=focus?clamp((focus.distinct_new+focus.distinct_review+focus.with_support*.5)*5/f.words,0,1):0;
  const density=timed&&f.caption_words_per_minute?clamp((f.caption_words_per_minute-80)/110,0,1):0;
  const complexity=clamp((f.longest_phrase/phraseGoal-1)/2,0,1)*.38+
    Math.min(.15,f.connectors*1.2/f.words)+congestion*.24+
    (focus?.longest_cluster>=3 ? .08 : 0)+density*.1+Math.min(3,expressions)*.015;
  const effortPerLine=(l)=>l.n+Math.max(0,l.length-phraseGoal)*.65+l.join*1.5+l.distinct*4+
    Math.min(4,l.weak)*.5+l.scaffold*2;
  const units=lines.map(effortPerLine);
  const wordBudget=baseWords;
  let cost=0,words=0,end=-1,elapsed=0;
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(i&&line.line!==lines[i-1].line+1)break;
    const seconds=clock?line.timing.end-lines[0].timing.start:0;
    if(i&&(cost+units[i]>wordBudget||seconds>targetSeconds))break;
    cost+=units[i];words+=line.n;elapsed=seconds;end=i;
  }
  const split=cost>wordBudget||elapsed>targetSeconds;
  const shortEnough=!split&&end===lines.length-1&&f.from===1&&f.to===totalLines;
  const complete=shortEnough&&(!timed||duration>0&&duration<=targetSeconds);
  const strategy=strategies[mode];
  const portion={from:f.from,to:lines[end].line,words,strategy,split,
    span:complete?'full':f.from>1?'resume':'excerpt',practice_minutes:budget.practice};
  if(!split&&!timed)portion.read_minutes=Math.max(1,Math.ceil(cost/speed));
  let portionFocus;
  if(focus&&!split){
    const selected=lines.slice(0,end+1);
    const sum=k=>selected.reduce((n,l)=>n+l[k],0);
    portionFocus={marked_new:sum('newWords'),new_occurrences:sum('newUses'),review:sum('reviewWords')};
  }
  if(split)portion.word_limit=Math.max(1,Math.min(words,Math.floor(words*wordBudget/Math.max(1,cost)),
    elapsed?Math.floor(words*targetSeconds/elapsed):words));
  if(clock){
    portion.start_seconds=lines[0].timing.start;
    portion.end_seconds=split?Math.min(lines[end].timing.end,portion.start_seconds+targetSeconds):lines[end].timing.end;
  }
  if(timed&&!clock){
    portion.timing='unknown';
  }
  const estimatedMinutes=Math.ceil(units.reduce((n,x)=>n+x,0)/speed);
  const lengthRatio=timed?duration>0?Math.min(1,duration/(budget.practice*60)):null:
    Math.min(1,estimatedMinutes/budget.practice);
  const load=clamp(complexity*.7+(lengthRatio??0)*.3,0,1);
  // Internal distance only. The three targets cannot invert even after
  // feedback. A missing time is neutral, never evidence of an easy clip.
  const target=({comfort:.12,balanced:.38,challenge:.67})[mode]+(adjustment-1)*.5;
  const distance=Math.abs(load-target);
  const affinity=Math.round(10-20*distance);
  const aspects=[];
  if(f.longest_phrase>phraseGoal*2)aspects.push('long_phrases');
  if(f.connectors>=2)aspects.push('linked_clauses');
  if(focus?.longest_cluster>=3)aspects.push('word_cluster');
  if(density>.65)aspects.push('dense_captions');
  if(f.repeated_forms>=Math.max(2,f.words*.25))aspects.push('repetition');
  return {facts:f,portion,aspects,affinity,...(portionFocus?{portion_focus:portionFocus}:{}),
    ...(!timed?{estimatedMinutes}:{}),channel:budget.adjustment?.focus,
    direction:budget.adjustment?.direction||'steady'};
}
module.exports={structure,dose,media,wordsPerMinute};
