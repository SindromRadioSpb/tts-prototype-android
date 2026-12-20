(function(root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory(require('./speaking-core'));
  else root.SpokenSkills=factory(root.SpeakingCore);
})(globalThis,function(core) {
  'use strict';
  const names=['read','listen','recall','use'];
  const DAY=86400000, REST=10*60000;
  const words=core.words;
  const clean=s=>words(s).join(' ');
  function targetOf(example,n=0,preferPhrase=true) {
    const m=example?.matches?.[n];
    if (!m) return null;
    const expr=m.expression;
    if(preferPhrase && expr?.meaning && Number.isInteger(expr.start) && Number.isInteger(expr.end) &&
        expr.start<=m.start && expr.end>=m.end && example.he.slice(expr.start,expr.end)===expr.he) {
      const form=clean(expr.plain);
      if(form.includes(' ') && words(form).length===words(expr.he).length)return {
        form,display:expr.he,meaning:expr.meaning,clip:expr.clip,expression:true,start:expr.start,end:expr.end,
        key:JSON.stringify(['phrase',form,expr.he.normalize('NFC'),expr.meaning])
      };
    }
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
  function possible(example,n,pool,rand,target=targetOf(example,n)) {
    if (!target) return {};
    const meanings=pool.flatMap(x=>x.matches.map(m=>m.meaning));
    const distractors=pool.flatMap(x=>x.matches.flatMap(m=>m.alternatives || []))
      .filter(m=>!meanings.includes(m));
    let alternatives=pool.flatMap(x=>words(x.plain)).filter(s=>s!==clean(target.display) && s.length>=2);
    if(target.expression){
      // Comparable phrases, not one conspicuously long correct choice.
      const n=words(target.form).length;
      alternatives=pool.flatMap(x=>x.matches.map(m=>m.expression?.plain))
        .filter(x=>x && words(x).length===n && clean(x)!==clean(target.display));
    }
    const cues=target.expression?pool.flatMap(x=>x.matches.map(m=>m.expression?.meaning)):distractors;
    const read=options(target.meaning,cues,rand);
    const listen=target.clip ? options(target.form,alternatives,rand) : [];
    return {read:read.length ? read : null,listen:listen.length ? listen : null,recall:!!target.meaning,use:true};
  }
  // Keep a school's complete expression or a chosen word reading when
  // switching videos. A blind test cannot silently switch its learning target.
  function alternative(pool,current,n=0,{differentVideo=false,blind=false}={}) {
    if(!current||pool.length<2)return null;
    const i=pool.findIndex(x=>x.id===current.id);
    if(i<0)return null;
    const goal=targetOf(current,n);
    let best=null,cost=Infinity;
    for(let j=1;j<pool.length;j++){
      const x=pool[(i+j)%pool.length];
      if(!x.range||x.id===current.id||(differentVideo&&(!x.videoId||x.videoId===current.videoId)))continue;
      if(!goal&&!blind&&!differentVideo)return {example:x,hit:0};
      for(let k=0;k<x.matches.length;k++){
        const item=targetOf(x,k);
        if(!item||(!item.clip&&(blind||differentVideo)))continue;
        const sameForm=goal && item.display.normalize('NFC')===goal.display.normalize('NFC');
        const exact=sameForm&&item.meaning===goal.meaning&&item.form===goal.form;
        const rank=(exact?0:sameForm?1:4)+(item.clip?0:8);
        if((blind&&!exact)||(goal?.expression&&!sameForm)||(!goal?.expression&&item.expression))continue;
        if(rank>=cost)continue;
        if(blind&&!possible(x,k,pool,()=>0).listen)continue;
        best={example:x,hit:k};cost=rank;
        if(!cost)return best;
      }
    }
    return best;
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
      if (target.expression) {
        if(tokens.length!==words(target.form).length || !hit(tokens.join(' ')))return 'wholeExpression';
      }else{
        if (tokens.length!==1) return 'singleWord';
        if (!hit(tokens[0])) return 'alternative';
      }
      return source==='live' && recorded ? (confirmed ? 'voice' : 'confirm') : 'typed';
    }
    const written=source==='typed' && !!tokens.length;
    if (!recorded && !written) return 'needVoice';
    if (!written && source!=='live') return 'selfOnly';
    if (tokens.length<3) return 'short';
    const width=words(target.form).length;
    const includesTarget=(parts,prefixed=false)=>parts.some((_,i)=>{
      const chunk=parts.slice(i,i+width).join(' ');
      return hit(chunk) || (prefixed && /^[והבכלמש]/u.test(chunk) && hit(chunk.slice(1)));
    });
    if (!includesTarget(tokens)) return target.expression?'wholeExpression':'absent';
    if (tokens.length<=width) return 'short';
    if (includesTarget(words(question),true)) return 'prompted';
    const sentence=' '+tokens.join(' ')+' ', model=' '+clean(reference)+' ';
    if (clean(reference) && !hit(clean(reference)) && (sentence.includes(model) || model.includes(sentence))) return 'copy';
    if (written)return 'written';
    return confirmed ? 'voice' : 'confirm';
  }
  const allowed={read:['match','different'],listen:['match','different'],recall:['typed','voice'],use:['voice','self','written']};
  const positive=s=>['match','typed','voice'].includes(s);
  function history(log,skill) {
    if (!names.includes(skill) || !Array.isArray(log?.[skill])) return [];
    return log[skill].filter(x=>x && Number.isFinite(x.at) &&
      (allowed[skill].includes(x.kind)||x.kind==='help') && /^[a-f0-9]{24}$/.test(x.id));
  }
  function recent(log,now=Date.now()) {
    return names.some(k=>history(log,k).some(e=>Math.abs(now-e.at)<REST));
  }
  // A successful response immediately after a visible model is useful
  // practice. Keep its input method, but never let it stand for retrieval.
  function record(log,skill,kind,id,now=Date.now(),assisted=false) {
    if (!names.includes(skill) || (!allowed[skill].includes(kind) && kind!=='help') ||
        !/^[a-f0-9]{24}$/.test(id)) return log;
    const before=history(log,skill);
    // Rehearsal of the same item within a day cannot build a streak.
    const guided=positive(kind) && assisted===true;
    const keep=before.filter(e=>e.id!==id || now-e.at>=DAY ||
      ((guided||kind==='written'||kind==='self') && !e.assisted && positive(e.kind)));
    const event=guided ? {at:now,id,kind,assisted:true} : {at:now,id,kind};
    return {...log,[skill]:[...keep,event].slice(-12)};
  }
  function status(log,skill,now=Date.now()) {
    const events=history(log,skill);
    const last=events.at(-1);
    if (!last) return {label:'unknown',due:0};
    if (last.kind==='self'||last.kind==='written')return {label:last.kind,due:last.at+DAY};
    if (!positive(last.kind)) return {label:'needs',due:last.at+REST};
    const successes=events.slice(events.findLastIndex(e=>!positive(e.kind))+1).filter(e=>!e.assisted);
    if (last.assisted) {
      if (!successes.length) return {label:'guided',due:last.at+REST};
      // Rehearsal neither erases a previous independent result nor postpones
      // its next check, even if the latest recording came from a new source.
      return {...status({[skill]:successes},skill,now),guided:true};
    }
    const transfer=successes.some(e=>e.id!==last.id && last.at-e.at>=DAY);
    const label=transfer?'transfer':last.kind==='typed'?'typed':last.kind==='voice'?'voice':'match';
    return {label,due:last.at+(transfer?7:1)*DAY};
  }
  function recommend(log,available,now=Date.now()) {
    const candidates=names.filter(k=>available[k]).map(skill=>({skill,...status(log,skill,now)}));
    return candidates.find(x=>['needs','guided'].includes(x.label) && x.due<=now) ||
      candidates.find(x=>x.label==='unknown') ||
      candidates.sort((a,b)=>a.due-b.due)[0] || null;
  }
  return {names,targetOf,possible,alternative,evaluate,record,status,recommend,history,recent,REST};
});
