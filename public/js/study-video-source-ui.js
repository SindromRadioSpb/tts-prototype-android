(function () {
  'use strict';
  const text = {
    ru:{open:'Видео и строки',source:'Источник видео',url:'Ссылка YouTube',offset:'Смещение, секунды (время видео − время таблицы)',preview:'Проверить видео и строки',save:'Сохранить привязку',detach:'Отвязать YouTube',close:'Закрыть',history:'История источников',saved:'Привязка сохранена',error:'Не удалось выполнить действие. Проверьте ссылку и повторите открытие карточки.',missing:'Добавьте ссылку YouTube к этому материалу.',readOnly:'Источник опубликованного материала доступен только для чтения.',noTiming:'У таблицы нет пригодных таймкодов. Видео доступно без воспроизведения отдельных строк.',note:'Строки воспроизводятся по таймкодам таблицы автоматически. Для полной копии YouTube оставьте смещение 0. Если видео обрезано или строки звучат не вовремя, проверьте начало, середину и конец и настройте смещение. Отсутствующие или ошибочные таймкоды требуют исправления разметки.',replaced:'Без YouTube'},
    en:{open:'Video and rows',source:'Video source',url:'YouTube link',offset:'Offset, seconds (video time − table time)',preview:'Check video and rows',save:'Save video source',detach:'Detach YouTube',close:'Close',history:'Source history',saved:'Video source saved',error:'Could not complete the action. Check the link and reopen the material.',missing:'Add a YouTube link to this material.',readOnly:'Published video sources are read-only.',noTiming:'This table has no usable timestamps. The video is available without per-row playback.',note:'Rows play automatically using the table timestamps. For a full YouTube copy, keep offset 0. If the video is trimmed or lines play at the wrong time, check the start, middle and end and adjust the offset. Missing or inaccurate timestamps need timing corrections.',replaced:'No YouTube'},
    he:{open:'וידאו ושורות',source:'מקור הסרטון',url:'קישור YouTube',offset:'היסט בשניות (זמן הסרטון פחות זמן הטבלה)',preview:'בדיקת הסרטון והשורות',save:'שמירת מקור הסרטון',detach:'ניתוק YouTube',close:'סגירה',history:'היסטוריית מקורות',saved:'מקור הסרטון נשמר',error:'הפעולה נכשלה. בדקו את הקישור ופתחו שוב את החומר.',missing:'הוסיפו קישור YouTube לחומר הזה.',readOnly:'מקור של חומר שפורסם זמין לקריאה בלבד.',noTiming:'אין בטבלה חותמות זמן תקינות. הסרטון זמין ללא הפעלת שורות בודדות.',note:'השורות מופעלות אוטומטית לפי חותמות הזמן בטבלה. לעותק מלא של סרטון YouTube השאירו היסט 0. אם הסרטון נחתך או השורות מופעלות בזמן שגוי, בדקו התחלה, אמצע וסוף והתאימו את ההיסט. תזמון חסר או שגוי דורש תיקון.',replaced:'ללא YouTube'}
  };
  function locale(){return ['ru','en','he'].includes(document.documentElement.lang)?document.documentElement.lang:'ru';}
  function label(key){return text[locale()][key];}
  const importText={
    ru:{title:'Добавить таймкоды к этому материалу',file:'Субтитры SRT / VTT или JSON с таймкодами',coverage:'Проверено строк в файле: {n} из {total}; меток слов: {words}. Несопоставленные строки не изменятся.',
      confirm:'Я проверил(а) видео и совпадение строк в начале, середине и конце.',rollback:'Вернуть предыдущую привязку и таймкоды',done:'Таймкоды сохранены в этом материале.',restored:'Предыдущая привязка восстановлена.',
      unmatched:'Строки без подтверждённых меток ({n}): {list}.',words:'Только построчное воспроизведение, точные метки слов не подтверждены ({n}): {list}.',
      TEXT_MISMATCH:'не совпадает текст',INTERVAL_INVALID:'неверный интервал',INTERVAL_OUT_OF_ORDER:'нарушен порядок',MISSING:'нет строки в файле',
      invalid:'Не удалось прочитать таймкоды. Проверьте формат файла и его соответствие этому видео и строкам.',wrong:'Файл или ссылка относятся к другому видео.',offset:'Проверьте смещение. Для частичного восстановления оставьте прежнее смещение.',stale:'Материал или его привязка изменились. Откройте окно заново.'},
    en:{title:'Add timing to this material',file:'SRT / VTT subtitles or timing JSON',coverage:'Matched rows in the file: {n} of {total}; word timings: {words}. Unmatched rows are unchanged.',
      confirm:'I checked the video and the rows at the beginning, middle and end.',rollback:'Restore the previous source and timing',done:'Timing saved to this material.',restored:'Previous source restored.',
      unmatched:'Rows without verified timing ({n}): {list}.',words:'Row playback only; word timing could not be verified ({n}): {list}.',
      TEXT_MISMATCH:'text differs',INTERVAL_INVALID:'invalid interval',INTERVAL_OUT_OF_ORDER:'out of order',MISSING:'missing in file',
      invalid:'Could not read timing. Check the file format, video and rows.',wrong:'This file or link is for a different video.',offset:'Check the offset. Keep the previous offset for a partial repair.',stale:'This material or its source changed. Reopen the dialog.'},
    he:{title:'הוספת תזמון לחומר הזה',file:'כתוביות SRT / VTT או קובץ JSON עם תזמון',coverage:'שורות תואמות בקובץ: {n} מתוך {total}; תזמוני מילים: {words}. שורות ללא התאמה לא ישתנו.',
      confirm:'בדקתי את הסרטון ואת התאמת השורות בתחילתו, באמצעו ובסופו.',rollback:'שחזור המקור והתזמון הקודמים',done:'התזמון נשמר בחומר הזה.',restored:'המקור הקודם שוחזר.',
      unmatched:'שורות ללא תזמון מאומת ({n}): {list}.',words:'הפעלה לפי שורה בלבד; תזמון המילים לא אומת ({n}): {list}.',
      TEXT_MISMATCH:'הטקסט שונה',INTERVAL_INVALID:'טווח לא תקין',INTERVAL_OUT_OF_ORDER:'סדר שגוי',MISSING:'השורה אינה בקובץ',
      invalid:'טעינת התזמון נכשלה. בדקו את פורמט הקובץ, הסרטון והשורות.',wrong:'הקובץ או הקישור שייכים לסרטון אחר.',offset:'בדקו את ההיסט. לשחזור חלקי השאירו את ההיסט הקודם.',stale:'החומר או המקור השתנו. פתחו מחדש את החלון.'}
  };
  // A device-local viewing preference, not acquisition provenance or learner state.
  const choices=new Map();
  function preferredSource(id){
    if(id==null)return null;
    const key=String(id);
    if(choices.has(key))return choices.get(key);
    try{const value=localStorage.getItem('lp.playback-source.v1:'+key);return value==='local'||value==='youtube'?value:null;}catch(_){return null;}
  }
  function selectSource(id,value){
    if(id==null)return;
    choices.set(String(id),value);
    try{localStorage.setItem('lp.playback-source.v1:'+String(id),value);}catch(_){}
  }
  window.addEventListener('storage',event=>{if(event.key?.startsWith('lp.playback-source.v1:'))choices.delete(event.key.slice('lp.playback-source.v1:'.length));});
  const playerText={
    ru:{youtube:'YouTube-видео',local:'Локальный файл',sourceGroup:'Источник воспроизведения',pending:'YouTube · нет пригодных таймкодов. Откройте «Восстановить синхронизацию»: загрузите проверенные субтитры или исправьте разметку.',changed:'YouTube · строки или тайминги изменились. Проверьте синхронизацию заново.',ready:'YouTube · воспроизведение по таймкодам таблицы',denied:'YouTube запретил встраивание этого ролика. Проверьте источник видео или выберите локальный файл.',failed:'YouTube недоступен. Нажмите «YouTube-видео» ещё раз или выберите локальный файл.',blocked:'Нажмите ▶ в самом плеере YouTube.',savedReady:'Привязка сохранена. Синхронизация включена.',savedLocal:'YouTube отвязан. Доступен исходный локальный файл.'},
    en:{youtube:'YouTube video',local:'Local file',sourceGroup:'Playback source',pending:'YouTube · no usable timestamps. Open Restore synchronization to load verified subtitles or correct timing.',changed:'YouTube · rows or timing changed. Check synchronization again.',ready:'YouTube · playback using table timestamps',denied:'YouTube does not allow this video to be embedded. Check Video source or use the local file.',failed:'YouTube is unavailable. Select YouTube video again or use the local file.',blocked:'Press ▶ in the YouTube player.',savedReady:'Video source saved. Synchronization enabled.',savedLocal:'YouTube detached. The original local file is available.'},
    he:{youtube:'סרטון YouTube',local:'קובץ מקומי',sourceGroup:'מקור ההפעלה',pending:'YouTube · אין חותמות זמן תקינות. פתחו שחזור סנכרון לטעינת כתוביות בדוקות או לתיקון תזמון.',changed:'YouTube · השורות או התזמון השתנו. בדקו שוב את הסנכרון.',ready:'YouTube · הפעלה לפי חותמות הזמן בטבלה',denied:'YouTube אינו מאפשר להטמיע את הסרטון. בדקו את מקור הסרטון או בחרו בקובץ המקומי.',failed:'YouTube אינו זמין. בחרו שוב בסרטון YouTube או בקובץ המקומי.',blocked:'לחצו על ▶ בנגן YouTube.',savedReady:'מקור הסרטון נשמר. הסנכרון מופעל.',savedLocal:'YouTube נותק. הקובץ המקומי המקורי זמין.'}
  };
  const clockNotes={
    ru:'YouTube · таймкоды распознавания не прошли проверку. Видео и таблица сохранены; повторение строк отключено. Нужна проверенная разметка времени. Изменение ссылки или смещения не восстановит отсутствующие метки.',
    en:'YouTube · recognition timestamps failed validation. Video and table are saved; row replay is disabled. Verified timestamps are needed. Changing the link or offset cannot restore missing timestamps.',
    he:'YouTube · חותמות הזמן של התמלול לא עברו בדיקה. הסרטון והטבלה נשמרו; הפעלת שורות מושבתת. נדרשות חותמות זמן בדוקות. שינוי הקישור או ההיסט לא ישחזר זמנים חסרים.'
  };
  // Working synchronization is silent on the study screen; only a problem earns a line.
  function playbackNote(audio){const t=playerText[locale()];if(audio.playbackReason==='ASR_CLOCK_UNVERIFIED')return clockNotes[locale()];return audio.playbackReason?(audio.playbackReason==='PLAYBACK_TIMING_CHANGED'?t.changed:t.pending):'';}
  const subtitleTimingNotes={
    ru:{unverified:'Тайминг из субтитров; по звуку не проверен.',aligned:'Тайминг проверен по активности речи в контрольных участках.',corrected:'Автоматически применён проверенный общий сдвиг.',needs_review:'Есть признаки сдвига или дрейфа. Исходные интервалы сохранены.',manual_changes:'Есть ручные поправки. Остальные интервалы отдельно не проверялись.'},
    en:{unverified:'Subtitle timing has not been checked against the audio.',aligned:'Timing checked against speech activity in sampled sections.',corrected:'A verified global offset was applied automatically.',needs_review:'Possible offset or drift detected. Original intervals retained.',manual_changes:'Manual timing edits exist. Other intervals have not been checked separately.'},
    he:{unverified:'התזמון נלקח מהכתוביות ולא נבדק מול השמע.',aligned:'התזמון נבדק מול פעילות דיבור בקטעים שנדגמו.',corrected:'היסט כללי שנבדק הוחל אוטומטית.',needs_review:'זוהה חשד להיסט או לסחיפה. הזמנים המקוריים נשמרו.',manual_changes:'יש תיקוני תזמון ידניים. שאר הקטעים לא נבדקו בנפרד.'}
  };
  async function showSubtitleTiming(bar,actions,id){
    if(!window.SubtitleTimingStatus||!window.StudioMediaPackage)return;
    try{
      const state=await SubtitleTimingStatus.forText(await StudioMediaPackage.browserRepository(),id);
      if(!state||bar.querySelector('.playback-source-actions')!==actions)return;
      const note=document.createElement('p');note.dataset.subtitleTimingStatus=state.status;
      note.style.cssText='flex-basis:100%;margin:4px 0;overflow-wrap:anywhere';
      note.textContent=subtitleTimingNotes[locale()][state.status]||subtitleTimingNotes[locale()].unverified;
      actions.append(note);
    }catch(_){/* A status lookup must not interrupt playback. */}
  }
  function playerError(node,error){if(!node)return;node.dataset.youtubeError=String(error.ytCode || error || '');node.textContent=[101,150].includes(Number(error.ytCode || error))?playerText[locale()].denied:playerText[locale()].failed;}
  function watchPlayer(adapter,node,audio){adapter.addEventListener('error',e=>playerError(node,e));adapter.addEventListener('blocked',()=>{node.textContent=playerText[locale()].blocked;});adapter.addEventListener('play',()=>{delete node.dataset.youtubeError;node.textContent=playbackNote(audio);});}
  async function replayRow(index,node,stillActive,toRow){
    const result=await StudioMediaKaraoke.playSegment(index,toRow);
    if(stillActive && !stillActive())return;
    if(result && !result.ok && result.reason!=='YT_SEEK_CANCELLED')playerError(node,{ytCode:result.reason});
  }
  function playerActions(bar,options){
    if(!bar)return;
    // options.host moves the source controls off the study screen (the Room keeps them in «Аа»).
    const host=options.host || bar;let actions=host.querySelector('.playback-source-actions');if(actions)actions.remove();
    if(!options.id)return;
    actions=document.createElement('div');actions.className='study-source-actions playback-source-actions';
    function button(parent,caption,fn,key,pressed){const b=document.createElement('button');b.type='button';b.textContent=caption;b.className='btn-secondary';b.dataset.playbackLabel=key;if(pressed!=null){b.dataset.playbackSource=key;b.setAttribute('aria-pressed',String(pressed));}if(fn)b.onclick=fn;parent.append(b);return b;}
    const youtubeSelected=!!(options.audio && options.audio.playbackKind==='youtube');
    const hasYoutube=youtubeSelected || typeof options.onYoutube==='function';
    const switcher=document.createElement('div');switcher.className='playback-source-switcher';switcher.setAttribute('role','group');switcher.dataset.playbackGroupLabel='sourceGroup';switcher.setAttribute('aria-label',playerText[locale()].sourceGroup);
    if(options.local)button(switcher,playerText[locale()].local,youtubeSelected?options.onLocal:null,'local',!youtubeSelected);
    if(hasYoutube)button(switcher,playerText[locale()].youtube,options.onYoutube,'youtube',youtubeSelected);
    if(switcher.childElementCount){
      actions.append(switcher);
      const media=options.host?null:bar.querySelector('[id$="MediaLocalStage"],[id$="MediaYtMount"]');
      host.insertBefore(actions,media || null);
    }
    const note=bar.querySelector('[id$="BarNote"]');
    if(note){delete note.dataset.youtubeError;if(options.audio && options.audio.playbackKind==='youtube')note.dataset.playbackReason=options.audio.playbackReason || '';else delete note.dataset.playbackReason;}
    if(options.audio && options.audio.playbackKind==='youtube' && options.audio.playbackReason){
      button(actions,label('source'),()=>manage(options.id),'source');
      if(window.StudyTimingRepair)button(actions,{ru:'Восстановить синхронизацию',en:'Restore synchronization',he:'שחזור סנכרון'}[locale()],()=>StudyTimingRepair.open(options.id),'repairTiming');
    }
    if(options.local&&!youtubeSelected&&window.StudyTimingRepair){
      button(actions,{ru:'Восстановить синхронизацию',en:'Restore synchronization',he:'שחזור סנכרון'}[locale()],()=>StudyTimingRepair.open(options.id),'repairTiming');
    }
    if(options.local&&!youtubeSelected)showSubtitleTiming(host,actions,options.id);
  }
  function compatibleShell(){
    const url=new URL(location.href);url.pathname=url.pathname.includes('library')?'/study-library.html':'/study-studio.html';
    if(typeof window.v3NavAwayWithDbClose==='function')return window.v3NavAwayWithDbClose(url.pathname+url.search+url.hash);
    location.assign(url.href);
  }
  function pauseEmbeddedVideo(){const player=window.StudioMediaKaraoke && StudioMediaKaraoke.getAudioEl();if(player && player.isYouTube)StudioMediaKaraoke.pause();}
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')pauseEmbeddedVideo();});
  window.addEventListener('pagehide',pauseEmbeddedVideo);
  document.addEventListener('i18n:changed',()=>{
    document.querySelectorAll('[data-subtitle-timing-status]').forEach(node=>{node.textContent=subtitleTimingNotes[locale()][node.dataset.subtitleTimingStatus]||subtitleTimingNotes[locale()].unverified;});
    document.querySelectorAll('[data-playback-label]').forEach(node=>{const key=node.dataset.playbackLabel;node.textContent=key==='source'?label(key):key==='repairTiming'?{ru:'Восстановить синхронизацию',en:'Restore synchronization',he:'שחזור סנכרון'}[locale()]:playerText[locale()][key];});
    document.querySelectorAll('[data-playback-group-label]').forEach(node=>node.setAttribute('aria-label',playerText[locale()][node.dataset.playbackGroupLabel]));
    document.querySelectorAll('[data-playback-reason]').forEach(node=>{if(!node.dataset.youtubeError)node.textContent=playbackNote({playbackReason:node.dataset.playbackReason || null});});
  });
  async function db(){
    const ldb=window.__localDB || (typeof window.ensureLocalDB==='function'?await window.ensureLocalDB():await import('/db/local-db.js?v=1086'));
    // Cached tables can paint before the database worker finishes initialization.
    // The module reference alone is not a readiness signal.
    if(typeof ldb.initLocalDB==='function')await ldb.initLocalDB();
    return ldb;
  }
  async function context(id){
    const ldb=await db(), card=await ldb.getTextById(String(id));if(!card)throw new Error('PLAYBACK_TEXT_MISSING');
    const sentences=await ldb.getSentences(String(id));
    const rows=sentences.map(row=>({...row,he:row.he || row.he_plain || '',ru:row.ru || '',tr:row.tr || row.translit || ''}));
    let audio=MediaHost.passportFromTextRow(card);if(audio)MediaHost.restoreForRows(audio,rows);
    if(window.StudioMediaPackage)try{
      // Source inspection is read-only: activation emits workspace events and replaces
      // the active player's passport, including while a source switch is in flight.
      const repo=StudioMediaPackage.browserRepository(),binding=await repo.getTextBinding(String(id));
      if(binding){
        const revision=await repo.getRevision(binding.revision_id),media=await repo.getPackage(binding.package_id);
        const exact=revision&&media?StudioMediaPackage.buildExactBindingPassport(revision,binding,media):null;
        audio=MediaHost.pickExactBindingPassport(audio,exact,rows.length);
      }
    }catch(_){}
    if(audio)MediaHost.restoreForRows(audio,rows);
    const record=PlaybackSource.fromText(card,audio);
    return {ldb,card,rows,audio,record,basis:await PlaybackSource.timingBasis(audio,rows)};
  }
  function returnPath(id){const raw=JSON.stringify({v:1,type:'text',id:String(id)});const bytes=new TextEncoder().encode(raw);const encoded=btoa(Array.from(bytes,b=>String.fromCharCode(b)).join('')).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');return '/index.html?room=1#/t/'+encoded;}
  async function launch(ctx,record,preview,target){
    const source=preview?ctx.audio:await PlaybackSource.guardAssistantTiming(ctx.card,ctx.rows,ctx.audio,record);
    const view=await PlaybackSource.youtubeView(source,ctx.rows,record);
    if(!view.video)throw new Error('PLAYBACK_SOURCE_MISSING');
    // Preview uses a temporary assertion solely to audition the proposed mapping. No DB write.
    const token=await StudyVideoTransfer.put({schema:1,title:ctx.card.title,video_id:view.video.videoId,locale:locale(),return_path:returnPath(ctx.card.id),
      reason:preview?'PREVIEW':view.reason,rows:ctx.rows.map(row=>({he:row.he_niqqud || row.he,ru:row.ru,tr:row.tr})),entries:view.entries});
    try{if(window.v3StopRowAudio)window.v3StopRowAudio();if(window.StudioMediaKaraoke)StudioMediaKaraoke.stop();}catch(_){}
    (target || window).location.assign('/study-video.html#'+token);
  }
  async function open(id){const ctx=await context(id);if(!ctx.record || !PlaybackSource.selected(ctx.record).source)return manage(id);if(window.StudyVideoInlineOpen)return window.StudyVideoInlineOpen(id);return launch(ctx,ctx.record,false);}
  function canImportAssistantTiming(ctx){
    const meta=PlaybackSource.parseMeta(ctx.card.source_meta_json);
    return !!window.RowWordTiming?.importPersonalTiming && PlaybackSource.assistantEligible(ctx.card,meta) &&
      !meta.source?.media_package_ref&&!meta.source?.audio?.media&&!ctx.audio?.media;
  }
  async function mountAssistantTiming(ctx,dialog,url,offset,status,focus){
    const t=importText[locale()], ui=text[locale()], section=document.createElement('details');
    section.dataset.section='assistant-video-timing';section.open=!!focus;
    const element=(tag,value)=>{const n=document.createElement(tag);if(value)n.textContent=value;return n;};
    section.append(element('summary',t.title));
    const field=element('label',t.file),file=element('input');file.type='file';file.accept='.srt,.vtt,.json';field.append(file);section.append(field);
    const coverage=element('p'),issues=element('div'),preview=element('pre');preview.style.cssText='max-height:160px;overflow:auto;white-space:pre-wrap';
    issues.dataset.section='assistant-timing-issues';
    const confirm=element('input');confirm.type='checkbox';
    const confirmLabel=element('label',t.confirm);confirmLabel.prepend(confirm);
    const actions=element('div');actions.className='study-source-actions';
    section.append(coverage,issues,preview,confirmLabel,actions);dialog.append(section);
    let proposal=null,ready=false,busy=false;
    const canon=PlaybackSource.parseMeta(ctx.card.source_meta_json);const repo=PlaybackSource.createRepository(ctx.ldb);
    const rowsSql='SELECT order_index,he_plain,he_niqqud FROM sentences WHERE text_id=? ORDER BY order_index';
    const rowKey=rows=>JSON.stringify(rows.map(r=>[r.order_index,r.he_plain,r.he_niqqud]));
    const rawRows=await ctx.ldb.dbQuery(rowsSql,[String(ctx.card.id)]);
    if(rawRows.length!==ctx.rows.length || rawRows.some((r,i)=>r.he_plain!==(ctx.rows[i].he_plain ?? ctx.rows[i].he))) {section.remove();return;}
    const expected={sourceMeta:ctx.card.source_meta_json??null,textKey:ctx.card.text_key,record:ctx.record,rowKey:rowKey(rawRows)};
    const invalid=e=>{const code=e.code||e.message;status.dataset.code=code;status.textContent=/OFFSET/.test(code)?t.offset:/WRONG_VIDEO|VIDEO_MISMATCH/.test(code)?t.wrong:/STALE|ROWS_CHANGED/.test(code)?t.stale:t.invalid;};
    const change=async fn=>{if(busy)return;busy=true;render();try{await fn();}catch(e){invalid(e);}finally{busy=false;render();}};
    const button=(caption,fn)=>{const b=element('button',caption);b.type='button';b.onclick=()=>change(fn);actions.append(b);return b;};
    const play=button(ui.preview,async()=>{
      if(!proposal||PlaybackSource.parseVideoId(url.value)!==proposal.video_id)throw Error('ASSISTANT_VIDEO_MISMATCH');
      const target=window.open('about:blank','_blank');if(!target)throw Error('PLAYBACK_POPUP_BLOCKED');target.opener=null;
      try{
        const source=PlaybackSource.append(null,{url:PlaybackSource.canonicalUrl(proposal.video_id),offset_ms:proposal.offset_ms},{basis_sha256:proposal.basis_sha256});
        await launch({...ctx,audio:{timing:{entries:proposal.entries}}},source,true,target);ready=true;
      }catch(error){target.close();throw error;}
    });
    const save=button(ui.save,async()=>{
      if(!proposal||!ready||!confirm.checked)throw Error('ASSISTANT_VIDEO_REVIEW_REQUIRED');
      if(PlaybackSource.parseVideoId(url.value)!==proposal.video_id)throw Error('ASSISTANT_VIDEO_MISMATCH');
      await repo.saveAssistantTiming(ctx.card.id,expected,{...proposal,start_seconds:PlaybackSource.parseStartSeconds(url.value,{strict:true})});
      status.textContent=t.done;section.remove();
      window.dispatchEvent(new CustomEvent('playback-source-changed',{detail:{textId:String(ctx.card.id)}}));
    });
    const rollback=button(t.rollback,async()=>{
      await repo.rollbackAssistantTiming(ctx.card.id,expected);status.textContent=t.restored;section.remove();
      window.dispatchEvent(new CustomEvent('playback-source-changed',{detail:{textId:String(ctx.card.id)}}));
    });
    rollback.hidden=!canon.assistant_video_timing?.previous || canon.assistant_video_timing.playback_revision!==canon.playback_source?.revision;
    function render(){
      file.disabled=busy;play.disabled=busy||!proposal;save.disabled=busy||!ready||!proposal||!confirm.checked;rollback.disabled=busy;
      confirm.disabled=!ready||busy;preview.hidden=!proposal;
    }
    function reset(){proposal=null;ready=false;confirm.checked=false;preview.textContent='';coverage.textContent='';issues.replaceChildren();delete status.dataset.code;status.textContent='';render();}
    function listIssues(key,rows,describe){
      if(!rows.length)return;
      const max=16,list=rows.slice(0,max).map(describe).join(', ')+(rows.length>max?' …':'');
      issues.append(element('p',t[key].replace('{n}',String(rows.length)).replace('{list}',list)));
    }
    url.addEventListener('input',reset);offset.addEventListener('input',reset);confirm.addEventListener('change',render);
    file.onchange=()=>change(async()=>{
      reset();const selected=file.files?.[0];if(!selected)return;
      if(selected.size>5*1024*1024)throw Error('ASSISTANT_VIDEO_FILE_TOO_LARGE');
      const format=selected.name.toLowerCase().split('.').pop(), videoId=PlaybackSource.parseVideoId(url.value);
      if(!videoId)throw Error('PLAYBACK_SOURCE_INVALID');
      PlaybackSource.parseStartSeconds(url.value,{strict:true});
      const offsetMs=Math.round(Number(offset.value)*1000);
      if(!offset.checkValidity()||!Number.isSafeInteger(offsetMs))throw Error('PLAYBACK_OFFSET_INVALID');
      if(!['srt','vtt','json'].includes(format))throw Error('ASSISTANT_VIDEO_FILE_FORMAT');
      const raw=window.SubtitleTextDecode?(await SubtitleTextDecode.readSubtitleFile(selected)).text:await selected.text();
      const imported=await RowWordTiming.importPersonalTiming({format,raw,videoId,rows:ctx.rows,offsetSeconds:offsetMs/1000,
        parseSubtitles:window.MediaPackageCore?.parseSubtitles});
      listIssues('unmatched',imported.unmatchedRows||[],r=>String(r.line)+(t[r.reason]?' ('+t[r.reason]+')':''));
      listIssues('words',imported.wordFallbackRows||[],String);
      coverage.textContent=t.coverage.replace('{n}',String(imported.matchedRows ?? imported.entries.length))
        .replace('{total}',String(ctx.rows.length)).replace('{words}',String(imported.matchedWords??0));
      if (!imported.entries.length) return;
      const candidate=await PlaybackSource.prepareAssistantTiming(ctx.card,ctx.rows,ctx.audio,ctx.record,videoId,imported,RowWordTiming,offsetMs);
      if(PlaybackSource.parseVideoId(url.value)!==videoId||Math.round(Number(offset.value)*1000)!==offsetMs)
        throw Error('PLAYBACK_SOURCE_STALE');
      proposal=candidate;
      const at=s=>(Math.round(s*1000)+proposal.offset_ms)/1000;
      preview.textContent=proposal.entries.map(e=>String(e.o+1)+'. '+at(e.t)+'–'+at(e.end)+'  '+ctx.rows[e.o].he).join('\n');
    });
    render();if(focus)file.focus();
  }
  async function manage(id,options={}){
    const ctx=await context(id), t=text[locale()], oldFocus=document.activeElement;
    const dialog=document.createElement('dialog');dialog.className='study-source-dialog';dialog.setAttribute('aria-label',t.source);
    const h=document.createElement('h2');h.textContent=t.source;dialog.append(h);
    const status=document.createElement('p');status.setAttribute('role','status');
    function field(caption,input){const wrap=document.createElement('label');wrap.textContent=caption;wrap.append(input);dialog.append(wrap);}
    const url=document.createElement('input');url.type='url';url.dir='ltr';url.placeholder='https://www.youtube.com/watch?v=…';
    const offset=document.createElement('input');offset.type='number';offset.step='.001';offset.min='-10800';offset.max='10800';offset.value='0';
    const current=ctx.record?PlaybackSource.selected(ctx.record):null;
    if(current && current.source){url.value=PlaybackSource.sourceShareUrl(PlaybackSource.parseMeta(ctx.card.source_meta_json),current);offset.value=String(current.offset_ms/1000);}
    field(t.url,url);field(t.offset,offset);
    if(current?.source) {
      const original=document.createElement('a');
      original.textContent={ru:'Открыть оригинал на YouTube',en:'Open the original on YouTube',he:'פתיחת המקור ב-YouTube'}[locale()];
      original.href=url.value;original.target='_blank';original.rel='noopener noreferrer';dialog.append(original);
    }
    const note=document.createElement('p');note.textContent=ctx.basis?t.note:t.noTiming;dialog.append(note);
    // O-102: a material without media can take its own video or audio here.
    if(window.RoomMediaAttach)RoomMediaAttach.mount(dialog,String(id)).catch(()=>{});
    const actions=document.createElement('div');actions.className='study-source-actions';dialog.append(actions,status);
    const input=()=>({url:url.value,offset_ms:Math.round(Number(offset.value)*1000)});
    const published=PlaybackSource.isPublished(PlaybackSource.parseMeta(ctx.card.source_meta_json));
    function button(caption,action){const b=document.createElement('button');b.type='button';b.textContent=caption;b.onclick=async()=>{b.disabled=true;try{await action();}catch(error){status.textContent=t.error;status.dataset.code=error.code || error.message;}finally{b.disabled=false;}};actions.append(b);return b;}
    button(t.preview,async()=>{
      const target=window.open('about:blank','_blank');
      if(!target)throw new Error('PLAYBACK_POPUP_BLOCKED');
      target.opener=null;
      try{const proposal=PlaybackSource.append(null,input(),{basis_sha256:ctx.basis});await launch(ctx,proposal,true,target);}
      catch(error){target.close();throw error;}
    });
    const repo=PlaybackSource.createRepository(ctx.ldb);
    async function save(remove){
      const fresh=await context(id);
      if(fresh.basis!==ctx.basis)throw new Error('PLAYBACK_TIMING_CHANGED');
      const receipt=PlaybackSource.parseMeta(fresh.card.source_meta_json).assistant_video_timing;
      if(!remove&&receipt?.current&&PlaybackSource.parseVideoId(url.value)!==receipt.current.video_id)throw Error('ASSISTANT_VIDEO_MISMATCH');
      ctx.record=await repo.save(id,remove?{remove:true}:input(),{expected_revision:ctx.explicitRevision,basis_sha256:ctx.basis});
      ctx.explicitRevision=ctx.record.revision;
      const view=remove?null:await PlaybackSource.youtubeView(fresh.audio,fresh.rows,ctx.record);
      status.textContent=remove?playerText[locale()].savedLocal:view.reason?playbackNote({playbackReason:view.reason}):playerText[locale()].savedReady;renderHistory();
      window.dispatchEvent(new CustomEvent('playback-source-changed',{detail:{textId:String(id)}}));
    }
    const explicit=PlaybackSource.parseMeta(ctx.card.source_meta_json).playback_source;ctx.explicitRevision=explicit?explicit.revision:0;
    if(!published){button(t.save,()=>save(false));button(t.detach,()=>save(true));}else{url.readOnly=true;offset.readOnly=true;status.textContent=t.readOnly;}
    if(!published&&window.StudyTimingRepair&&!canImportAssistantTiming(ctx))button({ru:'Восстановить синхронизацию',en:'Restore synchronization',he:'שחזור סנכרון'}[locale()],()=>StudyTimingRepair.open(id));
    button(t.close,()=>dialog.close());
    const history=document.createElement('details'), summary=document.createElement('summary'), list=document.createElement('ol');summary.textContent=t.history;history.append(summary,list);dialog.append(history);
    function renderHistory(){list.replaceChildren();if(ctx.record)ctx.record.history.forEach(entry=>{const li=document.createElement('li');li.textContent=(entry.source?entry.source.url:t.replaced)+' · '+entry.offset_ms/1000+' s';list.append(li);});}renderHistory();
    dialog.addEventListener('close',()=>{dialog.remove();if(oldFocus && oldFocus.isConnected)oldFocus.focus();});document.body.append(dialog);dialog.showModal();url.focus();
    if(canImportAssistantTiming(ctx))await mountAssistantTiming(ctx,dialog,url,offset,status,options.focusTiming).catch(error=>{status.textContent=t.error;status.dataset.code=error.code||error.message;});
  }
  window.StudyVideoSourceUI={open,manage,context,launch,label,playbackNote,playerError,watchPlayer,replayRow,playerActions,compatibleShell,preferredSource,selectSource,canImportAssistantTiming};
})();
