(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const { t, lang, scenes } = SpeakingCopy;
  let scene = '', sceneId = '', questions = scenes.source;
  const { choose, step, compare } = SpeakingCore;
  const voice = SpeakingVoice;
  const shelfKey = 'lp.spoken.public.v1';
  const profiles = new Map();
  const workspace = document.querySelector('.workspace');
  let q, prefixes, examples=[], current, occurrence=0, level=0, hinted=false, turn=0, next=null;
  let reading='';
  const sameQuery=x=>x.q===q && (x.reading||'')===reading;
  const sameExample=x=>x.id===current?.id && sameQuery(x) && (x.occurrence||0)===occurrence;
  const trackKey=()=>JSON.stringify([q,reading]);
  const forms=SpokenReadings.attach({
    state:()=>({current,occurrence,q,reading,prefixes,examples}),
    open:(word,variant)=>load(word,false,'',0,'',0,null,variant),
    beforeSample:()=>{destroyPlayer();$('audio').pause();},
    stop:()=>{stopReference();$('audio').pause();}
  });
  let request, player, loading, playSerial=0;
  let watchPlayback,alternateAudio,practiceCourse,coursePlayer;
  const recordedWord=()=>{
    const match=current?.matches?.[occurrence];
    if(!match||!practiceCourse)return null;
    const display=current.he.slice(match.start,match.end).normalize('NFC');
    return practiceCourse.lessons.find(x=>x.word.normalize('NFC')===display)||null;
  };
  $('studyVoice').setAttribute('aria-label',t('wordOnly'));
  $('studyVoice').title=t('synthesized');
  const wordLesson=()=>current?.matches?.[occurrence]?.expression ? null :
    PracticeBridge.lesson(practiceCourse,SpokenSkills.targetOf(current,occurrence));
  function updatePracticeLink() {
    const l=wordLesson();
    $('situationLink').hidden=!l;
    $('studyVoice').hidden=!recordedWord();
    forms.updateSample();
    if(!l)return;
    $('situationLink').href='/practice.html#'+new URLSearchParams({lesson:l.id,scene:'0',skill:'use',from:'word'});
    $('situationLink').textContent=t('practiceHall')+' · '+l.scenes[0].place+' ↗';
  }
  const courseReady=fetch('/practice/course.json?v=1070',{credentials:'omit'}).then(r=>r.ok?r.json():null).then(data=>{
    if(data?.schema==='practice.he-ru.1'){practiceCourse=data;updatePracticeLink();}
  }).catch(()=>{});

  function nextClip() {
    const i=examples.indexOf(current);
    return examples.slice(i+1).concat(examples.slice(0,i)).find(x=>
      x.id!==current.id && x.range && (document.body.dataset.check!=='listen'||x.matches.some(m=>m.clip)));
  }
  function showAlternative(key) {
    $('playerNote').textContent=t(key);
    $('alternate').hidden=false;
    $('tryOther').hidden=!nextClip();
    $('wordOnly').hidden=!current.matches[occurrence] || !!document.body.dataset.check;
    $('wordOnly').textContent=t(forms.currentCard()?'hearStudy':'wordOnly');
    const point=current.matches[occurrence]?.expression?.clip||current.matches[occurrence]?.clip||current.range;
    const allowed=!document.body.dataset.check && point && /^[a-zA-Z0-9_-]{11}$/.test(current.videoId||'');
    $('watchSource').hidden=!allowed;
    if(allowed)$('watchSource').href='https://www.youtube.com/watch?'+new URLSearchParams({
      v:current.videoId,t:Math.max(0,Math.floor(point[0]/1000)-1)+'s'
    });
    else $('watchSource').removeAttribute('href');
    const l=wordLesson();
    $('tryLesson').href=l?'/practice.html#'+new URLSearchParams({lesson:l.id,scene:'0',skill:'listen',from:'word'}):'/practice.html';
  }
  $('tryOther').onclick=()=>{
    if (voice.busy())return;
    const next=nextClip(),listening=document.body.dataset.check==='listen';
    if (!next)return;
    select(next,0,Math.max(0,next.matches.findIndex(m=>m.clip)));
    if(listening)skills.blind('listen');
    else $('line').focus();
  };
  $('studyVoice').onclick=$('wordOnly').onclick=async e=>{
    if(voice.busy()||document.body.dataset.check)return;
    const m=current.matches[occurrence];
    if(!m)return;
    if(forms.hearCurrent(e.currentTarget,e.currentTarget===$('wordOnly')))return;
    const exact=current.he.slice(m.start,m.end);
    destroyPlayer();$('audio').pause();
    const serial=playSerial;
    // Only an existing exact public recording. No request to a synthesis
    // provider. Synthetic playback can never mark a live example as heard.
    try {
      await courseReady;
      if(serial!==playSerial||voice.busy())return;
      const lesson=recordedWord();
      if (lesson) {
        if (!coursePlayer) {
          const response=await fetch('/practice/clips.json?v=1070',{credentials:'omit'});
          if(!response.ok)throw Error();
          const manifest=await response.json();
          if(serial!==playSerial||voice.busy())return;
          coursePlayer=PracticeAudio.create(manifest);
        }
        $('playerNote').textContent=t('synthesized');
        if(!await coursePlayer.play(lesson.id,lesson.id+'.word'))return;
      } else {
        const asset=await PublicWordAudio.resolve(exact);
        if(serial!==playSerial||voice.busy())return;
        if(!asset)throw Error();
        alternateAudio=new Audio(asset.audio_url);
        await alternateAudio.play();
      }
      if(serial===playSerial){
        if(e.target.closest('#wordOnly'))showAlternative('synthesized');
        else $('playerNote').textContent=t('synthesized');
      }
    } catch {if(serial===playSerial)showAlternative('noAlt');}
  };
  function monitor(serial,range) {
    clearInterval(watchPlayback);
    const since=performance.now();
    watchPlayback=setInterval(()=>{
      if(serial!==playSerial || voice.busy() || document.hidden){clearInterval(watchPlayback);return;}
      const time=player?.currentTime*1000;
      // A start event and a seek can both precede delivered media. Require
      // the playback clock to advance into the requested interval.
      if(playbackStarted===serial && positionReached===serial &&
        time>=range[0]+Math.min(240,(range[1]-range[0])*.65) && time<=range[1]+250) {
        clearInterval(watchPlayback);
        $('alternate').hidden=true;
        note();skills.heard();return;
      }
      if(performance.now()-since>=6800){
        clearInterval(watchPlayback);
        showAlternative('fallback');
      }
    },60);
  }
  function learningTarget(){
    const word=SpokenSkills.targetOf(current,occurrence);
    if(!word?.expression)return word;
    // An older saved row may already carry observations about one word.
    // Keep that target intact rather than applying them to the new phrase.
    const saved=shelf().find(sameExample);
    return saved?.skillKey && saved.skillKey!==word.key ?
      SpokenSkills.targetOf(current,occurrence,false) : word;
  }
  const viewed=new Map();
  function preview(){
    if(!current || document.body.dataset.check || document.body.classList.contains('shared-dialogue'))return;
    const word=learningTarget();
    if(!word)return;
    viewed.set(word.form,Date.now());
    if(viewed.size>128)viewed.delete(viewed.keys().next().value);
    PracticeBridge.preview(shelf().filter(x=>sameExample(x) || x.form===word.form));
  }
  const skills=SpeakingCheck.attach({
    preview,target:learningTarget,
    exposed:word=>Date.now()-(viewed.get(word.form)||0)<SpokenSkills.REST ||
      PracticeBridge.visibleWords(shelf()).has(word.form),
    state:()=>({current,occurrence,examples,level,question:questions[turn]?.he,
      scenario:$('scene').value==='custom'?null:wordLesson()?.scenes[0]}),
    readSaved:key=>shelf().find(x=>x.skillKey===key) || shelf().find(sameExample),
    saveLog(key,log) {
      const list=shelf();
      if(!list.some(x=>x.skillKey===key||sameExample(x)))return;
      const updated=skills.savedFields();
      write(list.map(x=>sameExample(x)?{...x,...updated,skills:log,skillKey:key}:
        x.skillKey===key?{...x,skills:log}:x));
    },
    play,stop:destroyPlayer
  });
  function shelf() {return PracticeBridge.examples();}
  function write(list) {
    try {
      // A damaged or future-format shelf must never be replaced by a
      // filtered, partial interpretation of it.
      const source=JSON.parse(localStorage.getItem(shelfKey)||'[]');
      if(!Array.isArray(source)||source.length!==shelf().length)throw Error('UNREADABLE_SHELF');
      localStorage.setItem(shelfKey,JSON.stringify(list));
    }
    catch (_) { $('notice').textContent=t('storage'); }
    updateSaved();
  }
  function updateSaved() {
    const list=shelf();
    $('saved').textContent=t('saved') + (list.length ? ' · '+list.length : '');
    const saved=list.some(sameExample);
    $('save').textContent=t(saved?'savedOne':'save');
    $('save').setAttribute('aria-pressed',String(saved));
  }
  const pageSize=12;
  let shownRows=pageSize;
  function shortlist(){
    const filter=$('skillFilter').value, now=Date.now();
    const rows=shelf();
    const candidates=PracticeBridge.candidates(rows,now,filter,true);
    // A direct lesson switch may have revealed this form before it was saved.
    const opened=x=>now-(viewed.get(x.form)||0)<SpokenSkills.REST;
    const byId=new Map(rows.map(x=>[x.id+':'+(x.slot||0),x]));
    const result=[];
    for(const c of candidates){
      const row=byId.get(c.id+':'+(c.slot||0));
      if(row)result.push({...c,assisted:c.assisted||opened(row),row});
    }
    return result.sort((a,b)=>Number(a.assisted)-Number(b.assisted));
  }
  function offerReview(){
    const first=shortlist()[0];
    $('reviewHint').textContent=t(!first?'noCheck':first.assisted?'reviewRest':'reviewReady');
    const start=$('blindCheck');
    start.hidden=!first;
    if(first)start.textContent=t(first.assisted?'reviewNow':'reviewChoose');
  }
  function listSaved(keepFocus=false){
    const list=shelf();
    const filter=$('skillFilter').value;
    const checked=filter?[filter]:SpokenSkills.names;
    const due=x=>filter ? SpokenSkills.status(x.skills,filter).due :
      Math.min(x.profile?.due||Infinity,...checked.filter(k=>x.skills?.[k]?.length).map(k=>SpokenSkills.status(x.skills,k).due));
    const sorted=list.map(x=>({x,due:due(x)})).sort((a,b)=>a.due-b.due);
    const shown=sorted.slice(0,shownRows);
    const root=$('savedList'),prior=root.childElementCount;
    root.replaceChildren();
    for(const {x,due} of shown) {
      const row=document.createElement('div'),open=document.createElement('button'),remove=document.createElement('button');
      const word=document.createElement('bdi');word.dir='auto';
      word.textContent=x.display||x.form||x.q;
      if(x.display||x.form)word.lang='he';
      open.append(word);
      if(x.meaning){
        const meaning=document.createElement('span');
        meaning.className='savedMeaning';meaning.lang='ru';meaning.dir='ltr';meaning.textContent=x.meaning;
        open.append(meaning);
      }
      const source=document.createElement('span');source.dir='auto';source.className='savedTitle';
      source.textContent=String(x.title||'')+(due && due<=Date.now()?' · '+t('due'):'');open.append(source);
      const report=document.createElement('span');
      report.className='savedSkills';
      for(const k of checked) {
        const cell=document.createElement('span');
        const status=SpokenSkills.status(x.skills,k);
        const unavailable=x.checks && !x.checks.includes(k) && status.label==='unknown';
        cell.textContent=skills.title(k)+' · '+(unavailable?t('noData'):skills.label(status.label));
        report.append(cell);
      }
      open.append(report);
      open.onclick=()=>{ $('dialog').close(); load(x.q,x.prefixes,x.id,0,'',x.occurrence,null,x.reading||''); };
      remove.textContent=t('remove');
      remove.setAttribute('aria-label',t('remove')+' · '+word.textContent);
      remove.onclick=()=>{
        const index=[...root.children].indexOf(row);
        // Other tabs may have added examples since this preview opened.
        const items=shelf().filter(y=>!(y.id===x.id && (y.slot||0)===(x.slot||0) &&
          y.q===x.q && (y.occurrence||0)===(x.occurrence||0) && (y.reading||'')===(x.reading||'')));
        write(items);showShelf(false);
        (root.children[Math.min(index,root.childElementCount-1)]?.firstElementChild||$('close')).focus();
      };
      row.append(open,remove);root.append(row);
    }
    $('savedMore').hidden=shown.length>=list.length;
    if(keepFocus)root.children[prior]?.firstElementChild?.focus();
    // Opening the list deliberately reveals the words. Keep them out of
    // independent checks for a short time without changing any grade.
    PracticeBridge.preview(shown.map(r=>r.x));
    offerReview();
  }
  function showShelf(reset=true) {
    $('dialogTitle').textContent=t('saved');
    $('shelf').hidden=false;
    $('coach').hidden=true;
    const list=shelf();
    const filter=$('skillFilter');
    filter.setAttribute('aria-label',t('allSkills'));
    const fold=$('shelfWords');
    fold.hidden=$('reviewTools').hidden=!list.length;
    $('shelfNote').textContent=t(list.length?'shelfNote':'empty');
    if(reset||!list.length){fold.open=false;shownRows=pageSize;$('savedList').replaceChildren();}
    if(list.length){
      if(fold.open)listSaved();
      else offerReview();
    }
    if (!$('dialog').open) $('dialog').showModal();
  }
  $('saved').onclick=()=>showShelf();
  $('skillFilter').onchange=()=>showShelf(false);
  $('shelfWords').ontoggle=()=>{if($('shelfWords').open)listSaved();};
  $('savedMore').onclick=()=>{shownRows+=pageSize;listSaved(true);};
  $('blindCheck').onclick=()=>{
    const first=shortlist()[0];
    if(!first){showShelf(false);return;}
    const x=first.row;
    $('dialog').close();
    load(x.q,x.prefixes,x.id,0,'',x.occurrence,{skill:first.skill},x.reading||'');
  };
  $('save').onclick=()=>{
    const list=shelf(), left=list.filter(x=>!sameExample(x));
    if (left.length===list.length)
      left.unshift({q,prefixes,id:current.id,occurrence,title:current.title,reading,savedAt:Date.now(),
        slot:1+Math.max(0,...list.filter(x=>x.id===current.id).map(x=>Number.isSafeInteger(x.slot)?x.slot:0)),
        profile:profiles.get(trackKey()),...skills.savedFields()});
    write(left);
    skills.summary();
  };

  const params = (word,pref,focus,variant) => new URLSearchParams({q:word,prefixes:pref?'1':'0',
    ...(variant ? {reading:variant} : {}),...(focus ? {focus} : {})});
  function link() {
    const p=params(q,prefixes,current.id,reading);
    if (current.id===sceneId && scene) p.set('scene',scene);
    if (occurrence) p.set('hit',String(occurrence));
    return location.origin + '/speaking.html#' + p;
  }
  function prompt() {
    const expression=current.matches[occurrence]?.expression;
    $('prompt').value=[t('ask'), '«'+current.he+'»', current.ru,
      expression?t('expressionFocus')+' «'+expression.he+'» — '+expression.meaning+'.':'',link(),
      $('include').checked ? t('text')+' — '+$('draft').value : ''].filter(Boolean).join('\n');
    $('copyStatus').textContent='';
  }
  $('mentor').onclick=()=>{
    stopReference();
    $('dialogTitle').textContent=t('mentor');
    $('shelf').hidden=true;
    $('coach').hidden=false;
    $('includeLabel').hidden=!$('draft').value.trim();
    $('include').checked=false;
    prompt();
    $('dialog').showModal();
  };
  $('include').onchange=prompt;
  $('copy').onclick=async()=>{
    try { await navigator.clipboard.writeText($('prompt').value); $('copyStatus').textContent=t('copied'); }
    catch (_) { $('prompt').focus(); $('prompt').select(); $('copyStatus').textContent=t('manual'); }
  };
  $('dialog').onclose=()=>{ $('prompt').value=''; };

  const time = ms => Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
  let replayAfter=0, playbackStarted=-1, positionReached=-1;
  function stopReference(replacing=false) {
    playSerial++;
    clearInterval(watchPlayback);
    coursePlayer?.stop();
    forms.stopSample();
    if(alternateAudio){alternateAudio.pause();alternateAudio=null;}
    $('alternate').hidden=true;
    loading?.abort();
    loading=null;
    if (!replacing) player?.pause();
    window.speechSynthesis?.cancel();
    if (!player) $('player').hidden=true;
  }
  function destroyPlayer() {
    stopReference();
    player?.destroy();
    player=null;
    replayAfter=0;
    $('player').replaceChildren();
    $('player').hidden=true;
  }
  window.SpeakingPractice={stopReference};
  voice.comparePlayback({label:'pairVideo',
    available:()=>level===0&&!!current?.range&&!document.body.dataset.check&&!workspace.hidden,
    reference:()=>play(current.range)
  });
  function note() {
    $('playerNote').textContent=t(!current.range?'noClock':current.matches[occurrence]?.clip?'approximate':'onlyLine');
  }
  async function play(range) {
    if (!range || voice.busy()) return;
    $('audio').pause();
    stopReference(true);
    if (level===1 && $('he').hidden) hinted=true;
    const serial=playSerial;
    monitor(serial,range);
    // An artificial ENDED queues cueVideoById inside the iframe. Its late
    // CUED can otherwise override a new range. Only the newest tap may play.
    if (player) {
      await new Promise(resolve=>setTimeout(resolve,90));
      const wait=replayAfter-performance.now();
      if (wait>0) await new Promise(resolve=>setTimeout(resolve,wait));
      if (serial!==playSerial || voice.busy() || document.hidden) return;
    }
    try {
      if (!player) {
        loading=new AbortController();
        $('playerNote').textContent=t('start');
        $('player').hidden=false;
        const adapter=await StudioYtPlayer.create($('player'),current.videoId,{signal:loading.signal,inlineOnly:true});
        if (serial!==playSerial) {adapter.destroy();return;}
        player=adapter;
        loading=null;
        player.addEventListener('pause',()=>{replayAfter=performance.now()+440;});
        player.addEventListener('statechange',state=>{ if (state===5) replayAfter=0; });
        player.addEventListener('blocked',()=>showAlternative('blocked'));
        player.addEventListener('error',()=>{ destroyPlayer(); showAlternative('videoError'); });
        player.addEventListener('play',()=>{
          if (voice.busy()) {player.pause();return;}
          playbackStarted=playSerial;
          $('audio').pause();
          if ($('slow').getAttribute('aria-pressed')==='true' && !player.setPlaybackRate(0.75))
            $('playerNote').textContent=t('speedError');
        });
      }
      note();
      await player.seekAndWait(range[0]/1000,{end:range[1]/1000});
      if (serial===playSerial) {
        positionReached=serial;
      }
    } catch (_) {
      if (serial===playSerial) { destroyPlayer(); showAlternative('videoError'); }
    }
  }
  function otherSource(){
    const i=examples.findIndex(x=>x.id===current?.id);
    if(i<0 || !current.range)return null;
    return examples.slice(i+1).concat(examples.slice(0,i)).find(x=>
      x.videoId && x.videoId!==current.videoId && x.matches.some(m=>m.clip)) || null;
  }
  $('another').onclick=()=>{
    if(voice.busy())return;
    const alternative=otherSource();
    if(!alternative)return;
    const k=alternative.matches.findIndex(m=>m.clip);
    select(alternative,0,k);
    play(alternative.matches[k].context||alternative.matches[k].clip);
  };
  $('expressionPlay').onclick=()=>{
    const clip=current?.matches?.[occurrence]?.expression?.clip;
    if (clip && !voice.busy() && !document.body.dataset.check)play(clip);
  };
  $('line').onclick=()=>play(current.range);
  $('single').onclick=()=>play(current.matches[occurrence].clip);
  $('around').onclick=()=>play(current.matches[occurrence].context);
  $('slow').onclick=()=>{
    const slow=$('slow').getAttribute('aria-pressed')!=='true';
    $('slow').setAttribute('aria-pressed',String(slow));
    $('slow').title=t(slow?'normal':'slow');
    if(player && !player.setPlaybackRate(slow?0.75:1)) $('playerNote').textContent=t('speedError');
  };
  function renderPhrase() {
    skills.summary();
    updateSaved();
    updatePracticeLink();
    forms.draw();
    $('another').hidden=!otherSource();
    let cursor=0;
    $('he').replaceChildren();
    current.matches.forEach((m,k)=>{
      const el=document.createElement(current.matches.length>1?'button':'mark');
      el.textContent=current.he.slice(m.start,m.end);
      if (current.matches.length>1) {
        el.setAttribute('aria-pressed',String(k===occurrence));
        el.onclick=()=>{ occurrence=k; history.replaceState(null,'',link()); renderPhrase(); preview(); $('he').querySelectorAll('button')[k].focus(); if (m.clip) play(m.clip); };
      }
      $('he').append(current.he.slice(cursor,m.start),el);
      cursor=m.end;
    });
    $('he').append(current.he.slice(cursor));
    $('ru').textContent=current.ru;
    $('ru').hidden=!current.ru;
    $('listen').hidden=!current.range;
    const match=current.matches[occurrence];
    $('single').hidden=$('around').hidden=!match?.clip;
    $('single').textContent='▶ '+t('single');
    $('line').textContent='▶ '+t('play');
    note();
  }
  function refreshVoices() {
    const voices=window.speechSynthesis?.getVoices() || [];
    const voice=voices.find(x=>x.localService && /^(he|iw)(-|$)/i.test(x.lang));
    $('hear').hidden=!voice;
    return voice;
  }
  refreshVoices();
  window.speechSynthesis?.addEventListener('voiceschanged',refreshVoices);
  $('hear').onclick=()=>{
    const local=refreshVoices();
    if (!local || voice.busy()) return;
    stopReference();
    $('audio').pause();
    const utterance=new SpeechSynthesisUtterance(questions[turn].he);
    utterance.voice=local;
    utterance.lang=local.lang;
    utterance.onerror=e=>{if (!['canceled','interrupted'].includes(e.error)) $('advice').textContent=t('hearingError');};
    speechSynthesis.speak(utterance);
  };
  function focusDialogue(active) {
    const focused=!!active && level===2 && current?.id===sceneId && !!scene && $('scene').value==='custom';
    document.body.classList.toggle('shared-dialogue',focused);
    $('sharedHeading').hidden=!focused;
    $('resumeScene').hidden=focused || !scene || current?.id!==sceneId || level!==2 || $('scene').value!=='custom';
    $('finishScene').hidden=!focused || turn!==questions.length-1;
    $('focusActions').hidden=!focused;
    if (focused) {
      stopReference();
      $('focusActions').append($('turn'),$('finishScene'));
    } else if($('focusActions').contains($('turn'))) {
      $('conversation').insertBefore($('turn'),$('help'));
      $('conversation').append($('finishScene'));
    }
  }
  $('showSource').onclick=()=>{
    if(voice.busy())return;
    hinted=true;
    focusDialogue(false);
    preview();
    $('source').focus();
  };
  $('resumeScene').onclick=()=>{
    if(voice.busy())return;
    focusDialogue(true);
    $('hint').focus();
  };
  $('finishScene').onclick=()=>{
    if(voice.busy())return;
    focusDialogue(false);
    $('advice').textContent=t('noGrade');
    $('advice').scrollIntoView({block:'nearest'});
  };
  function question() {
    questions=scenes[$('scene').value] || scenes.source;
    const step=document.createElement('bdi');
    step.dir='ltr';step.textContent=(turn+1)+' / '+questions.length;
    $('instruction').replaceChildren(t('talkHelp')+' ',step);
    $('question').textContent=questions[turn].he;
    $('help').textContent=questions[turn].help;
    $('help').hidden=true;
    $('turn').hidden=turn===questions.length-1;
    $('finishScene').hidden=!document.body.classList.contains('shared-dialogue') || turn!==questions.length-1;
    $('turn').textContent=t('turn');
  }
  $('scene').onchange=()=>setLevel(2);
  $('turn').onclick=()=>{ if(!voice.busy() && turn<questions.length-1) {stopReference();voice.reset();turn++;question();} };
  $('hint').onclick=()=>{ hinted=true; $('help').hidden=!$('help').hidden; };
  function setLevel(requested) {
    stopReference();
    voice.reset();
    turn=0;
    hinted=false;
    level=requested===1 && !current.ru ? 0 : requested;
    for(const button of $('modes').children) {
      button.setAttribute('aria-pressed',String(+button.dataset.level===level));
      button.disabled=button.dataset.level==='1' && !current.ru;
    }
    $('he').hidden=level===1;
    $('entry').classList.toggle('is-recalling',level===1);
    $('list').classList.toggle('recall',level===1);
    $('reveal').hidden=level!==1;
    $('conversation').hidden=level!==2;
    $('compare').hidden=level!==0;
    $('advice').textContent='';
    if (level===2) question();
    else $('instruction').textContent=t(level===1?'recallHelp':current.range?'repeatHelp':'textHelp');
    focusDialogue(level===2);
    if (level===0 && !current.range)showAlternative('noClock');
    else if(level===0 && current.matches[occurrence] && !current.matches[occurrence].clip)showAlternative('onlyLine');
  }
  for(const b of $('modes').children) b.onclick=()=>setLevel(+b.dataset.level);
  $('reveal').onclick=()=>{
    hinted=!$('draft').value.trim() && $('audio').hidden || hinted;
    $('he').hidden=false;
    $('entry').classList.remove('is-recalling');
    $('list').classList.remove('recall');
    $('reveal').hidden=true;
    preview();
  };
  $('compare').onclick=()=>{
    let r=compare(current.plain,$('draft').value);
    const shown=compare(current.he,$('draft').value);
    if (shown && r && shown.matched>r.matched) r=shown;
    $('comparison').textContent=r ? [
      t('matched')+' '+r.matched+' / '+r.total,
      r.missing.length ? t('missing')+' — '+r.missing.join(' ') : '',
      r.extra.length ? t('extra')+' — '+r.extra.join(' ') : '',t('lexical')
    ].filter(Boolean).join('\n') : t('enter');
  };
  function listResults() {
    $('list').replaceChildren();
    for (const x of examples) {
      const b=document.createElement('button'), title=document.createElement('span'), snippet=document.createElement('bdi');
      title.dir='auto';
      title.textContent=(x.range?time(x.range[0]):t('textOnly'))+' · '+x.title;
      snippet.lang='he'; snippet.dir='rtl';
      snippet.textContent=x.he;
      b.append(title,snippet);
      if (current?.id===x.id) b.setAttribute('aria-current','true');
      b.onclick=()=>{
        select(x,level);
        document.querySelector('.sheet').scrollIntoView({block:'nearest'});
        $('source').focus({preventScroll:true});
      };
      $('list').append(b);
    }
    $('more').hidden=next==null;
  }
  function select(x, requested, hit=0, blind=false) {
    skills.exit();
    destroyPlayer();
    current=x;
    occurrence=Number.isSafeInteger(hit) && hit>0 && hit<x.matches.length ? hit : 0;
    const custom=$('scene').querySelector('[value=custom]');
    custom.hidden=custom.disabled=sceneId!==x.id;
    if (sceneId===x.id) $('scene').value='custom';
    else if ($('scene').value==='custom') $('scene').value='source';
    history.replaceState(null,'',link());
    $('source').textContent=x.title+' ↗';
    $('source').href='/study-library.html?'+new URLSearchParams({public_corpus:x.ref.slug,public_work:x.ref.workId,public_snapshot:x.ref.snapshotHash,from:'mediatheque'});
    $('time').textContent=x.range ? time(x.range[0]) : t('textOnly');
    updateSaved();
    renderPhrase();
    setLevel(requested);
    if(!blind)preview();
    listResults();
  }
  function rate(result) {
    if (voice.busy()) return;
    const profile=step(profiles.get(trackKey()),{level,id:current.id,result,hinted});
    profiles.set(trackKey(),profile);
    const list=shelf();
    if (list.some(sameQuery)) write(list.map(x=>sameQuery(x)?{...x,profile}:x));
    const x=choose(examples,profile,current.id);
    select(x,profile.level);
    $('advice').textContent=t(profile.reason);
    document.querySelector('.sheet').scrollIntoView({block:'nearest'});
  }
  $('hard').onclick=()=>rate('hard');
  $('easy').onclick=()=>rate('easy');

  async function load(word,pref=false,focus='',offset=0,scenario='',hit=0,blind=null,variant='') {
    request?.abort();
    const controller=request=new AbortController();
    document.body.classList.toggle('pendingCheck',!!blind);
    if (!offset) {
      focusDialogue(false);
      skills.exit();
      destroyPlayer();
      voice.reset();
      workspace.hidden=true;
      $('word').value=word;
      $('prefixes').checked=!!pref;
    }
    $('notice').textContent=t('search');
    $('more').disabled=true;
    const query=params(word.trim(),pref,focus,variant);
    query.set('offset',offset);
    if (!offset) query.set('progressive','1');
    try {
      let painted=false, interruptions=0;
      for (let pass=0;pass<75;pass++) {
        if (controller!==request) return;
        // While the index fills, pin whichever early example the learner is using.
        if (painted) query.set('focus',current.id);
        let response,data;
        try {
          response=await fetch('/api/mediatheque/examples?'+query,{signal:controller.signal,cache:'no-store',credentials:'omit'});
          data=await response.json();
          if (response.status>=500) throw new Error('server');
          interruptions=0;
        } catch (error) {
          // A just-started origin may briefly return the proxy's HTML or a
          // transport error. Retry only this public, read-only index request.
          if (controller!==request || controller.signal.aborted) return;
          if (offset || (response && response.status>=400 && response.status<500) || ++interruptions>3) throw error;
          $('notice').textContent=t('warming');
          await new Promise(resolve=>setTimeout(resolve,1000*interruptions));
          continue;
        }
        if (controller!==request) return;
        if (!response.ok || !data.ok) throw new Error(response.status===400?'invalid':'error');
        if (painted && query.get('focus')!==current.id) continue;
        const wanted=query.get('focus');
        const exact=wanted && data.examples.find(x=>x.id===wanted);
        $('notice').textContent=data.building && !data.available ? t('warming')
          : data.coverage<data.available ? t('partial')+' '+data.coverage+' / '+data.available : '';
        if (offset) {
          const ids=new Set(examples.map(x=>x.id));
          examples.push(...data.examples.filter(x=>!ids.has(x.id)));
          next=data.next;
          listResults();
          $('list').children[ids.size]?.focus();
          return;
        }
        if (wanted && !exact && !data.building) {
          skills.exit(); destroyPlayer(); voice.reset(); workspace.hidden=true; $('notice').textContent=t('stale'); return;
        }
        if (!data.examples.length && !data.building) { $('notice').textContent=t('none');return; }
        if (data.examples.length && (!wanted || exact) && (!painted || !data.building)) {
          next=data.building ? null : data.next;
          $('count').textContent=t('lines')+' '+data.total+' · '+t('sources')+' '+data.sources;
          examples=data.examples;
          if (painted) {
            // Finishing a background search must not erase an answer or restart a clip.
            if (exact.videoId!==current.videoId) {skills.exit();destroyPlayer();current=exact;renderPhrase();}
            skills.summary();
            listResults();
          } else {
            scenes.custom=focus && SpeakingCore.decodeScene(scenario);
            sceneId=scenes.custom ? focus : '';
            scene=scenes.custom ? scenario : '';
            if (scenario && !scene) $('notice').textContent=t('badScene');
            q=data.query;
            prefixes=!!pref;
            reading=variant.normalize('NFC');
            const prior=profiles.get(trackKey()) || shelf().find(x=>sameQuery(x) && x.profile)?.profile;
            if (prior) profiles.set(trackKey(),prior);
            workspace.hidden=false;
            const initial=exact?{example:exact,hit}:SpeakingCore.initial(examples,prior);
            select(initial.example, scene ? 2 : prior?.level || 0, initial.hit, !!blind);
            if (['transfer','vary','support'].includes(prior?.reason)) $('advice').textContent=t(prior.reason);
            if (blind) {
              document.body.classList.remove('pendingCheck');
              skills.blind(blind.skill);
              if (document.body.dataset.check && shelf().some(sameExample)) {
                const review=PracticeBridge.link({skill:document.body.dataset.check,id:current.id,slot:shelf().find(sameExample)?.slot});
                if (review)history.replaceState(null,'',review);
              }
            }
            painted=true;
          }
        }
        if (!data.building) return;
        await new Promise(resolve=>setTimeout(resolve,painted?4000:1500));
      }
      throw new Error('timeout');
    } catch (e) {
      if (controller===request) $('notice').textContent=t(e.message==='invalid'?'invalid':'error');
    } finally {
      if (controller===request) {
        $('more').disabled=false;
        document.body.classList.remove('pendingCheck');
      }
    }
  }
  $('search').onsubmit=e=>{e.preventDefault(); load($('word').value,$('prefixes').checked);};
  $('prefixes').onchange=()=>load($('word').value,$('prefixes').checked);
  document.querySelectorAll('.seeds button').forEach(b=>b.onclick=()=>load(b.textContent));
  $('more').onclick=()=>load(q,prefixes,'',next,'',0,null,reading);
  $('language').value=lang;
  $('language').onchange=()=>{
    try {localStorage.setItem('app.locale',$('language').value);} catch (_) {}
    location.reload();
  };
  $('word').placeholder=t('word');
  $('word').setAttribute('aria-label',t('word'));
  $('close').setAttribute('aria-label',t('close'));
  $('slow').setAttribute('aria-label',$('slow').textContent+' · '+t('slow'));
  $('prompt').setAttribute('aria-label',t('mentor'));
  $('modes').setAttribute('aria-label',t('stage'));
  function openHash() {
    const p=new URLSearchParams(location.hash.slice(1));
    if (p.has('review')) {
      const choice=PracticeBridge.resolve(shelf(),p);
      if(!choice){$('notice').textContent=t('reviewGone');return;}
      load(choice.q,choice.prefixes,choice.focus,0,'',choice.hit,{skill:choice.skill},choice.reading||'');
      return;
    }
    load(p.get('q') || 'שלום',p.get('prefixes')==='1',p.get('focus') || '',0,p.get('scene') || '',Number(p.get('hit')),null,p.get('reading')||'');
  }
  window.addEventListener('hashchange',openHash);
  window.addEventListener('pagehide',destroyPlayer);
  document.addEventListener('visibilitychange',()=>{ if(document.hidden) stopReference(); });
  updateSaved();
  openHash();
})();
