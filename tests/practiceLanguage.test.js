'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),path=require('node:path'),fs=require('node:fs');
const Lang=require('../public/js/practice-language');
const course=require('../public/practice/course.json');
const manifest=require('../public/practice/clips.json');
const Voice=require('../scripts/course/practice-voices.cjs');
const digest=buf=>crypto.createHash('sha256').update(buf).digest('hex');
const lesson=course.lessons[0],scene=lesson.scenes[0];
const evaluate=(params={})=>Lang.evaluate({lesson,scene,skill:'use',answer:scene.example.he,...params});

test('each of the 72 scenes tests a focus in context, hides it in the new cue and has a usable two-way turn',()=>{
  assert.equal(new Set(course.lessons.map(x=>x.id)).size,24);
  assert.equal(new Set(course.tracks.map(x=>x.id)).size,4);
  const follow=new Set();
  for(const l of course.lessons) {
    assert.ok(course.tracks.some(x=>x.id===l.track));
    assert.ok(l.pronounce && l.tip);
    assert.equal(new Set([l.sense,...l.otherSenses]).size,3);
    assert.equal(l.scenes.length,3);
    assert.equal(new Set(l.scenes.map(x=>x.goal)).size,3);
    assert.ok(l.recall.includes(Lang.normalized(l.word)),l.id);
    for(const s of l.scenes) {
      const tag=l.id+' '+s.place;
      assert.ok(Lang.highlight(l,s.line.he),tag);
      assert.ok(Lang.highlight(l,s.example.he),tag);
      assert.ok(Lang.highlight(l,s.line.plain||Lang.unpoint(s.line.he)),tag);
      if(s.example.plain)assert.equal(evaluate({lesson:l,scene:s,answer:s.example.plain}).kind,'written',tag);
      assert.ok(!Lang.highlight(l,s.prompt.he),tag);
      assert.ok(s.line.how && s.example.how && s.line.ru && s.prompt.ru && s.example.ru,tag);
      assert.equal(new Set([s.line.ru,...s.other]).size,3,tag);
      assert.notEqual(Lang.normalized(s.example.he),Lang.normalized(s.line.he),tag);
      assert.equal(evaluate({lesson:l,scene:s,answer:s.example.he}).kind,'written',tag);
      assert.equal(evaluate({lesson:l,scene:s,answer:Lang.normalized(s.example.he)}).kind,'written',tag);
      const branch=course.follow[s.follow];
      follow.add(s.follow);
      assert.equal(branch.choices.length,2,tag);
      assert.notEqual(branch.choices[0].end.he,branch.choices[1].end.he,tag);
      branch.choices.forEach((x,i)=>{
        assert.equal(Lang.followChoice(branch,x.he),i,tag);
        assert.ok(x.ru && x.end.ru && x.end.he);
      });
    }
  }
  assert.deepEqual(follow,new Set(Object.keys(course.follow)));
});

test('choices require heard audio, meaningful options and a valid course target',()=>{
  for (const answer of [lesson.sense,...lesson.otherSenses]) {
    assert.equal(evaluate({skill:'listen',answer}).state,'unheard');
    assert.equal(evaluate({skill:'listen',answer,heard:true}).kind,answer===lesson.sense?'match':'different');
  }
  assert.equal(evaluate({skill:'read',answer:'случайная строка'}).state,'invalid');
  assert.equal(evaluate({skill:'read',answer:lesson.sense,assisted:true}).kind,'guided');
  assert.deepEqual(new Set(Lang.options('a',['b','c'],()=>0)),new Set(['a','b','c']));
});

test('typing, interrupted recognition, playback and a hint cannot certify a spoken answer',()=>{
  const live={source:'live',recorded:true,confirmed:true};
  assert.equal(evaluate().kind,'written');
  assert.equal(evaluate({source:'local',recorded:true}).state,'self');
  assert.equal(evaluate({...live,source:'partial'}).state,'uncertain');
  assert.equal(evaluate({...live,recorded:false}).state,'uncertain');
  assert.equal(evaluate({...live,confirmed:false}).state,'confirm');
  assert.equal(evaluate({...live,answer:scene.line.he}).why,'repeat');
  assert.equal(evaluate({...live,shown:true}).kind,'echo');
  assert.equal(evaluate({...live,assisted:true}).kind,'guided');
  assert.equal(evaluate({...live,recent:true}).kind,'guided');
  assert.equal(evaluate({...live,answer:'בלי'}).why,'short');
  assert.equal(evaluate({...live,answer:'בלי בלי בלי'}).why,'short');
  assert.equal(evaluate({...live,answer:'אפשר קפה ללא חלב?'}).why,'alternate');
  assert.equal(evaluate({...live,answer:'קפה בלי לימון בבקשה'}).why,'detail');
  assert.equal(evaluate({...live,answer:'לא רוצה קפה בלי חלב'}).why,'context');
  assert.equal(evaluate({...live,answer:'кофе בלי חלב'}).why,'mixed');
  assert.equal(evaluate({...live,answer:'קפה בלי חלב בבקשה'}).kind,'voice');
});

test('recall accepts authored Russian-learner variants and assigns no failure to another expression',()=>{
  for(const [id,forms] of [['need',['צריך','צְרִיכָה']],['finished',['סיימתי','סִיַּמְתִּי']],
    ['send',['לשלוח','לִשְׁלֹחַ']],['stop',['תַּחֲנָה']]]) {
    const l=course.lessons.find(x=>x.id===id);
    for(const answer of forms) assert.equal(evaluate({lesson:l,scene:l.scenes[0],skill:'recall',answer}).kind,'typed');
  }
  assert.equal(evaluate({skill:'recall',answer:'ללא'}).state,'review');
  assert.equal(evaluate({skill:'recall',answer:'אני רוצה בלי'}).why,'one');
  assert.equal(evaluate({skill:'recall',answer:'בלי',source:'live',confirmed:true,recorded:true}).kind,'voice');
  const l=course.lessons.find(x=>x.id==='where');
  assert.equal(evaluate({lesson:l,scene:l.scenes[1],answer:'סליחה איפה רציף 2'}).kind,'written');
});

test('a turn can disambiguate times without selecting a branch on a contradiction',()=>{
  const t=course.follow['before-five'];
  assert.equal(Lang.followChoice(t,'בארבע'),0);
  assert.equal(Lang.followChoice(t,'בארבע וחצי בבקשה'),1);
  assert.equal(Lang.followChoice(t,'16:30'),1);
  assert.equal(Lang.followChoice(t,'לא בארבע'),-1);
  assert.equal(Lang.followChoice(t,'בארבע או בארבע וחצי'),-1);
  assert.equal(Lang.followChoice(course.follow.weight,'חצי קילו בבקשה'),1);
  assert.equal(Lang.followChoice(course.follow.takeaway,'לשבת או לקחת'),-1);
  assert.equal(Lang.followChoice(course.follow.receipt,'לא, תודה'),1);
});
test('a link can only request a real public task and can never write grades, free text or commands',()=>{
  assert.deepEqual(Lang.parseAssignment(course,'#lesson=without&scene=2&skill=use&from=chat'),
    {lesson:'without',scene:2,skill:'use',from:'chat'});
  for (const hash of ['#lesson=__proto__','#lesson=without&lesson=hello','#lesson=without&scene=22',
    '#lesson=without&score=perfect','#lesson=without&answer=abc','#lesson=without&from=voice',
    '#lesson=without&skill=voice','#lesson=without&x=https://example.org'])assert.equal(Lang.parseAssignment(course,hash),null);
});

test('all public voices are byte-verified, paired with their cues, and downloadable by lesson',()=>{
  const {jobs,refs}=Voice.inventory(course);
  assert.equal(jobs.length,536);
  assert.equal(Voice.totals(jobs).chars,15363);
  const keys=new Set();
  assert.deepEqual(Object.keys(refs).sort(),Object.keys(manifest.clips).sort());
  const folder=path.join(__dirname,'../public/practice/packs');
  const files=new Set();
  for(const l of course.lessons) {
    const pack=manifest.packs[l.id];
    const filename=pack.sha256+'.bin';
    const bytes=fs.readFileSync(path.join(folder,filename));
    assert.equal(digest(bytes),pack.sha256);
    assert.equal(bytes.length,pack.length);assert.ok(pack.length<500000);
    files.add(filename);
    const expected=[l.id,...l.scenes.map(s=>s.follow)];
    assert.deepEqual(Object.keys(pack.entries).sort(),Object.keys(refs).filter(ref=>expected.includes(ref.split('.')[0])).sort());
    for(const [ref,[start,len]] of Object.entries(pack.entries)) {
      const raw=bytes.subarray(start,start+len);
      assert.equal(raw.length,len);assert.ok(len>1024);
      assert.equal(digest(raw),manifest.clips[ref]);
      keys.add(refs[ref]);
    }
  }
  const drills=require('../public/practice/reading-examples.json');
  const index=require('../scripts/course/reading-voices.cjs').inventory(require('../content/course/reading-examples-he-ru.json'));
  const block=drills.packs.readings;
  const file=block.sha256+'.bin';files.add(file);
  const bytes=fs.readFileSync(path.join(folder,file));
  assert.equal(bytes.length,block.length);assert.equal(digest(bytes),block.sha256);
  assert.deepEqual(drills.cards,require('../content/course/reading-examples-he-ru.json').cards);
  assert.deepEqual(Object.keys(block.entries).sort(),Object.keys(index.refs).sort());
  for(const [ref,[start,length]] of Object.entries(block.entries)){
    assert.ok(length>1024 && start>=0 && start+length<=block.length);
    assert.equal(digest(bytes.subarray(start,start+length)),drills.clips[ref]);
  }
  assert.deepEqual(files,new Set(fs.readdirSync(folder)));
  assert.equal(keys.size,jobs.length);
});

test('voice billing preflight counts failures and pilot work, then blocks a request above its cap',async t=>{
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lp-voice-audit-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const job=Voice.inventory(course).jobs[0];
  const large={...job,chars:100};
  assert.equal(Voice.reserve(Array(499).fill(large),[large]).ceilingUSD,0.20);
  assert.throws(()=>Voice.reserve(Array(500).fill(large),[job]),/STOP_BUDGET/);
  const client={synthesizeSpeech:async(payload,opts)=>{assert.equal(opts.retry,null);throw new Error('never reveal this');}};
  const old=console.error;let output;
  try{
    console.error=(...x)=>{output=x;};
    const record=await Voice.synthesize(dir,[job],'{}',client);
    assert.equal(record.failed,1);assert.equal(record.chars,job.chars);
  }finally{console.error=old;}
  assert.doesNotMatch(output.join(' '),/never reveal/);
  const done=await Voice.synthesize(dir,[job],'{}',{synthesizeSpeech:async()=>[{audioContent:Buffer.alloc(3000)}]});
  assert.equal(done.chars,job.chars*2);
  assert.equal(done.attempts,2);
});

test('an elliptical cafe answer is natural but reversing the addition or negation is not evidence',()=>{
  const spoken=answer=>evaluate({source:'live',recorded:true,confirmed:true,answer});
  assert.equal(spoken('בלי חלב').kind,'voice');
  assert.equal(spoken('לא תודה, בלי חלב').kind,'voice');
  assert.equal(spoken('עם חלב בלי סוכר').why,'relation');
  assert.equal(spoken('בלי הרבה חלב').why,'relation');
  assert.equal(spoken('בלי חלב או עם חלב').why,'context');
  assert.equal(Lang.suppliedDetail(course,scene,'קפה בלי חלב לקחת בבקשה'),1);
  assert.equal(Lang.suppliedDetail(course,scene,'קפה בלי חלב לשבת בבקשה'),0);
  assert.equal(Lang.suppliedDetail(course,scene,'קפה בלי חלב'),-1);
  assert.equal(Lang.suppliedDetail(course,scene,'קפה בלי חלב בלי לקחת'),-1);
});

test('a saved media review links only by its public reference, respects due skills and never falls back to a different word',()=>{
  const Bridge=require('../public/js/practice-bridge');
  const n=Date.now(), id='a'.repeat(24),id2='b'.repeat(24);
  const samples=[{q:'שלום',id,prefixes:true,occurrence:2,checks:['use','read'],skills:{use:[{kind:'voice',id,at:n}]}},
    {q:'מים',id:id2,checks:['listen'],skills:{listen:[{kind:'different',id:id2,at:n-700000}]}}];
  const saved=Bridge.examples({getItem:key=>key==='lp.spoken.public.v1'?JSON.stringify(samples):'[]'});
  const next=Bridge.next(saved,n);
  assert.equal(next.id,id2);assert.equal(next.skill,'listen');
  const link=Bridge.link(next);
  assert.doesNotMatch(decodeURIComponent(link),/שלום|מים|different|voice|PRIVATE/);
  const params=new URLSearchParams(link.split('#')[1]);
  assert.deepEqual(Bridge.resolve(saved,params),{q:'מים',prefixes:false,focus:id2,hit:0,skill:'listen'});
  assert.equal(Bridge.resolve([saved[0]],params),null);
  assert.equal(Bridge.next([samples[0]],n),null,'the word was just revealed for a different skill');
  assert.equal(Bridge.next([samples[0]],n+600000).skill,'read');
  assert.equal(Bridge.lesson(course,{form:'שלום'}).id,'hello');
  assert.equal(Bridge.lesson(course,{form:'שלום',meaning:'мира'}),null);
  assert.deepEqual(Bridge.examples({getItem(){throw Error()}}),[]);
});

test('a word found from Russian can be reviewed, unaligned sentence matches cannot, and slots stay exact',()=>{
  const B=require('../public/js/practice-bridge');
  const now=1e9,id='1'.repeat(24);
  const a={q:'работа',form:'העבודה',id,occurrence:2,checks:['read','recall','use'],slot:3};
  const other={q:'работа',id,slot:2,checks:['use']};
  assert.equal(B.next([other],now),null);
  assert.equal(B.next([{...a,checks:['use'],hasCue:false}],now),null);
  const card=B.candidates([other,a],now,'recall')[0];
  assert.equal(card.slot,3);const href=B.link(card);
  assert.doesNotMatch(decodeURIComponent(href),/работа|העבודה/);
  const p=new URLSearchParams(href.split('#')[1]);
  assert.deepEqual(B.resolve([other,a],p),{q:'работа',prefixes:false,focus:id,hit:2,skill:'recall'});
  assert.equal(B.resolve([other],p),null);
  assert.equal(B.next([{...a,savedAt:now}],now),null);
  assert.equal(B.next([{...a,savedAt:now}],now+600000).slot,3);
});

test('a local preview is private, expires and never changes grades or checks a different saved word',()=>{
  const B=require('../public/js/practice-bridge');
  const at=1e9,id='7'.repeat(24),second='8'.repeat(24),answer='עבודה';
  const a={q:'работа',id,form:answer,checks:['recall']},b={q:'עבודה',id:second,form:answer,checks:['recall']};
  const c={q:'ספר',id:'c'.repeat(24),checks:['recall']};
  let data='[]';const storage={getItem:()=>data,setItem:(k,v)=>{assert.equal(k,'lp.spoken.shown.1');data=v;}};
  const source=JSON.stringify([a,b,c]);
  B.preview([a],at,storage);
  assert.doesNotMatch(data,/עבודה|работа|recall|ספר/);
  assert.equal(B.candidates([a,b,c],at,'',false,storage)[0].id,c.id);
  assert.equal(B.candidates([a,b],at+16000,'',false,storage).length,0);
  assert.equal(B.candidates([a,b],at+16000,'',true,storage)[0].assisted,true);
  assert.equal(B.candidates([a,b],at+600000,'',false,storage).length,2);
  assert.equal(JSON.stringify([a,b,c]),source);
  const shared={recall:[{at,id,kind:'typed'}]};
  assert.equal(B.next([{...a,skills:shared},{...b,skills:shared}],at+86400000).id,second);
  assert.doesNotThrow(()=>B.preview([a],at,{getItem(){throw Error()},setItem(){throw Error()}}));
});
