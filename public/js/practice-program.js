(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports=factory(require('./practice-language'));
  else root.PracticeProgram=factory(root.PracticeLanguage);
})(globalThis, function (Language) {
  'use strict';
  const DAY=86400000, RETRY=10*60000;
  const {skills}=Language;
  const success=new Set(['match','typed','voice']);
  const allowed={
    read:['match','different','guided','forgot'],
    listen:['match','different','guided','forgot'],
    recall:['typed','voice','guided','self','another','forgot'],
    use:['voice','written','self','guided','echo','another','forgot']
  };
  const dates=[1,3,7,14,30];
  const lengths=[2,4,6];
  const origins=['today','topic','chat','word','link','review'];
  const dateKey=t=>{
    const date=new Date(t);
    return Math.floor(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate())/DAY);
  };
  const initialStep=()=>({phrase:'',help:0,attempt:0,result:0,follow:-1,dialogue:false,embedded:false});
  function empty() {
    return {schema:'he-ru.device.1', settings:{track:'all',length:4,pointed:true,slow:false},
      sequence:0, seen:{}, log:[], pastDays:[], current:null, paused:null};
  }
  function status(events, now=Date.now()) {
    const last=events.at(-1);
    if (!last) return {kind:'new',proof:'',due:0,transfer:false,visits:0,at:0};
    const independent=events.filter(x=>success.has(x.kind));
    // A same-day rehearsal or a self observation cannot push back a pending
    // independent check. A repeat of one scene cannot demonstrate transfer.
    let anchor=null, count=0, transfer=false, proof='';
    for (const e of events) {
      if (e.kind==='different' || e.kind==='forgot') {anchor=null;count=0;transfer=false;continue;}
      if (!success.has(e.kind)) continue;
      proof=e.kind;
      if (!anchor) {anchor=e;count=1;continue;}
      if (e.at-anchor.at<DAY) continue;
      if (anchor.scene!==e.scene && e.fresh &&
          (e.skill!=='listen'||(anchor.phrase==='hit' && e.phrase==='hit'))) transfer=true;
      if (transfer) count=Math.min(dates.length,count+1);
      anchor=e;
    }
    let due=anchor ? anchor.at+dates[count-1]*DAY : last.at+DAY;
    // A learner who practises by typing or self-check cannot prove speech
    // through that channel. Space these invitations without inventing a
    // spoken success. Never crowd out reading or recall with daily retries.
    const separate=['self','written','another'].includes(last.kind);
    if(separate) {
      const recentDays=new Set(events.slice(events.findLastIndex(x=>!['self','written','another'].includes(x.kind))+1)
        .map(e=>dateKey(e.at)));
      due=last.at+dates[Math.min(3,recentDays.size-1)]*DAY;
    }
    const problem=['different','forgot'].includes(last.kind);
    let failures=0;
    for (let i=events.length-1;i>=0;i--) {
      if(!['different','forgot'].includes(events[i].kind))break;
      failures++;
    }
    if (problem) due=last.at+[0,RETRY,DAY,3*DAY,7*DAY][Math.min(failures,4)];
    else if (!separate && !success.has(last.kind)) due=Math.min(due,last.at+DAY);
    return {kind:last.kind, proof, lastSuccess:independent.at(-1)?.at || 0,
      due, transfer, visits:count, at:last.at, scene:last.scene, problem, failures, ready:due<=now};
  }

  function create(course) {
    const lessons=new Map(course.lessons.map(l=>[l.id,l]));
    const tracks=new Set(['all',...course.tracks.map(t=>t.id)]);
    const validScene=(id,n)=>lessons.has(id)&&Number.isInteger(n)&&!!lessons.get(id).scenes[n];
    const validTime=t=>Number.isSafeInteger(t)&&t>=0&&t<8640000000000000;
    const check=x=>{if(!x)throw new Error('BAD_PRACTICE_DATA');};
    function settings(s) {
      check(s && tracks.has(s.track)&&lengths.includes(s.length) &&
        typeof s.pointed==='boolean' && typeof s.slow==='boolean');
      return {track:s.track,length:s.length,pointed:s.pointed,slow:s.slow};
    }
    function observation(e) {
      check(e && validScene(e.lesson,e.scene) && skills.includes(e.skill) &&
        allowed[e.skill].includes(e.kind) && validTime(e.at) && Number.isSafeInteger(e.id) && e.id>0 &&
        typeof e.fresh==='boolean' && ['','hit','miss'].includes(e.phrase) &&
        ['','voice','typed','choice','self'].includes(e.method) &&
        ['','chat','word'].includes(e.from) && ['','said','typed','choice','self'].includes(e.turn));
      check(e.skill==='listen' || !e.phrase);
      check(e.kind!=='voice' || e.method==='voice');
      check(!['written','typed'].includes(e.kind) || e.method==='typed');
      check(!['match','different'].includes(e.kind) || e.method==='choice');
      check(e.skill==='use' || !e.turn);
      return {id:e.id,at:e.at,lesson:e.lesson,scene:e.scene,skill:e.skill,kind:e.kind,
        method:e.method,phrase:e.phrase,fresh:e.fresh,turn:e.turn,from:e.from};
    }
    function validItem(x) {
      return x && validScene(x.lesson,x.scene)&&skills.includes(x.skill);
    }
    function session(raw,log) {
      if (raw==null) return null;
      check(origins.includes(raw.origin)&&validTime(raw.start)&&Array.isArray(raw.items)&&
        raw.items.length>0&&raw.items.length<=6&&raw.items.every(validItem)&&
        Number.isInteger(raw.pos)&&raw.pos>=0&&raw.pos<=raw.items.length&&
        Array.isArray(raw.ids)&&raw.ids.length===raw.pos&&raw.ids.every(n=>Number.isSafeInteger(n)&&n>=0));
      const step=raw.step;
      check(step && [0,1,2].includes(step.help) && [0,1,2].includes(step.attempt) &&
        ['','hit','miss'].includes(step.phrase)&&[-1,0,1].includes(step.follow)&&
        Number.isSafeInteger(step.result)&&step.result>=0);
      const ids=[...raw.ids,...(step.result?[step.result]:[])];
      check(ids.every((n,i)=>!n||log.some(e=>e.id===n&&e.lesson===raw.items[i]?.lesson&&
        e.scene===raw.items[i].scene&&e.skill===raw.items[i].skill)));
      return {origin:raw.origin,start:raw.start,pos:raw.pos,ids:raw.ids.slice(),
        items:raw.items.map(({lesson,scene,skill})=>({lesson,scene,skill})),
        step:{phrase:step.phrase,help:step.help,attempt:step.attempt,result:step.result,follow:step.follow,dialogue:step.dialogue===true,embedded:step.embedded===true}};
    }
    function restore(data) {
      check(data && data.schema==='he-ru.device.1' && Array.isArray(data.log) &&
        data.log.length<=lessons.size*skills.length*24+16 && Number.isSafeInteger(data.sequence) &&
        data.sequence>=0 && data.sequence<Number.MAX_SAFE_INTEGER-1e6);
      const log=data.log.map(observation), seen={};
      check(log.every((e,i)=>e.id<=data.sequence && (!i||e.id>log[i-1].id)));
      for (const [key,t] of Object.entries(data.seen||{})) {
        const [id,n,tag]=key.split(':');
        if (key===id+':'+n+':'+tag && /^[0-2]$/.test(n) && validScene(id,Number(n)) &&
            ['word','line','example'].includes(tag) && validTime(t)) seen[key]=t;
      }
      const pastDays=data.pastDays??[];
      check(Array.isArray(pastDays) && pastDays.length<=8192 && pastDays.every((d,i)=>
        Number.isInteger(d) && d>=0 && d<100000000 && (!i || d>pastDays[i-1])));
      return {schema:data.schema,settings:settings(data.settings),sequence:data.sequence,seen,log,pastDays:pastDays.slice(),
        current:session(data.current,log),paused:session(data.paused,log)};
    }
    // Intentional export, without unfinished tasks, browser/account IDs or any
    // audio, transcripts or open answers. Imports go through the same allowlist.
    function backup(p) {
      const out=restore(p);
      return JSON.stringify({...out,current:null,paused:null});
    }
    function fromBackup(str,now=Date.now()) {
      check(typeof str==='string'&&str.length<1500000);
      const p=restore({...JSON.parse(str),current:null,paused:null});
      check(p.pastDays.every(d=>d<=dateKey(now))&&p.log.every(e=>e.at<=now+300000)&&Object.values(p.seen).every(t=>t<=now+300000));
      return p;
    }

    function history(p,id,skill) {return p.log.filter(e=>e.lesson===id && e.skill===skill);}
    function describe(p,id,now=Date.now()) {
      const list=p.log.filter(e=>e.lesson===id);
      return Object.fromEntries(skills.map(skill=>[skill,status(list.filter(e=>e.skill===skill),now)]));
    }
    function priorities(p,now=Date.now()) {
      const index=new Map();
      for (const e of p.log) {
        const k=e.lesson+':'+e.skill;
        if (!index.has(k)) index.set(k,[]);
        index.get(k).push(e);
      }
      return course.lessons.filter(l=>p.settings.track==='all' || p.settings.track===l.track)
        .map(lesson=>{
          const states=Object.fromEntries(skills.map(k=>[k,status(index.get(lesson.id+':'+k)||[],now)]));
          const rows=Object.values(states);
          const played=rows.filter(x=>x.kind!=='new');
          const due=played.filter(x=>x.ready);
          // Review before novelty. Let an answer rest after teaching it.
          const failed=due.some(x=>x.problem && x.failures===1);
          const last=played.length?Math.max(...played.map(e=>e.at)):0;
          const recent=played.length&&now-last<RETRY;
          const rank=recent?5:failed?0:due.length?1:played.length===0?2:played.length<4?3:4;
          return {id:lesson.id,states,last,rank,due:played.length?Math.min(...played.map(x=>x.due)):0};
        }).sort((a,b)=>a.rank-b.rank || (a.rank===5?a.last-b.last:a.due-b.due));
    }
    function pickScene(p, id, skill, avoid, now) {
      const events=history(p,id,skill);
      const other=skill==='listen'?'read':skill==='read'?'listen':'';
      const lastOther=other ? history(p,id,other).at(-1)?.scene : -1;
      const candidates=lessons.get(id).scenes.map((_,scene)=>{
        const use=events.filter(e=>e.scene===scene);
        const exposed=p.seen[id+':'+scene+':'+(skill==='use'?'example':'line')];
        const penalty=(avoid.has(scene)?40:0)+(scene===events.at(-1)?.scene?20:0)+
          (exposed!=null && now-exposed<DAY ? 12:0) + (scene===lastOther ? 3:0);
        return {scene,penalty,count:use.length,last:use.at(-1)?.at || 0};
      });
      candidates.sort((a,b)=>a.penalty-b.penalty||a.count-b.count||a.last-b.last);
      return candidates[0].scene;
    }
    function plan(p,opts={},now=Date.now()) {
      const choices=priorities(p,now);
      const primary=lessons.has(opts.lesson)?opts.lesson:choices[0].id;
      const limit=lengths.includes(opts.length)?opts.length:p.settings.length;
      const items=[];
      const add=(id,capacity,manual)=>{
        const states=describe(p,id,now);
        const first=manual && skills.includes(opts.skill) ? opts.skill : '';
        let order=['listen','read','recall','use'];
        const past=skills.some(k=>states[k].kind!=='new');
        const independentTurn=past && (states.use.ready || states.use.kind==='new') &&
          !['read','listen'].some(k=>states[k].problem && states[k].ready);
        if (past) {
          // A delayed production check comes before another demonstration.
          // Explicit gaps (e.g., read but not heard) outrank another success.
          const score=k=>{
            const s=states[k];
            if (s.problem && s.ready) return 0;
            if (k==='use' && independentTurn) return 1;
            if (k==='recall' && s.ready) return 2;
            if (s.kind==='new' || (s.ready && !s.proof)) return 3;
            if (s.ready) return 4;
            return 5;
          };
          order.sort((a,b)=>score(a)-score(b)||states[a].due-states[b].due);
        }
        if (first) order=[first,...order.filter(k=>k!==first)];
        if (manual && opts.single && first) order=[first];
        if (capacity===2 && !first && !past) order=['listen','use'];
        if (capacity===3 && !first && !past) order=['listen','read','use'];
        const used=new Set();
        for(const [idx,skill] of order.slice(0,capacity).entries()){
          const reserved=skill==='use'||skill==='recall'?new Set():used;
          const scene=manual && (idx===0||skill==='use') && validScene(id,opts.scene) ? opts.scene : pickScene(p,id,skill,reserved,now);
          items.push({lesson:id,skill,scene});
          if (skill==='read'||skill==='listen') used.add(scene);
        }
      };
      // For a return visit, interleave due words. Asking for a translation
      // immediately after showing the same answer in a dialogue would keep
      // recall forever dependent on a model. Retain the other check for later.
      if (!opts.lesson && !opts.skill && choices[0].rank<2) {
        const due=choices.filter(c=>c.rank<2);
        const fresh=choices.find(c=>c.rank===2);
        const newDays=p.log.reduce((first,e)=>{
          if(!first.has(e.lesson))first.set(e.lesson,dateKey(e.at));
          return first;
        },new Map());
        const latestNew=Math.max(-Infinity,...newDays.values());
        // If review has filled two days, leave space for one conversation.
        // Don't penalise people who practise without a speech provider.
        const reserve=fresh && dateKey(now)-latestNew>=2 ? Math.min(2,limit-1):0;
        for (const row of due) {
          if (items.length>=limit-reserve) break;
          const s=row.states;
          const order=['use','recall','listen','read'].filter(k=>s[k].ready||s[k].kind==='new');
          const score=k=>s[k].problem ? s[k].failures===1?0:3 : s[k].kind==='new'?1:
            !s[k].lastSuccess&&!['self','written','another'].includes(s[k].kind)?2:3;
          // The first task for a returning word sees no model. Among equal
          // gaps favour older observations, then an unscripted use.
          order.sort((a,b)=>score(a)-score(b) ||
            (Math.abs(s[a].due-s[b].due)<RETRY ? 0 : s[a].due-s[b].due));
          const first=order[0];
          if(first)items.push({lesson:row.id,skill:first,scene:pickScene(p,row.id,first,new Set(),now)});
        }
        if(fresh && items.length<limit) add(fresh.id,Math.min(4,limit-items.length),false);
        for (const row of choices) {
          if (items.length>=limit) break;
          if (!items.some(x=>x.lesson===row.id)) add(row.id,Math.min(4,limit-items.length),false);
        }
        return {items,origin:'today',pos:0,start:now,ids:[],step:initialStep()};
      }
      add(primary,Math.min(limit,4),true);
      if (limit>4 && !opts.single) {
        const next=choices.find(x=>x.id!==primary);
        if (next) add(next.id,Math.min(2,limit-items.length),false);
      }
      return {items,origin:origins.includes(opts.origin)?opts.origin:'today',pos:0,start:now,
        ids:[],step:initialStep()};
    }
    function begin(p,opts={},now=Date.now()) {
      const old=p.current;
      const paused=opts.pause && old && old.pos<old.items.length ? old : opts.keepPaused ? p.paused : null;
      return {...p,current:plan(p,opts,now),paused};
    }
    function today(p,now=Date.now()) {
      const s=p.current;
      if (!s || (s.pos>=s.items.length && dateKey(s.start)!==dateKey(now))) return begin(p,{},now);
      return p;
    }
    function current(p) {
      const s=p.current, item=s?.items[s.pos];
      if (!item) return null;
      const lesson=lessons.get(item.lesson);
      return {item,lesson,scene:lesson.scenes[item.scene],step:s.step,
        event:s.step.result ? p.log.find(x=>x.id===s.step.result) : null};
    }
    function change(p,patch) {
      return {...p,current:{...p.current, step:{...p.current.step,...patch}}};
    }
    function expose(p,tag,now=Date.now()) {
      const x=current(p);
      if(!x || !['word','line','example'].includes(tag)) return p;
      const k=x.item.lesson+':'+x.item.scene+':'+tag;
      return {...p,seen:{...p.seen,[k]:now}};
    }
    function recent(p,item,now=Date.now()) {
      return Object.entries(p.seen).some(([key,t])=>key.startsWith(item.lesson+':') && now-t<RETRY);
    }
    function assist(p,level,now=Date.now()) {
      const x=current(p);
      if (!x || x.event || ![1,2].includes(level)) return p;
      return change(expose(p,x.item.skill==='use' && level===2?'example':'word',now),
        {help:Math.max(x.step.help,level)});
    }
    function phrase(p,hit) {
      const x=current(p);
      if (!x || x.item.skill!=='listen'||x.event||x.step.phrase || typeof hit!=='boolean')return p;
      return change(p,{phrase:hit?'hit':'miss'});
    }
    function retry(p,now=Date.now()) {
      const x=current(p);
      if (!x || x.event) return p;
      return change(assist(p,1,now),{attempt:Math.min(x.step.attempt+1,2)});
    }
    function evaluate(p,params,now=Date.now()) {
      const x=current(p);
      if (!x || x.event) return {state:'closed'};
      const {lesson,scene,item,step}=x;
      if (item.skill==='listen'&&!step.phrase) return {state:'unheard'};
      return Language.evaluate({...params,skill:item.skill,lesson,scene,
        assisted:!!(step.help||step.attempt),shown:step.help===2,
        recent:recent(p,item,now)});
    }
    function observe(p,kind,method='',now=Date.now()) {
      const x=current(p);
      if (!x || x.event) return p;
      const {item,step}=x;
      const production=item.skill==='recall'||item.skill==='use';
      check(!success.has(kind) || (!step.help && !step.attempt && !recent(p,item,now)));
      check(item.skill!=='listen' || !!step.phrase || kind==='forgot');
      const prev=history(p,item.lesson,item.skill);
      const stamp=p.seen[item.lesson+':'+item.scene+':'+(item.skill==='use'?'example':'line')];
      const fresh=!prev.some(e=>e.scene===item.scene && now-e.at<DAY) &&
        (stamp==null||now-stamp>=DAY);
      const event=observation({...item,at:now,id:p.sequence+1,kind,method,phrase:step.phrase,
        fresh,turn:'',from:['chat','word'].includes(p.current.origin)?p.current.origin:''});
      const protectedIds=new Set([...(p.paused?.ids||[]),p.paused?.step.result,...p.current.ids]);
      const prune=new Set(prev.slice(0,-23).map(e=>e.id));
      const past=new Set(p.pastDays);
      const log=p.log.filter(e=>{
        if (!prune.has(e.id)||protectedIds.has(e.id))return true;
        // Preserve the original D1/D7 anchor as old per-word details roll off.
        // A completed local day contains no word, answer or assistant identifier.
        past.add(dateKey(e.at));return false;
      });
      const pastDays=[...past].sort((a,b)=>a-b).slice(0,8192);
      log.push(event);
      const saved=change({...p,log,pastDays,sequence:event.id},{result:event.id});
      return expose(saved,item.skill==='use'?'example':production?'word':'line',now);
    }
    function dialogue(p) {
      const x=current(p);
      if (!x?.event || x.item.skill!=='use'||x.step.follow>=0)return p;
      return change(p,{dialogue:true});
    }
    function respond(p,choice,method,embedded=false) {
      const x=current(p);
      if (!x?.event || x.item.skill!=='use' || x.step.follow>=0||![0,1].includes(choice))return p;
      check(['said','typed','choice','self'].includes(method));
      const log=p.log.map(e=>e.id===x.event.id?{...e,turn:method}:e);
      return change({...p,log},{follow:choice,dialogue:true,embedded});
    }
    function advance(p,{skip=false}={}) {
      const x=current(p);
      if (!x || (!x.event&&!skip)) return p;
      const s=p.current;
      return {...p,current:{...s,pos:s.pos+1,ids:s.ids.concat(x.event?.id || 0),step:initialStep()}};
    }
    function undo(p) {
      const s=p.current;
      if (!s) return p;
      const live=s.step.result>0;
      const id=live?s.step.result:s.ids.at(-1);
      if (id==null) return p;
      // A revealed solution stays an exposure even after an undo.
      return {...p,log:p.log.filter(e=>e.id!==id),current:{...s,
        ids:live?s.ids:s.ids.slice(0,-1),pos:live?s.pos:s.pos-1,
        step:{...initialStep(),attempt:id ? 1 : 0}}};
    }
    function report(p,now=Date.now()) {
      const days=new Set(p.pastDays.concat(p.log.map(e=>dateKey(e.at))));
      const first=days.size?Math.min(...days):null;
      const returned=n=>first==null||dateKey(now)<first+n?null:days.has(first+n);
      const rows=course.lessons.map(l=>({lesson:l,states:describe(p,l.id,now)}))
        .filter(x=>skills.some(k=>x.states[k].kind!=='new'));
      const totals=Object.fromEntries(skills.map(skill=>[skill,{
        tried:rows.filter(r=>r.states[skill].kind!=='new').length,
        independent:rows.filter(r=>r.states[skill].visits>0).length,
        transfer:rows.filter(r=>r.states[skill].transfer).length
      }]));
      return {days:days.size,day1:returned(1),day7:returned(7),rows,totals,
        today:p.log.filter(e=>dateKey(e.at)===dateKey(now)).length,
        situations:new Set(p.log.filter(e=>e.skill==='use' && e.turn).map(e=>e.lesson+':'+e.scene)).size};
    }
    return {empty,settings,restore,backup,fromBackup,describe,priorities,plan,begin,today,current,assist,
      expose,phrase,retry,evaluate,observe,dialogue,respond,advance,undo,report,history,recent};
  }
  return Object.freeze({create,empty,status,DAY,RETRY,skills,lengths,success,dateKey});
});
