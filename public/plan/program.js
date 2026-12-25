// Shared calendar and pacing rules. The server validates the exact program the learner approves.
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.MentorProgram=factory();
})(globalThis,()=>{
  'use strict';
  const levels=['start','alef','alef_plus','bet','bet_plus','gimel','dalet','he','vav'];
  const modes=['comfort','balanced','challenge'];
  const skills=['speaking','listening','reading','writing','vocabulary','checkpoint'];
  const langs=['ru','en','he'];
  const dates=(start,weekdays,count)=>{
    if(!Number.isInteger(count)||count<1||count>90||!Array.isArray(weekdays)||!weekdays.length||
      weekdays.some(d=>!Number.isInteger(d)||d<0||d>6)||!/^20\d\d-\d\d-\d\d$/.test(start))throw Error('BAD_SCHEDULE');
    const day=new Date(start+'T00:00:00Z');
    if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==start)throw Error('BAD_SCHEDULE');
    const result=[];
    while(result.length<count){
      if(weekdays.includes(day.getUTCDay()))result.push(day.toISOString().slice(0,10));
      day.setUTCDate(day.getUTCDate()+1);
    }
    return result;
  };
  function today(zone,now=Date.now()){
    const parts=new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'2-digit',year:'numeric',timeZone:zone}).formatToParts(new Date(now));
    const part=k=>parts.find(x=>x.type===k).value;
    return part('year')+'-'+part('month')+'-'+part('day');
  }
  // A plan never stores sign-in URLs, arbitrary origins, share tokens or tracking parameters.
  function materialLink(value) {
    function invalid(){throw Error('BAD_MATERIAL_LINK');}
    if(value===undefined||value==='')return '';
    if(typeof value!=='string'||value.length>1200||/[\\\u0000-\u001f]/u.test(value))invalid();
    let url;
    const origin='https://linguistpro.kolosei.com';
    try {url=new URL(value,origin);} catch {invalid();}
    if(url.origin!==origin||url.username||url.password)invalid();
    const p=url.searchParams;
    const room='/library.html?';
    // Keep the canonical material identity only. Discard the reader's search, sorting and device state.
    const field=(key,re)=>p.getAll(key).length===1&&re.test(p.get(key))?p.get(key):null;
    const open=field('open',/^(?:assistant:ao_[a-f0-9]{24}|plan:pm_[a-f0-9]{32})$/);
    if(url.pathname==='/api/study-guide/room'&&open?.startsWith('assistant:'))return url.pathname+'?'+new URLSearchParams({open});
    // A grammar topic, some parts of its chapter, a ready lesson, or one day of a theme.
    if(url.pathname==='/grammar/'){
      const topic=field('topic',/^grammar:[a-z0-9.-]{1,80}$/),part=field('part',/^[a-z-]{1,40}$/),to=field('to',/^[a-z-]{1,40}$/);
      if(!topic||p.has('part')&&!part||p.has('to')&&!(to&&part))invalid();
      return '/grammar/?'+new URLSearchParams({topic,...(part?{part}:{}),...(to?{to}:{})});
    }
    if(url.pathname==='/plan/'){
      const ready=field('ready',/^[a-z0-9-]{1,80}$/),day=field('day',/^[1-9]$/);
      if(!ready||p.has('day')&&!day)invalid();
      return '/plan/?'+new URLSearchParams({ready,...(day?{day}:{})});
    }
    if(!['/library.html','/study-library.html'].includes(url.pathname))invalid();
    const text=field('my_text',/^[a-zA-Z0-9_.:-]{1,128}$/);
    const atlas=field('personal_atlas',/^pa-[a-f0-9]{24}$/);
    const news=field('news',/^na_[0-9a-f]{24}\.[a-z0-9]{2}$/);
    const book=field('corpus_work',/^\d{1,8}$/);
    const slug=field('public_corpus',/^[a-z0-9-]{1,80}$/);
    const work=field('public_work',/^[\p{L}\p{N}_.:@/-]{1,160}$/u);
    const snapshot=field('public_snapshot',/^[0-9a-f]{64}$/);
    if(p.has('public_snapshot')&&!snapshot)invalid();
    if(['open','my_text','personal_atlas','news','corpus_work','public_corpus'].filter(k=>p.has(k)).length!==1)
      invalid();
    let ref;
    if(open)ref={open};
    if(text)ref={my_text:text};
    if(atlas)ref={personal_atlas:atlas};
    if(news)ref={news,from:'news'};
    if(book)ref={corpus_work:book};
    if(slug&&work)ref={public_corpus:slug,public_work:work};
    if(!ref)invalid();
    if(snapshot&&(book||slug)) ref.public_snapshot=snapshot;
    // A piece of a public video keeps both of its ends.
    const from=field('at',/^\d{1,6}$/),to=field('to',/^\d{1,6}$/);
    if(slug&&from&&to&&+to>=+from){ref.at=from;ref.to=to;}
    const at=field('at',/^\d{1,6}$/);
    if(at!==null&&(open||text))ref.at=String(Number(at));
    const result=room+new URLSearchParams(ref);
    if(result.length>1200)invalid();
    return result;
  }
  function lineLink(path,line) {
    const safe=materialLink(path);
    if(!safe||!Number.isSafeInteger(line)||line<1||line>999999)return null;
    const url=new URL(safe,'https://linguistpro.kolosei.com');
    if(url.pathname!=='/library.html'||!(url.searchParams.has('open')||url.searchParams.has('my_text')))return null;
    url.searchParams.set('at',String(line-1));
    return url.pathname+url.search;
  }
  // Some weekdays may be longer. The time follows the day of study, not the day the step was planned for.
  function dayMinutes(program,date){
    return program.long_days?.includes(new Date(date+'T00:00:00Z').getUTCDay())?program.long_minutes:program.minutes;
  }
  // A completed lesson keeps the day approved for it. Only the remaining sequence moves.
  function shift(program,completed,start,weekdays=program.weekdays){
    const count=program.lessons.length-completed;
    if(!count)return program;
    const next=dates(start,weekdays,count);
    return {...program,weekdays,start:completed?program.start:next[0],lessons:program.lessons.map((x,i)=>
      i<completed?x:{...x,date:next[i-completed]})};
  }
  // Starting preferences, not validated proficiency boundaries. Feedback affects future picks only.
  const defaults={comfort:95,balanced:85,challenge:72};
  function feedback(mode,results){
    const samples=results.filter(r=>r.mode===mode&&['easy','fit','hard'].includes(r.effort)).slice(-6);
    let easy=0,hard=0,heldResult=0,heldSample=0,outside=0;
    for(const r of samples){
      if(r.effort==='fit')continue;
      const easier=r.effort==='easy';
      if(easier)easy++;else hard++;
      // Do not make a future task harder when the learner explicitly asked
      // to repeat it or attached an exercise with no correct solution.
      if(easier&&(r.outcome==='repeat'||r.outcome==='hint'||r.exercise?.solved===false)){heldResult++;continue;}
      const sample=r.sample;
      // An already-easy excerpt isn't evidence that a target-level passage
      // would be easy. Never infer a new grade from a coverage estimate alone.
      const measured=sample?.mode===mode&&sample?.assessed_tokens>=20&&Number.isFinite(sample.familiar_min_pct)&&Number.isFinite(sample.target);
      if(measured&&((easier&&sample.familiar_min_pct>sample.target+6)||
        (!easier&&sample.familiar_min_pct<sample.target-6))){heldSample+=easier?1:-1;outside++;}
    }
    return {count:samples.length,easy,hard,heldResult,heldSample,outside};
  }
  function rating(mode,results,targets){
    const {count,easy,hard,heldResult,heldSample}=feedback(mode,results);
    const delta=Math.max(-6,Math.min(6,(hard-easy+heldResult+heldSample)*2));
    const base=targets[mode]??defaults[mode];
    const target=Math.max(50,Math.min(99,base+delta));
    return {mode,target,base,delta:target-base,samples:count,easy,hard};
  }
  function calibration(mode,results,targets=defaults){
    const rows=modes.map(m=>rating(m,results,targets));
    // Preserve the order even with adjacent custom targets. Resolve overlaps
    // by narrowing the adjustment, never by moving a mode away from its base.
    const [comfort,balanced,challenge]=rows;
    balanced.target=Math.max(challenge.base+1,Math.min(comfort.base-1,balanced.target));
    comfort.target=Math.max(comfort.target,balanced.target+1);
    challenge.target=Math.min(challenge.target,balanced.target-1);
    const row=rows[modes.indexOf(mode)];
    return {...row,delta:row.target-row.base};
  }
  const channels=['reading','listening','response'];
  function channel(skill,kind){
    if(skill==='speaking'||skill==='writing')return 'response';
    if(skill==='listening'||['video','song','audio'].includes(kind))return 'listening';
    return 'reading';
  }
  function inChannel(results,focus){
    return !focus?results:results.filter(r=>r.channel===focus);
  }
  function adjustment(mode,results,focus){
    // The window contains confirmed sessions only. Use the last six in
    // this skill and mode. Deliberately small changes, no proficiency label.
    const rows=inChannel(results,focus).filter(r=>r.mode===mode).slice(-6);
    let supported=0,independent=0,over=0,retry=0;
    for(const r of rows){
      const plan=r.session_minutes||r.sample?.minutes||r.planned_minutes;
      if(r.outcome==='hint')supported++;
      const again=r.outcome==='repeat'||r.exercise?.solved===false;
      if(again)retry++;
      const overrun=Number.isFinite(plan)&&r.minutes>=plan+Math.max(3,Math.ceil(plan*.25));
      if(overrun)over++;
      if(!again&&!overrun&&r.outcome==='independent'&&r.effort==='easy')independent++;
    }
    const reduce=rows.filter(r=>r.outcome==='repeat'||r.outcome==='hint'||r.exercise?.solved===false||r.effort==='hard').length;
    // Avoid interpreting extra time alone as a failed lesson.
    const direction=reduce>=2&&reduce>=independent?'support':
      independent>=2&&!reduce&&!over?'extend':over>=2?'shorten':'steady';
    return {focus,observations:rows.length,direction,assisted:supported,independent_easy:independent,over,retry};
  }
  // Evaluate only advice issued BEFORE its outcome, and only in the same
  // channel and mode. Do not regenerate a past prediction using later data.
  function followThrough(mode,results,focus){
    const rows=inChannel(results,focus).filter(r=>{
      const s=r.sample,end=Date.parse(r.at);
      return r.mode===mode&&r.policy_version===4&&!r.measurement&&s?.policy_version===4&&s.mode===mode&&
        s.channel===focus&&s.portion&&Number.isFinite(s.at)&&s.at<=end&&Number.isInteger(s.minutes)&&s.minutes>0;
    }).slice(-6);
    if(!rows.length)return null;
    const rated=rows.filter(x=>['easy','fit','hard'].includes(x.effort));
    return {count:rows.length,rated:rated.length,fit:rated.filter(x=>x.effort==='fit').length,
      within:rows.filter(x=>x.minutes<=x.sample.minutes).length,
      adjusted:rows.filter(x=>['support','shorten','extend'].includes(x.sample.adjustment)).length};
  }
  function budget(minutes,mode,results,targets=defaults,focus){
    const last=results.at(-1);
    const reason=last?.exercise?.solved===false?'exercise':last?.outcome==='repeat'?'repeat':
      last?.difficulties?.length&&last.effort==='hard'?'difficulty':null;
    const review=Math.max(1,Math.floor(minutes*(reason ? .30 : .20)));
    const check=Math.max(1,Math.floor(minutes*.2));
    const fit=calibration(mode,inChannel(results,focus),targets);
    const terms=Math.max(1,Math.min(10,Math.ceil(minutes/({comfort:10,balanced:6,challenge:4}[mode]))-Math.sign(fit.delta)));
    return {minutes,review,practice:minutes-review-check,check,terms,fit,
      ...(channels.includes(focus)?{adjustment:adjustment(mode,results,focus)}:{}),
      ...(reason?{review_reason:reason}:{})};
  }
  // Repeated observations are self-reports. They never create a grade or a word mark.
  function repeated(log,key){
    const seen=new Map();
    for(const row of log){
      const once=new Set();
      for(const s of row[key]||[]){
        const label=s.normalize('NFC').trim().toLowerCase().replace(/[\u0591-\u05bd\u05bf-\u05c7]/gu,'').replace(/\s+/gu,' ');
        if(!label||once.has(label))continue;
        once.add(label);
        const item=seen.get(label)||{term:s,count:0};
        item.count++;item.at=row.at;
        seen.set(label,item);
      }
    }
    return [...seen.values()].sort((a,b)=>b.count-a.count||String(b.at).localeCompare(String(a.at)));
  }
  function trends(log,zone){
    const weeks=new Map();
    for(const {minutes,at,effort} of log){
      const local=today(zone,Date.parse(at));
      const date=new Date(local+'T00:00:00Z');
      date.setUTCDate(date.getUTCDate()-date.getUTCDay());
      const start=date.toISOString().slice(0,10);
      const week=weeks.get(start)||{start,count:0,minutes:0,hard:0};
      week.count++;week.minutes+=minutes;if(effort==='hard')week.hard++;
      weeks.set(start,week);
    }
    return [...weeks.values()].sort((a,b)=>a.start.localeCompare(b.start));
  }
  // Stable comparison of future items without assigning progress to a
  // different lesson just because it now occupies the same calendar slot.
  function sameActivity(a,b){
    return !!a&&!!b&&['skill','task','link','source'].every(k=>(a[k]||'')===(b[k]||''));
  }
  function changeSet(before,after,completed=0){
    const metadata=['goal','profession','level','target','topics','preferences','priority_skills','minutes','mode','targets','weekdays','long_days','long_minutes','zone','locale','deadline'];
    // An empty list and an absent one mean the same.
    const plain=x=>JSON.stringify(Array.isArray(x)&&!x.length?undefined:x);
    const fields=metadata.filter(k=>plain(before[k])!==plain(after[k]));
    const body=x=>JSON.stringify([x.title,x.task,x.skill,x.keywords||[],x.minutes??null,x.module||'',x.source||'',x.link||'']);
    const past=before.lessons,future=after.lessons,matched=new Set(),pairs=new Map();
    for(let i=completed;i<future.length;i++){
      const entry=future[i];
      const j=past.findIndex((x,j)=>j>=completed&&!matched.has(j)&&
        (entry.step_uid?entry.step_uid===x.step_uid:entry.step_uid!==null&&body(x)===body(entry)));
      if(j!==-1){pairs.set(i,j);matched.add(j);}
    }
    const edits=[];
    for(let i=completed;i<future.length;i++){
      const next=future[i];
      let j=pairs.get(i);
      if(j===undefined&&next.step_uid===undefined&&!past.some(x=>x.step_uid)){
        const candidates=past.map((p,k)=>k>=completed&&!matched.has(k)&&p.title===next.title&&p.module===next.module?k:-1).filter(k=>k>=0);
        if(candidates.length===1){j=candidates[0];matched.add(j);}
      }
      if(j===undefined){edits.push({kind:'added',to:i});continue;}
      const prev=past[j];
      if(body(prev)!==body(next))edits.push({kind:'rewritten',from:j,to:i});
      else if(i!==j||prev.date!==next.date)edits.push({kind:'rescheduled',from:j,to:i});
    }
    for(let i=completed;i<past.length;i++)if(!matched.has(i))edits.push({kind:'removedStep',from:i});
    return {fields,edits};
  }
  return Object.freeze({lineLink,feedback,changeSet,sameActivity,defaults:Object.freeze(defaults),repeated,trends,materialLink,modes,levels,skills,langs,dates,today,dayMinutes,shift,calibration,budget,
    channels:Object.freeze(channels),channel,inChannel,adjustment,followThrough});
});
