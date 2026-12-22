
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LpLessonRevisions = api;
})(globalThis, function () {
  'use strict';
  const BASE = '/api/media-queue/lesson-revisions', PAGE = 30;
  const BLOCKED = new Set(['withdrawn','deleted','owner_deleted','archived','cancelled','canceled','removed','terminal']);
  const hex = x => typeof x==='string' && /^[0-9a-f]{64}$/.test(x);
  const rowObject = x => !!x && typeof x==='object' && !Array.isArray(x);
  const KINDS = new Set(['retained','changed','added','removed']);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, x => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
  const labels = {
    ru:{title:'Редакции уроков',back:'Назад к очереди',refresh:'Обновить',choose:'Выберите урок',target:'Редактор',pick:'Выберите редактора',start:'Создать черновик',publish:'Опубликовать редакцию',reject:'Отклонить черновик',rollback:'Вернуть предыдущую редакцию',view:'Сравнить',previous:'Было',next:'Стало',more:'Показать ещё строки',loading:'Загрузка…',empty:'Доступных уроков и редакций нет.',notice:'Открытые уроки остаются доступны по той же ссылке. Черновик не виден читателям. Удалённые уроки восстановить здесь нельзя.',precheck:'Подтверждаю, что это действующий обычный учебный материал, допустимый для редактирования.',approval:'Я проверил(а) показанную редакцию и подтверждаю допустимость её содержимого для публикации.',rejectAsk:'Отклонить эту редакцию? Опубликованный урок не изменится.',publishAsk:'Опубликовать проверенную редакцию без смены ссылки на урок?',rollbackAsk:'Вернуть показанную предыдущую редакцию без смены ссылки на урок?',retained:'Без изменений',changed:'Изменено',added:'Добавлено',removed:'Удалено',source:'Открыть действующий урок',incomplete:'Просмотрите все страницы сравнения, прежде чем подтвердить публикацию.',stale:'Редакция изменилась. Откройте сравнение заново.',missing:'Сравнение недоступно.',success:'Готово. Список обновлён.',id:'Идентификатор урока',rollbackView:'Сравнить для отката',seen:'Показано строк',noValue:'—',state:'Состояние',published:'Опубликовано',draft:'Черновик',editing:'Редактор готовит черновик',preview:'Готово к проверке',pending:'Ожидает решения',ready:'Готово к проверке',rejected:'Отклонено',rolled_back:'Возвращена предыдущая редакция'},
    en:{title:'Lesson revisions',back:'Back to queue',refresh:'Refresh',choose:'Select a lesson',target:'Editor',pick:'Select an editor',start:'Create draft',publish:'Publish revision',reject:'Reject draft',rollback:'Restore previous edition',view:'Compare',previous:'Before',next:'After',more:'Show more rows',loading:'Loading…',empty:'No available lessons or revisions.',notice:'Published lessons keep the same link. Drafts are not visible to readers. Deleted lessons cannot be restored here.',precheck:'I confirm that this active, ordinary study material is eligible for editing.',approval:'I reviewed the edition shown and confirm its content is eligible for publication.',rejectAsk:'Reject this revision? The published lesson will not change.',publishAsk:'Publish this reviewed edition without changing the lesson link?',rollbackAsk:'Restore the displayed previous edition without changing the lesson link?',retained:'Unchanged',changed:'Changed',added:'Added',removed:'Removed',source:'Open live lesson',incomplete:'Review every page of the comparison before approving publication.',stale:'The revision changed. Open the comparison again.',missing:'Comparison unavailable.',success:'Done. The list is updated.',id:'Lesson ID',rollbackView:'Compare for rollback',seen:'Rows displayed',noValue:'—',state:'Status',published:'Published',draft:'Draft',editing:'Editor is preparing a draft',preview:'Ready for review',pending:'Awaiting decision',ready:'Ready for review',rejected:'Rejected',rolled_back:'Previous edition restored'},
    he:{title:'גרסאות שיעור',back:'חזרה לתור',refresh:'רענון',choose:'בחירת שיעור',target:'עורך',pick:'בחירת עורך',start:'יצירת טיוטה',publish:'פרסום גרסה',reject:'דחיית טיוטה',rollback:'החזרת הגרסה הקודמת',view:'השוואה',previous:'לפני',next:'אחרי',more:'הצגת שורות נוספות',loading:'טוען…',empty:'אין שיעורים או גרסאות זמינים.',notice:'הקישור לשיעור שפורסם נשאר ללא שינוי. הטיוטה אינה גלויה לקוראים. אי אפשר לשחזר כאן שיעור שנמחק.',precheck:'אני מאשר/ת שזהו חומר לימוד פעיל ורגיל שמותר לערוך.',approval:'בדקתי את הגרסה המוצגת ואני מאשר/ת שתוכנה מותר לפרסום.',rejectAsk:'לדחות את הגרסה? השיעור שפורסם לא ישתנה.',publishAsk:'לפרסם את הגרסה שנבדקה בלי לשנות את הקישור לשיעור?',rollbackAsk:'להחזיר את הגרסה המוצגת בלי לשנות את הקישור לשיעור?',retained:'ללא שינוי',changed:'שונה',added:'נוסף',removed:'הוסר',source:'פתיחת השיעור שפורסם',incomplete:'יש לבדוק את כל עמודי ההשוואה לפני אישור הפרסום.',stale:'הגרסה השתנתה. יש לפתוח מחדש את ההשוואה.',missing:'ההשוואה אינה זמינה.',success:'בוצע. הרשימה עודכנה.',id:'מזהה שיעור',rollbackView:'השוואה לפני החזרה',seen:'שורות שהוצגו',noValue:'—',state:'מצב',published:'פורסם',draft:'טיוטה',editing:'העורך מכין טיוטה',preview:'מוכן לבדיקה',pending:'ממתין להחלטה',ready:'מוכן לבדיקה',rejected:'נדחה',rolled_back:'הגרסה הקודמת הוחזרה'}
  };
  function label(lang,key){return labels[lang]?.[key] || labels.ru[key] || key;}
  const fields={
    he_plain:['Иврит','Hebrew','עברית','rtl'],hebrew_plain:['Иврит','Hebrew','עברית','rtl'], he:['Иврит','Hebrew','עברית','rtl'],
    he_niqqud:['Огласовки','Vowel marks','ניקוד','rtl'],hebrew_niqqud:['Огласовки','Vowel marks','ניקוד','rtl'],niqqud:['Огласовки','Vowel marks','ניקוד','rtl'],
    translit:['Транслит','Transliteration','תעתיק','ltr'],translit_ru:['Кириллический транслит','Cyrillic transliteration','תעתיק לקירילית','ltr'],
    ru:['Русский перевод','Russian translation','תרגום לרוסית','ltr'],russian:['Русский перевод','Russian translation','תרגום לרוסית','ltr'],
    en:['Английский перевод','English translation','תרגום לאנגלית','ltr'],english:['Английский перевод','English translation','תרגום לאנגלית','ltr'],
    glosses:['В контексте (ИИ)','AI context','בהקשר (בינה מלאכותית)','auto'],word_gloss_ai:['В контексте (ИИ)','AI context','בהקשר (בינה מלאכותית)','auto'],mwe:['Выражения','Expressions','ביטויים','auto'],
    timing:['Тайминг строки','Line timing','תזמון שורה','ltr'],words:['Тайминг слов','Word timing','תזמון מילים','auto'],word_timing:['Тайминг слов','Word timing','תזמון מילים','auto'],
    start_ms:['Начало, мс','Start, ms','התחלה, אלפיות שנייה','ltr'],end_ms:['Конец, мс','End, ms','סוף, אלפיות שנייה','ltr']
  };
  function safeLink(url) {
    if (typeof url !== 'string' || !url.startsWith('/library.html?')) return null;
    try {
      const u=new URL(url,'https://local.invalid');
      return u.origin==='https://local.invalid' && u.pathname==='/library.html' &&
        !!u.searchParams.get('public_corpus') && !!u.searchParams.get('public_work') ? u.pathname+u.search+u.hash : null;
    } catch (_) { return null; }
  }
  function active(item) {
    return item && ![item.state,item.status,item.job_status,item.work_status].some(v=>BLOCKED.has(String(v||'').toLowerCase())) &&
      !item.deleted_at && !item.withdrawn_at && !!safeLink(item.public_url);
  }
  function canonical(value){
    if(Array.isArray(value))return value.map(canonical);
    if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
    return value;
  }
  function fieldTitle(key,lang) { return fields[key]?.[{ru:0,en:1,he:2}[lang] ?? 0] || key; }
  function valueHtml(value,dir,lang){
    if(value==null)return '<span>'+esc(label(lang,'noValue'))+'</span>';
    if(typeof value==='object')return '<pre dir="'+dir+'" style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(JSON.stringify(canonical(value),null,2))+'</pre>';
    return '<span dir="'+dir+'" style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(value)+'</span>';
  }
  function diffHtml(rows,lang='ru') {
    return rows.map((item,index)=>{
      if(!KINDS.has(item?.kind))return '';
      const before=item.old, after=item.new, keys=Array.from(new Set([...Object.keys(before||{}),...Object.keys(after||{})]));
      keys.sort((a,b)=>((fields[a]?Object.keys(fields).indexOf(a):999)-(fields[b]?Object.keys(fields).indexOf(b):999))||a.localeCompare(b));
      const iBefore=before?.order_index, iAfter=after?.order_index;
      const identity=item.row_id ?? before?.row_id ?? after?.row_id ??
        ([iBefore,iAfter].some(Number.isInteger) ? (Number.isInteger(iBefore)?iBefore+1:'—')+' → '+(Number.isInteger(iAfter)?iAfter+1:'—') :
          item.old_index ?? item.new_index ?? index+1);
      const d=keys.map(key=>{
        const dir=fields[key]?.[3]||'auto';
        const same=JSON.stringify(canonical(before?.[key]))===JSON.stringify(canonical(after?.[key]));
        return '<section><h5>'+esc(fieldTitle(key,lang))+'</h5><div class="ml-actions">'+
          '<div><b>'+esc(label(lang,'previous'))+'</b>: '+valueHtml(before?.[key],dir,lang)+'</div>'+
          '<div><b>'+esc(label(lang,'next'))+'</b>: '+valueHtml(after?.[key],dir,lang)+'</div>'+
          '</div>'+(!same?'<small>'+esc(label(lang,item.kind==='retained'?'changed':item.kind))+'</small>':'')+'</section>';
      }).join('');
      return '<details'+(item.kind==='retained'?'':' open')+'><summary>'+esc(label(lang,item.kind))+' · <bdi>'+esc(identity)+'</bdi></summary>'+d+'</details>';
    }).join('');
  }
  function mutation(item, revision, mode, approved, complete){
    if(!active(item))return null;
    if(!item.id || item.id!==revision?.id)return null;
    const p=BASE+'/'+encodeURIComponent(item.id);
    if(mode==='reject' && (item.can_review===true||item.can_reject===true) && hex(revision.draft_hash))return [p+'/reject',{expected_draft_hash:revision.draft_hash}];
    if(!approved||!complete)return null;
    if(mode==='publish'&&item.can_review===true&&[revision.base_hash,revision.draft_hash,revision.preview_hash].every(hex))
      return [p+'/publish',{expected_base_hash:revision.base_hash,expected_draft_hash:revision.draft_hash,expected_preview_hash:revision.preview_hash,approved_content:true}];
    if(mode==='rollback'&&item.can_rollback===true&&[revision.current_hash,revision.rollback_preview_hash].every(hex))
      return [p+'/rollback',{expected_current_hash:revision.current_hash,expected_rollback_preview_hash:revision.rollback_preview_hash,approved_content:true}];
    return null;
  }
  function startRequest(item,target,allowedTargets,approved){
    return active(item)&&item.can_start===true&&approved&&allowedTargets.some(o=>o.id===target)&&hex(item.base_hash)&&item.job_id ?
      [BASE+'/start',{job_id:item.job_id,target,expected_base_hash:item.base_hash,eligible_content:true}] : null;
  }
  function pageState(prior, revision, mode='publish'){
    const diff=mode==='rollback'?revision?.rollback_diff:revision?.diff;
    const pin=mode==='rollback'?revision?.rollback_preview_hash:revision?.preview_hash;
    if(!diff || !Number.isInteger(diff.total) || diff.total<0 || !Number.isInteger(diff.offset) || diff.offset<0 ||
        !Array.isArray(diff.rows) || diff.rows.length>PAGE || !diff.rows.every(row=>KINDS.has(row?.kind) &&
        (row.kind==='added'?row.old===null&&rowObject(row.new):row.kind==='removed'?rowObject(row.old)&&row.new===null:rowObject(row.old)&&rowObject(row.new))))return null;
    if ((prior&&(prior.id!==revision.id||prior.pin!==pin||prior.total!==diff.total||prior.next!==diff.offset||
         prior.base!==revision.base_hash||prior.draft!==revision.draft_hash||prior.current!==revision.current_hash))||
        (!prior&&diff.offset!==0))return null;
    const seen=diff.offset+diff.rows.length;
    if(seen>diff.total||(seen<diff.total&&(!diff.rows.length||diff.next_offset!==seen))||(seen===diff.total&&diff.next_offset!=null))return null;
    return {id:revision.id,pin,base:revision.base_hash,draft:revision.draft_hash,current:revision.current_hash,
      total:diff.total,next:seen===diff.total?null:seen,seen,complete:seen===diff.total,rows:diff.rows};
  }
  async function open(ctx){
    const lang=typeof document==='undefined'?'ru':document.documentElement.lang.split('-')[0];
    const l=key=>esc(label(lang,key)), back=()=>{close();ctx.back();};
    const q=x=>panel.querySelector(x);
    let ended=false, busy=false, readEpoch=0, list=[], targets=[], listNext=null, item=null, revision=null, page=null, mode=null;
    ctx.showDialog(label(lang,'title'),
      '<section data-lpr><p>'+l('notice')+'</p><div class="ml-actions"><button type="button" data-lpr-act="back">'+l('back')+'</button><button type="button" data-lpr-act="refresh">'+l('refresh')+'</button></div><p role="status" data-lpr-status></p><div data-lpr-list></div><div data-lpr-detail></div></section>',
      null,()=>close());
    const panel=ctx.body.querySelector('[data-lpr]');
    function close(){ended=true;readEpoch++;ctx.dialog.removeEventListener?.('close',close);}
    ctx.dialog.addEventListener?.('close',close);
    function status(message){if(!ended)q('[data-lpr-status]').textContent=message;}
    function report(e){if(!ended)status(ctx.errorText(e));}
    const exists=stamp=>!ended&&panel.isConnected&&stamp===readEpoch;
    function button(action,text,index){return '<button type="button" data-lpr-act="'+action+'"'+(index==null?'':' data-index="'+index+'"')+'>'+l(text)+'</button>';}
    function controls(){
      const holder=q('[data-lpr-ctls]');
      if(!holder)return;
      const checked=q('[data-lpr-approved]')?.checked===true;
      const name=mode==='rollback'?'rollback':'publish';
      const btn=q('[data-lpr-act="'+name+'"]');
      if(btn)btn.disabled=busy||!mutation(item,revision,name,checked,page?.complete);
      const start=q('[data-lpr-act="start"]');
      if(start)start.disabled=busy||!startRequest(item,q('[data-lpr-target]')?.value,targets,q('[data-lpr-eligible]')?.checked===true);
    }
    function resetDetail(){
      item=null;revision=null;page=null;mode=null;
      q('[data-lpr-detail]').replaceChildren();
    }
    async function refresh(append=false){
      const stamp=++readEpoch, offset=append?listNext:0;
      if(offset==null)return;
      if(!append)resetDetail();status(label(lang,'loading'));
      try {
        const res=await ctx.api(offset ? BASE+'?offset='+offset : BASE);
        if(!exists(stamp))return;
        const items=(Array.isArray(res.items)?res.items:[]).filter(active);
        const candidates=(Array.isArray(res.candidates)?res.candidates:[]).filter(active)
          .map(row=>({...row,can_start:row.can_start!==false}));
        const combined=[...(append?list:[]),...items,...candidates];
        list=Array.from(new Map(combined.map(x=>[(x.id?'revision:'+x.id:'job:'+x.job_id),x])).values());
        listNext=Number.isSafeInteger(res.next_offset)&&res.next_offset>offset?res.next_offset:null;
        targets=(Array.isArray(res.targets)?res.targets:[]).filter(x=>typeof x?.id==='string'&&x.id);
        q('[data-lpr-list]').innerHTML=(list.length?'<ul class="ml-vq-list">'+list.map((row,i)=>{
          const statusLabel=labels[lang]?.[row.state] || labels.ru[row.state] || row.state || '';
          return '<li><h3 dir="auto">'+esc(row.title||row.workId||row.work_id||row.job_id)+'</h3><p>'+l('id')+': <bdi>'+esc(row.workId||row.work_id||'')+'</bdi> · '+esc(statusLabel)+'</p><div class="ml-actions">'+
            '<a href="'+esc(safeLink(row.public_url))+'" target="_blank" rel="noopener">'+l('source')+'</a>'+
            (row.can_start===true?button('pick','start',i):'')+
            (row.id&&row.can_rollback!==true?button('view','view',i):'')+
            (row.id&&row.can_rollback===true?button('rollback-view','rollbackView',i):'')+
            '</div></li>';
        }).join('')+'</ul>':'<p>'+l('empty')+'</p>')+(listNext==null?'':button('list-more','more'));
        status('');
      } catch(e){if(exists(stamp))report(e);}
    }
    function pick(row){
      readEpoch++;resetDetail();item=row;
      q('[data-lpr-detail]').innerHTML='<section><h3 dir="auto">'+esc(row.title||row.workId||row.work_id)+'</h3><label>'+l('target')+
        '<select data-lpr-target><option value="">'+l('pick')+'</option>'+targets.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name||x.id)+'</option>').join('')+
        '</select></label><p><label><input type="checkbox" data-lpr-eligible> '+l('precheck')+'</label></p><div data-lpr-ctls>'+
        button('start','start')+'</div></section>';
      controls();q('[data-lpr-target]').focus();
    }
    async function compare(row,how,more=false){
      const stamp=++readEpoch, offset=more?page?.next:0;
      if(offset==null)return;
      if(!more){resetDetail();item=row;mode=how;}
      status(label(lang,'loading'));
      try{
        const res=await ctx.api(BASE+'/'+encodeURIComponent(row.id)+'?offset='+offset+'&limit='+PAGE+(how==='rollback'?'&mode=rollback':''));
        if(!exists(stamp))return;
        const rec=res.revision;
        if(!more && rec?.id===row.id && rec.state==='editing' && how==='publish'){
          page=null;revision=rec;
          q('[data-lpr-detail]').innerHTML='<section><h3 dir="auto">'+esc(rec.title||row.title||row.workId||row.work_id)+'</h3>'+
            '<p>'+l('editing')+'</p>'+(rec.summary?'<div>'+valueHtml(rec.summary,'auto',lang)+'</div>':'')+
            (mutation(item,revision,'reject',false,false)?button('reject','reject'):'')+'</section>';
          status('');return;
        }
        const loaded=rec?.id===row.id&&pageState(more?page:null,rec,how);
        if(!loaded){resetDetail();status(label(lang,more?'stale':'missing'));return;}
        page=loaded;revision=rec;
        if(!more){
          q('[data-lpr-detail]').innerHTML='<section><h3 dir="auto">'+esc(rec.title||row.title||row.workId||row.work_id)+'</h3>'+
            (rec.summary?'<div>'+valueHtml(rec.summary,'auto',lang)+'</div>':'')+
            '<p data-lpr-progress aria-live="polite"></p><div data-lpr-diff></div><div data-lpr-ctls></div></section>';
        }
        q('[data-lpr-diff]').insertAdjacentHTML('beforeend',diffHtml(page.rows,lang));
        q('[data-lpr-progress]').textContent=label(lang,'seen')+': '+page.seen+'/'+page.total;
        const holder=q('[data-lpr-ctls]');
        const name=how==='rollback'?'rollback':'publish';
        holder.innerHTML=(!page.complete?button('more','more')+'<p>'+l('incomplete')+'</p>':'')+
          (mutation(item,revision,name,true,page.complete)?'<p><label><input type="checkbox" data-lpr-approved> '+l('approval')+'</label></p>'+button(name,name):'')+
          (how==='publish'&&mutation(item,revision,'reject',false,false)?button('reject','reject'):'');
        controls();status('');
        if(!more){q('[data-lpr-detail] h3').tabIndex=-1;q('[data-lpr-detail] h3').focus();}
      }catch(e){if(exists(stamp))report(e);}
    }
    panel.addEventListener('change',controls);
    panel.addEventListener('click',async e=>{
      const b=e.target.closest('[data-lpr-act]');
      if(!b||!panel.contains(b)||busy||ended)return;
      const action=b.dataset.lprAct, row=list[Number(b.dataset.index)];
      if(action==='back')return back();
      if(action==='refresh')return refresh();
      if(action==='list-more')return refresh(true);
      if(action==='pick'&&row)return pick(row);
      if(action==='view'&&row)return compare(row,'publish');
      if(action==='rollback-view'&&row)return compare(row,'rollback');
      if(action==='more'&&item)return compare(item,mode,true);
      const args=action==='start'?startRequest(item,q('[data-lpr-target]')?.value,targets,q('[data-lpr-eligible]')?.checked===true):
        mutation(item,revision,action,q('[data-lpr-approved]')?.checked===true,page?.complete);
      if(!args)return;
      if(action!=='start'&&!globalThis.confirm(label(lang,action+'Ask')))return;
      busy=true;b.disabled=true;controls();status(label(lang,'loading'));
      try{await ctx.api(...args);if(!ended){await refresh();if(!ended)ctx.announce(label(lang,'success'));}}
      catch(e){if(!ended){report(e);b.disabled=false;
        if(q('[data-lpr-approved]'))q('[data-lpr-approved]').checked=false;
      }} finally {busy=false;if(!ended)controls();}
    });
    await refresh();
  }
  return {open,label,safeLink,active,diffHtml,mutation,startRequest,pageState};
});
