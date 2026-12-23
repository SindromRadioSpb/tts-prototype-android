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
    const result=room+new URLSearchParams(ref);
    if(result.length>1200)invalid();
    return result;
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
  function rating(mode,results,targets){
    const samples=results.filter(r=>r.mode===mode&&['easy','fit','hard'].includes(r.effort)).slice(-6);
    const easy=samples.filter(r=>r.effort==='easy').length;
    const hard=samples.filter(r=>r.effort==='hard').length;
    const delta=Math.max(-6,Math.min(6,(hard-easy)*2));
    const base=targets[mode]??defaults[mode];
    const target=Math.max(50,Math.min(99,base+delta));
    return {mode,target,base,delta:target-base,samples:samples.length,easy,hard};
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
  function budget(minutes,mode,results,targets=defaults){
    const last=results.at(-1);
    const reason=last?.exercise?.solved===false?'exercise':last?.outcome==='repeat'?'repeat':
      last?.difficulties?.length&&last.effort==='hard'?'difficulty':null;
    const review=Math.max(1,Math.floor(minutes*(reason ? .30 : .20)));
    const check=Math.max(1,Math.floor(minutes*.2));
    const fit=calibration(mode,results,targets);
    const terms=Math.max(1,Math.min(10,Math.ceil(minutes/({comfort:10,balanced:6,challenge:4}[mode]))-Math.sign(fit.delta)));
    return {minutes,review,practice:minutes-review-check,check,terms,fit,...(reason?{review_reason:reason}:{})};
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
  return Object.freeze({defaults:Object.freeze(defaults),repeated,trends,materialLink,modes,levels,skills,langs,dates,today,shift,calibration,budget});
});
