// One preference per browser for live speech. Never write to the Studio,
// translation or synthesis slots. Do not infer a billing tier from a key.
(() => {
  'use strict';
  const slot='lp.speaking.liveKey.v1', studio='v3.geminiApiKey';
  const host=document.getElementById('liveKeyGroup');
  if (!host) return;
  const studioPage=!!document.getElementById('classicTtsCard');
  const text={
    title:["Распознать мой голос · Gemini Live","Transcribe my voice · Gemini Live","תמלול הדיבור שלי · Gemini Live"],
    voiceTitle:["Ключ для голоса","Voice key","מפתח לדיבור"],
    guideHelp:["Настройте каждую задачу отдельно. Один ключ можно указать для нескольких задач, если он их поддерживает.","Configure each task separately. Use the same key for multiple tasks if it supports them.","מגדירים כל משימה בנפרד. אם מפתח מתאים למספר משימות, אפשר להזין אותו לכל אחת מהן."],
    filesTitle:["Расшифровать файл · Gemini Transcribe","Transcribe a file · Gemini Transcribe","תמלול קובץ · Gemini Transcribe"],
    ttsTitle:["Прочитать текст вслух · Google Cloud TTS","Read text aloud · Google Cloud TTS","הקראת טקסט · Google Cloud TTS"],
    geminiTitle:["Перевести и разобрать текст · Gemini","Translate and explain text · Gemini","תרגום וניתוח טקסט · Gemini"],
    translationTitle:["Перевести текст · Google Cloud Translation","Translate text · Google Cloud Translation","תרגום טקסט · Google Cloud Translation"],
    files:["Для аудио и видео в «Добавить материал». Замена этого ключа не меняет голосовую тренировку.","For recorded audio and video in Add material. Changing this key does not change voice practice.","להקלטות ולסרטונים בהוספת חומר. שינוי המפתח לא משנה את תרגול הדיבור."],
    filesHelp:["Если отдельный ключ не задан, используется ключ перевода Gemini. Компаньон работает без него.","Without a separate key, the Gemini translation key is used. Companion works without it.","אם השדה ריק, ייעשה שימוש במפתח התרגום של Gemini. היישום הנלווה אינו זקוק למפתח."],
    fileShortcut:["Настроить ключ для расшифровки файла","Configure file transcription key","הגדרת מפתח לתמלול הקובץ"],
    ttsSettings:["Ключ для озвучки","Text-to-speech key","מפתח להקראה"],
    translationSettings:["Ключи для перевода","Translation keys","מפתחות לתרגום"],
    free:["Для записи себя без распознавания, просмотра видео и работы с подключённым ИИ-ассистентом ключ Google не нужен.","No Google key is needed for local recording, watching videos or working with a connected AI assistant.","הקלטה מקומית, צפייה בסרטונים ושימוש בעוזר מחובר אינם דורשים מפתח Google."],
    set:["Ключ сохранён","Key saved","המפתח נשמר"],
    fileLabel:["Ключ Gemini для файлов","Gemini key for files","מפתח Gemini לקבצים"],
    purpose:['Ваш голос → текст. Распознаёт устные ответы в Разговорном зале.','Speech → text. Transcribes spoken replies in the Speaking Room.','דיבור ← טקסט. מתמלל תשובות בקול בחדר השיחה.'],
    own:['Отдельный ключ для голоса','Separate voice key','מפתח נפרד לדיבור'],
    shared:['Используется ключ перевода Gemini','Using the Gemini translation key','בשימוש מפתח התרגום של Gemini'],
    none:['Ключ пока не задан','No key configured','טרם הוגדר מפתח'],
    entry:['Другой ключ Gemini только для голоса','Different Gemini key for voice only','מפתח Gemini אחר לדיבור בלבד'],
    first:['Ключ Gemini для распознавания речи','Gemini key for speech recognition','מפתח Gemini לזיהוי דיבור'],
    help:['Только для устных ответов в этом браузере. Если отдельный ключ не задан, используется ключ перевода Gemini.','Only for spoken replies in this browser. Without a separate key, the Gemini translation key is used.','לתשובות בקול בדפדפן זה בלבד. אם אין מפתח נפרד, ייעשה שימוש במפתח התרגום של Gemini.'],
    check:['Проверить без записи','Check without recording','בדיקה ללא הקלטה'],
    save:['Проверить и сохранить','Check and save','בדיקה ושמירה'],
    clear:['Убрать отдельный ключ','Remove voice key','הסרת המפתח הנפרד'],
    clearHelp:['Снова используется ключ Студии, если он задан.','The Studio key will be used again if set.','מפתח הסטודיו יחזור לשימוש אם הוגדר.'],
    get:['Получить ключ в Google AI Studio','Get a key in Google AI Studio','קבלת מפתח ב-Google AI Studio'],
    project:['Проверить тариф проекта','Check project tier','בדיקת מסלול הפרויקט'],
    quota:['Для бесплатной квоты выберите проект с тарифом Free Tier в Google AI Studio. У ключей одного проекта общая квота.','For the free allowance, choose a Free Tier project in Google AI Studio. Keys for one project share a quota.','למכסה ללא תשלום בחרו פרויקט במסלול Free Tier ב-Google AI Studio. למפתחות של אותו פרויקט יש מכסה משותפת.'],
    testing:['Проверяю подключение к Google без микрофона…','Checking the Google connection without a microphone…','בדיקת החיבור לגוגל ללא מיקרופון…'],
    ready:['Google принял ключ. Соединение с Gemini Live установлено без записи.','Google accepted the key. Connected to Gemini Live without recording.','גוגל קיבלה את המפתח. החיבור ל-Gemini Live הצליח ללא הקלטה.'],
    stored:['Ключ проверен и сохранён для голоса на этом устройстве.','Key checked and saved for voice on this device.','המפתח נבדק ונשמר לדיבור במכשיר הזה.'],
    invalid:['Вставьте ключ Gemini из Google AI Studio.','Enter a Gemini key from Google AI Studio.','הזינו מפתח Gemini מ-Google AI Studio.'],
    failed:['Не удалось подключиться к Gemini Live. Проверьте соединение и повторите позже.','Could not connect to Gemini Live. Check the connection and try later.','החיבור ל-Gemini Live נכשל. בדקו את החיבור ונסו שוב מאוחר יותר.'],
    rejected:['Google не принял ключ. Проверьте его в Google AI Studio.','Google did not accept the key. Check it in Google AI Studio.','גוגל לא קיבלה את המפתח. בדקו אותו ב-Google AI Studio.'],
    depleted:['В проекте Google закончилась предоплата. Выберите ключ другого проекта с доступной квотой или проверьте баланс в Google AI Studio.','This Google project has run out of prepaid credit. Choose a key from another project with available quota or check the balance in Google AI Studio.','יתרת התשלום מראש בפרויקט Google נגמרה. בחרו מפתח מפרויקט אחר עם מכסה זמינה או בדקו את היתרה ב-Google AI Studio.'],
    billing:['Google требует проверить оплату проекта. Откройте Google AI Studio или выберите другой проект.','Google requires a billing check. Open Google AI Studio or choose a different project.','גוגל דורשת בדיקת חיוב. פתחו את Google AI Studio או בחרו פרויקט אחר.'],
    limited:['Квота этого проекта исчерпана. Проверьте лимиты в Google AI Studio.','Project quota reached. Check limits in Google AI Studio.','מכסת הפרויקט נגמרה. בדקו את המגבלות ב-Google AI Studio.'],
    busy:['Google сообщил о высокой нагрузке. Попробуйте позже.','Google reported high demand. Try again later.','גוגל דיווחה על עומס. נסו שוב מאוחר יותר.'],
    storage:['Браузер не сохранил изменение. Проверьте доступ к хранилищу.','The browser could not save this change. Check storage permissions.','השינוי לא נשמר. בדקו הרשאות אחסון בדפדפן.'],
    guide:['Ключи по задачам','Keys by task','מפתחות לפי משימה'],
    tts:['Google Cloud TTS читает текст вслух голосом Google. Для голоса браузера ключ не нужен.','Google Cloud TTS reads text aloud in a Google voice. Browser voices work without a key.','Google Cloud TTS מקריא טקסט בקול של גוגל. קול הדפדפן פועל ללא מפתח.'],

    gemini:['Для перевода и разбора слов через Gemini. Для файлов и голоса используется только там, где нет отдельного ключа.','Used for translation and word glosses via Gemini. Files and spoken answers use this key only when their own key is empty.','משמש לתרגום ולפירוש מילים דרך Gemini. כל אחת משתי משימות התמלול משתמשת בו רק בהיעדר מפתח משלה.'],
    translate:['Google Cloud Translation переводит текст при выборе GCP Translate. Для работы с подключённым ИИ-ассистентом ключ перевода Google не нужен.','Google Cloud Translation translates text with GCP Translate selected. A connected AI assistant needs no Google translation key.','Google Cloud Translation מתרגם טקסט כשבוחרים GCP Translate. עוזר בינה מלאכותית מחובר אינו זקוק למפתח תרגום של גוגל.']
  };
  const t=name=>text[name][Math.max(0,['ru','en','he'].indexOf(window.appGetLocale?.() || document.documentElement.lang))];
  const get=k=>{try{return (localStorage.getItem(k)||'').trim();}catch(_){return '';}};
  const active=()=>get(slot)||get(studio);
  const forError=code=>({NO_CREDITS:'depleted',BILLING:'billing',KEY:'rejected',key:'rejected',QUOTA:'limited',overloaded:'busy'})[code]||'failed';
  const $=id=>host.querySelector('#'+id);
  host.innerHTML=`
    <summary><span class="lk-title" data-lk="${studioPage?'title':'voiceTitle'}"></span><span id="liveKeySource"></span></summary>
    <div class="lk-body">
      <p data-lk="purpose"></p>
      <button type="button" class="btn-secondary" data-lk="check" id="liveKeyCheck"></button>
      <div class="lk-entry">
        <label for="liveKeyInput" id="liveKeyLabel"></label>
        <input id="liveKeyInput" dir="ltr" type="password" maxlength="256" placeholder="AIza… / AQ.…" autocomplete="new-password" data-api-entry autocapitalize="off" spellcheck="false">
        <button id="liveKeySave" class="btn-secondary" type="button" data-lk="save" disabled></button>
      </div>
      <div id="liveKeyFeedback" role="status" aria-live="polite"></div>
      <p data-lk="help"></p>
      <p data-lk="quota"></p>
      <div class="lk-actions"><a href="https://aistudio.google.com/api-keys" target="_blank" rel="noopener noreferrer" data-lk="get"></a>
        <a href="https://aistudio.google.com/projects" target="_blank" rel="noopener noreferrer" data-lk="project"></a>
        <button type="button" id="liveKeyClear" class="btn-secondary" data-lk="clear"></button></div>
    </div>`;
  // Account autofill in Chrome can populate even a closed details panel.
  // These are API settings. Never store or check a browser-filled password.
  function rejectAutofill(field) {
    if (!field?.matches) return false;
    for (const selector of [':autofill',':-webkit-autofill']) {
      try {
        if (field.matches(selector)) {field.value='';return true;}
      } catch (_) {}
    }
    return false;
  }
  function clearAutofill() {
    document.querySelectorAll('input[data-api-entry]').forEach(rejectAutofill);
  }
  document.addEventListener('input',event=>{
    if (event.target?.hasAttribute('data-api-entry')) rejectAutofill(event.target);
  },true);
  document.addEventListener('toggle',event=>{
    if (event.target?.open && event.target.querySelector('input[data-api-entry]')) {
      clearAutofill();
      update();
    }
  },true);
  window.addEventListener('pageshow',clearAutofill);
  const input=$('liveKeyInput'),feedback=$('liveKeyFeedback');
  let pending=null;
  function show(key) {
    feedback.textContent=key?t(key):'';
    if (['ready','stored','clearHelp'].includes(key)) window.SpeakingVoice?.clearKeyError();
  }
  function update() {
    rejectAutofill(input);
    const key=active(),busy=!!pending||!!window.SpeakingVoice?.busy();
    $('liveKeySource').textContent=t(get(slot)?'own':key?'shared':'none')+(key.length>=12?' · …'+key.slice(-4):'');
    $('liveKeyLabel').textContent=t(key?'entry':'first');
    $('liveKeyClear').hidden=!get(slot);
    $('liveKeyCheck').hidden=!key;
    input.disabled=busy;
    $('liveKeyCheck').disabled=busy||!!input.value.trim();
    $('liveKeySave').disabled=busy||!input.value.trim();
    $('liveKeyClear').disabled=busy;
    if (!studioPage) {
      document.getElementById('setup').hidden=!!key;
      const start=document.getElementById('live');
      start.hidden=!key;
      start.disabled=busy || !!input.value.trim();
    } else {
      const slots={files:'v3.geminiAsrKey',tts:'v3.gcpTtsApiKey',gemini:studio,translate:'v3.gcpTranslateApiKey'};
      for (const el of document.querySelectorAll('#classicKeysCard [data-usage]')) {
        const task=el.dataset.usage, own=get(slots[task]), effective=own || (task==='files' ? get(studio) : '');
        el.textContent=t(own?'set':effective?'shared':'none')+(effective.length>=12?' · …'+effective.slice(-4):'');
      }
    }
  }
  function localize() {
    for (const el of document.querySelectorAll('[data-lk]')) el.textContent=t(el.dataset.lk);
    document.getElementById('v3ImportAsrKey')?.setAttribute('aria-label',t('fileLabel'));
    update();
  }
  function cancel() {
    pending?.abort();
    pending=null;
    input.value='';
    show('');
    update();
  }
  function failure(code) {
    host.open=true;
    show(forError(code));
    update();
  }
  async function verify(save) {
    if (pending || window.SpeakingVoice?.busy()) return;
    if (save && rejectAutofill(input)) {show('invalid');update();return;}
    const key=save ? input.value.trim() : active();
    if (!key || (save && !/^(?:AIza\S{16,}|AQ\.\S{7,})$/.test(key))) {show('invalid');return;}
    const controller=pending=new AbortController();
    const timer=setTimeout(()=>controller.abort(),15000);
    show('testing');
    update();
    try {
      const L=window.LiveTranscribeClient;
      const session=await L.startSession({fetch:window.fetch.bind(window),WebSocket,apiKey:key},
        {setup:L.buildSetup({pushToTalk:true}),signal:controller.signal});
      session.close();
      if (pending!==controller || controller.signal.aborted) return;
      if (save) {
        try { localStorage.setItem(slot,key); } catch (_) {show('storage');return;}
        if (get(slot)!==key) {show('storage');return;}
        input.value='';
        show('stored');
      } else show('ready');
    } catch(error) {
      if (pending===controller) show(forError(error.code));
    } finally {
      clearTimeout(timer);
      if (pending===controller) {pending=null;update();}
    }
  }
  input.oninput=()=>{show('');update();};
  input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();if(!input.disabled)verify(true);}};
  $('liveKeySave').onclick=()=>verify(true);
  $('liveKeyCheck').onclick=()=>verify(false);
  $('liveKeyClear').onclick=()=>{
    cancel();
    try {localStorage.removeItem(slot);} catch (_) {show('storage');return;}
    update();
    show('clearHelp');
  };
  host.addEventListener('toggle',()=>{if (host.open) update();else cancel();});
  window.addEventListener('storage',e=>{
    if (!e.key || e.key===slot) {
      cancel();
      window.SpeakingVoice?.clearKeyError();
    } else update();
  });
  window.addEventListener('focus',update);
  window.addEventListener('pagehide',cancel);
  document.addEventListener('i18n:changed',localize);
  window.LiveKeySettings={active,update,cancel,failure,rejectAutofill};
  function connectStudio() {
    localize();
    const jumpToSettings=()=>{
      if (location.hash!=='#classicKeysCard') return;
      const panel=document.getElementById('classicKeysCard');
      panel.open=true;
      panel.scrollIntoView({block:'start'});
    };
    window.addEventListener('hashchange',jumpToSettings);
    window.addEventListener('load',()=>requestAnimationFrame(jumpToSettings),{once:true});
    for (const button of document.querySelectorAll('[data-open-key]')) button.onclick=()=>{
      const card=document.getElementById('classicKeysCard');
      let id=button.dataset.openKey;
      if (id==='translation') {
        const current=document.getElementById('providerSelect')?.value;
        id=current==='gcp' ? 'translateSettings' : current==='gemini' ? 'geminiSettings' : 'classicKeysCard';
      }
      const target=document.getElementById(id);
      card.open=true;
      target.open=true;
      target.querySelector('summary').focus({preventScroll:true});
      target.scrollIntoView({block:'center'});
    };
    // Keep a single editor. The chosen file stays in the import dialog.
    const box=document.getElementById('v3ImportAsrKeyBox');
    const home=document.getElementById('studioFileKeySlot'), fields=document.getElementById('fileKeyFields');
    const mount=document.getElementById('importFileKeySlot');
    if (box && home && fields && mount) {
      box.addEventListener('toggle',()=>{
        (box.open ? mount : home).append(fields);
        update();
      });
    }
  }
  localize();
  host.hidden=false;
  if (studioPage) {
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',connectStudio,{once:true});
    else connectStudio();
  }
})();
