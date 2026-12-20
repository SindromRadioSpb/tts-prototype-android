(function(root,factory){
  'use strict';
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./speaking-skills'));
  else root.PracticeBridge=factory(root.SpokenSkills);
})(globalThis,function(S){
  'use strict';
  // The public shelf may be several MiB. Parse a storage value at most
  // once, including when an exercise re-renders. Callers never mutate rows.
  let lastSource=null,lastList=[];
  function examples(storage) {
    try{
      if(!storage)storage=globalThis.localStorage;
      const data=storage.getItem('lp.spoken.public.v1')||'[]';
      if(data===lastSource)return lastList;
      const rows=JSON.parse(data);
      if(!Array.isArray(rows))return [];
      lastList=rows.filter(x=>x && typeof x.q==='string' && x.q.length<=80 &&
        /^[a-f0-9]{24}$/.test(x.id) && (!x.occurrence||Number.isSafeInteger(x.occurrence)) &&
        (!x.checks||Array.isArray(x.checks)));
      lastSource=data;
      return lastList;
    } catch {return [];}
  }
  // Only explicitly saved public examples can be reviewed. A Russian query
  // qualifies when it resolved to a particular Hebrew occurrence. A sentence
  // translation on its own has no target and cannot enter the review queue.
  const surface=x=>x?.form||x?.q||'';
  const usable=x=>typeof x?.q==='string' && /^[a-f0-9]{24}$/.test(x.id) &&
    String(surface(x)).length<=150 && /^[א-ת][א-ת׳״]*(?: [א-ת][א-ת׳״]*){0,11}$/u.test(surface(x)) && (/^[א-ת]/u.test(x.q) ||
      (/^[а-яё]+$/iu.test(x.q)&&x.form&&x.checks?.length));
  // Short-lived, per-tab guard across reloads and navigation. Never store an
  // unsaved query, a word, or a reply. This is independent of the results log.
  const shown='lp.spoken.shown.1';
  const token=x=>x.id+':'+(x.slot||0);
  function exposures(now=Date.now(),storage) {
    try {
      const rows=JSON.parse((storage||sessionStorage).getItem(shown)||'[]');
      if(Array.isArray(rows))return new Map(rows.filter(e=>Array.isArray(e)&&
        /^[a-f0-9]{24}:\d{1,15}$/u.test(e[0]) && Number.isSafeInteger(e[1]) &&
        Math.abs(now-e[1])<S.REST));
    } catch {}
    return new Map();
  }
  function preview(rows,now=Date.now(),storage) {
    if(!rows.length)return;
    const seen=exposures(now,storage);
    for (const row of rows) if(usable(row)){seen.delete(token(row));seen.set(token(row),now);}
    try{(storage||sessionStorage).setItem(shown,JSON.stringify([...seen].slice(-256)));}catch{}
  }
  function visibleWords(rows,now=Date.now(),storage) {
    const seen=exposures(now,storage),words=new Set();
    for(const row of rows) {
      if(!usable(row))continue;
      if(seen.has(token(row)) || (Number.isSafeInteger(row.savedAt) && Math.abs(now-row.savedAt)<S.REST) ||
          S.recent(row.skills,now))words.add(surface(row));
    }
    return words;
  }
  function candidates(rows,now=Date.now(),filter='',includeLater=false,storage) {
    const choices=[],recent=visibleWords(rows,now,storage);
    for (const x of rows) {
      if (!usable(x))continue;
      const assisted=recent.has(surface(x));
      if(!includeLater&&assisted)continue;
      for(const skill of S.names) {
        if(filter && skill!==filter)continue;
        if(!x.checks?.includes(skill))continue;
        // An isolated speaking prompt needs a clue to the intended meaning.
        if(skill==='use' && x.hasCue===false)continue;
        const state=S.status(x.skills,skill,now);
        if(!includeLater&&state.due>now)continue;
        const past=S.history(x.skills,skill).at(-1);
        const rank=state.due>now ? 4 : state.label==='needs'?0:
          state.label==='guided'?1:state.label==='unknown'?3:2;
        choices.push({skill,id:x.id,slot:x.slot,rank,due:state.due,assisted,seen:past?.id===x.id});
      }
    }
    // A different saved context with the same approved target makes a better
    // check than the exact sentence used on the previous visit.
    return choices.sort((a,b)=>Number(a.assisted)-Number(b.assisted)||
      a.rank-b.rank||a.due-b.due||Number(a.seen)-Number(b.seen));
  }
  function next(rows,now=Date.now()) {
    return candidates(rows,now)[0]||null;
  }
  function link(row) {
    if(!row||!S.names.includes(row.skill)||!/^[a-f0-9]{24}$/.test(row.id))return '';
    return '/speaking.html#'+new URLSearchParams({review:row.id,skill:row.skill,...(row.slot?{slot:row.slot}:{})});
  }
  function resolve(rows,params){
    const id=params.get('review'),skill=params.get('skill');
    if (!S.names.includes(skill)||!id||!/^[a-f0-9]{24}$/.test(id))return null;
    const slot=Number(params.get('slot')||0);
    if(!Number.isSafeInteger(slot)||slot<0)return null;
    const x=rows.find(row=>row.id===id&&(row.slot||0)===slot&&row.checks?.includes(skill));
    if(!x||!usable(x))return null;
    return {q:x.q,prefixes:!!x.prefixes,focus:id,hit:x.occurrence||0,skill,...(x.reading?{reading:x.reading}:{})};
  }
  function lesson(course,word){
    if (!word?.form || !course?.lessons)return null;
    // The beginner scene concerns a greeting, not peace between countries.
    if(word.form==='שלום' && /(?:^|[\s,.;(])мир(?:а|у|ом|е)?(?:$|[\s,.;)])/iu.test(word.meaning||''))return null;
    return course.lessons.find(l=>l.forms.includes(word.form))||null;
  }
  return Object.freeze({examples,next,link,resolve,lesson,preview,visibleWords,candidates});
});
