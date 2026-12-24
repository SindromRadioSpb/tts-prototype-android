(() => {
  'use strict';
  const el=id=>document.getElementById(id);
  const box=el('mentor'), list=el('mentorList'), status=el('mentorStatus');
  const labels={
    plan:['Мой учебный план — активная цель, указанная профессия, навыки, программа, ссылки на материалы, место остановки и подтверждённые итоги, включая прикреплённые вами результаты упражнений. Помощник сможет предложить изменения и новый итог. Вы сами решаете, что сохранить.','My learning plan — active goal, occupation if supplied, priorities, program, material links, checkpoint and confirmed results, including exercise records you attach. Your assistant can propose changes and a result. You decide what to save.','תוכנית הלימודים שלי — יעד פעיל, מקצוע אם צוין, מיומנויות, תוכנית, קישורים, נקודת עצירה וסיכומים שאושרו, כולל תוצאות תרגילים שצירפתם. העוזר יוכל להציע שינויים וסיכום. אתם מחליטים מה יישמר.'],
    review:['Повторение слов в чате — помощник получает до 15 ваших слов на повторение с переводом, спрашивает их и передаёт ответы. Оценивает сервер. Результат меняет ваше расписание повторений. Запись можно отменить в течение суток.','Word review in chat — your assistant gets up to 15 of your due words with meanings, asks them and passes on your answers. The server grades them. Results change your review schedule. You can undo them within 24 hours.','חזרה על מילים בצ׳אט — העוזר מקבל עד 15 מילים שלכם לחזרה עם תרגום, שואל ומעביר את התשובות. השרת בודק אותן. התוצאות משנות את לוח החזרות שלכם. אפשר לבטל בתוך 24 שעות.'],
    resetDrafts:['При изменении или отзыве доступа черновики этого помощника будут удалены. Утверждённый план и итоги сохранятся.','Changing or revoking access deletes pending drafts from this connection. Your approved plan and results stay saved.','שינוי או ביטול הרשאה ימחקו את הטיוטות של החיבור הזה. התוכנית והתוצאות שאושרו יישמרו.'],
    title:['Что видит мой наставник','What my mentor can see','מה המורה האישי יכול לראות'],
    intro:['Чтобы получать план под свой уровень, выберите данные для помощника. Разрешение действует 30 дней во всех чатах этого подключения. Без разрешения он по-прежнему может предложить открытые материалы.','Choose what to share for a personal study plan. Access lasts 30 days across all chats using this connection. You can use public resources without sharing.','בחרו מה לשתף עם העוזר למשך 30 יום בכל השיחות בחיבור הזה. אפשר ללמוד מחומרים ציבוריים גם ללא שיתוף.'],
    limits:['Доступ к плану и доступ к вашему каталогу выдаются отдельно. Сведения о материалах и прогрессе доступны только для чтения после синхронизации. Тексты уроков, файлы, заметки и записи голоса через эту настройку не передаются. Отзыв остановит новые запросы, но предыдущие ответы могут остаться в чате.','Plan and catalog permissions are separate. Synced catalog and progress data are read-only. It excludes lesson content, files, notes and voice recordings. Revocation stops future access. Earlier replies may remain in chat.','הרשאות התוכנית והקטלוג נפרדות. נתוני הקטלוג וההתקדמות שסונכרנו הם לקריאה בלבד. היא אינה כוללת תוכן שיעורים, קבצים, הערות או הקלטות. ביטול הגישה עוצר בקשות חדשות. תשובות קודמות עשויות להישאר בצ׳אט.'],
    cloud:['Для каталога включите облачное хранение','Enable cloud storage for the catalog','הפעלת אחסון בענן לשיתוף הקטלוג'],
    catalog:['Каталог — названия моих текстов, аудио, видео и атласов, объём и ссылки на уроки','Catalog — titles of my texts, audio, videos and atlases, length and lesson links','קטלוג — כותרות של טקסטים, שמע, סרטונים ואטלסים, אורך וקישורים'],
    selection:['Подбор по автору и теме. Если также разрешены слова и прогресс, сервер сопоставит лексику материала с профилем и покажет долю знакомых слов.','Search by author and topic. With words and progress also enabled, the server compares vocabulary with your profile and shares the percentage of familiar words.','בחירה לפי מחבר ונושא. באישור שיתוף מילים והתקדמות השרת ישווה את מילות החומר לפרופיל וישתף את אחוז המילים המוכרות.'],
    words:['Слова, которые я отметил как знакомые','Words I marked as known','מילים שסימנתי כמוכרות'],
    progress:['Прогресс — сколько повторений запланировано и сколько пора сделать. С каталогом также видны место чтения и завершение урока.','Progress — counts of scheduled and due reviews. With catalog access this includes reading position and lesson completion.','התקדמות — מספר החזרות המתוכננות והנדרשות. בשיתוף הקטלוג יופיעו גם מיקום הקריאה וסיום השיעור.'],
    save:['Разрешить на 30 дней','Allow for 30 days','אישור ל־30 יום'],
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
        provider.open=connections.some(r=>r.id===updated);
        const header=make('summary',title);
        const count=connections.filter(hasAccess).length;
        const badge=count?t('on')+(connections.length>1?' ('+count+'/'+connections.length+')':''):t('off');
        header.append(make('small',last(primary)+' · '+badge));
        provider.append(header);
        if(others.length)provider.append(make('p',t('separate')));
        provider.append(form(primary));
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
      function form(row,title){
        const group=document.createElement('fieldset');
        group.append(make('legend',title||t('created')+' · '+date(row.created)));
        group.append(make('small',last(row)));
        if(selected){group.dataset.target='';group.append(make('b',t('target')));}
        const active=hasAccess(row);
        group.append(make('p',active?t('active')+' '+new Date(row.expires).toLocaleString(lang):t('off')));
        const fields={};
        const save=make('button',t('save'));
        function changed(){
          fields.selection.disabled=!fields.catalog.checked;
          if(fields.selection.disabled)fields.selection.checked=false;
          save.disabled=!Object.values(fields).some(x=>x.checked);status.textContent='';}
        for(const key of ['plan','review','catalog','selection','words','progress']){
          const input=document.createElement('input');
          fields[key]=input;
          input.type='checkbox';
          input.name=key;
          input.disabled=(key==='catalog'&&!state.cloud)||(key==='selection'&&!fields.catalog.checked);
          input.checked=!input.disabled&&!!row.allowed?.[key];
          input.onchange=changed;
          const label=document.createElement('label');
          label.append(input,make('span',t(key)));
          group.append(label);
        }
        if(row.allowed?.plan)group.append(make('small',t('resetDrafts')));
        async function write(remove){
          group.disabled=true;
          const data={connection:row.id,expected:row.expected};
          for(const [name,node] of Object.entries(fields))data[name]=!remove&&node.checked;
          try {
            const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json','X-LP-CSRF':me.csrf},body:JSON.stringify(data)});
            if(r.status===409){await load(t('conflict'),row.id);status.focus();return;}
            if(!r.ok||!(await r.json()).ok) throw Error();
            await load(t(remove?'revoked':'saved'),row.id);
          } catch {status.textContent=t('error');group.disabled=false;}
        }
        save.type='button';save.className='ap-btn ap-primary';save.disabled=!active;
        save.onclick=()=>write(false);
        group.append(save);
        if(active){
          const revoke=make('button',t('revoke'));
          revoke.type='button';revoke.className='ap-btn';revoke.onclick=()=>write(true);
          group.append(revoke);
        }
        return group;
      }
    }catch{if(ticket===generation)status.textContent=t('error');}
  }
  box.addEventListener('toggle',()=>{if(box.open)load();});
  async function openTarget() {
    if(!location.hash.startsWith('#mentor'))return;
    await window.AssistantPage.ready;
    if(box.open)await load();else box.open=true;
    box.scrollIntoView({block:'start'});
  }
  window.addEventListener('hashchange',openTarget);
  openTarget();
})();
