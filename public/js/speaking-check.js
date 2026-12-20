(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const {t,scenes}=SpeakingCopy, S=SpokenSkills, voice=SpeakingVoice;
  const title=k=>t(k==='recall'?'recallSkill':k);
  const label=k=>t(({guided:'withSupport',self:'selfOnlyMark',transfer:'transferReview'})[k]||k);
  const memory=new Map();
  function attach({state,readSaved,saveLog,play,stop,exposed,preview,target}) {
    let active, suggestion, returnFocus;
    function savedFields() {
      const word=target();
      const {current,occurrence,examples}=state();
      const available=S.possible(current,occurrence,examples,()=>0,word);
      return word ? {skillKey:word.key, form:word.form, display:word.display, meaning:word.meaning,
        hasCue:!!(word.meaning||current.ru||state().scenario),skills:memory.get(word.key),
        checks:S.names.filter(k=>available[k])} : {};
    }
    function summary() {
      const {current,occurrence,examples}=state(), word=target();
      $('wordSkills').hidden=!word;
      if (!word) return;
      const saved=readSaved(word.key);
      if (!memory.has(word.key) && saved?.skills) memory.set(word.key,saved.skills);
      const log=memory.get(word.key);
      $('skillsLabel').textContent=t('skills')+' · '+word.display;
      $('skillsNote').textContent=t(saved?'keptSkills':'localSkills');
      const available=S.possible(current,occurrence,examples,()=>0,word);
      $('skillsList').replaceChildren();
      for (const skill of S.names) {
        const button=document.createElement('button'), name=document.createElement('b'), line=document.createElement('span');
        button.type='button';
        button.dataset.skill=skill;
        name.textContent=title(skill);
        const status=S.status(log,skill);
        line.textContent=!available[skill] ? t('noData') : label(status.label);
        button.disabled=!available[skill];
        button.append(name,line);
        button.onclick=()=>begin(skill);
        $('skillsList').append(button);
      }
      suggestion=S.recommend(log,available);
      $('tryNext').hidden=!suggestion;
      if (suggestion) $('tryNext').textContent=t('recommend')+' · '+title(suggestion.skill);
    }
    function begin(skill,blind=false) {
      const {current,occurrence,examples,level,question,scenario}=state(), word=target();
      if (!word || active || voice.busy()) return;
      const options=S.possible(current,occurrence,examples,Math.random,word)[skill];
      if (!options) return;
      returnFocus=skill;
      stop();
      voice.reset();
      const p=level===2 ? question : scenario?.prompt?.he ||
        (word.form==='שלום' && /мир/iu.test(word.meaning||'')?'מָה הָיִיתָ מְאַחֵל לְכָל הָעוֹלָם?':
          word.form==='שלום'?'נעים להכיר, איך קוראים לך?':scenes.source[1].he);
      // For an independent speaking check, avoid asking a question that itself
      // says the target, including a common prefixed form.
      const asks=[p,...scenes.work.map(x=>x.he),...scenes.service.map(x=>x.he),...scenes.source.map(x=>x.he)];
      const neutral=asks.find(s=>!SpeakingCore.words(s).some(x=>x===word.form || x.slice(1)===word.form));
      const previous=memory.get(word.key);
      const assisted=!blind || exposed(word) || S.recent(previous);
      active={skill,word,options,current,occurrence,question:neutral||p,heard:false,done:false,previous,assisted};
      document.body.dataset.check=skill;
      $('skillTest').hidden=$('skillActions').hidden=false;
      $('skillTitle').textContent=title(skill);
      $('skillTask').textContent=t(word.expression && skill!=='use'?skill+'Expression':skill+'Task');
      $('skillResult').textContent='';
      $('skillPrompt').replaceChildren();
      $('skillOptions').replaceChildren();
      $('submitSkill').hidden=Array.isArray(options);
      $('submitSkill').textContent=t('submitSkill');
      $('skipSkill').hidden=false;
      $('cancelSkill').hidden=true;
      $('hearWord').hidden=skill!=='listen';
      $('hearWord').textContent=t(word.expression?'hearExpression':'hearWord');
      if (skill==='read') {
        const m=word.expression?word:current.matches[occurrence], mark=document.createElement('mark');
        mark.textContent=word.display;
        $('skillPrompt').append(current.he.slice(0,m.start),mark,current.he.slice(m.end));
      } else if (skill==='recall') {
        $('skillPrompt').textContent=word.meaning;
        $('textAnswer').open=true;
      } else if (skill==='use') {
        $('skillPrompt').textContent=active.question;
        if (scenario && level!==2 && active.question===scenario.prompt.he) {
          const task=document.createElement('span');
          task.dir='ltr'; task.lang='ru';task.textContent=scenario.goal;
          $('skillTask').append(document.createElement('br'),task);
        } else if(blind||word.expression) {
          // A hidden word needs a meaningful retrieval cue. The unprompted
          // answer should not depend on guessing which saved example was drawn.
          const cue=document.createElement('span'),meaning=document.createElement('bdi');
          cue.className='meaning-cue';cue.dir=document.documentElement.dir;
          meaning.dir='ltr';meaning.lang='ru';
          const safe=value=>value && !/[א-ת]/u.test(value);
          if(safe(word.meaning)) {
            cue.append(t(word.expression?'expressionCue':'skillCue')+' «');meaning.textContent=word.meaning;
            cue.append(meaning,'».');
          } else if(safe(current.ru)) {
            cue.append(t('lineCue')+' ');meaning.textContent=current.ru;cue.append(meaning);
          } else {
            // No usable clue in this edition. Do not score a guessing task.
            exit();return false;
          }
          $('skillPrompt').replaceChildren(cue);
          active.question='';
        }
      }
      if (Array.isArray(options)) {
        options.forEach(s=>{
          const el=document.createElement('button');
          el.type='button';
          el.dir='auto';
          el.textContent=s;
          el.disabled=skill==='listen';
          el.onclick=()=>check(s);
          $('skillOptions').append(el);
        });
      }
      $('skillTitle').focus();
      return true;
    }
    function exit({reveal=true}={}) {
      if (!active) return;
      active=null;
      stop();
      voice.reset();
      delete document.body.dataset.check;
      delete document.body.dataset.skillDone;
      $('finishTest').classList.remove('primary');
      $('skillTitle').after($('finishTest'));
      $('reviewNext').hidden=true;$('reviewNext').removeAttribute('href');
      if(reveal)preview();
      if (reveal && location.hash.startsWith('#review=')) {
        const current=state().current, n=state().occurrence;
        const slot=Number(new URLSearchParams(location.hash.slice(1)).get('slot')||0);
        const row=PracticeBridge.examples().find(x=>x.id===current.id&&(x.slot||0)===slot);
        if (row) history.replaceState(null,'','/speaking.html#'+new URLSearchParams({
          q:row.q,focus:row.id,prefixes:row.prefixes?'1':'0',hit:String(n||0),...(row.reading?{reading:row.reading}:{})
        }));
      }
      $('skillTest').hidden=$('skillActions').hidden=true;
      $('skillPrompt').replaceChildren();
      $('skillResult').textContent='';
      summary();
      $('skillsList').querySelector('[data-skill="'+returnFocus+'"]')?.focus();
    }
    function record(kind) {
      const a=active;
      if (!a || a.done) return;
      const log=S.record(a.previous,a.skill,kind,a.current.id,Date.now(),a.assisted);
      memory.set(a.word.key,log);
      saveLog(a.word.key,log);
      a.done=true;
      $('skillOptions').replaceChildren();
      $('submitSkill').hidden=$('skipSkill').hidden=true;
      $('cancelSkill').hidden=false;
      stop();
      const guided=log[a.skill].at(-1).assisted;
      const status=kind==='different'?'different':kind==='written'?'writingOnly':kind==='typed'?'recalled':
        kind==='match'?'recognized':kind==='self'?'selfOnlyMark':kind==='help'?'needs':'voice';
      const panel=$('skillResult');
      const heading=document.createElement('strong');
      const term=document.createElement('bdi');
      term.lang='he';term.dir='rtl';term.textContent=a.word.display;
      heading.textContent=t(guided?'guidedDone':status);
      panel.replaceChildren(heading,term);
      if(a.word.meaning) {
        const meaning=document.createElement('span');
        meaning.lang='ru';meaning.dir='ltr';meaning.textContent=a.word.meaning;
        panel.append(meaning);
      }
      if(guided || a.skill==='read') {
        const note=document.createElement('small');
        note.textContent=t(guided?'afterPreview':'glossOrigin');
        panel.append(note);
      }
      document.body.dataset.skillDone=kind;
      const next=PracticeBridge.next(PracticeBridge.examples());
      const again=$('reviewNext');
      again.hidden=!next;
      if(next) {
        again.textContent=t('reviewNext')+' · '+title(next.skill);
        again.href=PracticeBridge.link(next);
      } else again.removeAttribute('href');
      const finish=$('finishTest');
      finish.classList.toggle('primary',!next);
      $('cancelSkill').before(finish);
      panel.focus();
    }
    function check(answer) {
      const a=active;
      if (!a || a.done || voice.busy()) return;
      const result=S.evaluate({skill:a.skill,answer,heard:a.heard,target:a.word,source:voice.source(),
        recorded:voice.recorded(),question:a.question,reference:a.current.plain,
        confirmed:a.pending==='confirm' && a.pendingAnswer===answer && a.pendingURL===$('audio').src});
      if (result==='selfOnly' && a.pending===result && a.pendingURL===$('audio').src) return record('self');
      if (['match','different','typed','voice','written'].includes(result)) return record(result);
      if(result==='selfOnly')a.assisted=true;
      a.pending=result;
      a.pendingAnswer=answer;
      a.pendingURL=$('audio').src;
      $('submitSkill').textContent=t(result==='confirm'?(a.assisted?'confirmPractice':'confirmSkill'):result==='selfOnly'?'selfMark':'submitSkill');
      const message=result==='copy'?'echoed':result==='confirm'&&a.assisted?'confirmGuided':result;
      $('skillResult').textContent=t(message)+(result==='selfOnly'?' · '+a.word.display:'');
    }
    function heard() {
      if (active?.skill!=='listen' || active.done) return;
      active.heard=true;
      for (const button of $('skillOptions').children) button.disabled=false;
    }
    $('hearWord').onclick=()=>{if(active?.skill==='listen')play(active.word.clip);};
    $('tryNext').onclick=()=>{if (suggestion) begin(suggestion.skill);};
    $('submitSkill').onclick=()=>check($('draft').value);
    $('skipSkill').onclick=()=>{
      if (voice.busy() || !active) return;
      if (active.skill==='listen' && !active.heard) { $('skillResult').textContent=t('unheard');return; }
      record('help');
    };
    $('cancelSkill').onclick=()=>{
      if (!active?.done) return;
      const {word,previous}=active;
      memory.set(word.key,previous || {});
      saveLog(word.key,previous || {});
      exit();
    };
    $('finishTest').onclick=exit;
    document.addEventListener('keydown',e=>{if (active && e.key==='Escape') exit();});
    for (const id of ['hearWord','finishTest','skipSkill','cancelSkill']) $(id).textContent=t(id==='finishTest'?'exitTest':id==='cancelSkill'?'undoSkill':id);
    function blind(skill) {
      $('wordSkills').open=true;
      const next=skill || suggestion?.skill;
      if (!next || !begin(next,true)) $('notice').textContent=t('noCheck');
    }
    return {summary,exit,savedFields,heard,blind,title,label};
  }
  window.SpeakingCheck={attach};
})();
