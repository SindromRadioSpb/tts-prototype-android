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
    let editSetup=null, detailTasks=[], detailTargets=[], handoffChoice=null;
    let filter='', playlist='', quality='', search='', sort='playlist', status='', items=[];
    const b=(act,label,primary=false,extra='')=>'<button type="button" data-ma="'+act+'" '+(primary?'class="ml-primary" ':'')+extra+'>'+esc(label)+'</button>';
    const option=(v,label,s)=>'<option value="'+esc(String(v))+'"'+(v===s?' selected':'')+'>'+esc(String(label))+'</option>';
    const mainLink=(x,label)=>'<a href="'+esc(x)+'" target="_blank" rel="noopener noreferrer">'+esc(label)+' ↗</a>';
    const stop=()=>{active=false;clearInterval(timer);ctx.dialog.removeEventListener('close',stop);};
    ctx.showDialog(name(),'<section class="ma-root"><nav></nav><div class="ma-error" role="alert" tabindex="-1" hidden></div><div class="ma-content"></div></section>',()=>{},stop);
    const area=ctx.body.querySelector('.ma-root'), q=s=>area.querySelector(s), body=q('.ma-content');
    const label=(s,field)=>'<label>'+esc(s)+field+'</label>';
    const load=(p,data)=>api(base+p,data);
    const loading=()=>{body.innerHTML='<p role="status">'+esc(t('working'))+'</p>';};
    function state(x){
      const map={owner_deleted:tr('Удалён владельцем','Deleted by owner','נמחק על ידי הבעלים'),dot_taken:tr('В работе','In progress','בטיפול'),delivering:tr('Публикуется','Publishing','בפרסום'),stored:tr('В архиве','Stored','בארכיון'),waiting:tr('Ждёт наставника','Assigned','ממתין למנחה'),
        working:tr('В работе','In progress','בעבודה'),delivered:tr('В библиотеке','Delivered','בספרייה'),
        needs_review:tr('На проверке','Review','בבדיקה'),declined:tr('Отклонено','Declined','נדחה'),
        asr_ready:tr('Ждёт редактора','Assigned','ממתין לעורך')};
      return map[x]||t('videoQueue.status.'+x);
    }
    function failure(e){
      const codes={MENTOR_CLOUD_REQUIRED:tr('Включите синхронизацию личных материалов в библиотеке.','Enable personal material sync in your library.','הפעילו סנכרון של חומרים אישיים.'),
        MENTOR_RIGHTS:tr('Для публичного размещения подтвердите права.','Confirm public release rights.','אשרו הרשאה לפרסום.'),
        MENTOR_HANDOFF_STALE:tr('Задание изменилось. Проверьте обновлённое состояние и выберите действие заново.','The task changed. Check its current state, then choose an action again.','המשימה השתנתה. בדקו את המצב המעודכן ובחרו שוב פעולה.'),
        MENTOR_HANDOFF_BLOCKED:tr('На этом этапе передачу выполнить нельзя.','The task cannot be reassigned at this stage.','אי אפשר להעביר את המשימה בשלב הזה.'),
        MENTOR_DENIED:tr('У выбранного наставника нет доступа к этому типу задания.','The selected mentor is not eligible for this task.','למנחה שנבחר אין גישה לסוג המשימה הזה.'),
        MENTOR_STALE:tr('Версия изменилась. Откройте задание заново.','Reopen the updated task.','פתחו מחדש את המשימה.'),
        MENTOR_RECIPIENT:tr('Подключение изменилось. Выберите наставника заново.','Choose a connected mentor.','בחרו מנחה מחובר.'),
        MENTOR_CATEGORY:tr('Проверьте выбранную категорию.','Check the category.','בדקו את הקטגוריה.'),
        MENTOR_CATEGORY_EXISTS:tr('Категория уже создана. Обновите список.','Category already created. Refresh the list.','הקטגוריה כבר קיימת. רעננו את הרשימה.'),
        MENTOR_COLLECTION_EXISTS:tr('Коллекция уже создана. Обновите список.','Collection already created. Refresh the list.','האוסף כבר קיים. רעננו את הרשימה.'),
        MENTOR_COLLECTION_REQUIRED:tr('Выберите категорию или коллекцию.','Choose a category or collection.','בחרו קטגוריה או אוסף.'),
        MENTOR_NAME:tr('Проверьте название.','Check the name.','בדקו את השם.'),
        MENTOR_COLLECTION:tr('Проверьте выбранную коллекцию.','Check the destination collection.','בדקו את האוסף שנבחר.'),
        MENTOR_EXPIRED:tr('Обновите состав задания.','Refresh the plan.','רעננו את התוכנית.'),
        MENTOR_NOT_FOUND:tr('Задание не найдено в этой учётной записи.','Task not found for this account.','המשימה לא נמצאה בחשבון הזה.')};
      if(!active)return;
      q('.ma-error').hidden=false;
      q('.ma-error').textContent=codes[e.message]||ctx.errorText(e);
      if(e.message?.startsWith('MENTOR_HANDOFF_'))q('.ma-error').focus();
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
      screen=tab;handoffChoice=null;clearInterval(timer);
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
      return '<select data-receiver>'+model.targets.map(x=>option(x.id,x.id==='editor:*'?tr('Любой редактор','Any editor','כל עורך'):
        x.name+(x.role==='editor'?' · '+tr('редактор','editor','עורך'):''),v)).join('')+'</select>';
    }
    const daily=()=>tr('Видео дня','Video of the day','סרטוני היום');
    const categoryPath=id=>model.categories.find(x=>x.id===id)?.path||model.categories.find(x=>x.id===id)?.title||'';
    const collectionPath=x=>[x.category||categoryPath(x.categoryId),x.title].filter(Boolean).join(' / ');
    function destinations(p){
      const names=p.collections.map(id=>model.collections.find(c=>c.id===id)).filter(Boolean).map(collectionPath);
      const parent=p.createCategory?[categoryPath(p.createCategory.parentId),p.createCategory.title].filter(Boolean).join(' / '):
        categoryPath(p.create?.categoryId||p.categoryTarget);
      if(p.create)names.push([parent,p.create.title].filter(Boolean).join(' / '));
      else if(p.categoryTarget && parent)names.push(parent);
      return names;
    }
    function placementHtml(){
      const categories=model.categories.map(c=>option(c.id,c.path||c.title)).join('');
      return '<div class="ma-destination"><div class="ma-grid">'+
        '<div><div class="ma-category-label"><label for="ma-category">'+esc(t('category'))+'</label>'+
        b('new-category','+ '+t('newCategory'),false,'aria-expanded="false" aria-controls="ma-create-category"')+'</div>'+
        '<select id="ma-category" data-category>'+option('',tr('Все категории','All categories','כל הקטגוריות'))+categories+'</select>'+
        '<div id="ma-create-category" hidden><input data-new-category type="text" maxlength="120" aria-label="'+esc(t('place.newTopicName'))+'" placeholder="'+esc(t('place.newTopicName'))+'">'+
        label(t('parentCategory'),'<select data-parent>'+option('',tr('Верхний уровень','Top level','רמה ראשית'))+categories+'</select>')+'</div></div>'+
        '<label class="ma-new-collection">'+esc(tr('Новая коллекция','New collection','אוסף חדש'))+
        '<input data-new maxlength="120" placeholder="'+esc(tr('Название, если создаёте новую','Name if creating one','שם לאוסף חדש'))+'"></label></div>'+
        '<div class="ma-existing"><strong data-existing></strong><input type="search" data-find-collection autocomplete="off" aria-label="'+
        esc(tr('Найти коллекцию','Find a collection','חיפוש אוסף'))+'" placeholder="'+esc(tr('Найти коллекцию…','Find a collection…','חיפוש אוסף…'))+'"></div>'+
        '<div class="ma-places" role="group" aria-label="'+esc(t('collections'))+'"></div>'+
        '<div class="ma-where"><strong>'+esc(tr('Место публикации','Publish to','יעד הפרסום'))+'</strong><div data-where aria-live="polite"></div>'+
        b('reset-place',tr('Сбросить','Reset','איפוס'))+'</div><p data-place-error role="alert" hidden></p></div>';
    }
    function setupPlacement(){
      const cat=q('[data-category]'), create=q('#ma-create-category'), toggle=q('[data-ma=new-category]');
      const title=q('[data-new-category]'), parent=q('[data-parent]'), fresh=q('[data-new]'), search=q('[data-find-collection]');
      const list=q('.ma-places'), picked=new Set(), where=q('[data-where]'), error=q('[data-place-error]');
      const reuse=q('[data-reuse]'), reset=q('[data-ma=reset-place]');
      const normalize=v=>String(v).normalize('NFC').trim().toLocaleLowerCase().replace(/\s+/g,' ');
      const currentCategory=()=>create.hidden?cat.value:'';
      const filtered=()=>model.collections.filter(x=>(!currentCategory()||x.categoryId===currentCategory())&&
        normalize(collectionPath(x)).includes(normalize(search.value)));
      function draw(){
        const rows=filtered();
        q('[data-existing]').textContent=tr('Существующие коллекции','Existing collections','אוספים קיימים')+' ('+rows.length+')';
        list.innerHTML=rows.map(c=>'<label class="ma-check"><input data-collection type="checkbox" value="'+esc(c.id)+'" '+
          (picked.has(c.id)?'checked':'')+'><span><bdi>'+esc(c.title)+'</bdi>'+
          (!currentCategory()&&c.category?'<small dir="auto">'+esc(c.category)+'</small>':'')+'</span></label>').join('')||
          '<p>'+esc(search.value?tr('Совпадений нет. Измените поиск.','No matches. Try a different search.','אין תוצאות. נסו חיפוש אחר.'):
            tr('Здесь ещё нет коллекций. Можно создать первую.','No collections here yet. Create the first one.','עדיין אין כאן אוספים. אפשר ליצור את הראשון.'))+'</p>';
        list.scrollTop=0;
      }
      function update(){
        const personal=q('[data-audience]').value==='private';
        const newName=create.hidden?'':title.value.trim(), folder=fresh.value.trim(), category=currentCategory();
        const path=newName?[categoryPath(parent.value),newName].filter(Boolean).join(' / '):categoryPath(category);
        const selected=[...picked].map(id=>model.collections.find(c=>c.id===id)).filter(Boolean);
        const primary=folder?[path,folder].filter(Boolean).join(' / '):(newName||!picked.size?path:'');
        const names=selected.map(c=>b('unpick',collectionPath(c)+' ×',false,'data-remove="'+esc(c.id)+'" aria-label="'+esc(tr('Убрать ','Remove ','הסרה ')+collectionPath(c))+'"'));
        if(primary)names.push('<bdi>'+esc(primary)+'</bdi>');
        let problem='';
        if(!create.hidden&&!newName)problem=tr('Введите название новой категории.','Enter a new category name.','הזינו שם לקטגוריה החדשה.');
        else if(newName&&model.categories.some(c=>(c.parentId||'')===parent.value&&normalize(c.title)===normalize(newName)))problem=tr('Такая категория уже есть. Выберите её из списка.','That category exists. Choose it from the list.','הקטגוריה קיימת. בחרו אותה מהרשימה.');
        else if(folder&&!newName&&model.collections.some(c=>(c.categoryId||'')===category&&normalize(c.title)===normalize(folder)))problem=tr('Такая коллекция уже есть. Отметьте её в списке.','This collection exists. Select it below.','האוסף כבר קיים. בחרו אותו ברשימה.');
        else if(picked.size>12)problem=tr('Выберите до 12 существующих коллекций.','Choose up to 12 collections.','בחרו עד 12 אוספים.');
        else if(!names.length && (reuse.checked||normalize(search.value)))problem=tr('Выберите коллекцию или сбросьте выбор.','Choose a collection or reset.','בחרו אוסף או אפסו.');
        where.innerHTML=names.join('')||(problem?'—':esc(daily()));
        reset.hidden=!names.length&&!problem;
        error.textContent=problem;error.hidden=!problem;
        q('[data-ma=preview]').disabled=!!problem&&!personal;
        return personal?{}:{category_id:category||null,new_category:newName,parent_category_id:newName?parent.value||null:null,
          new_collection:folder,collections:[...picked],reuse_public:reuse.checked};
      }
      function switchCategory(on){
        cat.hidden=on;create.hidden=!on;
        toggle.textContent=on?tr('Выбрать существующую','Choose existing','בחירה מרשימה'):'+ '+t('newCategory');
        toggle.setAttribute('aria-expanded',String(on));
        q('.ma-category-label label').htmlFor=on?'ma-new-category':'ma-category';
        search.value='';
        draw();update();
      }
      title.id='ma-new-category';
      toggle.onclick=()=>{switchCategory(create.hidden);(create.hidden?cat:title).focus();};
      reset.onclick=()=>{
        picked.clear();cat.value=parent.value=title.value=fresh.value='';reuse.checked=false;
        switchCategory(false);cat.focus();
      };
      where.onclick=e=>{
        const el=e.target.closest('[data-remove]');if(!el)return;
        picked.delete(el.dataset.remove);draw();update();
      };
      cat.onchange=()=>{search.value='';draw();update();};
      parent.onchange=title.oninput=fresh.oninput=reuse.onchange=update;
      search.oninput=()=>{draw();update();};
      list.onchange=e=>{
        const el=e.target;
        if(!el.matches('[data-collection]'))return;
        if(el.checked)picked.add(el.value);else picked.delete(el.value);
        update();
      };
      draw();update();
      return update;
    }
    function setup(makeCourse) {
      const rows=chosen.size?items.filter(x=>chosen.has(x.asset_id)):visible;
      if(!rows.length)return archive();
      view('plan','<div class="ma-setup"><h3>'+esc(makeCourse?course():send())+' · '+rows.length+'</h3><div class="ma-grid ma-inputs">'+
        label(tr('Наставник','Mentor','מנחה'),recipients())+
        label(tr('Назначение','Destination','יעד'),'<select data-audience><option value="public">'+esc(general())+'</option><option value="private">'+esc(personal())+'</option></select>')+
        label(tr('Название задания','Name','שם המשימה'),'<input data-title maxlength="150" value="'+esc(rows[0].playlist)+'">')+
        label(tr('Сколько роликов','Videos','מספר סרטונים'),'<input type="number" min="1" max="'+rows.length+'" data-limit value="'+(makeCourse?Math.min(30,rows.length):rows.length)+'">')+'</div>'+
        '<p>'+esc(makeCourse?tr('От простого к сложному по вашим отметкам «Знаю», темпу и новой лексике. Близкие повторы будут исключены.','Easy to hard using your known words, speech rate and vocabulary. Near repeats are omitted.','מהקל לקשה לפי המילים המוכרות וקצב הדיבור, ללא חזרות קרובות.'):tr('Сохраним порядок плейлиста.','Original playlist order.','לפי סדר הפלייליסט.'))+'</p>'+
        '<div data-public>'+placementHtml()+'<div class="ma-grid ma-release">'+
        label(tr('Публикация','Release','פרסום'),'<select data-release>'+option('auto',auto())+option('review',review())+'</select>')+
        '<label class="ma-check"><input type="checkbox" data-reuse>'+esc(tr('Добавить уже опубликованные уроки ссылками','Include published lessons as links','הוספת שיעורים שכבר פורסמו כקישורים'))+'</label></div></div></div>'+
        '<div class="ma-actions ma-foot">'+b('archive',tr('Назад','Back','חזרה'))+b('preview',tr('Проверить задание','Preview assignment','בדיקת המשימה'),true)+'</div>');
      const placement=setupPlacement();
      function recipient(){
        const can=model.admin&&q('[data-receiver]').value.startsWith('editor:');
        q('[data-audience]').value=can?'public':'private';
        q('[data-audience]').disabled=!can;
        q('[data-public]').hidden=!can;placement();
      }
      q('[data-receiver]').onchange=recipient;
      q('[data-audience]').onchange=()=>{q('[data-public]').hidden=q('[data-audience]').value==='private';placement();};
      recipient();
      q('[data-ma=preview]').onclick=()=>run(async()=>{
        const selection=placement();
        q('[data-ma=preview]').disabled=true;
        const p=await load('/preview',{ids:rows.map(x=>x.asset_id),playlist_id:playlist,course:makeCourse,
          count:Number(q('[data-limit]').value),target:q('[data-receiver]').value,audience:q('[data-audience]').value,
          ...selection,title:q('[data-title]').value,review:q('[data-release]').value==='review'});
        if(!active)return;
        editSetup={nodes:[...body.childNodes],scroll:q('.ma-setup').scrollTop};
        plan(p);
      },q('[data-ma=preview]'));
    }
    function summary(p){
      const pub=p.audience==='public';
      const names=destinations(p);
      return '<h3 dir="auto">'+esc(p.title)+'</h3><p>'+esc([p.recipient,pub?general():personal(),pub?(names.join(' · ')||tr('Видео дня','Video of the day','סרטוני היום')):'',pub?(p.review?review():auto()):''].filter(Boolean).join(' · '))+'</p>'+
        '<strong>'+p.rows.length+' / '+p.count+' · '+time(p.seconds)+'</strong> '+
        (p.course?esc(p.personalized?tr('Учтены отметки «Знаю».','Using your known words.','לפי סימוני המילים שלך.'):tr('Без отметок «Знаю». Порядок оценён по речи и тексту.','No known marks used. Order estimated from speech and text.','ללא סימוני ידע. הסדר מוערך לפי קצב וטקסט.')):'');
    }
    const releaseLabel=()=>tr('Освободить','Release','שחרור');
    const transferLabel=()=>tr('Передать другому наставнику','Transfer to another mentor','העברה למנחה אחר');
    const notAssigned=()=>tr('Не назначен','Unassigned','לא שויך');
    const dateLabel=x=>{
      const d=new Date(x||'');
      return Number.isFinite(+d)?d.toLocaleString(document.documentElement.lang||'ru'):'';
    };
    function mentorLabel(id,p,activeAgent=false){
      if(!id)return activeAgent?tr('Нет','None','אין'):notAssigned();
      if(id.endsWith(':*'))return id==='editor:*'?tr('Любой редактор','Any editor','כל עורך'):tr('Любой личный наставник','Any personal mentor','כל מנחה אישי');
      return detailTargets.find(x=>x.id===id)?.name || (!activeAgent?p.recipient:'') ||
        tr('Подключённый наставник','Connected mentor','מנחה מחובר');
    }
    function handoffTargets(t,p){
      return detailTargets.filter(x=>(x.role==='editor'||p.audience==='private'&&x.role==='assistant')&&typeof x.id==='string'&&
        x.id.startsWith(x.role+':')&&!x.id.endsWith(':*')&&x.id!==t.assignee&&x.id!==t.active_editor);
    }
    function mayHandoff(t){
      return t?.can_handoff===true&&typeof t.updated_at==='string'&&!!t.updated_at&&
        ['waiting','working','asr_ready','dot_taken'].includes(t.status)&&!t.hidden;
    }
    function taskDetails(t,p){
      const field=(label,value)=>'<small>'+esc(label)+': <bdi>'+esc(String(value))+'</bdi></small>';
      const info=field(tr('Назначен','Assigned to','שויך אל'),mentorLabel(t.assignee,p))+
        field(tr('Сейчас работает','Active mentor','מנחה פעיל'),mentorLabel(t.active_editor,p,true))+
        (t.lease_until?field(tr('Доступ до','Access until','גישה עד'),dateLabel(t.lease_until)):'')+
        (t.updated_at?field(tr('Обновлено','Updated','עדכון אחרון'),dateLabel(t.updated_at)):'')+
        (Number.isInteger(t.checkpoint_rows)?field(tr('Сохранённые строки','Saved rows','שורות שנשמרו'),t.checkpoint_rows):'');
      if(!mayHandoff(t))return info;
      const id='data-task="'+esc(t.task_id)+'"';
      return info+'<div class="ma-actions">'+b('release-task',releaseLabel(),false,id)+
        (handoffTargets(t,p).length?b('transfer-task',transferLabel(),false,id):'')+'</div>'+
        '<div data-handoff-panel hidden></div>';
    }
    function closeHandoff(restore=true){
      const old=handoffChoice;handoffChoice=null;
      if(!old)return;
      old.panel.hidden=true;old.panel.replaceChildren();
      if(restore&&old.el.isConnected)old.el.focus();
    }
    function chooseHandoff(el,p,transfer){
      const task=detailTasks.find(x=>x.task_id===el.dataset.task);
      if(!p||!mayHandoff(task))return;
      const targets=handoffTargets(task,p);
      if(transfer&&!targets.length)return;
      closeHandoff(false);
      const panel=el.closest('.ma-record')?.querySelector('[data-handoff-panel]');
      if(!panel)return;
      handoffChoice={task,targets,panel,el,transfer};
      panel.hidden=false;
      const select=transfer?label(tr('Новый наставник','New mentor','מנחה חדש'),
        '<select data-handoff-target>'+option('',tr('Выберите наставника','Choose a mentor','בחרו מנחה'),'')+
        targets.map(x=>option(x.id,x.name)).join('')+'</select>'):'';
      panel.innerHTML='<p>'+esc(transfer?
        tr('Текущий наставник потеряет доступ к заданию. Новый увидит сохранённые строки.','The current mentor will lose access to the task. The new mentor will see the saved rows.','המנחה הנוכחי יאבד גישה למשימה. המנחה החדש יראה את השורות שנשמרו.'):
        (task.assignee?.startsWith('editor:')?
          tr('Назначение снимется. Задание сможет взять любой доступный редактор. Сохранённые строки останутся.', 'This removes the assignment. Any eligible editor can take the task. Saved rows stay in place.', 'השיוך יוסר. כל עורך מתאים יוכל לקחת את המשימה. השורות שנשמרו יישארו.'):
          tr('Назначение снимется. Задание сможет взять любой подключённый личный наставник. Сохранённые строки останутся.', 'This removes the assignment. Any connected personal mentor can take the task. Saved rows stay in place.', 'השיוך יוסר. כל מנחה אישי מחובר יוכל לקחת את המשימה. השורות שנשמרו יישארו.')))+
        '</p>'+select+'<div class="ma-actions">'+b('cancel-handoff',tr('Отмена','Cancel','ביטול'))+
        b('confirm-handoff',tr('Подтвердить','Confirm','אישור'),true,transfer?'disabled':'')+'</div>';
      const field=panel.querySelector('[data-handoff-target]');
      if(field){
        field.onchange=()=>{panel.querySelector('[data-ma=confirm-handoff]').disabled=!targets.some(x=>x.id===field.value);};
        field.focus();
      }else panel.querySelector('[data-ma=cancel-handoff]').focus();
    }
    async function applyHandoff(){
      const selected=handoffChoice;
      if(!selected||!mayHandoff(selected.task))return;
      const target=selected.transfer?selected.panel.querySelector('[data-handoff-target]').value:null;
      if(selected.transfer&&!selected.targets.some(x=>x.id===target))return;
      const bid=current;
      try {
        await load('/tasks/handoff',{task_id:selected.task.task_id,expected_updated_at:selected.task.updated_at,target});
      }catch(e){
        if(['MENTOR_HANDOFF_STALE','MENTOR_HANDOFF_BLOCKED'].includes(e.message)){
          closeHandoff(false);
          await detail(bid,false).catch(()=>{});
        }
        throw e;
      }
      closeHandoff(false);
      try{await detail(bid,false);}catch(e){
        // The server confirmed the handoff. Keep stale controls unusable if the refresh failed.
        selected.el.closest('.ma-record')?.querySelectorAll('[data-ma=release-task],[data-ma=transfer-task]')
          .forEach(button=>{button.disabled=true;});
        throw e;
      }
      if(active){
        const msg=q('[data-handoff-result]');
        if(msg){
          msg.textContent=selected.transfer?tr('Задание передано.','Task transferred.','המשימה הועברה.'):
            tr('Назначение снято.','Task released.','השיוך הוסר.');
          msg.focus();
        }
      }
    }
    let detailPlan=null;
    function entry(x,p,t){
      const flags=x.metrics.gaps+x.metrics.unresolved;
      return '<article class="ma-record"><div><strong>'+x.ordinal+'. </strong>'+mainLink(x.url,x.title)+
        '<small>'+[time(x.seconds),x.metrics.wpm+' '+tr('слов/мин','wpm','מילים בדקה'),
          p.course&&p.personalized?tr('Знакомо ','Known ','מוכר ')+x.known_percent+'%':'',
          p.course?tr('Новых в курсе ','New in course ','חדש בקורס ')+x.new_in_course:'',
          x.overlap>=50?tr('Совпадение ','Overlap ','חפיפה ')+x.overlap+'%':'',flags?tr('Флаги ASR ','ASR flags ','סימוני תמלול ')+flags:'',
          x.metrics.asr_seconds!=null?'ASR '+x.metrics.asr_seconds+' s':'',x.metrics.retry_seconds!=null?'↻ '+x.metrics.retry_seconds+' s':''].filter(Boolean).join(' · ')+'</small>'+
          (x.metrics.admission?.mode==='best_available_v1'?'<small>'+esc(tr('ASR: остались спорные места','ASR: residual uncertainty','תמלול: נותרה אי-ודאות'))+'</small>':'')+
          (p.course && x.focus?.length?'<small>'+esc(tr('Новые слова','New words','מילים חדשות'))+' · <bdi>'+esc(x.focus.join(' · '))+'</bdi></small>':'')+
          (p.course && x.revisit?.length?'<small>'+esc(tr('Повторение','Revisit','חזרה'))+' · <bdi>'+esc(x.revisit.join(' · '))+'</bdi></small>':'')+'</div>'+
        (t?'<div>'+esc(state(t.status))+(t.url?' · '+mainLink(t.url,tr('Открыть','Open','פתיחה')):'')+
          (t.status==='needs_review'?b('read',tr('Проверить','Review','בדיקה'),true,'data-task="'+t.task_id+'"'):'')+
          taskDetails(t,p)+(t.error||t.error_code?'<small>'+esc(t.error||t.error_code)+'</small>':'')+
          (t.quality?'<small>'+esc(tr('Контекст','Context','הקשר'))+' '+t.quality.context+'/'+t.quality.rows+' · '+esc(tr('По словам','Word sync','סנכרון מילים'))+' '+t.quality.word_timing+'/'+t.quality.rows+'</small>':'')+
          (t.quality?.lessons?.slice(1)||[]).map((url,i)=>mainLink(url,' №'+(i+2))).join('')+'</div>':'')+'</article>';
    }
    function plan(p) {
      snapshot=p;
      const pub=p.audience==='public';
      const best=p.rows.filter(x=>x.metrics?.admission?.mode==='best_available_v1');
      view('plan',summary(p)+'<div class="ma-scroll">'+p.rows.map(x=>entry(x,p)).join('')+
        (p.excluded.length?'<details><summary>'+esc(tr('Пропущено','Skipped','דולגו'))+' · '+p.excluded.length+'</summary>'+
          p.excluded.map(e=>'<p>'+esc(items.find(x=>x.asset_id===e.asset_id)?.title||e.asset_id)+' · '+esc(e.reason==='overlap'?tr('Повтор','Overlap','חזרה')+' '+e.overlap+'%':state(e.reason))+'</p>').join('')+'</details>':'')+'</div>'+
        (pub&&p.rows.length?'<label class="ma-check"><input type="checkbox" data-rights>'+esc(tr('Подтверждаю права на публикацию текста, перевода и скачивание учебного пакета.','I confirm rights to publish the text and translation and allow package downloads.','אני מאשר את הזכויות לפרסום הטקסט, התרגום והורדת החבילה.'))+'</label>':'')+
        (pub&&best.length?'<p>'+esc(tr('Материалы с остаточной неопределённостью ASR: ','Sources with residual ASR uncertainty: ','חומרים עם אי-ודאות בתמלול: '))+best.length+'</p><label class="ma-check"><input type="checkbox" data-best-available>'+esc(tr('Разрешаю подготовить уроки из этих исходников, без утверждения о полном прослушивании или точности ASR.','Allow lessons from these sources without claiming human listening or full ASR accuracy.','אני מאשר הכנת שיעורים ממקורות אלו ללא טענה שההקלטה נבדקה במלואה או שהתמלול מדויק לחלוטין.'))+'</label>':'')+
        '<div class="ma-actions ma-foot">'+(editSetup?b('edit-plan',tr('Изменить задание','Edit assignment','עריכת משימה')):b('archive',name()))+(p.rows.length?b('start',send(),true):'')+'</div>');
      if(q('[data-rights]')){
        const go=q('[data-ma=start]');go.disabled=true;
        const sync=()=>{go.disabled=!q('[data-rights]').checked|| (best.length>0&&(!q('[data-best-available]')?.checked||best.length>10));};
        q('[data-rights]').onchange=sync;
        if(q('[data-best-available]'))q('[data-best-available]').onchange=sync;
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
      detailPlan=p;
      detailTasks=p.tasks;
      detailTargets=Array.isArray(p.targets)?p.targets:[];
      const key=JSON.stringify([p.tasks,detailTargets]);
      if(refresh && snapshot===key)return;
      snapshot=key;
      const old=refresh?q('.ma-scroll')?.scrollTop:0;
      const stats=p.tasks.reduce((a,x)=>{a[x.status]=(a[x.status]||0)+1;return a;},{});
      view('detail',summary(p)+'<div class="ma-actions">'+b('orders',orders())+b('batch',tr('Обновить','Refresh','רענון'),false,'data-batch="'+bid+'"')+
        '<span>'+esc(Object.entries(stats).map(([k,n])=>state(k)+' '+n).join(' · '))+'</span></div>'+
        '<div data-handoff-result role="status" tabindex="-1"></div><div class="ma-scroll">'+p.rows.map(x=>entry(x,p,p.tasks.find(r=>r.asset_id===x.asset_id))).join('')+
        '<details><summary>'+esc(tr('Журнал','Activity','יומן'))+'</summary>'+p.events.map(e=>'<p>'+esc(e.at.slice(0,19).replace('T',' ')+' UTC · '+e.event)+'</p>').join('')+'</details></div>');
      if(old)q('.ma-scroll').scrollTop=old;
      timer=setInterval(()=>{if(active&&!busy&&!handoffChoice&&screen==='detail'&&!body.contains(document.activeElement?.closest('button,input,select,summary,a')))run(()=>detail(bid,true));},18000);
    }
    async function inspect(tid){
      const r=await load('/review',{task_id:tid,action:'read'});
      snapshot={tid,sha:r.sha,reviewToken:r.review_token};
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
    area.addEventListener('keydown',e=>{
      if(e.key==='Enter'&&e.target.tagName==='INPUT')e.preventDefault();
      if(e.key==='Escape'&&handoffChoice&&!busy){e.preventDefault();closeHandoff();}
    });
    area.addEventListener('click',e=>{
      const el=e.target.closest('[data-ma]');if(!el)return;
      const a=el.dataset.ma;
      if(['release-task','transfer-task','cancel-handoff'].includes(a)){
        if(busy||screen!=='detail')return;
        return a==='cancel-handoff'?closeHandoff():chooseHandoff(el,detailPlan,a==='transfer-task');
      }
      if(a==='queue'){stop();return ctx.back();}
      if(a==='pick'||a==='clear'){
        if(a==='clear')chosen.clear();else visible.forEach(x=>chosen.add(x.asset_id));
        for(const c of body.querySelectorAll('[data-asset]'))c.checked=chosen.has(c.dataset.asset);
        return totals();
      }
      if(['preview','new-category','reset-place','unpick'].includes(a))return;
      if(a==='edit-plan' && editSetup && !busy){
        view('plan','');body.replaceChildren(...editSetup.nodes);q('.ma-setup').scrollTop=editSetup.scroll;
        q('[data-ma=preview]').disabled=false;editSetup=null;return;
      }
      run(async()=>{
        if(a==='archive'){opts.pair=null;editSetup=null;return reload();}
        if(a==='orders')return list();
        if(a==='batch')return detail(el.dataset.batch);
        if(a==='assign'||a==='course')return setup(a==='course');
        if(a==='grant')return view('grant','<p>'+esc(tr('Открыть только сведения о выбранных архивах для подбора в чате. Задание не создаётся.','Share selected metadata for planning in chat. No assignment is created.','שיתוף פרטי התמלולים לתכנון בצ׳אט בלבד, ללא הזמנת שיעור.'))+'</p>'+recipients()+
          '<div class="ma-actions">'+b('share',tr('Разрешить','Share','שיתוף'),true)+b('unshare',tr('Закрыть доступ','Remove access','ביטול גישה'))+'</div>');
        if(a==='share'||a==='unshare'){await load('/grant',{ids:[...chosen],target:a==='share'?q('[data-receiver]').value:''});return reload();}
        if(a==='start'){const out=await load('/start',{batch_id:snapshot.batch_id,rights:q('[data-rights]')?.checked===true,best_available:q('[data-best-available]')?.checked===true});chosen.clear();editSetup=null;return detail(out.batch_id);}
        if(a==='confirm-handoff')return applyHandoff();
        if(a==='read')return inspect(el.dataset.task);
        if(a==='approve'||a==='return'){await load('/review',{task_id:snapshot.tid,sha:snapshot.sha,review_token:snapshot.reviewToken,action:a});return detail(current);}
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
