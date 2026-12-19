(function(root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory(require('./speaking-core'));
  else root.SpokenSkills=factory(root.SpeakingCore);
})(globalThis,function(core) {
  'use strict';
  const names=['read','listen','recall','use'];
  const DAY=86400000;
  const words=core.words;
  const clean=s=>words(s).join(' ');
  function targetOf(example,n=0) {
    const m=example?.matches?.[n];
    if (!m) return null;
    const display=example.he.slice(m.start,m.end);
    const form=clean(m.form || display);
    if (!form || form.includes(' ')) return null;
    // Do not infer a lemma or pool unrelated readings of the same spelling.
    return {form,display,meaning:m.meaning || '',clip:m.clip,
      key:JSON.stringify([form,display.normalize('NFC'),m.meaning || example.id])};
  }
  function options(correct,others,rand=Math.random) {
    if (!correct) return [];
    const selected=[correct];
    const norm=s=>s.toLowerCase().trim().replace(/ё/g,'е');
    const pool=[...new Set(others.filter(Boolean))];
    while (pool.length && selected.length<3) {
      const s=pool.splice(Math.floor(rand()*pool.length),1)[0];
      if (!selected.some(x=>norm(x)===norm(s))) selected.push(s);
    }
    if (selected.length!==3) return [];
    const at=Math.floor(rand()*3);
    [selected[0],selected[at]]=[selected[at],selected[0]];
    return selected;
  }
  function possible(example,n,pool,rand) {
    const target=targetOf(example,n);
    if (!target) return {};
    const meanings=pool.flatMap(x=>x.matches.map(m=>m.meaning));
    const distractors=pool.flatMap(x=>x.matches.flatMap(m=>m.alternatives || []))
      .filter(m=>!meanings.includes(m));
    const alternatives=pool.flatMap(x=>words(x.plain)).filter(s=>s!==clean(target.display) && s.length>=2);
    const read=options(target.meaning,distractors,rand);
    const listen=target.clip ? options(target.form,alternatives,rand) : [];
    return {read:read.length ? read : null,listen:listen.length ? listen : null,recall:!!target.meaning,use:true};
  }
  function evaluate({skill,answer,heard,target,source,recorded,question,reference,confirmed}) {
    if (!target || !names.includes(skill)) return 'unavailable';
    if (skill==='read') return !target.meaning ? 'unavailable' : answer===target.meaning ? 'match' : 'different';
    if (skill==='listen') return !heard || !target.clip ? 'unheard' : answer===target.form ? 'match' : 'different';
    if (source==='partial') return 'uncertain';
    const tokens=words(answer);
    const hit=w=>w===target.form || w===clean(target.display);
    if (skill==='recall') {
      if (!target.meaning) return 'unavailable';
      if (tokens.length!==1) return 'singleWord';
      if (!hit(tokens[0])) return 'alternative';
      return source==='live' && recorded ? (confirmed ? 'voice' : 'confirm') : 'typed';
    }
    if (!recorded) return 'needVoice';
    if (source!=='live') return 'selfOnly';
    if (tokens.length<3) return 'short';
    if (!tokens.some(hit)) return 'absent';
    if (words(question).some(x=>hit(x) || (/^[והבכלמש]/.test(x) && hit(x.slice(1))))) return 'prompted';
    const sentence=' '+tokens.join(' ')+' ', model=' '+clean(reference)+' ';
    if (clean(reference) && (sentence.includes(model) || model.includes(sentence))) return 'copy';
    return confirmed ? 'voice' : 'confirm';
  }
  const allowed={read:['match','different'],listen:['match','different'],recall:['typed','voice'],use:['voice','self']};
  const positive=s=>['match','typed','voice'].includes(s);
  function history(log,skill) {
    if (!names.includes(skill) || !Array.isArray(log?.[skill])) return [];
    return log[skill].filter(x=>x && Number.isFinite(x.at) &&
      (allowed[skill].includes(x.kind)||x.kind==='help') && /^[a-f0-9]{24}$/.test(x.id));
  }
  function record(log,skill,kind,id,now=Date.now()) {
    if (!names.includes(skill) || (!allowed[skill].includes(kind) && kind!=='help') ||
        !/^[a-f0-9]{24}$/.test(id)) return log;
    const before=history(log,skill);
    // Rehearsal of the same item within a day cannot build a streak.
    const keep=before.filter(e=>e.id!==id || now-e.at>=DAY);
    return {...log,[skill]:[...keep,{at:now,id,kind}].slice(-12)};
  }
  function status(log,skill,now=Date.now()) {
    const events=history(log,skill);
    const last=events.at(-1);
    if (!last) return {label:'unknown',due:0};
    if (last.kind==='self') return {label:'self',due:last.at+DAY};
    if (!positive(last.kind)) return {label:'needs',due:last.at+600000};
    const successes=events.slice(events.findLastIndex(e=>!positive(e.kind))+1);
    const transfer=successes.some(e=>e.id!==last.id && last.at-e.at>=DAY);
    const label=transfer?'transfer':last.kind==='typed'?'typed':last.kind==='voice'?'voice':'match';
    return {label,due:last.at+(transfer?7:1)*DAY};
  }
  function recommend(log,available,now=Date.now()) {
    const candidates=names.filter(k=>available[k]).map(skill=>({skill,...status(log,skill,now)}));
    return candidates.find(x=>x.label==='needs' && x.due<=now) ||
      candidates.find(x=>x.label==='unknown') ||
      candidates.sort((a,b)=>a.due-b.due)[0] || null;
  }
  return {names,targetOf,possible,evaluate,record,status,recommend};
});
