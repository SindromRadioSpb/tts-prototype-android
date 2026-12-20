(function(root,factory){
  'use strict';
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./speaking-skills'));
  else root.PracticeBridge=factory(root.SpokenSkills);
})(globalThis,function(S){
  'use strict';
  function examples(storage) {
    try{
      if(!storage)storage=globalThis.localStorage;
      const rows=JSON.parse(storage.getItem('lp.spoken.public.v1')||'[]');
      if(!Array.isArray(rows))return [];
      return rows.filter(x=>x && typeof x.q==='string' && x.q.length<=80 &&
        /^[a-f0-9]{24}$/.test(x.id) && (!x.occurrence||Number.isSafeInteger(x.occurrence)) &&
        (!x.checks||Array.isArray(x.checks)));
    } catch {return [];}
  }
  function next(rows,now=Date.now()) {
    // The old shelf is browser-scoped. Only a learner's explicit saves
    // qualify. Keep the exact inflected form and its original sense.
    const choices=[];
    for (const x of rows) {
      if (!/^[א-ת]/u.test(x.q)||!x.checks?.length) continue;
      for (const skill of S.names) {
        if (!x.checks.includes(skill))continue;
        const state=S.status(x.skills,skill,now);
        if(state.due>now)continue;
        choices.push({skill,id:x.id,slot:x.slot,rank:state.label==='needs'?0:state.label==='unknown'?2:1,due:state.due});
      }
    }
    return choices.sort((a,b)=>a.rank-b.rank||a.due-b.due)[0]||null;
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
    if(!x)return null;
    return {q:x.q,prefixes:!!x.prefixes,focus:id,hit:x.occurrence||0,skill,...(x.reading?{reading:x.reading}:{})};
  }
  function lesson(course,word){
    if (!word?.form || !course?.lessons)return null;
    // The beginner scene concerns a greeting, not peace between countries.
    if(word.form==='שלום' && /(?:^|[\s,.;(])мир(?:а|у|ом|е)?(?:$|[\s,.;)])/iu.test(word.meaning||''))return null;
    return course.lessons.find(l=>l.forms.includes(word.form))||null;
  }
  return Object.freeze({examples,next,link,resolve,lesson});
});
