(() => {
  'use strict';
  const el=id=>document.getElementById(id);
  const box=el('mentor'), list=el('mentorList'), status=el('mentorStatus');
  const labels={
    plan:['Учебный план — цель, программа, место остановки и подтверждённые итоги. Наставник предлагает изменения, сохраняете их вы.','Study plan — your goal, program, stopping place and confirmed results. Your tutor suggests changes, you decide what to save.','תוכנית הלימודים — היעד, התוכנית, נקודת העצירה והסיכומים שאישרתם. המורה מציע שינויים, ואתם מחליטים מה יישמר.'],
    review:['Повторение слов в чате — до 15 слов с переводом за раз. Ответы меняют расписание повторений, отменить можно в течение суток.','Word review in the chat — up to 15 words with meanings at a time. Answers change your review schedule. You can undo them within 24 hours.','חזרה על מילים בצ׳אט — עד 15 מילים עם תרגום בכל פעם. התשובות משנות את לוח החזרות, ואפשר לבטל בתוך 24 שעות.'],
    resetDrafts:['При изменении или отзыве доступа черновики этого помощника будут удалены. Утверждённый план и итоги сохранятся.','Changing or revoking access deletes pending drafts from this connection. Your approved plan and results stay saved.','שינוי או ביטול הרשאה ימחקו את הטיוטות של החיבור הזה. התוכנית והתוצאות שאושרו יישמרו.'],
    title:['Что видит мой наставник','What my mentor can see','מה המורה האישי יכול לראות'],
    intro:['Чтобы занятия шли по вашему уровню, откройте наставнику данные об учёбе. Хватит одной кнопки, доступ закроется сам через 30 дней.','To get lessons at your level, let your tutor see your study data. One button is enough, and access ends by itself after 30 days.','כדי לקבל שיעורים ברמה שלכם, אפשרו למורה לראות את נתוני הלימוד. לחיצה אחת מספיקה, והגישה נסגרת לבד אחרי 30 יום.'],
    limits:['Доступ к плану и доступ к вашему каталогу выдаются отдельно. Сведения о материалах и прогрессе доступны только для чтения после синхронизации. Тексты уроков, файлы, заметки и записи голоса через эту настройку не передаются. Отзыв остановит новые запросы, но предыдущие ответы могут остаться в чате.','Plan and catalog permissions are separate. Synced catalog and progress data are read-only. It excludes lesson content, files, notes and voice recordings. Revocation stops future access. Earlier replies may remain in chat.','הרשאות התוכנית והקטלוג נפרדות. נתוני הקטלוג וההתקדמות שסונכרנו הם לקריאה בלבד. היא אינה כוללת תוכן שיעורים, קבצים, הערות או הקלטות. ביטול הגישה עוצר בקשות חדשות. תשובות קודמות עשויות להישאר בצ׳אט.'],
    cloud:['Для каталога включите облачное хранение','Enable cloud storage for the catalog','הפעלת אחסון בענן לשיתוף הקטלוג'],
    catalog:['Каталог — названия ваших текстов, аудио, видео и атласов, их объём и ссылки. Без содержания.','Catalog — titles, length and links of your texts, audio, videos and atlases. Not their content.','קטלוג — כותרות, אורך וקישורים של הטקסטים, השמע, הסרטונים והאטלסים שלכם. ללא התוכן.'],
    selection:['Подбор материалов — поиск по автору и теме и доля знакомых слов в тексте.','Choosing materials — search by author and topic, and the share of familiar words in a text.','בחירת חומרים — חיפוש לפי מחבר ונושא ושיעור המילים המוכרות בטקסט.'],
    words:['Знакомые слова — те, что вы отметили сами.','Known words — the ones you marked yourself.','מילים מוכרות — אלה שסימנתם בעצמכם.'],
    progress:['Прогресс — сколько слов пора повторить, где вы остановились в тексте и что закончили.','Progress — how many words are due, where you stopped in a text and what you finished.','התקדמות — כמה מילים ממתינות לחזרה, איפה עצרתם בטקסט ומה סיימתם.'],
    save:['Разрешить на 30 дней','Allow for 30 days','אישור ל־30 יום'],
    all:['Разрешить всё на 30 дней','Allow all for 30 days','אישור הכול ל־30 יום'],
    renew:['Продлить на 30 дней','Extend for 30 days','הארכה ל־30 יום'],
    update:['Сохранить выбор на 30 дней','Save choice for 30 days','שמירת הבחירה ל־30 יום'],
    will:['Наставник увидит','Your tutor will see','המורה יראה'],
    sees:['Наставник видит','Your tutor can see','המורה רואה'],
    pick:['Выбрать отдельно','Choose separately','בחירה פרטנית'],
    more:['Подробнее о доступе','More about access','עוד על הגישה'],
    revoke:['Отозвать доступ','Revoke access','ביטול גישה'],
    conflict:['Разрешения изменились или истекли. Показан актуальный выбор. Проверьте его и подтвердите заново.','Permissions changed or expired. Review the updated selection before confirming again.','ההרשאות השתנו או פג תוקפן. בדקו את הבחירה העדכנית ואשרו שוב.'],
    saved:['Выбор сохранён. Вернитесь в чат и повторите запрос.','Saved. Return to your chat and repeat your request.','נשמר. חזרו לשיחה וחזרו על הבקשה.'],
    revoked:['Дополнительный доступ закрыт.','Extra access revoked.','הגישה הנוספת בוטלה.'],
    empty:['Сначала подключите помощника.','Connect an assistant first.','חברו עוזר תחילה.'],
    error:['Не удалось проверить доступ. Обновите страницу.','Could not verify access. Reload the page.','לא ניתן לאמת גישה. רעננו את הדף.'],
    active:['Разрешено до','Allowed until','גישה עד'],
    off:['Дополнительный доступ выключен','Extra access off','הגישה הנוספת כבויה'],
    missing:['Это подключение уже недоступно. Запросите новую ссылку в чате.','This connection is unavailable. Ask for a new link in chat.','החיבור אינו זמין. בקשו קישור חדש בצ׳אט.'],
    last:['Последний запрос','Last request','בקשה אחרונה'],
    created:['Подключено','Connected','מועד החיבור'],
    never:['Запросов пока не было','No requests yet','עדיין אין בקשות'],
    other:['Другие подключения','Other connections','חיבורים נוספים'],
    on:['Доступ разрешён','Access granted','הגישה אושרה'],
    separate:['Каждое подключение получает доступ отдельно. Сначала показано то, которым пользовались последним.','Permissions apply separately to each connection. The most recently used one appears first.','לכל חיבור יש הרשאות נפרדות. החיבור שהיה בשימוש לאחרונה מוצג ראשון.'],
    target:['Для всех чатов этого подключения','For all chats using this connection','לכל השיחות בחיבור הזה']
  };
  const lang=document.documentElement.lang;
  const t=key=>labels[key][Math.max(0,['ru','en','he'].indexOf(lang))];
  document.querySelectorAll('[data-study]').forEach(node=>node.textContent=t(node.dataset.study));
  const endpoint='/api/me/assistant/study-access';
  const target=()=>location.hash.startsWith('#mentor=')?location.hash.slice(8):'';
  const make=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
  let generation=0;
  async function load(note='',updated='') {
    const ticket=++generation;
    list.replaceChildren();
    status.textContent='';
    try {
      const get=async url=>{
        const r=await fetch(url,{cache:'no-store'});
        if(!r.ok)throw Error();
        return r.json();
      };
      const me=await get('/api/auth/me');
      const state=await get(endpoint);
      if(ticket!==generation)return;
      el('mentorCloud').hidden=state.cloud;
      const selected=target();
      const rows=state.connections.filter(row=>!selected||row.id===selected);
      status.textContent=rows.length?note:t(selected?'missing':'empty');
      const date=value=>new Date(value).toLocaleString(lang,{dateStyle:'short',timeStyle:'short'});
      const last=row=>row.lastUsed?t('last')+' · '+date(row.lastUsed):t('never');
      const hasAccess=row=>row.allowed&&Object.values(row.allowed).some(Boolean);
      const groups=new Map();
      for(const row of rows){
        if(!groups.has(row.client))groups.set(row.client,[]);
        groups.get(row.client).push(row);
      }
      for(const [client,connections] of groups){
        connections.sort((a,b)=>(Date.parse(b.lastUsed)||0)-(Date.parse(a.lastUsed)||0) ||
          Date.parse(b.created)-Date.parse(a.created));
        const [primary,...others]=connections;
        const title=[primary.name,client].filter((v,i,a)=>v&&a.indexOf(v)===i).join(' · ');
        if(selected){list.append(form(primary,title));continue;}
        const provider=document.createElement('details');
        provider.className='study-provider';
        provider.open=groups.size===1||connections.some(r=>r.id===updated);
        const header=make('summary',title);
        const count=connections.filter(hasAccess).length;
        const badge=count?t('on')+(connections.length>1?' ('+count+'/'+connections.length+')':''):t('off');
        header.append(make('small',last(primary)+' · '+badge));
        provider.append(header);
        if(others.length)provider.append(make('p',t('separate')));
        provider.append(form(primary,'',true));
        if(others.length){
          const history=document.createElement('details');
          history.className='study-others';
          history.open=others.some(r=>r.id===updated);
          const grants=others.filter(hasAccess).length;
          history.append(make('summary',t('other')+' ('+others.length+')'+(grants?' · '+t('on')+' ('+grants+')':'')));
          for(const row of others)history.append(form(row));
          provider.append(history);
        }
        list.append(provider);
      }
      function form(row,title,brief){
        const group=document.createElement('fieldset');
        group.append(make('legend',title||t('created')+' · '+date(row.created)));
        if(!brief)group.append(make('small',last(row)));
        if(selected){group.dataset.target='';group.append(make('b',t('target')));}
        const active=hasAccess(row);
        group.append(make('p',active?t('active')+' '+new Date(row.expires).toLocaleDateString(lang,{day:'numeric',month:'long',year:'numeric'}):t('off')));
        // Everything is chosen in advance and described. Nothing opens until the button is pressed.
        const fields={},seen=document.createElement('ul'),choose=document.createElement('details'),save=make('button','');
        const title2=make('p','');title2.className='study-will';
        seen.className='study-seen';
        choose.append(make('summary',t('pick')));
        const allowed=key=>!fields[key].disabled&&fields[key].checked;
        const same=()=>Object.keys(fields).every(key=>allowed(key)===!!row.allowed?.[key]);
        function changed(){
          fields.selection.disabled=!fields.catalog.checked;
          if(fields.selection.disabled)fields.selection.checked=false;
          const names=Object.keys(fields),on=names.filter(allowed);
          seen.replaceChildren(...on.map(key=>make('li',t(key))));
          title2.textContent=t(active&&same()?'sees':'will')+':';title2.hidden=!on.length;
          save.textContent=t(active?same()?'renew':'update':on.length===names.length?'all':'save');
          save.disabled=!on.length;status.textContent='';
        }
        for(const key of ['plan','review','catalog','selection','words','progress']){
          const input=document.createElement('input');
          fields[key]=input;
          input.type='checkbox';
          input.name=key;
          input.disabled=['catalog','selection'].includes(key)&&!state.cloud;
          input.checked=!input.disabled&&(active?!!row.allowed[key]:true);
          input.onchange=()=>{
            // The search needs the catalog, so it comes back together with it.
            if(key==='catalog'&&input.checked){fields.selection.disabled=false;fields.selection.checked=true;}
            changed();
          };
          const label=document.createElement('label');
          label.append(input,make('span',t(key).split(' — ')[0]));
          choose.append(label);
        }
        changed();
        if(row.allowed?.plan)choose.append(make('small',t('resetDrafts')));
        group.append(title2,seen);
        async function write(remove){
          group.disabled=true;
          const data={connection:row.id,expected:row.expected};
          for(const [name,node] of Object.entries(fields))data[name]=!remove&&!node.disabled&&node.checked;
          try {
            const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json','X-LP-CSRF':me.csrf},body:JSON.stringify(data)});
            if(r.status===409){await load(t('conflict'),row.id);status.focus();return;}
            if(!r.ok||!(await r.json()).ok) throw Error();
            await load(t(remove?'revoked':'saved'),row.id);
          } catch {status.textContent=t('error');group.disabled=false;}
        }
        save.type='button';save.className='ap-btn ap-primary';
        save.onclick=()=>write(false);
        group.append(save);
        if(active){
          const revoke=make('button',t('revoke'));
          revoke.type='button';revoke.className='ap-btn';revoke.onclick=()=>write(true);
          group.append(revoke);
        }
        group.append(choose);
        return group;
      }
    }catch{if(ticket===generation)status.textContent=t('error');}
  }
  box.addEventListener('toggle',()=>{if(box.open)load();});
  async function openTarget() {
    if(!location.hash.startsWith('#mentor'))return;
    await window.AssistantPage.ready;
    // The section that has just opened loads itself through its toggle event.
    if(!box.open)box.open=true;else if(generation)await load();
    box.scrollIntoView({block:'start'});
  }
  window.addEventListener('hashchange',openTarget);
  openTarget();
})();
