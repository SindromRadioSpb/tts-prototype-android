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
  function attach({state,open,stop}) {
    const dialog=$('readings'),list=$('formList'),trigger=$('chooseReading');
    let request,word='';
    $('closeReadings').setAttribute('aria-label',t('close'));
    function draw() {
      const {current,occurrence,q,reading,examples}=state();
      const m=current?.matches[occurrence];
      const text=m?current.he.slice(m.start,m.end):'';
      word=hebrew(q)?q:bare(text);
      const russian=/^[а-я]/iu.test(q);
      $('entry').hidden=!word&&!russian;
      $('entryForm').textContent=text;
      $('entryMeaning').textContent=m?.meaning||'';
      $('entryMeaning').title=m?.meaning?t('hereMeaning'):'';
      $('entryNote').textContent=russian?t(m?'alignedMeaning':'fullSentence'):reading?t('markedOnly'):'';
      trigger.hidden=!hebrew(word);
      const displayed=new Set();
      for(const x of examples)for(const v of x.matches){
        const title=x.he.slice(v.start,v.end).normalize('NFC');
        if (bare(title)===word && /[\u05b0-\u05bc\u05c1\u05c2]/u.test(title))displayed.add(title);
      }
      trigger.textContent=t(displayed.size>1&&!reading?'otherReadings':'wordForms');
    }
    function select(form,reading='') {
      if(SpeakingVoice.busy())return;
      dialog.close();
      open(form,reading);
    }
    function addButton(row,label,selected=false,soundAs='') {
      const node=el('button');node.type='button';
      node.className='reading-choice';
      node.setAttribute('aria-pressed',String(selected));
      node.append(el('bdi',row.reading,'he'));
      if(label || soundAs) {
        const description=el('span',label,'ru');
        if(soundAs)description.append(el('em',soundAs,'ru'));
        node.append(description);
      }
      const count=el('small',row.lines);
      count.title=t('lines');
      node.append(count);
      node.onclick=()=>select(row.form,row.reading);
      return node;
    }
    dialog.addEventListener('close',()=>{request?.abort();list.replaceChildren();});
    trigger.onclick=async()=>{
      if(SpeakingVoice.busy()||!hebrew(word))return;
      const captured=word;
      const {reading}=state();
      stop();
      request?.abort();
      const controller=request=new AbortController();
      const status=$('formStatus');
      status.textContent=t('findReadings');
      list.replaceChildren();
      const all=el('button',t('resetReading'));all.type='button';
      all.onclick=()=>select(captured);
      if(reading||state().prefixes)list.append(all);
      dialog.showModal();
      try {
        const r=await fetch('/api/mediatheque/word-forms?'+new URLSearchParams({q:captured,expand:'1'}),
          {cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
        if(!r.ok)throw Error('FORMS');
        const payload=await r.json();
        if(request!==controller||controller.signal.aborted||!dialog.open||word!==captured)return;
        if(!payload.ok||payload.query!==captured)throw Error('FORMS');
        const families=payload.families;
        if (!payload.readings.length){status.textContent=t('noReadings');return;}
        status.textContent=t('attested');
        const title=el('h3',t('chooseWord'));
        title.append(' · ',el('bdi',captured,'he'));list.append(title);
        const choices=el('div');choices.className='reading-choices';
        for(const row of payload.readings) {
          const same=families.filter(x=>x.reading===row.reading);
          const meanings=new Set();
          for(const ex of state().examples)for(const match of ex.matches) {
            if(ex.he.slice(match.start,match.end).normalize('NFC')===row.reading&&match.meaning&&match.meaning.length<=46)
              meanings.add(match.meaning);
          }
          const notes=meanings.size ? [...meanings].slice(0,2):same.map(x=>x.meaning).slice(0,2);
          const transcription=same.find(x=>x.transliteration)?.transliteration;
          choices.append(addButton(row,[...new Set(notes)].join(' / '),reading.normalize('NFC')===row.reading,transcription));
        }
        list.append(choices);
        if(families.length)list.append(el('p',t('familyMeaning')));
        const links=families.filter(x=>x.variants.length);
        if(!links.length)list.append(el('p',t('noInflections')));
        else list.append(el('h3',t('family')));
        for (const f of links){
          const line=el('div');line.className='reading-family';
          line.append(el('bdi',f.lemma,'he'),el('span',f.meaning,'ru'));
          list.append(line);
          const forms=el('div');forms.className='reading-choices';
          for (const row of f.variants)forms.append(addButton(row,row.transliteration));
          list.append(forms);
        }
      }catch{
        if(!controller.signal.aborted && controller===request)status.textContent=t('formUnavailable');
      }
    };
    return {draw};
  }
  window.SpokenReadings={attach};
})();
