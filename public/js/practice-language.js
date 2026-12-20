(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PracticeLanguage = api;
})(globalThis, function () {
  'use strict';
  // This is a conservative lexical check for authored prompts. It never
  // establishes pronunciation, grammatical correctness or semantic fluency.
  const marks = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/gu;
  const unpoint = text => String(text || '').normalize('NFC').replace(marks, '');
  function words(text) {
    return unpoint(text).replace(/['’]/gu, '׳').replace(/"/g, '״')
      .match(/[א-ת]+(?:[׳״][א-ת]+)*|\d{1,2}:\d{2}|\d+/gu) || [];
  }
  const normalized = s => words(s).join(' ');
  const same = (a,b) => !!normalized(a) && normalized(a) === normalized(b);
  const otherScript = s => /\p{L}/u.test(unpoint(s).replace(/[א-ת]/gu,''));
  function spans(text, alternatives) {
    const all = words(text), out = [];
    for (const alternative of alternatives) {
      const key = words(alternative);
      if (!key.length) continue;
      for (let i=0; i<=all.length-key.length; i++) {
        if (key.every((w,j) => w === all[i+j])) out.push([i,i+key.length]);
      }
    }
    return out;
  }
  const has = (text, keys) => spans(text,keys).length>0;

  // Preserve the source spelling and coordinates when highlighting a form.
  function highlight(lesson, text) {
    for (const m of text.matchAll(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7א-ת]+/gu)) {
      if (lesson.forms.includes(unpoint(m[0]))) return [text.slice(0,m.index),m[0],text.slice(m.index+m[0].length)];
    }
    return null;
  }
  function options(correct, others, random = Math.random) {
    const a = [correct,...others];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(random()*(i+1));
      [a[i],a[j]] = [a[j],a[i]];
    }
    return a;
  }

  function followChoice(turn, answer) {
    if (typeof answer!=='string' || answer.length>500 || otherScript(answer)) return -1;
    const all = words(answer);
    const found = turn.choices.flatMap((option, index) =>
      spans(answer, option.keys).map(([start,end]) => ({index,start,end})));
    // Only subsume matches inside a longer explicit phrase. A response
    // offering both times is ambiguous. "Four thirty" is a single time.
    const whole = found.filter(a => !found.some(b => b.start<=a.start && b.end>=a.end &&
      (b.start<a.start || b.end>a.end)));
    const indices = new Set(whole.map(x=>x.index));
    if (indices.size !== 1) return -1;
    const result = whole[0].index;
    const negative = ['לא','בלי','אין','ללא','אל'];
    if (all.some(w=>negative.includes(w)) && !whole.some(m=>negative.includes(all[m.start]))) return -1;
    return result;
  }

  // In a dialogue "בלי חלב" is a complete answer. A length threshold
  // alone would reject it while accepting "עם חלב בלי סוכר".
  function checkIntent(lesson,scene,answer,tokens) {
    if (scene.needs.some(group=>!has(answer,group))) return 'detail';
    if (lesson.id==='without') {
      const targets=spans(answer,scene.needs[0]);
      const neg=spans(answer,['בלי']);
      if(neg.length!==1 || targets.length!==1)return 'context';
      const gap=targets[0][0]-neg[0][1];
      if(gap<0||gap>1||(gap===1&&!['תוספת','שום'].includes(tokens[neg[0][1]])))return 'relation';
    }
    if (lesson.id==='until' && tokens.indexOf('עד')===tokens.length-1)return 'relation';
    if (lesson.id==='hello' && scene.follow==='study' &&
        !spans(answer,scene.needs[0]).some(range=>range[1]<tokens.length))return 'detail';
    if (lesson.id==='postpone' && (has(answer,['להקדים','לבטל']) ||
        has(answer,['למחר','מחר']) && has(answer,['להיום','לאתמול'])))return 'context';
    if (has(answer,['לא','אל','אף פעם','אי אפשר','אינני','אין'])) {
      // "No, thanks, without milk" can be a polite refusal of the addition.
      const refusal=lesson.id==='without' && tokens[0]==='לא' &&
        tokens.indexOf('בלי')>0 && tokens.slice(1,tokens.indexOf('בלי')).every(w=>w==='תודה');
      if(!refusal)return 'context';
    }
    return '';
  }
  function suppliedDetail(course, scene, answer) {
    if(!['takeaway','cup','water','photo','apples','tickets','books','tomorrow','evening','channel',
      'example','room-cafe','size','seats','payment','taxi','lunch','time','walk','direction','reading',
      'support-time','pace','repeat-number','part'].includes(scene.follow)) return -1;
    const chunks=words(answer);
    // The negation in "without milk" applies to milk, not to "to go".
    // Remove only that verified noun phrase. Leave ambiguous negations alone.
    for (const [begin,end] of spans(answer,scene.needs[0]).reverse()) {
      if (begin && chunks[begin-1]==='בלי')chunks.splice(begin-1,end-begin+1);
    }
    return followChoice(course.follow[scene.follow],chunks.join(' '));
  }

  // Deliberately accept only completed, user-confirmed voice transcripts.
  // Browser-local voice is tracked as the learner's own observation.
  function evaluate({skill, lesson, scene, answer, heard=false, source='typed',
    recorded=false, confirmed=false, assisted=false, recent=false, shown=false}) {
    if (!lesson || !scene || typeof answer!=='string' || answer.length>500) return {state:'invalid'};
    if (skill==='read' || skill==='listen') {
      if (skill==='listen' && !heard) return {state:'unheard'};
      if (![lesson.sense,...lesson.otherSenses].includes(answer)) return {state:'invalid'};
      const match=answer===lesson.sense;
      return {state:'ready', kind:match ? assisted||recent ? 'guided' : 'match' : 'different'};
    }
    if (!['recall','use'].includes(skill) || !['partial','live','local','typed'].includes(source)) {
      return {state:'invalid'};
    }
    if (source==='partial' || (source==='live' && !recorded)) return {state:'uncertain'};
    if (source==='local') return recorded ? {state:'self'} : {state:'empty'};
    const tokens=words(answer);
    if (!tokens.length) return {state:'empty'};
    if (otherScript(answer)) return {state:'review',why:'mixed'};
    const present=has(answer,skill==='recall' ? lesson.recall : lesson.forms);
    const alternate=has(answer,lesson.similar);
    if (skill==='recall') {
      if (!present && alternate) return {state:'review',why:'alternate'};
      if (tokens.length!==1) return {state:'retry',why:'one'};
      if (!present) return {state:'review',why:'different'};
    } else {
      if (!present && alternate) return {state:'review',why:'alternate'};
      const minimum=['without','more','can','have','how-much','postpone','again','pay','until','where','help'].includes(lesson.id)?2:3;
      if (tokens.length<minimum || new Set(tokens).size<minimum) return {state:'retry',why:'short'};
      if (same(answer,scene.prompt.he) || same(answer,scene.line.he)) return {state:'retry',why:'repeat'};
      if (!present) return {state:'review',why:'focus'};
      const why=checkIntent(lesson,scene,answer,tokens);
      if(why)return {state:why==='context'?'review':'retry',why};
      if (has(scene.prompt.he,lesson.forms)) assisted=true;
    }
    if (source==='live' && !confirmed) return {state:'confirm'};
    const copy=skill==='use' && shown && same(answer,scene.example.he);
    if (copy) return {state:'ready',kind:'echo'};
    if (assisted || recent || shown) return {state:'ready',kind:'guided'};
    return {state:'ready',kind:source==='live'?'voice':skill==='recall'?'typed':'written'};
  }

  // Public deep links carry an assignment only. No field supplied from chat
  // is accepted as an observation about the learner.
  const skills = ['read','listen','recall','use'];
  function parseAssignment(course, fragment) {
    if (typeof fragment!=='string' || fragment.length>180) return null;
    const p=new URLSearchParams(fragment.replace(/^#/,''));
    const allowed=['lesson','scene','skill','from'];
    if ([...p.keys()].some(k=>!allowed.includes(k)||p.getAll(k).length!==1)) return null;
    const lesson=course.lessons.find(l=>l.id===p.get('lesson'));
    const scene=p.get('scene') ?? '0';
    const skill=p.get('skill') ?? '';
    if (!lesson || !/^[0-2]$/.test(scene) || !lesson.scenes[Number(scene)] ||
        (skill && !skills.includes(skill)) || (p.has('from')&&!['chat','word','pair'].includes(p.get('from')))) return null;
    return {lesson:lesson.id, scene:Number(scene), skill, from:p.get('from')||'link'};
  }
  return Object.freeze({words,unpoint,normalized,highlight,options,followChoice,suppliedDetail,has,evaluate,skills,parseAssignment});
});
