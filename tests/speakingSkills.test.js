'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const S=require('../public/js/speaking-skills');
const x={id:'a'.repeat(24), he:'שָׁלוֹם חבר טוב', plain:'שלום חבר טוב',matches:[{
  start:0,end:'שָׁלוֹם'.length,form:'שלום',meaning:'здравствуйте',clip:[70,460],alternatives:['друг','хороший','хороший']}]};
const target=S.targetOf(x);
const id2='b'.repeat(24), all={read:true,listen:true,recall:true,use:true};
test('context word identity keeps homographs, prefix results and missing evidence separate',()=>{
  const y=structuredClone(x);y.matches[0].meaning='мир';
  assert.notEqual(S.targetOf(y).key,target.key);
  assert.equal(S.targetOf({...x,matches:[]}),null);
  const possible=S.possible(x,0,[x],()=>0);
  assert.deepEqual(possible.read,['здравствуйте','друг','хороший']);
  assert.deepEqual(possible.listen,['שלום','חבר','טוב']);
  y.matches[0].clip=null;y.matches[0].meaning=null;
  assert.deepEqual(S.possible(y,0,[y]),{read:null,listen:null,recall:false,use:true});
});
test('hearing requires playback; no recitation, silence, free synonym or unfinished text is graded as productive speech',()=>{
  const assess=(skill,answer,options={})=>S.evaluate({skill,answer,target,reference:x.plain,question:'איך עבר היום?',...options});
  assert.equal(assess('read','здравствуйте'),'match');
  assert.equal(assess('listen','שלום'),'unheard');
  assert.equal(assess('listen','שלום',{heard:true}),'match');
  assert.equal(assess('recall','שלום'),'typed');
  assert.equal(assess('recall','היי'),'alternative');
  assert.equal(assess('recall','שלום',{source:'partial'}),'uncertain');
  const live={recorded:true,source:'live',confirmed:true};
  assert.equal(assess('use','אמרתי שלום לעובד'),'needVoice');
  assert.equal(assess('use','שלום חבר טוב',live),'copy');
  assert.equal(assess('use','אמרתי שלום לעובד',{...live,question:'אמרת שלום?'}),'prompted');
  assert.equal(assess('use','אמרתי שלום לעובד',{...live,source:'partial'}),'uncertain');
  assert.equal(assess('use','אמרתי שלום לעובד',{...live,source:'typed'}),'written');
  assert.equal(assess('use','אמרתי שלום לעובד',{source:'typed'}),'written');
  assert.equal(assess('use','שלום חבר טוב',{source:'typed'}),'copy');
  assert.equal(assess('use','',{...live,source:'local'}),'selfOnly');
  assert.equal(S.status(S.record({},'use','written',x.id),'use').label,'written');
  assert.equal(assess('use','אמרתי שלום לעובד',{...live,confirmed:false}),'confirm');
  assert.equal(assess('use','אמרתי שלום לעובד',live),'voice');
  assert.equal(assess('use','אמרתי לך שלום',live),'voice');
  assert.equal(assess('use','אני עובד עכשיו',live),'absent');
});
test('one skill cannot promote another, same-day attempts do not demonstrate transfer; next task considers available evidence',()=>{
  const day=86400000;
  let log=S.record(null,'read','match',x.id,0);
  assert.equal(S.status(log,'use').label,'unknown');
  assert.equal(S.recommend(log,all).skill,'listen');
  log=S.record(log,'read','match',x.id,1000);
  assert.equal(log.read.length,1);
  log=S.record(log,'read','match',id2,2000);
  assert.equal(S.status(log,'read').label,'match');
  log=S.record(log,'read','match',id2,day+3000);
  assert.equal(S.status(log,'read').label,'transfer');
  assert.equal(S.recommend(log,{...all,listen:false}).skill,'recall');
  assert.equal(S.record(log,'use','typed',id2),log);
  log=S.record(log,'use','self',id2);
  assert.equal(S.status(log,'use').label,'self');
  log=S.record(log,'listen','help',id2,0);
  assert.equal(S.recommend(log,all,day).skill,'listen');
  assert.doesNotMatch(JSON.stringify(log),/שלום|здравствуйте|answer|transcript|audio/);
});

test('a guided success records the input method but is never independent or transferred',()=>{
  const day=86400000;
  for(const [skill,kind] of [['read','match'],['listen','match'],['recall','typed'],['use','voice']]) {
    let log=S.record({},skill,kind,x.id,day,true);
    assert.equal(log[skill][0].kind,kind);
    assert.equal(log[skill][0].assisted,true);
    assert.deepEqual(S.status(log,skill),{label:'guided',due:day+600000});
    assert.ok(S.recent(log,day+599999));
    assert.equal(S.recent(log,day+600000),false);
    log=S.record(log,skill,kind,id2,day*2,true);
    assert.equal(S.status(log,skill).label,'guided');
    log=S.record(log,skill,kind,x.id,day*3);
    assert.equal(S.status(log,skill).label,kind);
    log=S.record(log,skill,kind,x.id,day*3+200,true);
    assert.deepEqual(S.status(log,skill),{label:kind,due:day*4,guided:true});
    log=S.record(log,skill,kind,id2,day*4,true);
    assert.equal(S.status(log,skill).label,kind);
    log=S.record(log,skill,kind,id2,day*5);
    assert.equal(S.status(log,skill).label,'transfer');
    log=S.record(log,skill,'help',id2,day*5+1,true);
    assert.equal(S.status(log,skill).label,'needs');
  }
});

test('target history is bounded, guided results cannot produce a streak or a false voice sample',()=>{
  let log;
  for(let n=1;n<=25;n++) log=S.record(log,'use','voice',x.id,n*86400000,true);
  assert.equal(log.use.length,12);
  assert.equal(S.status(log,'use').label,'guided');
  assert.equal(S.status(log,'listen').label,'unknown');
  assert.equal(S.status(S.record(log,'use','self',id2,30*86400000,true),'use').label,'self');
  assert.equal(S.record(log,'use','typed',id2,32*86400000,true),log);
});

test('a school is not evidence for an isolated book, and only a contiguous phrase counts as a full reply',()=>{
  const text='זה בית ספר חדש';
  const school={id:id2,he:text,plain:text,range:[0,1500],matches:[{form:'ספר',start:7,end:10,meaning:null,clip:[700,900],
    expression:{he:'בית ספר',plain:'בית ספר',start:3,end:10,clip:[300,900],meaning:'школа'}}]};
  const t=S.targetOf(school),single=S.targetOf(school,0,false);
  assert.notEqual(t.key,single.key);
  assert.equal(single.meaning,'');assert.equal(t.meaning,'школа');
  assert.equal(t.form,'בית ספר');assert.deepEqual(t.clip,[300,900]);
  const available=S.possible(school,0,[school]);
  assert.equal(available.read,null);assert.equal(available.listen,null);
  const check=(answer,skill='recall',question='מה יש פה?')=>S.evaluate({
    target:t,answer,skill,question,recorded:true,source:'live',confirmed:true,reference:text});
  assert.equal(check('ספר'),'wholeExpression');
  assert.equal(check('בית גדול ספר'),'wholeExpression');
  assert.equal(check('בית־ספר'),'voice');
  assert.equal(check('ליד בית ספר יש חנות','use'),'voice');
  assert.equal(check('ליד בית יפה היה ספר','use'),'wholeExpression');
  assert.equal(check('ליד בית ספר יש חנות','use','זה בית ספר?'),'prompted');
  assert.equal(check(text,'use'),'copy');
  const options=require('../public/js/speaking-core');
  const book={id:x.id,he:'ספר',plain:'ספר',range:[0,500],matches:[{meaning:'книга',clip:[100,500]}]};
  assert.deepEqual(options.initial([school,book]),{example:book,hit:0});
  assert.equal(options.initial([school]).example,school);
});

test('audio fallback keeps the whole expression and clips with the right occurrence; blind checks never change the target',()=>{
  const phrase=(id,form='בית ספר',sense='школа')=>{
    const text='זה '+form+' חדש',start=text.indexOf('ספר');
    return {id,he:text,plain:text,videoId:id,range:[0,1500],
      matches:[{form:'ספר',start,end:start+3,clip:[700,900],expression:{he:form,plain:form,meaning:sense,start:3,end:3+form.length,clip:[250,900]}}]};
  };
  const a=phrase('a'),b=phrase('b','בית ספר','школа'),c=phrase('c','ספר תורה','свиток Торы');
  const book={id:'z',videoId:'z',range:[0,900],plain:'ספר קטן היום',he:'ספר קטן היום',matches:[{form:'ספר',start:0,end:3,clip:[0,400],meaning:'книга'}]};
  assert.equal(S.alternative([a,book,c,b],a,0,{differentVideo:true}).example,b);
  assert.equal(S.alternative([a,book,c],a,0,{differentVideo:true}),null);
  const changed={...book,id:'y',matches:[{...book.matches[0],meaning:'ספר אחר'}]};
  assert.equal(S.alternative([book,a,changed],book,0,{blind:true}),null);
  const second={...book,id:'x',matches:[{...book.matches[0],meaning:'другое'},book.matches[0]]};
  assert.equal(S.alternative([book,a,changed,second],book,0,{blind:true}).hit,1);
});
