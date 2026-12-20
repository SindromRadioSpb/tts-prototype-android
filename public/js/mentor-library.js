// Authenticated playlist archive. All decisions about audience, access and release
// are independently enforced by the server, including direct links from the PC.
(function(root) {
  'use strict';
  const tr=(ru,en,he)=>({en,he})[document.documentElement.lang]||ru;
  const name=()=>tr('Архив ASR','ASR archive','ארכיון תמלולים');
  const orders=()=>tr('Задания наставникам','Mentor tasks','משימות למנחים');
  const queue=()=>tr('Видео: очередь','Video queue','תור סרטונים');
  const course=()=>tr('Собрать курс','Build a course','יצירת קורס');
  const send=()=>tr('Передать наставнику','Assign to mentor','מסירה למנחה');
  const personal=()=>tr('Моя библиотека','My library','הספרייה שלי');
  const general=()=>tr('Общедоступная Медиатека','Public media library','ספריית המדיה הציבורית');
  const review=()=>tr('После моей проверки','After my review','לאחר הבדיקה שלי');
  const auto=()=>tr('Автоматически после подготовки','Automatically when ready','אוטומטית בסיום ההכנה');
  const time=s=>[Math.floor(s/3600),Math.floor(s/60)%60,s%60].slice(s<3600?1:0).map((x,i)=>String(x).padStart(i||s<3600?2:1,'0')).join(':');
  function open(ctx, opts={}) {
    const {esc,api,t}=ctx;
    const base='/api/mentor-archive';
    let active=true, busy=false, timer=null, screen='', model, chosen=new Set(), visible=[], snapshot=null, current=null;
    let filter='', playlist='', quality='', search='', sort='playlist', status='', items=[];
    const b=(act,label,primary=false,extra='')=>'<button type="button" data-ma="'+act+'" '+(primary?'class="ml-primary" ':'')+extra+'>'+esc(label)+'</button>';
    const option=(v,label,s)=>'<option value="'+esc(String(v))+'"'+(v===s?' selected':'')+'>'+esc(String(label))+'</option>';
    const mainLink=(x,label)=>'<a href="'+esc(x)+'" target="_blank" rel="noopener noreferrer">'+esc(label)+' ↗</a>';
    const stop=()=>{active=false;clearInterval(timer);ctx.dialog.removeEventListener('close',stop);};
    ctx.showDialog(name(),'<section class="ma-root"><nav></nav><div class="ma-error" role="alert" hidden></div><div class="ma-content"></div></section>',()=>{},stop);
    const area=ctx.body.querySelector('.ma-root'), q=s=>area.querySelector(s), body=q('.ma-content');
    const label=(s,field)=>'<label>'+esc(s)+field+'</label>';
    const load=(p,data)=>api(base+p,data);
    const loading=()=>{body.innerHTML='<p role="status">'+esc(t('working'))+'</p>';};
    function state(x){
      const map={stored:tr('В архиве','Stored','בארכיון'),waiting:tr('Ждёт наставника','Assigned','ממתין למנחה'),
        working:tr('В работе','In progress','בעבודה'),delivered:tr('В библиотеке','Delivered','בספרייה'),
        needs_review:tr('На проверке','Review','בבדיקה'),declined:tr('Отклонено','Declined','נדחה'),
        asr_ready:tr('Ждёт редактора','Assigned','ממתין לעורך')};
      return map[x]||t('videoQueue.status.'+x);
    }
    function failure(e){
      const codes={MENTOR_CLOUD_REQUIRED:tr('Включите синхронизацию личных материалов в библиотеке.','Enable personal material sync in your library.','הפעילו סנכרון של חומרים אישיים.'),
        MENTOR_RIGHTS:tr('Для публичного размещения подтвердите права.','Confirm public release rights.','אשרו הרשאה לפרסום.'),
        MENTOR_STALE:tr('Версия изменилась. Откройте задание заново.','Reopen the updated task.','פתחו מחדש את המשימה.'),
        MENTOR_RECIPIENT:tr('Подключение изменилось. Выберите наставника заново.','Choose a connected mentor.','בחרו מנחה מחובר.'),
        MENTOR_COLLECTION:tr('Проверьте выбранную коллекцию.','Check the destination collection.','בדקו את האוסף שנבחר.'),
        MENTOR_EXPIRED:tr('Обновите подборку.','Refresh the plan.','רעננו את התוכנית.'),
        MENTOR_NOT_FOUND:tr('Задание не найдено в этой учётной записи.','Task not found for this account.','המשימה לא נמצאה בחשבון הזה.')};
      if(!active)return;
      q('.ma-error').hidden=false;
      q('.ma-error').textContent=codes[e.message]||ctx.errorText(e);
    }
    async function run(fn,el){
      if(busy||!active)return;
      busy=true;
      if(el)el.disabled=true;
      q('.ma-error').hidden=true;
      area.setAttribute('aria-busy','true');
      try{await fn();}catch(e){failure(e);}
      finally{busy=false;if(el?.isConnected)el.disabled=false;area.removeAttribute('aria-busy');}
    }
    function view(tab,html){
      if(!active)return;
      screen=tab;clearInterval(timer);
      const title=tab==='archive'?name():tab==='plan'?tr('Состав задания','Assignment','תכנון המשימה'):tab==='pair'?tr('Подключить Playlists','Connect Playlists','חיבור Playlists'):orders();
      ctx.dialog.querySelector('#ml-dialog-title').textContent=title;
      q('nav').innerHTML=(model?.admin?b('queue',queue()):'')+b('archive',name(),false,tab==='archive'?'aria-current="page"':'')+
        b('orders',orders(),false,['orders','detail','review'].includes(tab)?'aria-current="page"':'');
      body.innerHTML=html;body.scrollTop=0;
    }
    function box(x){
      return '<div class="ma-film"><label><input type="checkbox" data-asset="'+x.asset_id+'" '+(chosen.has(x.asset_id)?'checked':'')+
        ' aria-label="'+esc(x.title)+'"><small>'+x.position+'</small></label><div>'+mainLink(x.url,x.title)+
        '<small dir="auto">'+esc(x.channel||x.playlist)+' · '+x.metrics.wpm+' '+tr('слов/мин','wpm','מילים בדקה')+
        (x.metrics.gaps||x.metrics.unresolved?' · '+tr('Есть флаги ASR','ASR flags','דורש בדיקת תמלול'):'')+
        (x.grant_to?' · '+tr('Виден наставнику','Shared with mentor','גלוי למנחה'):'')+'</small></div>'+
        '<bdi>'+time(x.seconds)+'</bdi><div>'+(x.url_result?mainLink(x.url_result,state(x.status)):esc(state(x.status||'stored')))+
        ' <a download href="'+base+'/zip/'+x.asset_id+'">ZIP ↓</a></div></div>';
    }
    function totals(){
      const rows=items.filter(x=>chosen.has(x.asset_id));
      q('[data-count]').textContent=tr('Выбрано','Selected','נבחרו')+' '+rows.length+' · '+time(rows.reduce((s,x)=>s+x.seconds,0));
      q('[data-ma=assign]').disabled=!rows.length;
      q('[data-ma=course]').disabled=!rows.length&&!visible.length;
      q('[data-ma=grant]').disabled=!rows.length;
      q('[data-ma=pick]').textContent=tr('Выбрать','Select','בחירה')+' '+visible.length;
    }
    function filterRows(){
      const seen=new Set();
      visible=model.items.filter(x=>{
        if((playlist&&playlist!==x.playlist_id)||!([x.title,x.playlist,x.channel,x.video_id].join(' ').toLowerCase().includes(search.toLowerCase()))||
          status && (x.status||'stored')!==status || quality && (quality==='flagged')!==!!(x.metrics.gaps||x.metrics.unresolved) ||
          filter==='short' && x.seconds>60 || filter==='medium' && (x.seconds<=60||x.seconds>600) ||filter==='long' && x.seconds<=600 ||
          seen.has(x.asset_id))return false;
        seen.add(x.asset_id);return true;
      });
      if(sort!=='playlist')visible.sort((a,b)=>sort==='title'?a.title.localeCompare(b.title,'he',{numeric:true}):(a.seconds-b.seconds)*(sort==='short'?1:-1));
      q('.ma-list').innerHTML=visible.map(box).join('')||'<p>'+esc(tr('Здесь появятся готовые распознавания из Playlists.','Ready transcripts from Playlists appear here.','כאן יופיעו תמלולים מ־Playlists.'))+'</p>';
      totals();
    }
    function archive(){
      const lists=[...new Map(model.items.map(x=>[x.playlist_id,x.playlist])).entries()];
      const states=[...new Set(items.map(x=>x.status||'stored'))];
      const sel=(key,values,v)=>'<select aria-label="'+esc(values[0][1])+'" data-filter="'+key+'">'+values.map(([k,label])=>option(k,label,v)).join('')+'</select>';
      view('archive','<div class="ma-filters"><input type="search" data-filter="search" aria-label="'+esc(tr('Поиск','Search','חיפוש'))+'" value="'+esc(search)+'" placeholder="'+esc(tr('Поиск','Search','חיפוש'))+'">'+
        sel('playlist',[['',tr('Все плейлисты','All playlists','כל הפלייליסטים')],...lists],playlist)+
        sel('duration',[['',tr('Любая длина','Any duration','כל משך')],...['short','medium','long'].map(k=>[k,t('videoQueue.playlist.'+k)])],filter)+
        sel('quality',[['',tr('Качество ASR','ASR quality','איכות תמלול')],['flagged',tr('С флагами','With flags','עם סימונים')],['clear',tr('Без флагов','No flags','ללא סימונים')]],quality)+
        sel('status',[['',tr('Все статусы','All statuses','כל המצבים')],...states.map(s=>[s,state(s)])],status)+
        sel('sort',[['playlist',tr('По плейлисту','Playlist order','לפי פלייליסט')],['short',tr('Сначала короткие','Shortest first','קצרים תחילה')],['long',tr('Сначала длинные','Longest first','ארוכים תחילה')],['title',t('videoQueue.playlist.title')]],sort)+'</div>'+
        '<div class="ma-actions">'+b('pick','')+b('clear',t('videoQueue.playlist.clear'))+b('grant',tr('Доступ наставника','Mentor access','גישה למנחה'))+
        b('devices',tr('Подключения','Devices','מכשירים'))+'</div><div class="ma-list"></div><div class="ma-actions ma-foot"><strong data-count role="status"></strong>'+
        b('course',course())+b('assign',send(),true)+'</div>');
      filterRows();
    }
    function recipients(v) {
      return '<select data-receiver>'+model.targets.map(x=>option(x.id,x.name+(x.role==='editor'?' · '+tr('редактор','editor','עורך'):''),v)).join('')+'</select>';
    }
    function setup(makeCourse) {
      const rows=chosen.size?items.filter(x=>chosen.has(x.asset_id)):visible;
      if(!rows.length)return archive();
      const checks=model.collections.map(c=>'<label class="ma-check"><input data-collection type="checkbox" value="'+esc(c.id)+'"><bdi>'+esc([c.category,c.title].filter(Boolean).join(' / '))+'</bdi></label>').join('');
      view('plan','<h3>'+esc(makeCourse?course():send())+' · '+rows.length+'</h3><div class="ma-grid">'+
        label(tr('Наставник','Mentor','מנחה'),recipients())+
        label(tr('Назначение','Destination','יעד'),'<select data-audience><option value="public">'+esc(general())+'</option><option value="private">'+esc(personal())+'</option></select>')+
        label(tr('Название задания','Name','שם המשימה'),'<input data-title maxlength="150" value="'+esc(rows[0].playlist)+'">')+
        label(tr('Сколько роликов','Videos','מספר סרטונים'),'<input type="number" min="1" max="'+rows.length+'" data-limit value="'+(makeCourse?Math.min(30,rows.length):rows.length)+'">')+'</div>'+
        '<p>'+esc(makeCourse?tr('От простого к сложному по вашим отметкам «Знаю», темпу и новой лексике. Близкие повторы будут исключены.','Easy to hard using your known words, speech rate and vocabulary. Near repeats are omitted.','מהקל לקשה לפי המילים המוכרות וקצב הדיבור, ללא חזרות קרובות.'):tr('Сохраним порядок плейлиста.','Original playlist order.','לפי סדר הפלייליסט.'))+'</p>'+
        '<div data-public><div class="ma-grid">'+label(tr('Новая коллекция','New collection','אוסף חדש'),'<input data-new maxlength="120" placeholder="'+esc(tr('Если нужна','Optional','לא חובה'))+'">')+
        label(tr('Тема коллекции','Parent category','נושא האוסף'),'<select data-category>'+option('',tr('Без темы','No category','ללא נושא'))+model.categories.map(c=>option(c.id,c.title)).join('')+'</select>')+'</div>'+
        (checks?'<details><summary>'+esc(tr('Добавить в существующие коллекции','Use existing collections','הוספה לאוספים קיימים'))+'</summary><div class="ma-places">'+checks+'</div></details>':'')+
        '<p>'+esc(tr('Если не выбрать коллекцию, материал попадёт в «Видео дня».','No collection selected sends the lesson to Video of the Day.','ללא אוסף השיעור יתווסף לסרטוני היום.'))+'</p>'+
        '<label class="ma-check"><input type="checkbox" data-reuse>'+esc(tr('Добавить уже опубликованные уроки ссылками','Include published lessons as links','הוספת שיעורים שכבר פורסמו כקישורים'))+'</label>'+
        label(tr('Публикация','Release','פרסום'),'<select data-release>'+option('auto',auto())+option('review',review())+'</select>')+'</div>'+
        '<div class="ma-actions ma-foot">'+b('archive',tr('Назад','Back','חזרה'))+b('preview',tr('Посмотреть подборку','Preview selection','תצוגה מקדימה'),true)+'</div>');
      function recipient(){
        const can=model.admin&&q('[data-receiver]').value.startsWith('editor:');
        q('[data-audience]').value=can?'public':'private';
        q('[data-audience]').disabled=!can;
        q('[data-public]').hidden=!can;
      }
      q('[data-receiver]').onchange=recipient;
      q('[data-audience]').onchange=()=>{q('[data-public]').hidden=q('[data-audience]').value==='private';};
      recipient();
      q('[data-ma=preview]').onclick=()=>run(async()=>{
        const p=await load('/preview',{ids:rows.map(x=>x.asset_id),playlist_id:playlist,course:makeCourse,
          count:Number(q('[data-limit]').value),target:q('[data-receiver]').value,audience:q('[data-audience]').value,
          new_collection:q('[data-new]').value.trim(),category_id:q('[data-category]').value,
          collections:[...body.querySelectorAll('[data-collection]:checked')].map(c=>c.value),
          title:q('[data-title]').value,review:q('[data-release]').value==='review',reuse_public:q('[data-reuse]').checked});
        plan(p);
      },q('[data-ma=preview]'));
    }
    function summary(p){
      const pub=p.audience==='public';
      const names=p.collections.map(id=>model.collections.find(c=>c.id===id)?.title||id);
      if(p.create)names.push(p.create.title);
      return '<h3 dir="auto">'+esc(p.title)+'</h3><p>'+esc([p.recipient,pub?general():personal(),pub?(names.join(' · ')||tr('Видео дня','Video of the day','סרטוני היום')):'',pub?(p.review?review():auto()):''].filter(Boolean).join(' · '))+'</p>'+
        '<strong>'+p.rows.length+' / '+p.count+' · '+time(p.seconds)+'</strong> '+
        (p.course?esc(p.personalized?tr('Учтены отметки «Знаю».','Using your known words.','לפי סימוני המילים שלך.'):tr('Без отметок «Знаю». Порядок оценён по речи и тексту.','No known marks used. Order estimated from speech and text.','ללא סימוני ידע. הסדר מוערך לפי קצב וטקסט.')):'');
    }
    function entry(x,p,t){
      const flags=x.metrics.gaps+x.metrics.unresolved;
      return '<article class="ma-record"><div><strong>'+x.ordinal+'. </strong>'+mainLink(x.url,x.title)+
        '<small>'+[time(x.seconds),x.metrics.wpm+' '+tr('слов/мин','wpm','מילים בדקה'),
          p.course&&p.personalized?tr('Знакомо ','Known ','מוכר ')+x.known_percent+'%':'',
          p.course?tr('Новых в курсе ','New in course ','חדש בקורס ')+x.new_in_course:'',
          x.overlap>=50?tr('Совпадение ','Overlap ','חפיפה ')+x.overlap+'%':'',flags?tr('Флаги ASR ','ASR flags ','סימוני תמלול ')+flags:'',
          x.metrics.asr_seconds!=null?'ASR '+x.metrics.asr_seconds+' s':'',x.metrics.retry_seconds!=null?'↻ '+x.metrics.retry_seconds+' s':''].filter(Boolean).join(' · ')+'</small>'+
          (p.course && x.focus?.length?'<small>'+esc(tr('Новые слова','New words','מילים חדשות'))+' · <bdi>'+esc(x.focus.join(' · '))+'</bdi></small>':'')+
          (p.course && x.revisit?.length?'<small>'+esc(tr('Повторение','Revisit','חזרה'))+' · <bdi>'+esc(x.revisit.join(' · '))+'</bdi></small>':'')+'</div>'+
        (t?'<div>'+esc(state(t.status))+(t.url?' · '+mainLink(t.url,tr('Открыть','Open','פתיחה')):'')+
          (t.status==='needs_review'?b('read',tr('Проверить','Review','בדיקה'),true,'data-task="'+t.task_id+'"'):'')+
          (t.error||t.error_code?'<small>'+esc(t.error||t.error_code)+'</small>':'')+
          (t.quality?'<small>'+esc(tr('Контекст','Context','הקשר'))+' '+t.quality.context+'/'+t.quality.rows+' · '+esc(tr('По словам','Word sync','סנכרון מילים'))+' '+t.quality.word_timing+'/'+t.quality.rows+'</small>':'')+
          (t.quality?.lessons?.slice(1)||[]).map((url,i)=>mainLink(url,' №'+(i+2))).join('')+'</div>':'')+'</article>';
    }
    function plan(p) {
      snapshot=p;
      const pub=p.audience==='public';
      view('plan',summary(p)+'<div class="ma-scroll">'+p.rows.map(x=>entry(x,p)).join('')+
        (p.excluded.length?'<details><summary>'+esc(tr('Пропущено','Skipped','דולגו'))+' · '+p.excluded.length+'</summary>'+
          p.excluded.map(e=>'<p>'+esc(items.find(x=>x.asset_id===e.asset_id)?.title||e.asset_id)+' · '+esc(e.reason==='overlap'?tr('Повтор','Overlap','חזרה')+' '+e.overlap+'%':state(e.reason))+'</p>').join('')+'</details>':'')+'</div>'+
        (pub&&p.rows.length?'<label class="ma-check"><input type="checkbox" data-rights>'+esc(tr('Подтверждаю права на публикацию текста, перевода и скачивание учебного пакета.','I confirm rights to publish the text and translation and allow package downloads.','אני מאשר את הזכויות לפרסום הטקסט, התרגום והורדת החבילה.'))+'</label>':'')+
        '<div class="ma-actions ma-foot">'+b('archive',name())+(p.rows.length?b('start',send(),true):'')+'</div>');
      if(q('[data-rights]')){
        const go=q('[data-ma=start]');go.disabled=true;
        q('[data-rights]').onchange=e=>{go.disabled=!e.target.checked;};
      }
    }
    async function list(){
      const data=await load('/tasks');if(!active)return;
      view('orders','<div class="ma-actions">'+b('orders',tr('Обновить','Refresh','רענון'))+'</div>'+
        (data.batches.map(p=>{
          const tasks=data.tasks.filter(t=>t.batch_id===p.batch_id);
          return '<article class="ma-record"><div><strong dir="auto">'+esc(p.title)+'</strong><small>'+esc(p.recipient)+' · '+esc(p.audience==='private'?personal():general())+' · '+esc(p.created_at.slice(0,10))+
            '</small></div><div>'+tasks.filter(t=>t.url).length+' / '+tasks.length+' '+b('batch',tr('Открыть','Open','פתיחה'),false,'data-batch="'+p.batch_id+'"')+'</div></article>';
        }).join('')||'<p>'+esc(tr('Заданий пока нет.','No assignments yet.','אין משימות עדיין.'))+'</p>'));
    }
    async function detail(bid,refresh=false){
      const p=await load('/batch/'+bid);
      if(!active || refresh && screen!=='detail')return;
      current=bid;
      if(p.kind==='handoff'){
        playlist=p.playlist_id;
        chosen=new Set(p.ids);
        return setup(p.course);
      }
      if(p.kind==='proposal')return plan(p.course && p.requested_by==='editor' && p.candidates?.length ?
        await load('/personalize',{batch_id:bid}) : p);
      const key=JSON.stringify(p.tasks);
      if(refresh && snapshot===key)return;
      snapshot=key;
      const old=refresh?q('.ma-scroll')?.scrollTop:0;
      const stats=p.tasks.reduce((a,x)=>{a[x.status]=(a[x.status]||0)+1;return a;},{});
      view('detail',summary(p)+'<div class="ma-actions">'+b('orders',orders())+b('batch',tr('Обновить','Refresh','רענון'),false,'data-batch="'+bid+'"')+
        '<span>'+esc(Object.entries(stats).map(([k,n])=>state(k)+' '+n).join(' · '))+'</span></div>'+
        '<div class="ma-scroll">'+p.rows.map(x=>entry(x,p,p.tasks.find(r=>r.asset_id===x.asset_id))).join('')+
        '<details><summary>'+esc(tr('Журнал','Activity','יומן'))+'</summary>'+p.events.map(e=>'<p>'+esc(e.at.slice(0,19).replace('T',' ')+' UTC · '+e.event)+'</p>').join('')+'</details></div>');
      if(old)q('.ma-scroll').scrollTop=old;
      timer=setInterval(()=>{if(active&&!busy&&screen==='detail')run(()=>detail(bid,true));},18000);
    }
    async function inspect(tid){
      const r=await load('/review',{task_id:tid,action:'read'});
      snapshot={tid,sha:r.sha};
      view('review','<p>'+esc(tr('Оригинал ASR, иврит и перевод','ASR, Hebrew and translation','תמלול, עברית ותרגום'))+'</p>'+
        '<div class="ma-scroll">'+r.rows.map(x=>'<article class="ma-line"><small>'+time(Math.floor(x.start_ms/1000))+' · '+esc(x.raw.map(v=>v.text).join(' '))+'</small>'+
        '<p dir="rtl">'+esc(x.he)+'</p><p>'+esc(x.ru)+'</p><small>'+esc(x.glosses.join(' · '))+'</small></article>').join('')+
        '</div><div class="ma-actions ma-foot">'+b('batch',tr('Назад','Back','חזרה'),false,'data-batch="'+current+'"')+
        b('return',tr('Вернуть редактору','Return to editor','החזרה לעורך'))+b('approve',tr('Опубликовать','Publish','פרסום'),true)+'</div>');
    }
    function devices(){
      view('devices','<h3>Playlists</h3><p>'+esc(tr('Нажмите «Подключить ПК» в программе Playlists и сравните код.','Choose Connect PC in Playlists and match the code.','בחרו חיבור מחשב בתוכנה והשוו את הקוד.'))+'</p>'+
        (model.admin?b('import',tr('Добавить готовые ASR из обычной очереди','Index completed ASR from the queue','הוספת תמלולים מוכנים מהתור'))+'<p data-import role="status"></p>':'')+
        model.devices.map(x=>'<article class="ma-record"><span>'+esc(x.created_at.slice(0,10)+' · '+x.device_id.slice(-6))+'</span>'+b('revoke',tr('Отключить','Disconnect','ניתוק'),false,'data-device="'+x.device_id+'"')+'</article>').join(''));
    }
    function pairing(){
      const code=opts.pair.slice(0,8).toUpperCase();
      view('pair','<h3>Playlists · '+esc(code)+'</h3><p>'+esc(tr('Сверьте код в программе на своём ПК. Подключайте только свой компьютер. Он сможет загружать архивы и видеть состояние переданных роликов. Заказывать и публиковать уроки этим ключом нельзя.','Match this code on your own PC. The device can upload transcripts and check their status. It cannot assign or publish lessons.','השוו את הקוד במחשב שלכם. המכשיר יוכל לשלוח תמלולים ולבדוק מצב, ללא הרשאה להזמין או לפרסם שיעורים.'))+'</p>'+
        b('pair',tr('Код совпадает · Подключить','Codes match · Connect','הקוד תואם · חיבור'),true));
    }
    async function reload(){
      model=await load('/library');
      items=[...new Map(model.items.map(x=>[x.asset_id,x])).values()];
      if(!active)return;
      if(opts.pair)return pairing();
      if(opts.request){const id=opts.request;opts.request=null;return detail(id);}
      if(opts.tab==='orders'){opts.tab=null;return list();}
      archive();
    }
    area.addEventListener('input',e=>{
      const el=e.target;
      if(el.dataset.asset){
        if(el.checked)chosen.add(el.dataset.asset);else chosen.delete(el.dataset.asset);
        totals();
      } else if(el.dataset.filter==='search'){search=el.value;filterRows();}
    });
    area.addEventListener('change',e=>{
      const k=e.target.dataset.filter,v=e.target.value;
      if(!k||k==='search')return;
      if(k==='quality')quality=v;if(k==='playlist')playlist=v;if(k==='duration')filter=v;if(k==='status')status=v;if(k==='sort')sort=v;
      filterRows();
    });
    area.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT')e.preventDefault();});
    area.addEventListener('click',e=>{
      const el=e.target.closest('[data-ma]');if(!el)return;
      const a=el.dataset.ma;
      if(a==='queue'){stop();return ctx.back();}
      if(a==='pick'||a==='clear'){
        if(a==='clear')chosen.clear();else visible.forEach(x=>chosen.add(x.asset_id));
        for(const c of body.querySelectorAll('[data-asset]'))c.checked=chosen.has(c.dataset.asset);
        return totals();
      }
      if(a==='preview')return;
      run(async()=>{
        if(a==='archive'){opts.pair=null;return reload();}
        if(a==='orders')return list();
        if(a==='batch')return detail(el.dataset.batch);
        if(a==='assign'||a==='course')return setup(a==='course');
        if(a==='grant')return view('grant','<p>'+esc(tr('Открыть только сведения о выбранных архивах для подбора в чате. Задание не создаётся.','Share selected metadata for planning in chat. No assignment is created.','שיתוף פרטי התמלולים לתכנון בצ׳אט בלבד, ללא הזמנת שיעור.'))+'</p>'+recipients()+
          '<div class="ma-actions">'+b('share',tr('Разрешить','Share','שיתוף'),true)+b('unshare',tr('Закрыть доступ','Remove access','ביטול גישה'))+'</div>');
        if(a==='share'||a==='unshare'){await load('/grant',{ids:[...chosen],target:a==='share'?q('[data-receiver]').value:''});return reload();}
        if(a==='start'){const out=await load('/start',{batch_id:snapshot.batch_id,rights:q('[data-rights]')?.checked===true});chosen.clear();return detail(out.batch_id);}
        if(a==='read')return inspect(el.dataset.task);
        if(a==='approve'||a==='return'){await load('/review',{task_id:snapshot.tid,sha:snapshot.sha,action:a});return detail(current);}
        if(a==='devices')return devices();
        if(a==='import'){
          let cursor=0,n=0,f=0;
          do{
            const out=await load('/from-queue',{cursor});
            if(!active)return;
            n+=out.count;f+=out.failed.length;cursor=out.next;
            q('[data-import]').textContent=tr('Добавлено','Added','נוספו')+' '+n+' · '+tr('Пропущено','Skipped','דולגו')+' '+f;
          }while(cursor&&active);
          return;
        }
        if(a==='revoke'){await load('/revoke',{device_id:el.dataset.device});model=await load('/library');return devices();}
        if(a==='pair'){
          await load('/pair',{fingerprint:opts.pair});opts.pair=null;
          history.replaceState(history.state,'',location.pathname);
          view('pair','<h3>'+esc(tr('ПК подключён','PC connected','המחשב מחובר'))+'</h3><p>'+esc(tr('Вернитесь в Playlists.','Return to Playlists.','חזרו ל־Playlists.'))+'</p>');
        }
      },el);
    });
    ctx.dialog.addEventListener('close',stop,{once:true});
    loading();run(reload);
  }
  root.LpMentor={open,name,orders,review};
})(globalThis);
