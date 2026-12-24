'use strict';
// Ten to fifteen due words in the learner's own chat. The server chooses the words, keeps the
// tasks and grades the first attempts. The model asks, helps and passes answers on verbatim:
// it cannot name a word, an expected form or a grade. Raw answers are not stored.
const {randomBytes,randomInt,createHash}=require('node:crypto');
const {dbAll,dbGet,dbRun}=require('../db/newsRepo');
const {normalizeHebrew}=require('../db/hebrewNorm');

const LIFETIME=24*3600000;
const KEEP=7*86400000;
const POOL=500;
const reviewId={type:'string',pattern:'^wr_[a-f0-9]{32}$',description:'review_id from start_word_review.'};
const number={type:'integer',minimum:1,maximum:15};
const tools=[
  {name:'start_word_review',description:'Get 5–15 of the learner’s due Hebrew words as short tasks: «повторим слова», «слова на сегодня», vocabulary review after a lesson. Words of the text being read come first. Needs the separate Word review permission. Nothing is recorded by this call.',
    inputSchema:{type:'object',additionalProperties:false,properties:{count:{type:'integer',minimum:5,maximum:15,description:'12 by default, 5–7 when time is short.'}}}},
  {name:'save_word_review',description:'Record the learner’s first attempts of a word review in their own review schedule. The server grades. Pass each answer exactly as written, never a corrected one. Several answers in one call. Unanswered words are left out.',
    inputSchema:{type:'object',required:['review_id','answers'],additionalProperties:false,properties:{review_id:reviewId,
      answers:{type:'array',minItems:1,maxItems:15,items:{type:'object',required:['n'],additionalProperties:false,properties:{
        n:{...number,description:'Task number.'},
        answer:{type:'string',maxLength:200,description:'First attempt, verbatim. For a choice, the option number.'},
        hint:{type:'boolean',description:'true if you helped before this answer.'},
        dont_know:{type:'boolean',description:'true if the learner said they do not know. Then omit answer.'}
      }}}}}},
  {name:'undo_word_review',description:'Cancel recorded answers of a word review when the learner asks: one word with n, or all. Works for 24 hours. The words return to their previous schedule.',
    inputSchema:{type:'object',required:['review_id'],additionalProperties:false,properties:{review_id:reviewId,n:number}}}
];
const names=new Set(tools.map(t=>t.name));

const letters=s=>normalizeHebrew(String(s||'')).replace(/[^א-ת\s]/g,' ').trim().replace(/\s+/g,' ');
const words=s=>String(s||'').toLowerCase().replace(/ё/g,'е').replace(/\([^)]*\)/g,' ').split(/[,;/]/)
  .map(x=>x.replace(/[^a-zа-я0-9\- ]/g,' ').replace(/\s+/g,' ').trim()).filter(Boolean);
// What the learner sees: no emoji, no vulgar senses, at most two senses of three words or phrases.
const COARSE=/вульг|\(груб|полов(ой|ого|ое|ая|ые) (акт|член|сношен|желез)|совокупл|спарива|экскрем|дерьм|изнасил|проститу|мочиться|пенис|влагалищ/i;
const RARE=/\((библ|архаич|арам|уст|редко|лит|поэтич|Талмуд)/i;
const tidy=gloss=>String(gloss||'').replace(/[\p{Extended_Pictographic}\u{1f3fb}-\u{1f3ff}\ufe0f\u200d]/gu,'').split(';')
  .map(s=>s.trim().replace(/\s+/g,' ')).filter(s=>s&&!COARSE.test(s)).slice(0,2)
  .map(s=>s.includes('(')?s:s.split(',').slice(0,3).join(',')).join('; ');
const verb=gloss=>/(ть|ться|ти|тись|чь)$/.test((words(gloss)[0]||'').split(' ')[0]);
function shuffle(list){for(let i=list.length-1;i>0;i--){const j=randomInt(i+1);[list[i],list[j]]=[list[j],list[i]];}return list;}
// The number of an option, or an answer that names exactly one of them.
function chosen(answer,options){
  const text=String(answer||'').trim();
  const digit=/^\(?([1-4])[).]?$/.exec(text)||/^([1-4])[).]\s/.exec(text);
  if(digit)return Number(digit[1])<=options.length?Number(digit[1])-1:null;
  const said=words(text);
  const hits=options.map((o,i)=>words(o).some(x=>said.includes(x))?i:-1).filter(i=>i>=0);
  return hits.length===1?hits[0]:null;
}

function createWordReview({db,studyProfile,now=Date.now,graph=require('../db/learnerGraphRepo'),
    keying=require('../db/keyingService'),journal=require('../agent/reviewer'),
    schedule=require('../db/learnerProjectionRepo').getProjection}){
  const d=()=>typeof db==='function'?db():db;
  const busy=new Map();
  async function allowed(principal){
    const grant=await studyProfile.active(principal.user_id,principal.connection_id);
    return grant?.allowed.review?grant:null;
  }
  const denied=(principal,base)=>({ok:false,error:'WORD_REVIEW_ACCESS_REQUIRED',
    settings_url:base+'/assistant.html?plan_access=2#mentor='+encodeURIComponent(principal.connection_id),
    instruction:'Only the learner can allow Word review for this connection. Offer the settings link once. Meanwhile you may practise words from this chat, and say that such practice is not recorded.'});

  // Forms near the reading position. Used only to order the learner's own words.
  async function reading(principal,base){
    const none={forms:new Set(),title:null};
    try{
      const list=await studyProfile.forPlan(principal.user_id,{connection:principal.connection_id,base,score:()=>0});
      const item=list?.items.find(x=>x.last_line>1&&!x.finished&&!(x.rows&&x.last_line>=x.rows));
      const text=item&&await list.inspect(item,{start:Math.max(1,item.last_line-12)});
      if(!text)return none;
      const forms=new Set();
      for(const row of text.rows)for(const w of letters(row.he||row.he_plain||row.he_niqqud).split(' ')){
        if(w.length>1)forms.add(w);
        if(w.length>3&&/^[והבכלשמ]/.test(w))forms.add(w.slice(1));
      }
      return {forms,title:item.title};
    }catch{return none;}
  }
  async function start(principal,{count=12}={},base){
    if(!Number.isInteger(count)||count<5||count>15)return {ok:false,error:'BAD_REVIEW_REQUEST'};
    const grant=await allowed(principal);
    if(!grant)return denied(principal,base);
    const user=principal.user_id;
    const [due,text]=await Promise.all([graph.getDue(user,{nowMs:now(),limit:POOL}),reading(principal,base)]);
    const found=[],used=new Set();
    async function card(row){
      const g=await keying.glossForItemKey(row.item_key).catch(()=>null);
      const he=g?.decisive?await keying.displayForItemKey(row.item_key):null;
      const form=letters(he);
      const gloss=tidy(g?.gloss);
      if(!form||form.length<2||he===row.item_key||!gloss||gloss.length>90||used.has(form))return null;
      used.add(form);
      // Shown with vowels when the dictionary has them. The answer is still graded against he.
      const info=await keying.senseInfo(g.sense_id).catch(()=>null);
      const shown=/[\u05b0-\u05bc]/.test(he)?he:info?.niqqud||he;
      return {key:row.item_key,he,shown,gloss,sense:g.sense_id,pos:info?.pos||null,strict:g.strictSafe,rare:RARE.test(gloss),row,near:text.forms.has(form)||text.forms.has(letters(shown))};
    }
    for(const row of due){const c=await card(row);if(c)found.push(c);}
    // Text words first, then words that slip away, then words practised before, then new ones. Bookish words wait.
    const strong=c=>c.strict&&(c.row.reps>1||c.row.stability>=7)&&!(c.row.lapses>2);
    const rank=c=>c.near?0:c.rare?4:c.row.lapses>0?1:c.row.reps>0?2:3;
    const slipping=Math.ceil(count/3),order=[];
    const groups=[0,1,2,3,4].map(r=>found.filter(c=>rank(c)===r));
    order.push(...groups[0].slice(0,Math.ceil(count/2)),...groups[1].slice(0,slipping));
    // A third of the session is recall, when there are words known well enough for it.
    const recall=order.filter(strong).length;
    order.push(...found.filter(c=>strong(c)&&!c.rare&&!order.includes(c)).slice(0,Math.max(0,slipping-recall)));
    order.push(...groups.flat().filter(c=>!order.includes(c)));
    const tasks=[];
    for(const c of order){
      if(tasks.length===count)break;
      const others=shuffle(found.filter(x=>x!==c&&!words(x.gloss).some(s=>words(c.gloss).includes(s))));
      // The same part of speech, so that grammar alone does not give the answer away.
      const fit=x=>2*(!!x.pos&&x.pos===c.pos)+(verb(x.gloss)===verb(c.gloss));
      others.sort((a,b)=>fit(b)-fit(a));
      const wrong=[];
      for(const x of others){
        if(wrong.length===3)break;
        if(!wrong.some(w=>words(w).some(s=>words(x.gloss).includes(s))))wrong.push(x.gloss);
      }
      const task={key:c.key,he:c.he,shown:c.shown,gloss:c.gloss,sense:c.sense,...(c.near?{near:true}:{})};
      if(strong(c))tasks.push({...task,kind:'recall'});
      else if(wrong.length===3){
        const options=shuffle([c.gloss,...wrong]);
        tasks.push({...task,kind:'choose',options,correct:options.indexOf(c.gloss)});
      }else if(c.strict)tasks.push({...task,kind:'recall'});
    }
    if(!tasks.length)return {ok:true,status:'NO_WORDS_DUE',words:[],
      instruction:'No due word can be asked in chat now. Say so and offer a lesson with read_learning_plan.'};
    // Recognition first, recall after the warm-up.
    tasks.sort((a,b)=>(a.kind==='recall')-(b.kind==='recall'));
    const id='wr_'+randomBytes(16).toString('hex'),created=now();
    // Access may have been revoked while the words were being chosen.
    if((await allowed(principal))?.revision!==grant.revision)return denied(principal,base);
    await dbRun(d(),'DELETE FROM assistant_word_reviews WHERE created_ms<?',[created-KEEP]);
    await dbRun(d(),'INSERT INTO assistant_word_reviews(id,user_id,connection_id,created_ms,tasks_json) VALUES(?,?,?,?,?)',
      [id,user,principal.connection_id,created,JSON.stringify(tasks)]);
    return {ok:true,review_id:id,due_total:due.length>=POOL?POOL+'+':due.length,
      ...(tasks.some(t=>t.near)?{from_text:text.title}:{}),
      words:tasks.map((t,i)=>t.kind==='choose'?
        {n:i+1,kind:t.kind,ask:'Что значит '+t.shown+'?',options:t.options.map((o,j)=>(j+1)+') '+o),coach_only:{answer:(t.correct+1)+') '+t.gloss}}:
        {n:i+1,kind:t.kind,ask:'Как на иврите: «'+t.gloss+'»?',coach_only:{answer:t.shown}}),
      instruction:'Спрашивай по одному слову и жди ответа. Не показывай coach_only и нужную форму до ответа, даже в подсказке. '+
        'Для записи запомни первую попытку дословно. После неё сразу скажи, верно ли, дай короткий пример со словом и переходи дальше. '+
        'Если ученик просит помощь, дай одну подсказку и отметь hint=true. «Не знаю» — dont_know=true. '+
        'В конце или когда ученик остановится, один раз вызови save_word_review со всеми ответами. '+
        'Оценку ставит сервер: не называй балл сам. Количество ожидающих слов называй, только если спросят.'};
  }

  async function open(principal,id){
    const row=await dbGet(d(),'SELECT * FROM assistant_word_reviews WHERE id=? AND user_id=? AND connection_id=?',
      [String(id||''),principal.user_id,principal.connection_id]);
    return row?{...row,tasks:JSON.parse(row.tasks_json),results:JSON.parse(row.results_json)}:null;
  }
  // One process serves the database. Calls for one review wait for each other.
  async function exclusive(id,work){
    const before=busy.get(id)||Promise.resolve();
    const run=before.catch(()=>{}).then(work);
    busy.set(id,run);
    try{return await run;}finally{if(busy.get(id)===run)busy.delete(id);}
  }
  const store=(id,results)=>dbRun(d(),'UPDATE assistant_word_reviews SET results_json=? WHERE id=?',[JSON.stringify(results),id]);
  const view=(task,n,r)=>({n,word:task.shown,meaning:task.gloss,...r,row:undefined});

  async function save(principal,args,base){
    const list=args.answers;
    const bad=!Array.isArray(list)||!list.length||list.length>15||new Set(list.map(a=>a?.n)).size!==list.length||
      list.some(a=>!a||!Number.isInteger(a.n)||(a.answer!==undefined&&(typeof a.answer!=='string'||a.answer.length>200))||
        ['hint','dont_know'].some(k=>a[k]!==undefined&&typeof a[k]!=='boolean')||
        Object.keys(a).some(k=>!['n','answer','hint','dont_know'].includes(k))||!!a.dont_know===!!a.answer?.trim());
    if(bad)return {ok:false,error:'BAD_REVIEW_ANSWERS',instruction:'Send each n once with either answer or dont_know=true.'};
    if(!await allowed(principal))return denied(principal,base);
    const review=await open(principal,args.review_id);
    if(!review||list.some(a=>!review.tasks[a.n-1]))return {ok:false,error:'REVIEW_NOT_FOUND'};
    if(review.created_ms+LIFETIME<now())return {ok:false,error:'REVIEW_EXPIRED',instruction:'Nothing was recorded. Offer a new start_word_review.'};
    const out=[];
    for(const a of list){
      const task=review.tasks[a.n-1];
      if(review.results[a.n]){out.push({...view(task,a.n,review.results[a.n]),already_saved:true});continue;}
      const pick=task.kind==='choose'&&!a.dont_know?chosen(a.answer,task.options):null;
      if(task.kind==='choose'&&!a.dont_know&&pick===null){
        out.push(view(task,a.n,{recorded:false,reason:'UNCLEAR_ANSWER'}));continue;
      }
      const r=await journal.recordAssigned({userId:principal.user_id},{
        itemKey:task.key,kind:task.kind,expected:task.he,senseId:task.sense,
        answer:a.dont_know?'':a.answer,skipped:!!a.dont_know,correct:pick===task.correct,hint:!!a.hint,
        // Fixed per task: a repeated call produces the same journal row.
        reviewedAt:new Date(review.created_ms+a.n).toISOString(),
        attemptId:'as'+createHash('sha256').update(review.id+':'+a.n).digest('hex').slice(0,40)
      });
      if(!r.ok){out.push(view(task,a.n,{recorded:false,reason:'NOT_SAVED'}));continue;}
      if(!r.recorded){
        const result={recorded:false,reason:r.reason==='ktiv-candidate'?'SPELLING_VARIANT':'UNCLEAR_ANSWER'};
        if(result.reason==='SPELLING_VARIANT'){review.results[a.n]=result;await store(review.id,review.results);}
        out.push(view(task,a.n,result));continue;
      }
      const next=(await schedule(principal.user_id,task.key).catch(()=>null))?.due||null;
      review.results[a.n]={recorded:true,correct:r.correct,...(a.hint?{hint:true}:{}),next_review:next&&next.slice(0,10),row:r.row_id};
      await store(review.id,review.results);
      out.push(view(task,a.n,review.results[a.n]));
    }
    const recorded=out.filter(x=>x.recorded);
    return {ok:true,review_id:review.id,recorded:recorded.length,correct:recorded.filter(x=>x.correct).length,results:out,
      instruction:'Коротко назови, сколько записано и сколько верно, и слова, к которым стоит вернуться. SPELLING_VARIANT — другое написание, ошибкой не считается и не записано. '+
        'UNCLEAR_ANSWER — уточни ответ и отправь это слово ещё раз. NOT_SAVED — скажи, что слово не записалось. Предупреди, что запись можно отменить в течение суток.'};
  }
  async function undo(principal,args,base){
    if(args.n!==undefined&&!Number.isInteger(args.n))return {ok:false,error:'BAD_REVIEW_REQUEST'};
    if(!await allowed(principal))return denied(principal,base);
    const review=await open(principal,args.review_id);
    if(!review||(args.n!==undefined&&!review.tasks[args.n-1]))return {ok:false,error:'REVIEW_NOT_FOUND'};
    const targets=Object.keys(review.results).map(Number).filter(n=>args.n===undefined||n===args.n);
    let cancelled=0,failed=0;
    for(const n of targets){
      const r=review.results[n];
      if(!r.recorded||r.undone)continue;
      const done=await journal.record({userId:principal.user_id},{annul_of:r.row,reason:'learner-undo'});
      if(!done.ok){failed++;continue;}
      r.undone=true;cancelled++;
      await store(review.id,review.results);
    }
    return {ok:!failed,...(failed?{error:'UNDO_INCOMPLETE',failed}:{}),cancelled,
      instruction:failed?'Some answers could not be cancelled. Undo works for 24 hours.':'Say how many answers were cancelled. Cancelled words can be asked in a new review.'};
  }
  async function call(principal,name,args,base){
    if(!principal.user_id||principal.scope!=='orders')return denied(principal,base);
    const schema=tools.find(t=>t.name===name).inputSchema.properties;
    if(Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(schema,k)))return {ok:false,error:'BAD_REVIEW_REQUEST'};
    if(name==='start_word_review')return start(principal,args,base);
    return exclusive(String(args.review_id),()=>(name==='save_word_review'?save:undo)(principal,args,base));
  }
  return {call};
}
module.exports={tools,names,createWordReview,chosen};
