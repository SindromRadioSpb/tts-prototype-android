(() => {
  'use strict';
  const {t}=SpeakingCopy, $=id=>document.getElementById(id);
  function el(tag,text,lang) {
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    if(lang){node.lang=lang;node.dir=lang==='he'?'rtl':'ltr';}
    return node;
  }
  const bare=text=>SpeakingCore.words(text).join(' ');
  const hebrew=value=>/^[א-ת][א-ת׳״]{0,47}$/u.test(value);
  function attach({state,open,stop,beforeSample}) {
    const dialog=$('readings'),list=$('formList'),trigger=$('chooseReading');
    let request,word='';
    const samples=new Map();
    const details=$('sample'),wordButton=$('studyVoice'),lineButton=$('samplePlay');
    let speaker=null,playing=null,shown=null,ticket=0;
    const find=s=>typeof s==='string'&&samples.get(s.normalize('NFC'));
    const currentCard=()=>{
      const {current,occurrence}=state(),hit=current?.matches?.[occurrence];
      return hit ? find(hit.expression?.he||current.he.slice(hit.start,hit.end)) : null;
    };
    const stopSample=()=>{
      ticket++;
      speaker?.stop();
      if(playing)playing.setAttribute('aria-pressed','false');
      playing=null;
    };
    async function sound(card,part,button) {
      if(!card||!speaker||SpeakingVoice.busy()||document.body.dataset.check)return;
      if(playing===button){stopSample();return;}
      beforeSample();
      const feedback=dialog.open?$('sampleStatus'):$('playerNote');
      feedback.textContent=t('synthesized');
      const started=++ticket;
      playing=button;
      button.setAttribute('aria-pressed','true');
      try{await speaker.play('readings','readings.'+card.id+'.'+part);}
      catch{if(ticket===started)feedback.textContent=t('noAlt');}
      finally{if(ticket===started)stopSample();}
    }
    function updateSample() {
      const card=currentCard();
      const {current,occurrence}=state();
      const expr=current?.matches?.[occurrence]?.expression;
      if(shown!==card){details.open=false;stopSample();}
      shown=card;
      details.hidden=!card;
      if(card) {
        wordButton.hidden=!!expr;
        $('sampleWord').textContent=card.word;
        $('sampleSound').textContent=card.sound;
        $('sampleHe').textContent=card.line;
        $('sampleRu').textContent=card.ru;
        $('sampleMeaning').textContent=card.meaning;
        $('sampleUnit').textContent=t(expr?'hearExpression':'hearWord');
      }
    }
    $('sampleUnit').onclick=e=>sound(currentCard(),'word',e.currentTarget);
    lineButton.onclick=()=>sound(currentCard(),'line',lineButton);
    details.ontoggle=()=>{if(!details.open&&playing&&details.contains(playing))stopSample();};
    const loaded=fetch('/practice/reading-examples.json?v=1073',{credentials:'omit',referrerPolicy:'no-referrer'})
      .then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{
        speaker=PracticeAudio.create(data);
        for(const card of data.cards)samples.set(card.word.normalize('NFC'),card);
        updateSample();
      }).catch(()=>{/* original material stays available */});
    function hearCurrent(button,show=false) {
      const card=currentCard();
      if(!card)return false;
      if(show){
        details.open=true;details.scrollIntoView({block:'nearest'});
        sound(card,'line',lineButton);
      }else sound(card,'word',button);
      return true;
    }
    $('closeReadings').setAttribute('aria-label',t('close'));
    function draw() {
      const {current,occurrence,q,reading,examples}=state();
      const m=current?.matches[occurrence];
      const text=m?current.he.slice(m.start,m.end):'';
      word=hebrew(q)?q:bare(text);
      const russian=/^[а-я]/iu.test(q);
      $('entry').hidden=!word&&!russian;
      $('entryForm').textContent=text;
      const expression=m?.expression;
      $('expression').hidden=!expression;
      $('expressionHe').textContent=expression?.he||'';
      $('expressionMeaning').textContent=expression?.meaning||'';
      $('expressionPlay').hidden=!expression?.clip;
      $('entryMeaning').textContent=m?.meaning||'';
      $('entryMeaning').title=m?.meaning?t('hereMeaning'):'';
      $('entryNote').textContent=russian?t(m?'alignedMeaning':'fullSentence'):reading?t('markedOnly'):'';
      trigger.hidden=!hebrew(word);
      updateSample();
      const displayed=new Set();
      for(const x of examples)for(const v of x.matches){
        const title=x.he.slice(v.start,v.end).normalize('NFC');
        if (bare(title)===word && /[\u05b0-\u05bc\u05c1\u05c2]/u.test(title))displayed.add(title);
      }
      trigger.textContent=t(displayed.size>1&&!reading?'otherReadings':'wordForms');
    }
    function select(form,reading='') {
      if(SpeakingVoice.busy())return;
      request?.abort();
      dialog.close();
      open(form,reading);
    }
    function addButton(row,label,selected=false,soundAs='') {
      const node=el('button');node.type='button';
      node.className='reading-choice';
      node.setAttribute('aria-pressed',String(selected));
      node.append(el('bdi',row.reading,'he'));
      const description=el('span',label,'ru');
      if(soundAs)description.append(el('em',soundAs,'ru'));
      node.append(description);
      const count=el('small',row.lines);
      count.title=t('lines');
      node.append(count);
      node.onclick=()=>select(row.form,row.reading);
      return node;
    }
    dialog.addEventListener('close',()=>{
      if(!dialog.open){request?.abort();stopSample();list.replaceChildren();$('sampleStatus').textContent='';}
    });
    trigger.onclick=async()=>{
      if(SpeakingVoice.busy()||!hebrew(word))return;
      const captured=word;
      const {reading}=state();
      stop();
      request?.abort();
      const controller=request=new AbortController();
      const valid=()=>request===controller&&!controller.signal.aborted&&dialog.open&&word===captured;
      const status=$('formStatus');
      status.textContent=t('findReadings');
      list.replaceChildren();
      const all=el('button',t('resetReading'));all.type='button';
      all.onclick=()=>select(captured);
      if(reading||state().prefixes)list.append(all);
      const title=el('h3',t('chooseWord'));
      title.append(' · ',el('bdi',captured,'he'));
      const choices=el('div'),more=el('div');
      choices.className='reading-choices main-readings';
      more.className='more-forms';
      const loading=el('p',t('findInflections'));loading.setAttribute('role','status');
      dialog.showModal();
      dialog.scrollTop=0;
      const fetchForms=async expand=>{
        const r=await fetch('/api/mediatheque/word-forms?'+new URLSearchParams({q:captured,expand}),
          {cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
        if(!r.ok)throw Error('FORMS');
        const payload=await r.json();
        if(!payload.ok||payload.query!==captured||!Array.isArray(payload.readings)||!Array.isArray(payload.families))throw Error('FORMS');
        return payload;
      };
      // Independent requests. The fast path only needs occurrence counts.
      // A cold dictionary, a network failure or cancellation must not prevent
      // selection. Enrichment keeps keyboard focus on the existing buttons.
      const controls=new Map();
      function readings(rows,families){
        status.textContent=t(rows.some(r=>find(r.reading))?'readSoundNote':'attested');
        const visible=new Set(rows.map(x=>x.reading));
        for(const [key,node] of controls)if(!visible.has(key)){
          controls.delete(key);(node.closest('.reading-sound')||node).remove();
        }
        for(const row of rows) {
          const same=families.filter(x=>x.reading===row.reading);
          const meanings=new Set();
          for(const ex of state().examples)for(const match of ex.matches) {
            if(ex.he.slice(match.start,match.end).normalize('NFC')===row.reading&&match.meaning&&match.meaning.length<=46)
              meanings.add(match.meaning);
          }
          const drill=find(row.reading);
          const notes=drill ? [drill.meaning] : meanings.size ? [...meanings].slice(0,2):same.map(x=>x.meaning).slice(0,2);
          const transcription=drill?.sound||same.find(x=>x.transliteration)?.transliteration;
          const label=[...new Set(notes)].join(' / ');
          let node=controls.get(row.reading);
          if(!node){
            node=addButton(row,label,reading.normalize('NFC')===row.reading);
            controls.set(row.reading,node);choices.append(node);
          }
          if(drill&&!node.closest('.reading-sound')){
            const group=el('div'),button=el('button');
            group.className='reading-sound';
            button.className='reading-play';button.type='button';
            button.setAttribute('aria-label',t('sampleLabel')+' '+row.reading);
            button.setAttribute('aria-pressed','false');
            button.append(wordButton.querySelector('svg').cloneNode(true));
            button.onclick=()=>sound(drill,'word',button);
            node.replaceWith(group);group.append(node,button);
          }
          node.querySelector('small').textContent=row.lines;
          const description=node.querySelector('span');
          description.textContent=label;
          if(transcription)description.append(el('em',transcription,'ru'));
          if(!label&&!transcription){
            description.className='no-meaning';description.lang=document.documentElement.lang;
            description.dir=document.documentElement.dir;description.textContent=t('viewInContext');
          }else{
            description.className='';description.lang='ru';description.dir='ltr';
          }
        }
      }
      try {
        const initial=await fetchForms('0');
        if(!valid())return;
        if(!initial.readings.length){status.textContent=t('noReadings');return;}
        status.textContent=t('attested');
        readings(initial.readings,[]);
        list.append(title,choices,loading,more);
        loaded.then(()=>{if(valid()&&loading.isConnected)readings(initial.readings,[]);});
      }catch{
        if(valid())status.textContent=t('formUnavailable');
        return;
      }
      try {
        const payload=await fetchForms('1');
        if(!valid())return;
        loading.remove();
        const {families}=payload;
        readings(payload.readings,families);
        if(!payload.readings.length){
          status.textContent=t('noReadings');title.remove();choices.remove();return;
        }
        if(families.length)more.append(el('p',t('familyMeaning')));
        const links=families.filter(x=>x.variants.length);
        if(!links.length)more.append(el('p',t('noInflections')));
        else more.append(el('h3',t('family')));
        for (const f of links){
          const line=el('div');line.className='reading-family';
          line.append(el('bdi',f.lemma,'he'),el('span',f.meaning,'ru'));
          more.append(line);
          const forms=el('div');forms.className='reading-choices';
          for (const row of f.variants)forms.append(addButton(row,row.transliteration));
          more.append(forms);
        }
      }catch{
        if(valid())loading.textContent=t('onlyReadings');
      }
    };
    return {draw,updateSample,hearCurrent,stopSample,currentCard};
  }
  window.SpokenReadings={attach};
})();
