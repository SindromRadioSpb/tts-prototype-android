(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SpeakingCore = factory();
})(globalThis, function() {
  'use strict';
  function words(s) {
    return (String(s || '').normalize('NFC').replace(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/g,'')
      .replace(/['’]/g,'׳').replace(/"/g,'״').match(/[א-ת][א-ת׳״]*/g) || []);
  }

  // Align occurrences rather than sets. A lexical mismatch is a question
  // about the draft, not a phonetic or semantic judgement.
  function compare(reference, draft) {
    const a = words(reference), b = words(draft);
    if (!a.length || !b.length || a.length > 160 || b.length > 160) return null;
    const scores = Array.from({length:a.length+1},()=>new Uint16Array(b.length+1));
    for (let i=a.length-1;i>=0;i--) for (let j=b.length-1;j>=0;j--)
      scores[i][j] = a[i] === b[j] ? 1+scores[i+1][j+1] : Math.max(scores[i+1][j],scores[i][j+1]);
    const missing=[], extra=[];
    for (let i=0,j=0;i<a.length || j<b.length;) {
      if (i<a.length && j<b.length && a[i]===b[j]) {i++;j++;}
      else if (j===b.length || (i<a.length && scores[i+1][j]>=scores[i][j+1])) missing.push(a[i++]);
      else extra.push(b[j++]);
    }
    return {matched:scores[0][0], total:a.length, missing, extra};
  }

  // Advisory, based only on the learner's explicit response. Replaying
  // a single line repeatedly must not inflate evidence of independent use.
  function step(previous, {level, result, id, hinted = false, now = Date.now()}) {
    const past = previous || {};
    const done = result === 'easy' && !hinted;
    const recent = (Array.isArray(past.recent) ? past.recent : []).filter(x => x && now-x.at < 86400000);
    const independent = done && !recent.some(x => x.id===id && x.done);
    const history = [...recent.filter(x=>x.id!==id), {id,at:now,done}].slice(-20);
    const streak = independent ? Math.min(6, (past.streak || 0)+1) : done ? past.streak || 0 : 0;
    const next = !done ? Math.max(0, level - 1) : independent ? Math.min(2, level + 1) : level;
    const delay = !done ? 10*60000 : [1,1,2,4,7,14,21][streak]*86400000;
    return {level:next, streak, recent:history, last:id, at:now, due:now+delay, reason:!done ? 'support' : independent ? 'transfer' : 'vary'};
  }

  function choose(list, profile, avoid) {
    const eligible = list.filter(x => x.range && (profile?.level !== 1 || x.ru));
    const pool = eligible.length ? eligible : list;
    const others = pool.filter(e => e.id !== avoid);
    const recent = new Set((profile?.recent || []).map(x=>x.id));
    const fresh = others.filter(e=>!recent.has(e.id));
    const options = fresh.length ? fresh : others.length ? others : pool;
    if (profile?.reason !== 'support') return options[0];
    return options.slice().sort((a,b) => Math.abs(words(a.plain).length - 4) - Math.abs(words(b.plain).length - 4))[0];
  }
  // Prefer a first example with an actual word-level explanation and a
  // playable clip. Compound expressions, which have no standalone gloss,
  // remain available in the list and via their original deep links.
  function initial(list,profile) {
    if (profile)return {example:choose(list,profile,profile.last),hit:0};
    for (const example of list) {
      const hit=example.matches.findIndex(m=>m.meaning && m.clip && !m.expression);
      if(hit>=0)return {example,hit};
    }
    return {example:choose(list),hit:0};
  }
  // The link is user-editable. It contains only three public Hebrew prompts,
  // no permissions, learner answers, executable content or playback coordinates.
  function validScene(turns) {
    const field=(s,n)=>typeof s==='string' && s.length<=n && /[א-ת]/u.test(s) &&
      /^[\u0591-\u05c7א-ת׳״ .,?!…'":()\-–—]+$/u.test(s);
    return Array.isArray(turns) && turns.length===3 && turns.every(row=>
      row && field(row.question,80) && field(row.starter,42)) && new Set(turns.map(r=>r.question.trim())).size===3;
  }
  function encodeScene(turns) {
    if (!validScene(turns)) return null;
    const bytes=new TextEncoder().encode(JSON.stringify(turns.map(r=>[r.question,r.starter])));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  }
  function decodeScene(value) {
    if (typeof value!=='string' || !/^[a-zA-Z0-9_-]{1,1200}$/.test(value)) return null;
    try {
      const raw=atob(value.replace(/-/g,'+').replace(/_/g,'/'));
      const input=JSON.parse(new TextDecoder().decode(Uint8Array.from(raw,c=>c.charCodeAt(0))));
      const turns=input.map(([question,starter])=>({question,starter}));
      return encodeScene(turns)===value ? turns.map(r=>({he:r.question,help:r.starter})) : null;
    } catch (_) {return null;}
  }
  return {words, compare, step, choose, initial, encodeScene, decodeScene};
});
