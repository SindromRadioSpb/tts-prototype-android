'use strict';
(async () => {
 const nav=document.querySelector('#nav'),view=document.querySelector('#view'),live=document.querySelector('#announce'),saved=document.querySelector('#save-status');
 const names={entry:'Начало',objective:'Задания',writing:'Сочинение',result:'Что повторить'};
 const base='/api/yael/attempts';
 const essayLimit=16384;
 const essayBytes=value=>new TextEncoder().encode(value).length;
 const id=location.pathname.match(/^\/yael\/attempt\/([\w-]+)\/?$/)?.[1];
 if(id)document.documentElement.classList.add('attempt');
 let csrf,attempt=null,d=null,history=[],diagnosticsReady=false,busy=false,dirty=false,conflict=false,saveTimer=null,inFlight=null;
 const s={phase:'entry',block:'C',review:'C',answers:{},draft:'',withWriting:false,writingDone:false,checks:{}};
 async function request(url,method='GET',body){
  const r=await fetch(url,{method,credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json','X-LP-CSRF':csrf},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const data=await r.json().catch(()=>null);
  if(!r.ok||!data){const err=new Error(data?.code||data?.error||'YAEL_UNAVAILABLE');err.status=r.status;throw err;}
  return data;
 }
 function status(text,state){saved.replaceChildren(document.createTextNode(text));saved.dataset.state=state;}
 function issue(err){
  if(err.status===409){
   conflict=true;status('Попытка изменилась в другой вкладке. Эти несохранённые изменения не перезаписали её.','conflict');
   saved.append(b('Открыть сохранённую версию',()=>{if(confirm('Закрыть эту несохранённую копию?')){dirty=false;location.reload();}},{class:'retry'}));
   return;
  }
  status(err.status===401?'Сеанс закончился. Эта правка не сохранена.':'Не удалось сохранить. Ответы остаются на экране.','error');
  saved.append(b('Повторить сохранение',()=>{if(err.status===401)request('/api/auth/me').then(x=>{csrf=x.csrf;return flush();}).catch(issue);else void flush();},{class:'retry'}));
 }
 const body=()=>({revision:attempt.revision,answers:{...s.answers},essay:s.draft});
 async function flush(){
  clearTimeout(saveTimer);
  if(!attempt||attempt.status!=='draft'||conflict)return !dirty;
  if(essayBytes(s.draft)>essayLimit){status('Черновик слишком длинный. Сократи его, чтобы сохранить.','error');return false;}
  if(inFlight)return inFlight;
  if(!dirty)return true;
  inFlight=(async()=>{
   while(dirty){
    dirty=false;status('Сохраняю…','pending');
    try{attempt=(await request(base+'/'+id,'PATCH',body())).attempt;}
    catch(err){dirty=true;issue(err);return false;}
   }
   status('Сохранено в аккаунте','saved');
   return true;
  })();
  try{return await inFlight;}finally{inFlight=null;}
 }
 function save(wait=0){
  if(!attempt||attempt.status!=='draft')return;
  dirty=true;
  if(!conflict)status('Сохраняю…','pending');
  clearTimeout(saveTimer);
  if(essayBytes(s.draft)>essayLimit){status('Черновик слишком длинный. Сократи его, чтобы сохранить.','error');return;}
  saveTimer=setTimeout(()=>void flush(),wait);
 }
 addEventListener('beforeunload',evt=>{if(dirty||inFlight){evt.preventDefault();evt.returnValue='';}});
 function change(phase){
  s.phase=phase;
  if(phase==='writing'||phase==='objective')historyReplace(phase==='writing'?'#essay':'#'+s.block);
  render();view.firstElementChild?.focus();
 }
 function historyReplace(hash){window.history.replaceState(null,'',location.pathname+hash);}
 function hydrate(a){
  attempt=a;d=a.bank;s.answers={...a.answers};s.draft=a.essay;s.withWriting=a.withWriting;
  if(a.status==='submitted'){
   s.phase='result';s.writingDone=Boolean(a.withWriting&&s.draft.trim());
   const recommendation=a.result?.items?.find(q=>q.status==='wrong');
   if(recommendation){const group=d.blocks.find(g=>g.items.some(q=>q.id===recommendation.id));if(group)s.review=group.id;}
   historyReplace('');
  }else{
   const hash=location.hash.slice(1);
   s.phase=hash==='essay'&&s.withWriting?'writing':'objective';
   if(['C','R','G'].includes(hash))s.block=hash;
  }
 }
 async function finish(){
  if(busy||conflict)return;
  busy=true;let previously=[...view.querySelectorAll('input,textarea,button')].filter(x=>!x.disabled);previously.forEach(x=>x.disabled=true);
  try{
   if(!await flush())return;
   status('Отправляю ответы…','pending');
   const a=(await request(base+'/'+id+'/submit','POST',body())).attempt;
   if(a.status!=='submitted')throw new Error('YAEL_UNAVAILABLE');
   dirty=false;hydrate(a);status('Результат сохранён','saved');change('result');
  }catch(err){
   if(err.status===409){issue(err);return;}
   status('Подтверждение сдачи не получено. Проверь результат или повтори отправку.','error');
   saved.append(b('Проверить результат',async()=>{try{
    const a=(await request(base+'/'+id)).attempt;
    if(a.status==='submitted'){hydrate(a);status('Результат сохранён','saved');change('result');}
    else status('Попытка пока не сдана. Можно повторить отправку.','error');
   }catch{status('Не удалось проверить. Попробуй после восстановления связи.','error');}},{class:'retry'}));
  }finally{busy=false;previously.forEach(x=>x.disabled=false);}
 }
 const e=(tag,t,attrs)=>{const n=document.createElement(tag);if(t!=null)n.textContent=t;for(const [k,v] of Object.entries(attrs||{}))n.setAttribute(k,v);return n;};
 const he=(tag,t)=>e(tag,t,{lang:'he',dir:'rtl'});
 const b=(t,fn,attrs)=>{const x=e('button',t,{type:'button',...attrs});x.addEventListener('click',fn);return x;};
 const details=(title,...children)=>{const a=e('details',null,{class:'support'});a.append(e('summary',title),...children);return a;};
 const dialog=e('dialog',null,{'aria-labelledby':'word-title'});document.body.append(dialog);let restore=null;
 dialog.addEventListener('close',()=>{restore?.focus();restore=null;});
 function word(data,t,j,trigger){
  const bar=e('div',null,{class:'dialog-head'}),h=he('h2',t);h.id='word-title';
  bar.append(h,b('Закрыть',()=>dialog.close(),{autofocus:''}));
  dialog.replaceChildren(bar,e('h3','В контексте (ИИ)'));
  const phr=data.phrases.find(x=>x.from<=j&&j<=x.to);
  if(phr){const p=e('p',null,{class:'phrase'});p.append(he('bdi',phr.he),document.createTextNode(' · '+phr.gloss));dialog.append(p);}
  dialog.append(e('p',data.gloss[j],{class:'current-gloss'}));
  const m=d.morph[t];
  if(m){
   const f=e('p','Форма: '),l=e('p','Словарная форма: ');f.append(he('bdi',m.pointed));l.append(he('bdi',m.lemma));dialog.append(details('Морфология',f,l,e('p',m.grammar)));
  }else dialog.append(details('Морфология',e('p','Для этой формы есть контекстная подсказка, отдельная морфология пока не размечена.')));
  restore=trigger;dialog.showModal();
 }
 function tok(row,cls='review-stem',span){
  const z=he('div','');z.className='clickable-he '+cls;let i=0;
  for(const t of row.tokens){
   if(!t.isWord){z.append(document.createTextNode(t.text));continue;}
   const j=i++, k=b(t.text,()=>word(row,t.text,j,k),{'data-word':t.text,lang:'he',dir:'rtl','aria-haspopup':'dialog'});
   if(span&&span.from<=j&&j<=span.to)k.classList.add('ev-word');z.append(k);
  }
  return z;
 }
 function pair(label,x,cls){
  const a=e('div',null,{class:cls});a.append(e('h4',label),tok(x,'review-option'),e('p',x.ru,{class:'review-translation'}));return a;
 }
 const lessonNumbers={C:'01',R:'02',G:'03',W:'04'};
 const lessonTitles={C:'Связки',R:'Переформулирование',G:'Чтение',W:'Письменная мастерская'};
 function guideLink(block,useTitle=false){
  const n=lessonNumbers[block];
  const ret=attempt?.status==='submitted'?'?return='+encodeURIComponent(attempt.id):'';
  return e('a',useTitle?n+' · '+lessonTitles[block]:'Открыть урок '+n,{class:'lesson-link',href:'/yael/lesson/'+n+ret});
 }
 function begin(){
  view.append(e('p','Ответь на 12 вопросов без таймера. После сдачи увидишь, что получилось и какой урок полезно открыть дальше.',{class:'skinny'}));
  const essay=e('input',null,{type:'checkbox',id:'with-writing'});
  const label=e('label',null,{for:'with-writing'});label.append(essay,document.createTextNode(' Добавить короткое сочинение'));
  const newAttempt=b('Начать диагностику',async()=>{
   if(busy)return;
   busy=true;newAttempt.disabled=true;status('Открываю новую попытку…','pending');
   try{const {attempt}=await request(base,'POST',{withWriting:essay.checked});location.assign('/yael/attempt/'+encodeURIComponent(attempt.id));}
   catch(err){status(err.status===401?'Сеанс закончился. Войди снова.':'Не удалось открыть попытку. Попробуй снова.','error');newAttempt.disabled=false;}
   finally{busy=false;}
  },{class:'primary'});
  if(csrf&&diagnosticsReady){
   view.append(label,e('div',null,{class:'flow main-actions'}));view.lastElementChild.append(newAttempt);
  }else if(!csrf){
   const account=e('aside',null,{class:'mode'});
   account.append(e('p','Четыре урока открыты без входа. Диагностика с сохранением пока доступна подключённым аккаунтам.'),e('a','Войти в LinguistPro',{href:'/library.html#cloud',class:'lesson-link'}));
   view.append(account);
  }else view.append(e('p','Новая попытка временно недоступна. Можно открыть сохранённый результат или выбрать урок.',{class:'mode'}));
  if(history.length){
   const hist=e('section',null,{class:'attempts'});hist.append(e('h3','Мои попытки'));const list=e('ol');
   for(const [i,row] of history.entries()){
    const li=e('li'),date=new Date(row.updatedAt);
    const label=Number.isNaN(date.valueOf())?'Попытка '+(history.length-i):new Intl.DateTimeFormat('ru',{dateStyle:'short',timeStyle:'short'}).format(date);
    li.append(e('a',(row.status==='draft'?'Продолжить черновик':'Открыть результат')+' · '+label,{href:'/yael/attempt/'+encodeURIComponent(row.id)}));list.append(li);
   }
   hist.append(list);view.append(hist);
  }
  const guide=e('section',null,{class:'entry-guide'}),list=e('ul');guide.append(e('h3','Можно сразу открыть нужный урок'));
  for(const k of Object.keys(lessonNumbers)){const li=e('li');li.append(guideLink(k,true));list.append(li);}
  guide.append(list);view.append(guide);
 }
 function textBlock(block){
  const a=e('section',null,{class:'passage-wrap','aria-label':'Текст'});
  a.append(e('h3','Текст для чтения',{tabindex:'-1',id:'reading-passage'}));
  const p=e('div',null,{class:'passage'});
  block.lines.forEach((l,i)=>{const row=e('p',null,{'data-line':l.id});row.append(e('span',i+1,{class:'lineno'}),he('bdi',l.he));p.append(row);});a.append(p);return a;
 }
 function question(block,q,i){
  const f=e('fieldset',null,{'data-id':q.id,id:'q-'+q.id,tabindex:'-1'});
  f.append(e('legend','Вопрос '+(i+1)+' из 4'),he('p',q.stem));
  if(block.id==='G'){
   const jump=e('a','К тексту',{href:'#reading-passage',class:'passage-jump'});
   jump.addEventListener('click',evt=>{evt.preventDefault();document.querySelector('#reading-passage')?.focus();});f.append(jump);
  }
  q.options.forEach((t,n)=>{
   const l=e('label',null,{class:'choice'}), x=e('input',null,{type:'radio',name:q.id,value:String(n)});x.checked=s.answers[q.id]===n;
   x.addEventListener('change',()=>{s.answers[q.id]=n;save();renderCounts();});l.append(x,he('span',t));f.append(l);
  });return f;
 }
 function picked(block){return block.items.filter(q=>s.answers[q.id]!==undefined).length;}
 function renderCounts(){
  for(const node of document.querySelectorAll('[data-count]')){const v=d.blocks.find(z=>z.id===node.dataset.count);node.textContent=d.specs[v.id].title+' · '+picked(v)+'/4';}
  const n=document.querySelector('#total-answered');if(n)n.textContent='Ответов: '+d.blocks.reduce((m,z)=>m+picked(z),0)+' из 12';
 }
 function objective(){
  const idx=d.blocks.findIndex(x=>x.id===s.block),block=d.blocks[idx],tab=e('div',null,{class:'groupnav','aria-label':'Разделы диагностики'});
  for(const group of d.blocks)tab.append(b('',()=>{s.block=group.id;change('objective');},{'data-count':group.id,...(group===block?{'aria-current':'step'}:{})}));
  view.append(tab,e('p','',{id:'total-answered',class:'status-line',role:'status'}));
  const lay=e('div',null,{class:'block-layout'+(block.id==='G'?' split':'')}),body=e('section',null,{class:'answer-panel'});
  if(block.id==='G'){
   const a=textBlock(block),first=block.items[0].id;
   const jump=e('a','К вопросам',{href:'#q-'+first,class:'passage-jump'});
   jump.addEventListener('click',evt=>{evt.preventDefault();document.getElementById('q-'+first)?.focus();});a.append(jump);lay.append(a);
  }
  lay.append(body);view.append(lay);
  block.items.forEach((q,i)=>body.append(question(block,q,i)));
  const flow=e('div',null,{class:'flow main-actions'});
  if(idx>0)flow.append(b('Предыдущий блок',()=>{s.block=d.blocks[idx-1].id;change('objective');}));
  if(idx<2)flow.append(b('Следующий блок',()=>{s.block=d.blocks[idx+1].id;change('objective');},{class:'primary'}));
  if(idx===2||!s.withWriting){
   flow.append(b(s.withWriting?'К сочинению':'Сдать 12 заданий',()=>{
    if(s.withWriting){change('writing');return;}
    const missing=12-d.blocks.reduce((m,z)=>m+picked(z),0);
    if(!missing||confirm('Без ответа: '+missing+'. Сдать задания?'))void finish();
   },{class:idx===2?'primary':''}));
  }
  body.append(flow);renderCounts();
 }
 const wordRx=/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['״׳’"־-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;
 const wc=(t)=>t.match(wordRx)?.length||0;
 function write(){
  const w=d.writing;view.append(e('p','Новая тема. Напиши по-ивритски и обоснуй свою позицию. Таймера нет. Ориентир для набора: 100–130 слов.'),he('p',w.he));
  const area=e('textarea',null,{dir:'rtl',lang:'he',id:'essay',class:'essay-text',maxlength:'12000',spellcheck:'false',autocomplete:'off',autocorrect:'off'});
  const count=e('p','Слов: '+wc(s.draft)+' (примерно)',{id:'essay-count'});
  area.value=s.draft;area.addEventListener('input',()=>{s.draft=area.value;count.textContent='Слов: '+wc(s.draft)+' (примерно)';save(350);});
  view.append(e('label','Твой текст',{for:'essay'}),area,count);
  const flow=e('div',null,{class:'flow main-actions'});
  flow.append(b('Назад к заданиям',()=>change('objective')),b('Сдать и открыть разбор',()=>{
   const missing=12-d.blocks.reduce((m,z)=>m+picked(z),0);
   let warning=missing?'Без ответа: '+missing+'. ':'';
   if(!s.draft.trim())warning+='Сочинение пустое. ';
   if(!warning||confirm(warning+'Сдать эту попытку?'))void finish();
  },{class:'primary'}));
  view.append(flow);
 }
 function statusFor(group){
  const correct=group.items.filter(q=>s.answers[q.id]===q.correct).length, missing=4-picked(group);
  return {group,correct,missing,wrong:4-correct-missing};
 }
 function review(block,q,i){
  const ch=s.answers[q.id], ok=ch===q.correct;
  const a=e('article',null,{'data-review-id':q.id});const fb=e('div',null,{class:'feedback'});
  a.append(e('h3','Вопрос '+(i+1)+': '+d.aliases[q.skill][0]),e('p',ok?'Верно':ch===undefined?'Без ответа':'Неверно',{class:ok?'correct':'mistake'}));
  fb.append(e('p',q.why[ch??q.correct],{class:'specific-contrast'}),tok(q.review[0]),e('p',q.review[0].ru,{class:'review-translation'}));
  if(q.completed){const full=he('p',q.completed);full.className='completed-answer';fb.append(e('h4','Фраза целиком'),full);}
  if(q.evidence.length){
   const ev=e('div',null,{class:'evidence'});
   ev.append(e('h4','Опора в тексте'));
   for(const m of q.evidence){
    const i=block.lines.findIndex(l=>l.id===m.line),row=block.lines[i],part=e('div',null,{'data-evidence-line':m.line});
    part.append(e('p','Предложение '+(i+1),{class:'mini'}),tok(row,'evidence-text',m),e('p',row.ru,{class:'review-translation'}));ev.append(part);
   }
   fb.append(ev);
  }
  const p=e('div',null,{class:'compare-options'});
  if(ch!==undefined&&!ok)p.append(pair('Твой ответ',q.review[ch+1],'chosen-option'));
  p.append(pair(ok?'Твой ответ':'Подходящий ответ',q.review[q.correct+1],'right-option'));
  fb.append(p);
  const options=e('ol');for(const [j,r] of q.review.slice(1).entries()){
   const li=e('li');if(j===q.correct)li.className='correct';
   li.append(tok(r,'review-option'),e('p',r.ru,{class:'review-translation'}),e('p',q.why[j]));options.append(li);
  }
  fb.append(details('Разобрать все четыре варианта',options));a.append(fb);return a;
 }
 function writingReview(){
  const w=d.writing,a=e('article',null,{class:'writing-review'});a.append(e('h3','Сочинение'));
  if(!s.writingDone){
   a.append(e('p','Сочинение не проверялось. Письменная часть не входит в результат 12 заданий.'));
   if(s.draft.trim()){const txt=he('div',s.draft);txt.className='rtl-output';a.append(details('Оставшийся черновик',txt));}
   a.append(guideLink('W'));return a;
  }
  const txt=he('div',s.draft);txt.className='rtl-output';
  a.append(he('p',w.he),e('p',w.ru),txt,e('p','Слов: '+wc(s.draft)+' (примерно). Отметки ниже не выставляют балл и не сохраняются.'));
  const checks=e('div',null,{class:'rubric'});
  for(const [i,r] of w.rubrics.entries()){
   const l=e('label'),x=e('input',null,{type:'checkbox'});x.checked=s.checks[i]===true;
   x.addEventListener('change',()=>{s.checks[i]=x.checked;if(!x.checked)delete s.checks[i];});
   l.append(x,e('span',r.question));checks.append(e('h4',r.title),l,e('p',r.example,{class:'minor'}));
  }
  const angles=w.angles.map(r=>{const n=e('div',null,{class:'model-row'});n.append(e('h4',r.label),he('p',r.he),e('p',r.ru,{class:'review-translation'}));return n;});
  a.append(checks,details('Два возможных аргумента, не ключи',...angles),guideLink('W'));return a;
 }
 function result(){
  const vals=d.blocks.map(statusFor),matches=vals.reduce((sum,r)=>sum+r.correct,0),missing=vals.reduce((sum,r)=>sum+r.missing,0);
  const summary=attempt.result;
  const top=e('p','Верно: '+summary.correct+' из '+summary.total+' · ошибок: '+summary.wrong+' · без ответа: '+summary.blank,{class:'summary',id:'diagnostic-summary'});
  view.append(top,e('p','Это результат этих 12 заданий, не оценка уровня и не прогноз балла NITE. Сочинение не входит в счёт.',{class:'minor'}));
  const cards=e('div',null,{class:'dashboard'});
  for(const r of vals){
   const x=e('article',null,{class:'result-card','data-result':r.group.id});
   x.append(e('h3',d.specs[r.group.id].title),e('p',r.correct+'/4',{class:'big'}),e('p','Ошибок: '+r.wrong+' · Пропусков: '+r.missing,{class:'minor'}));
   x.append(b('Разобрать',()=>{s.review=r.group.id;render();document.querySelector('#review-heading')?.focus();}),e('br'),guideLink(r.group.id));cards.append(x);
  }
  const ranked=vals.slice().sort((a,b)=>b.wrong-a.wrong||b.missing-a.missing);
  const first=ranked[0], panel=e('section',null,{class:'next-step'});
  const recommendation=first.wrong?first.group.items.find(q=>s.answers[q.id]!==undefined&&s.answers[q.id]!==q.correct):null;
  if(missing===12){
   panel.append(e('h3','Ответов пока нет'),e('p','По пустой попытке нельзя выбрать слабый навык. Пройди задания без таймера или начни с урока 01.'),guideLink('C'));
  }else if(recommendation){
   const [title,desc]=d.aliases[recommendation.skill];
   panel.append(e('h3','С чего начать: '+title),e('p',desc),guideLink(first.group.id));
   const ties=vals.filter(r=>r.wrong===first.wrong&&r.group.id!==first.group.id);
   if(ties.length)panel.append(e('p','Столько же ошибок: '+ties.map(r=>d.specs[r.group.id].title.toLowerCase()).join(', ')+'. Можно начать с любого из этих блоков.',{class:'minor'}));
  }else if(missing){
   panel.append(e('h3','Начни с пропусков'),e('p','В отвеченных вопросах ошибок нет. Разбери пропущенные без таймера; пропуск не означает незнание.'));
  }else panel.append(e('h3','В этом наборе ошибок нет'),e('p','Для следующей проверки возьми текст другой темы или потренируй письменный аргумент.'),guideLink('W'));
  view.append(panel,cards);
  if(!s.withWriting){
   const plus=e('p');plus.append(document.createTextNode('Письмо не входило в эту попытку. '),guideLink('W'));view.append(plus);
  }else view.append(writingReview());
  const group=d.blocks.find(b=>b.id===s.review);
  view.append(e('h3','Разбор: '+d.specs[group.id].title,{id:'review-heading',tabindex:'-1'}));
  if(group.lines.length){
   const all=group.lines.map((l,i)=>{const row=e('div',null,{class:'study-row'});row.append(e('p','Предложение '+(i+1),{class:'mini'}),tok(l),e('p',l.ru,{class:'review-translation'}));return row;});
   view.append(details('Весь текст с переводом и карточками слов',...all));
  }
  group.items.forEach((q,i)=>view.append(review(group,q,i)));
  const footer=e('p',null,{class:'course-nav'});footer.append(e('a','К списку попыток и уроков',{href:'/yael'}));view.append(footer);
 }
 function render(){
  nav.replaceChildren();view.replaceChildren();
  if(s.phase==='entry')nav.append(e('span','LinguistPro · тренировочный маршрут',{class:'minor'}));
  else nav.append(e('a','К курсу YAEL',{href:'/yael',class:'phase-link'}),e('span','Этап: '+names[s.phase],{class:'phase-link minor'}));
  view.append(e('h2',names[s.phase],{tabindex:'-1'}));
  if(s.phase==='entry')begin();else if(s.phase==='objective')objective();else if(s.phase==='writing')write();else result();
 }
 view.append(e('p','Загружаю курс…'));
 try{
  try{csrf=(await request('/api/auth/me')).csrf;}catch(err){if(err.status!==401||id)throw err;}
  if(id){hydrate((await request(base+'/'+id)).attempt);status(attempt.status==='submitted'?'Результат сохранён':'Изменения сохраняются автоматически', 'saved');}
  else if(csrf){
   const [state,list]=await Promise.allSettled([request('/api/yael/availability'),request(base)]);
   diagnosticsReady=state.status==='fulfilled'&&state.value.diagnosticsReady===true&&list.status==='fulfilled';
   history=list.status==='fulfilled'?list.value.attempts:[];
  }
  render();
 }catch(err){
  view.replaceChildren(e('h2',err.status===404?'Попытка не найдена':'Не удалось открыть YAEL'),e('p',err.status===404?'Она недоступна в этом аккаунте.':err.status===401?'Сеанс закончился. Войди в LinguistPro и открой YAEL снова.':'Обнови страницу после восстановления связи.'));
  view.append(e('a',err.status===401?'Войти в LinguistPro':'К курсу YAEL',{href:err.status===401?'/library.html#cloud':'/yael'}));
 }
})();
