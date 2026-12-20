(function(){
  'use strict';
  const {t,lang}=PracticeCopy;
  const {$,el,ru,he,icon,control,link,details,picture,quote,wave,learnLink}=PracticeUI;
  const Voice=SpeakingVoice, L=PracticeLanguage;
  const state={page:'today',saving:false,blocked:false,shadow:false,heard:false,epoch:0};
  let course,manifest,app,store,p,panels,media,mainClip=null,confirm=null,feedbackDraft='',turnHelp=false;
  const active=()=>app.current(p);
  const recording=()=>Voice.busy();
  const set=(id,value)=>{$(id).textContent=value;};
  const hide=(id,v)=>{$(id).hidden=!!v;};
  const btn=(key,fn,klass,symbol)=>control(t(key),fn,klass,symbol);
  const focus=node=>node.focus({preventScroll:true});
  let toastTimer;
  function notice(text,timeout=4400) {
    clearTimeout(toastTimer);
    set('notice',text);
    hide('notice',!text);
    if(timeout>0)toastTimer=setTimeout(()=>hide('notice',true),timeout);
  }
  function problem(error) {
    if (['CONFLICT','ACCOUNT_CHANGED','RELOAD'].includes(error?.code)) {
      block(error.code);
      return;
    }
    notice(t('failed'));
  }
  function block(reason) {
    if (state.blocked)return;
    state.blocked=true;
    media?.stop();
    Voice.reset();
    if ($('panel').open)$('panel').close();
    for(const id of ['waiting','lesson','collection','results','summary'])hide(id,true);
    $('storageWarning').replaceChildren(el('span','',t('changed')),btn('reload',()=>location.reload(),'primary'));
    hide('storageWarning',false);
    if(reason==='ACCOUNT_CHANGED') {
      p=app.empty();
      for(const id of ['lesson','collection','results','summary','panelBody'])$(id).replaceChildren();
    }
  }
  function storageState() {
    if(state.blocked || !store)return;
    const reason=store.warning();
    hide('storageWarning',!reason);
    set('storageWarning',reason?t(reason==='DAMAGED'?'damaged':'unavailable'):'');
    $('localNote').replaceChildren(icon('lock'),el('span','',t(reason?'temporary':'localNote')));
  }
  function ready() {
    if (!p||state.saving||state.blocked)return false;
    if(store.changed()){block('ACCOUNT_CHANGED');return false;}
    if (recording()){notice(t('resetVoice'));return false;}
    return true;
  }
  function stopAudio(){
    media?.stop();
    $('audio')?.pause();
  }
  window.SpeakingPractice={stopReference:()=>media?.stop()};
  async function save(next,after) {
    if (!ready())return false;
    state.saving=true;
    try {
      if (next)await store.write(next);
      else await store.reset();
      if (state.blocked)return false;
      p=next||app.today(app.empty());
      storageState();
    } catch(e) {problem(e);return false;}
    finally {state.saving=false;}
    if (after)after();
    return true;
  }
  function clean() {
    state.epoch++;
    stopAudio();
    Voice.reset();
    state.shadow=state.heard=false;
    mainClip=confirm=null;turnHelp=false;feedbackDraft='';
    $('draft').inputMode='text';
    hide('keys',true);
    $('keyboard').setAttribute('aria-expanded','false');
    for (const id of ['query','instruction','choices','assistance','answerOptions','feedback','actions','extra','comparison'])$(id).replaceChildren();
    for (const id of ['playWarning','inputArea','listening'])hide(id,true);
    $('textAnswer').open=false;
    $('type').setAttribute('aria-expanded','false');
    $('choices').className='choices';
    $('feedback').className='';
    $('compare').hidden=true;
    $('silent').hidden=false;
    set('record',t('compactRecord'));
    set('voiceNote',t('localVoice'));
    $('compare').disabled=false;
    $('help').hidden=false;
    $('inputArea').classList.remove('comparing');
    $('mic').hidden=false;
    document.body.removeAttribute('data-recording');
  }
  function go(page='today',jump=true) {
    if (!ready())return;
    if ($('panel').open)$('panel').close();
    clean();
    state.page=page;
    const id=page==='today'?active()?'lesson':'summary':page==='topics'?'collection':'results';
    for (const part of ['waiting','lesson','summary','collection','results'])hide(part,part!==id);
    for(const tab of document.querySelectorAll('[data-nav]')){
      if(tab.dataset.nav===page)tab.setAttribute('aria-current','page');
      else tab.removeAttribute('aria-current');
    }
    if (page==='today'&&id==='lesson') render();
    else if (id==='summary')panels.summary();
    else if (id==='collection')panels.topics();
    else {
      panels.progress();
      // The word list itself is a hint for an unfinished production task.
      const item=active();
      if(item && !item.event && ['recall','use'].includes(item.item.skill) &&
          p.log.some(e=>e.lesson===item.lesson.id)) save(app.expose(p,'word'));
    }
    if (jump) {
      scrollTo(0,0);
      const target=$(id).querySelector('h1')||$('practice');
      target.tabIndex=-1;focus(target);
    }
  }
  function removeAssignment(){
    if (location.hash)history.replaceState(null,'',location.pathname+location.search);
  }
  function begin(opts={}) {
    if(!ready())return;
    const pause=opts.origin!=='today' && p.current && p.current.pos<p.current.items.length &&
      !!(p.current.ids.length || p.current.step.phrase || p.current.step.result || p.current.step.help);
    if(pause && p.paused && !window.confirm(t('pausedConfirm')))return;
    let next=app.begin(p,{...opts,pause,keepPaused:!!p.paused});
    if (opts.origin==='word') next=app.expose(next,'word');
    return save(next,()=>{removeAssignment();go();});
  }
  function resume() {
    if (!ready()||!p.paused)return;
    const current=p.current,other=current.pos<current.items.length?current:null;
    save({...p,current:p.paused,paused:other},()=>{removeAssignment();go();});
  }
  function advance(skip=false) {
    if(!ready())return;
    const x=active();
    const silent=skip && x.item.skill==='listen' && p.current.items.length===1;
    const next=app.advance(p,{skip});
    if(silent)next.current={...next.current,items:[...next.current.items,{...x.item,skill:'read'}]};
    save(next,()=>{go();if(skip)notice(t('skipNote'));});
  }
  function undo() {
    save(app.undo(p),()=>{go();notice(t('restored'));});
  }
  function header(x){
    const {lesson,scene,item,step}=x;
    const s=p.current, i=s.pos;
    const skill=state.shadow?'shadow':step.dialogue?'follow':item.skill;
    $('mode').replaceChildren(icon(state.shadow?'mic':item.skill),el('span','',t(skill)));
    $('meter').replaceChildren(el('span','',t('step',{i:i+1,n:s.items.length})));
    const bar=el('span','meter-track');bar.setAttribute('aria-hidden','true');
    s.items.forEach((_,j)=>bar.append(el('i',j<i?'past':j===i?'now':'')));
    $('meter').append(bar);
    set('place',scene.place);$('place').lang='ru';
    const art=$('illustration');
    if (art.dataset.name!==scene.art) {
      art.replaceChildren(picture(scene.art,true));
      art.dataset.name=scene.art;
    }
    $('sheet').dataset.mode=skill;
    $('sheet').classList.toggle('has-feedback',!!x.event);
    $('dictionary').href=x.event?learnLink(lesson):'/speaking.html';
    $('partnerLink').href='/together/'+lesson.id+'/'+(item.scene+1);
    const saved=PracticeBridge.next(PracticeBridge.examples());
    $('fromShelf').replaceChildren();
    if(saved)$('fromShelf').append(link(t('savedPractice')+' · '+t(saved.skill),PracticeBridge.link(saved),'quiet','bookmark'));
    const isSingle=s.items.length===1;
    set('dayTitle',t(s.origin==='chat'?'fromChat':isSingle?'pickOne':'todayPlan'));
    if (isSingle) {
      $('meter').replaceChildren(el('span','',t(s.origin==='chat'?'fromChat':'pickOne')));
    }
    $('daySummary').replaceChildren(icon('clock'),el('span','',t('minutes',{n:Math.max(1,Math.round(s.items.length*.85))})));
    $('steps').replaceChildren();
    s.items.forEach((job,j)=>{
      const row=el('li',j<i?'previous':j===i?'current':'');
      if(j===i)row.setAttribute('aria-current','step');
      const tag=el('span','checkpoint');
      tag.append(icon(j<i&&s.ids[j]?'check':job.skill));
      const text=el('div');
      const word=course.lessons.find(l=>l.id===job.lesson);
      const event=p.log.find(r=>r.id===s.ids[j]);
      text.append(el('b','',t(job.skill)));
      if(j<i)text.append(el('span','sub',t(event?'status_'+event.kind:'skipped')));
      else text.append(ru(word.scenes[job.scene].place,'sub','span'));
      row.append(tag,text);$('steps').append(row);
    });
    const status=app.describe(p,lesson.id)[item.skill];
    const why=s.origin==='chat'?'whyChat':status.problem?'whyGap':status.ready?'whyReturn':
      ({listen:'whyListen',read:'whyRead',recall:'whyRecall',use:'whyUse'})[item.skill];
    $('reason').replaceChildren(details(t('why'),el('p','sub',t(why))));
    $('resume').replaceChildren();
    if (p.paused)$('resume').append(btn('resume',resume,'quiet','back'));
    storageState();
  }

  function playback(ref,playing) {
    const main=$('listen');
    const on=playing && ref===mainClip;
    main.classList.toggle('is-playing',on);
    main.setAttribute('aria-pressed',String(on));
    $('playIcon').replaceChildren(icon(on?'stop':'play'));
    set('playLabel',t(on?'stopAudio':state.heard?'playAgain':main.dataset.label||'play'));
    for(const b of document.querySelectorAll('[data-clip]')) {
      const hit=playing && ref===b.dataset.clip;
      b.classList.toggle('is-playing',hit);
      b.setAttribute('aria-pressed',String(hit));
    }
  }
  function animation(ref,fraction) {
    if(ref!==mainClip)return;
    const bars=$('wave').querySelectorAll('path');
    bars.forEach((b,i)=>b.classList.toggle('played',i<bars.length*fraction));
  }
  async function play(id,ref,btn,isMain=false) {
    if (!ready())return;
    if (btn.classList.contains('is-playing')) {media.stop();return;}
    const epoch=state.epoch;
    const error=$('panel').open?$('panelBody'):$('playWarning');
    hide('playWarning',true);
    $('audio').pause();
    try {
      const finished=await media.play(id,ref,p.settings.slow);
      if (!finished||epoch!==state.epoch||state.blocked)return;
      if(isMain && ref===mainClip){
        state.heard=true;
        set('playLabel',t('playAgain'));
        animation(ref,1);
        for(const b of $('choices').querySelectorAll('[data-audible]'))b.disabled=false;
        $('choices').removeAttribute('aria-busy');
      }
    } catch(e) {
      if(epoch!==state.epoch)return;
      const msg=t(e.name==='NotAllowedError'?'permission':'playFail');
      if(error===$('panelBody'))notice(msg);
      else {error.textContent=msg;error.hidden=false;}
    }
  }
  function smallPlayer(id,ref,label='playLine',klass='inline-player') {
    const b=btn(label,null,klass,'volume');
    b.dataset.clip=ref;b.dataset.lock='';
    b.onclick=()=>play(id,ref,b);
    return b;
  }
  function player(ref,label='play') {
    const x=active(),id=x.lesson.id;
    mainClip=ref;state.heard=false;
    hide('listening',false);
    const b=$('listen');
    b.dataset.label=label;
    b.onclick=()=>play(id,ref,b,true);
    b.title=t('voiceSource');
    $('wave').replaceChildren(wave(ref,manifest.packs[id]));
    const speed=$('speakSlow');
    speed.title=t('speed');
    speed.setAttribute('aria-label',t('speed')+' 0.8×');
    speed.setAttribute('aria-pressed',String(p.settings.slow));
    speed.onclick=()=>{
      stopAudio();
      save({...p,settings:{...p.settings,slow:!p.settings.slow}},()=>speed.setAttribute('aria-pressed',String(p.settings.slow)));
    };
    playback('',false);
    media.warm(id).catch(()=>{});
  }
  function paintLine(line,lesson,ref,label='playLine',mark=false){
    const box=el('div','example');
    box.append(quote(line,lesson,p.settings.pointed,mark),ru(line.ru,'gloss'));
    const actions=el('div','line-tools');
    actions.append(smallPlayer(lesson.id,ref,label));
    if (line.how) actions.append(details(t('how'),ru(line.how,'phonetic'),'pronounce'));
    box.append(actions);
    return box;
  }
  function wordLine(l) {
    const row=el('div','target');
    row.append(he(p.settings.pointed?l.word:l.recall[0],'','strong'),
      ru(l.pronounce,'phonetic','span'),ru(l.sense,'gloss','span'),smallPlayer(l.id,l.id+'.word','playWord','sound-only'));
    return row;
  }
  function audioChoices(x) {
    const {lesson:l,scene:s,item,step}=x;
    const listening=item.skill==='listen',first=listening && !step.phrase;
    const prefix=l.id+'.'+item.scene;
    if(listening) {
      const msg=first?(l.id==='without'&&item.scene===0?'cafeTask':'phraseTask'):'wordTask';
      if (!first)$('instruction').append(el('p','inline-note',t(step.phrase==='miss'?'missPhrase':'hitPhrase')));
      $('instruction').append(el('p','task',t(msg)));
      player(first?prefix+'.line':l.id+'.word',first?'play':'playWord');
      $('choices').setAttribute('aria-busy','true');
    } else {
      $('instruction').append(el('p','task',t('readTask')));
      $('query').append(quote(s.line,l,p.settings.pointed,true));
    }
    const correct=first?s.line.ru:l.sense;
    const choices=L.options(correct,first?s.other:l.otherSenses);
    const epoch=state.epoch;
    choices.forEach(value=>{
      const b=control(value,null,'option');
      b.lang='ru';b.dir='ltr';
      b.prepend(el('span','answer-dot'));
      if(listening){b.dataset.audible='';b.disabled=true;}
      b.onclick=()=>{
        if (epoch!==state.epoch||!ready()||listening&&!state.heard)return;
        stopAudio();
        if(first) {
          const next=app.phrase(p,value===correct);
          save(next,()=>{clean();render();focus($('listen'));});
        } else {
          const v=app.evaluate(p,{answer:value,heard:state.heard});
          if(v.state==='ready')result(v.kind,'choice',value);
        }
      };
      $('choices').append(b);
    });
    $('extra').append(btn(listening?'noSound':'skip',()=>advance(true),'quiet'));
    if(listening)$('extra').append(el('small','sub',t('voiceSource')));
  }

  function renderInput(x,turn=false) {
    hide('inputArea',false);
    const l=x.lesson,s=x.scene,skill=x.item.skill,prefix=l.id+'.'+x.item.scene;
    $('draft').placeholder=t('typeHebrew');
    if(state.shadow) {
      const answer=skill==='use'?s.example:s.line;
      $('query').append(quote(answer,l,p.settings.pointed,true),ru(answer.ru,'gloss'));
      $('instruction').append(el('p','task',t('shadowNote')));
      player(prefix+(skill==='use'?'.example':'.line'),'voiceModel');
      $('textAnswer').open=false;hide('help',true);
      $('extra').append(btn('back',()=>go('today',false),'quiet','back'));
      set('compare',t('compare'));
    } else if(turn || skill==='use') {
      $('instruction').append(turn?el('p','task',t('branch')):ru(s.goal,'task'));
      const prompt=turn?course.follow[s.follow]:s.prompt;
      $('query').append(quote(prompt,l,p.settings.pointed),details(t('questionTr'),ru(prompt.ru,'gloss'),'translation'));
      player(turn?s.follow+'.question':prefix+'.prompt','playPrompt');
      if(turn) {
        $('extra').append(btn('endTalk',()=>advance(),'quiet'));
        set('help',t('choiceHint'));
      } else inputHelp(x);
      set('compare',t('answer'));
    } else {
      $('instruction').append(el('p','task',t('recallTask')));
      $('query').append(ru(l.sense,'definition'),ru(s.line.ru,'context'));
      inputHelp(x);
      set('compare',t('check'));
    }
    $('silent').hidden=state.shadow||turn;
    $('silent').onclick=()=>self(x);
    if(!turn && !state.shadow) {
      $('extra').append(btn('forgot',()=>result('forgot',''),'quiet'),btn('skip',()=>advance(true),'quiet'));
    }
    $('compare').onclick=()=>submit(x,turn);
    $('help').onclick=()=>turn?followChoices(x,false):hint(x);
  }

  function inputHelp(x) {
    const level=x.step.help,box=$('assistance'),l=x.lesson;
    box.replaceChildren();
    set('help',t(!level?'hint':x.item.skill==='use'?'showModel':'showWord'));
    hide('help',level===2);
    if(level===2) {
      if(x.item.skill==='use')box.append(paintLine(x.scene.example,l,l.id+'.'+x.item.scene+'.example','playExample',true));
      else box.append(wordLine(l),ru(l.tip,'tip'));
    } else if(level===1) {
      if (x.item.skill==='use')box.append(wordLine(l));
      else {
        const line=el('p','light-hint');
        line.append(el('span','',t('firstLetter')),he(l.recall[0][0],'','strong'));
        box.append(line);
      }
    }
  }
  function hint(x) {
    if(!ready())return;
    const next=app.assist(p,Math.min(x.step.help+1,2));
    save(next,()=>{
      inputHelp(active());
      $('assistance').scrollIntoView({block:'nearest'});
    });
  }
  function allowChange(x,why) {
    const box=$('answerOptions');
    box.replaceChildren();
    set('comparison',t(why==='different'?'differentWord':why));
    const revise=btn('answerAgain',()=>{
      save(app.retry(p),()=>{
        inputHelp(active());
        set('comparison','');box.replaceChildren();
        if(Voice.recorded())Voice.reset();
        $('textAnswer').open=true;focus($('draft'));
      });
    },'outlined','undo');
    box.append(revise,btn('otherAnswer',()=>result('another',Voice.source()==='live'?'voice':'typed'),'quiet'));
    if(x.step.help<2)box.append(btn(x.item.skill==='use'?'showModel':'showWord',
      ()=>save(app.assist(p,2),()=>inputHelp(active())),'quiet'));
  }
  function result(kind,method,answer='') {
    if(!ready()||!active()||active().event)return;
    try {
      let next=app.observe(p,kind,method);
      const x=active();
      // Do not interrupt a successful turn to show a model answer. The
      // interlocutor responds first. The learner can review after the exchange.
      if (x.item.skill==='use' && ['voice','typed'].includes(method) &&
          ['guided','voice','written'].includes(kind)) {
        const detail=L.suppliedDetail(course,x.scene,answer);
        next=detail>=0 ? app.respond(next,detail,method==='voice'?'said':'typed',true) : app.dialogue(next);
      }
      save(next,()=>{
        clean();
        // Only a selected public option may stay on screen. Typed replies
        // and recordings are discarded as soon as the attempt is accepted.
        if(method==='choice')feedbackDraft=answer;
        render();
        if(active().step.dialogue && active().step.follow<0) {
          focus($('place'));$('place').scrollIntoView({block:'nearest'});return;
        }
        const f=$('feedback');focus(f);
        f.scrollIntoView({block:'nearest'});
      });
    } catch(e){problem(e);}
  }
  function self(x) {
    const box=$('assistance'),options=$('answerOptions');
    save(app.assist(p,2),()=>{
      inputHelp(active());
      set('comparison',t('answerWithout'));
      options.replaceChildren(btn('applySelf',()=>result('self','self'),'primary','check'),
        btn('keepPractice',()=>result('guided','self'),'quiet'));
      hide('help',true);hide('compare',true);hide('silent',true);
      box.scrollIntoView({block:'nearest'});
    });
  }
  function followChoices(x,unsure) {
    if(!ready())return;
    turnHelp=true;
    const box=$('assistance'),f=course.follow[x.scene.follow];
    box.replaceChildren(el('p','sub',t(unsure?'branchHelp':'choiceHint')));
    set('comparison','');
    f.choices.forEach((choice,i)=>{
      const b=control('',()=>talkReply(i,'choice'),'option phrase-choice');
      b.replaceChildren(he(choice.he,'','b'),ru(choice.ru,'','span'));
      const row=el('div','reply-choice');
      row.append(b,smallPlayer(x.lesson.id,x.scene.follow+'.'+i+'.say','playExample','sound-only'));
      box.append(row);
    });
    hide('help',true);
    box.scrollIntoView({block:'nearest'});
  }
  function talkReply(i,method) {
    if(!ready())return;
    save(app.respond(p,i,method),()=>{go('today',false);focus($('feedback'));});
  }
  function submit(original,turn) {
    if(!ready())return;
    const x=active(),draft=$('draft').value.trim();
    const raw=Voice.source(), recorded=Voice.recorded();
    const source=raw==='live'||raw==='partial'?raw:recorded&&raw!=='typed'?'local':'typed';
    const confirmed=!!(confirm && confirm.url===$('audio').src && confirm.answer===draft && source==='live');
    const opts={answer:draft,source,recorded,confirmed};
    const box=$('comparison');
    if(source==='partial'){box.textContent=t('partial');return;}
    if(state.shadow) {
      const line=x.item.skill==='use'?x.scene.example:x.scene.line;
      const stats=SpeakingCore.compare(line.plain || line.he,draft);
      if(!stats){box.textContent=t(recorded?'answerWithout':'noMatch');return;}
      box.replaceChildren(el('p','',t('matchCount',{n:stats.matched,m:stats.total})));
      if(stats.missing.length)box.append(el('span','',t('missing')),he(stats.missing.join(' · '),'missing'));
      return;
    }
    if (turn && source==='local') {followChoices(x,true);return;}
    const v=turn?{state:!draft?'empty':source==='live'&&!confirmed?'confirm':'turn'}:app.evaluate(p,opts);
    if(v.state==='confirm'){
      confirm={answer:draft,url:$('audio').src};
      box.textContent=t('verify');set('compare',t('voiceCheck'));
      return;
    }
    if(v.state==='turn') {
      const i=L.followChoice(course.follow[x.scene.follow],draft);
      if(i<0){followChoices(x,true);return;}
      talkReply(i,turnHelp?'choice':source==='live'?'said':'typed');return;
    }
    if (v.state==='ready'){result(v.kind,source==='live'?'voice':'typed',draft);return;}
    if (v.state==='uncertain'){box.textContent=t('partial');return;}
    if (v.state==='self'){self(x);return;}
    if (v.state==='review'||v.state==='retry') {allowChange(x,v.why);return;}
    box.textContent=t('answerNeeded');
    $('answerOptions').replaceChildren(btn('trySilent',()=>self(x),'outlined'));
  }
  function voiceUpdate() {
    if (state.blocked || !p || $('inputArea').hidden)return;
    const busy=recording();
    hide('compare',busy || !Voice.recorded()&&!$('textAnswer').open);
    hide('silent',busy || state.shadow || Voice.recorded() || active()?.step.dialogue);
    if(!busy) set('record',t('compactRecord'));
    document.body.toggleAttribute('data-recording',busy);
    document.querySelectorAll('[data-lock]').forEach(b=>{b.disabled=busy;});
    if(busy){stopAudio();return;}
    const x=active();
    if(!x)return;
    confirm=null;
    if(Voice.source()==='typed'||Voice.recorded()) {
      $('answerOptions').replaceChildren();
      set('comparison','');
      hide('compare',state.shadow&&!$('draft').value.trim());
      set('compare',t(state.shadow?'compare':x.item.skill==='use'?'answer':'check'));
    }
    if(Voice.source()==='live'||Voice.source()==='partial')$('textAnswer').open=true;
  }
  function response(x) {
    const box=$('feedback'),{scene,lesson,step,item,event}=x;
    const prefix=lesson.id+'.'+item.scene,skill=item.skill;
    const choice=['listen','read'].includes(skill);
    const wrong=['different','forgot'].includes(event.kind);
    const positive=['match','typed','voice'].includes(event.kind);
    const heading=el('div','verdict '+(wrong?'again':positive?'right':'practice'));
    const title=choice&&event.kind==='guided'?'guidedRecognition':event.kind==='match'?(event.phrase==='miss'?'missContext':skill==='listen'?'keyHeard':'keyRead'):
      event.kind==='different'?'miss':event.kind==='typed'?'correctRecall':'status_'+event.kind;
    heading.append(icon(positive?'check':wrong?'recall':'info'),el('h2','',t(title)));
    box.append(heading);
    if (event.kind==='different'&&feedbackDraft) {
      box.append(ru(feedbackDraft,'wrong-pick'));
    }
    box.append(wordLine(lesson));
    if(!choice || wrong || event.kind==='guided') {
      if (skill==='use'&&['written','voice'].includes(event.kind))box.append(el('p','result-note',t('replySaved')));
      box.append(el('p','result-note',t('about_'+event.kind)));
    }
    if(choice || skill==='recall') {
      box.append(paintLine(scene.line,lesson,prefix+'.line','playLine',true));
    } else {
      box.append(el('h3','small-title',t('answerModel')),paintLine(scene.example,lesson,prefix+'.example','playExample',true));
    }
    box.append(details(t('moreInfo'),ru(lesson.tip,'tip'),'word-tip'));
    const controls=$('actions'),more=$('extra');
    if(skill==='use' && !step.dialogue){
      controls.append(btn('continueTalk',()=>save(app.dialogue(p),()=>go()),'primary','next'));
      more.append(btn('endTalk',()=>advance(),'quiet'));
    } else nextButton();
    controls.append(btn('shadow',()=>{
      if(!ready())return;
      clean();state.shadow=true;
      render();focus($('listen'));
    },'outlined','mic'));
    more.append(btn('undo',undo,'quiet','undo'));
    more.append(link(t('native'),learnLink(lesson),'quiet','open'));
  }
  function nextButton() {
    const isEnd=p.current.pos+1>=p.current.items.length;
    $('actions').append(btn(isEnd?'results':'next',()=>advance(),'primary','next'));
  }
  function closing(x) {
    const box=$('feedback'),f=course.follow[x.scene.follow];
    const ref=x.scene.follow+'.'+x.step.follow;
    box.append(el('h2','',t(x.step.embedded?'replyTaken':'branchDone')),
      paintLine(f.choices[x.step.follow].end,x.lesson,ref+'.end','playLine'),
      el('p','sub',t('status_'+x.event.kind)));
    const review=el('div','turn-review');
    review.append(el('p','sub',t('about_'+x.event.kind)),
      paintLine(x.scene.example,x.lesson,x.lesson.id+'.'+x.item.scene+'.example','playExample',true),
      ru(x.lesson.tip,'tip'));
    box.append(details(t('afterTalk'),review,'word-tip'));
    nextButton();
    $('extra').append(btn('undo',undo,'quiet','undo'));
  }
  function render() {
    const x=active();if(!x)return;
    $('choices').removeAttribute('aria-busy');
    header(x);
    if (state.shadow)renderInput(x);
    else if(x.event) {
      if (x.step.follow>=0)closing(x);
      else if(x.step.dialogue)renderInput(x,true);
      else response(x);
    } else if(x.item.skill==='read'||x.item.skill==='listen')audioChoices(x);
    else renderInput(x);
    if(!x.event && p.current.pos>0) $('extra').append(btn('undo',undo,'quiet','undo'));
    if (!x.event && x.item.skill!=='listen')media.warm(x.lesson.id).catch(()=>{});
  }

  function startFromHash() {
    if(!location.hash)return false;
    const assignment=L.parseAssignment(course,location.hash);
    if (!assignment) {removeAssignment();notice(t('badLink'));return false;}
    // Preserve the stable on-device "link" origin. A partner task is
    // recent rehearsal, not a score or a claim about the hidden choice.
    const paired=assignment.from==='pair';
    if(paired)assignment.from='link';
    const old=p.current,existing=old?.items[0];
    if (old && old.pos<old.items.length&&old.origin===assignment.from&&
        existing.lesson===assignment.lesson&&existing.scene===assignment.scene&&
        (!assignment.skill || existing.skill===assignment.skill)){
      if(paired&&old.pos===0&&!old.step.result)p=app.expose(p,'word');
      return false;
    }
    if (p.paused && old && old.pos<old.items.length && !window.confirm(t('pausedConfirm'))) {
      removeAssignment();return false;
    }
    const plan=app.begin(p,{...assignment,origin:assignment.from,single:!!assignment.skill,
      pause:!!old&&old.pos<old.items.length,keepPaused:true});
    p=paired||assignment.from==='word'?app.expose(plan,'word'):plan;
    return true;
  }
  function install(){
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});
    document.querySelectorAll('[data-nav]').forEach(tab=>{tab.onclick=()=>go(tab.dataset.nav);});
    $('prefs').onclick=()=>panels.settings();
    $('planSettings').onclick=()=>panels.settings(true);
    $('change').onclick=()=>go('topics');
    $('partnerLink').onclick=e=>{if(!ready())e.preventDefault();};
    $('coach').onclick=()=>panels.coach(active()?.lesson.id,active()?.item.scene);
    Voice.comparePlayback({label:'pairOriginal',
      available:()=>state.shadow && !!mainClip && !!active() && !state.blocked && !$('panel').open,
      reference:()=>play(active().lesson.id,mainClip,$('listen'),true)
    });
    document.addEventListener('lp:voice-change',voiceUpdate);
    $('textAnswer').ontoggle=()=>{
      const open=$('textAnswer').open;
      $('type').setAttribute('aria-expanded',String(open));
      if (!state.blocked && !$('inputArea').hidden)
        hide('compare',recording()||state.shadow&&!$('draft').value.trim()||!open&&!Voice.recorded()||!!$('answerOptions').querySelector('.primary'));
    };
    $('type').onclick=()=>{
      if(!ready())return;
      const open=$('textAnswer').open=!$('textAnswer').open;
      if(open) $('draft').focus();
    };
    $('keyboard').onclick=()=>{
      if(!ready())return;
      const show=$('keys').hidden;
      if (!$('keys').childElementCount)CourseKeyboard.attach($('draft'),$('keys'),{lang});
      hide('keys',!show);
      $('keyboard').setAttribute('aria-expanded',String(show));
      $('draft').inputMode=show?'none':'text';
      if(show)$('keys').scrollIntoView({block:'nearest'});
    };
    $('draft').addEventListener('keydown',e=>{
      if (e.key==='Enter'&&!e.shiftKey&&!e.isComposing) {e.preventDefault();$('compare').click();}
    });
    window.addEventListener('hashchange',()=>{if (ready()&&startFromHash())go();});
    window.addEventListener('pagehide',()=>{confirm=null;feedbackDraft='';});
  }
  async function boot() {
    const lessonFiles=['/practice/course.json?v=1070','/practice/clips.json?v=1070'];
    const fetchFile=async url=>{
      const r=await fetch(url,{credentials:'same-origin',referrerPolicy:'no-referrer'});
      if(!r.ok)throw Error('PRACTICE_RESOURCE');
      return r.json();
    };
    [course,manifest]=await Promise.all(lessonFiles.map(fetchFile));
    if(course.schema!=='practice.he-ru.1')throw Error('PRACTICE_EDITION');
    app=PracticeProgram.create(course);
    media=PracticeAudio.create(manifest,{change:playback,time:animation});
    store=await PracticeDevice.open(app,block);
    p=await store.read();
    panels=PracticePanels.attach({get:()=>p,app,store,media,course,lessonFiles,go,save,resume,begin,ready,
      smallPlayer,undo,notice,stopAudio,problem,removeAssignment});
    startFromHash();
    p=app.today(p);
    storageState();
    go('today',false);
    install();
  }
  boot().catch(e=>{
    if(e?.code==='ACCOUNT_CHANGED'){block(e.code);return;}
    hide('waiting',false);
    for(const id of ['lesson','summary','collection','results'])hide(id,true);
    $('waiting').replaceChildren(el('p','',t('loadError')),btn('retry',()=>location.reload(),'primary'));
    console.warn('[practice] failed to open',e?.name);
  });
})();
