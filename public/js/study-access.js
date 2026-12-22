(() => {
  'use strict';
  const el=id=>document.getElementById(id);
  const box=el('mentor'), list=el('mentorList'), status=el('mentorStatus');
  const labels={
    title:['Что видит мой наставник','What my mentor can see','מה המורה האישי יכול לראות'],
    intro:['Чтобы получать план под свой уровень, выберите данные для помощника. Разрешение действует 30 дней во всех чатах этого подключения. Без разрешения он по-прежнему может предложить открытые материалы.','Choose what to share for a personal study plan. Access lasts 30 days across all chats using this connection. You can use public resources without sharing.','בחרו מה לשתף עם העוזר למשך 30 יום בכל השיחות בחיבור הזה. אפשר ללמוד מחומרים ציבוריים גם ללא שיתוף.'],
    limits:['Дополнительный доступ только для чтения. Видны данные, которые уже синхронизированы. Тексты уроков, файлы, заметки и записи голоса через эту настройку не передаются. Отзыв остановит новые запросы, но предыдущие ответы могут остаться в чате.','This extra access is read-only and limited to synced data. It excludes lesson content, files, notes and voice recordings. Revocation stops future access. Earlier replies may remain in chat.','הגישה הנוספת היא לקריאה בלבד של נתונים שסונכרנו. היא אינה כוללת תוכן שיעורים, קבצים, הערות או הקלטות. ביטול הגישה עוצר בקשות חדשות. תשובות קודמות עשויות להישאר בצ׳אט.'],
    cloud:['Для каталога включите облачное хранение','Enable cloud storage for the catalog','הפעלת אחסון בענן לשיתוף הקטלוג'],
    catalog:['Каталог — названия моих текстов, аудио, видео и атласов, объём и ссылки на уроки','Catalog — titles of my texts, audio, videos and atlases, length and lesson links','קטלוג — כותרות של טקסטים, שמע, סרטונים ואטלסים, אורך וקישורים'],
    words:['Слова, которые я отметил как знакомые','Words I marked as known','מילים שסימנתי כמוכרות'],
    progress:['Прогресс — сколько повторений запланировано и сколько пора сделать. С каталогом также видны место чтения и завершение урока.','Progress — counts of scheduled and due reviews. With catalog access this includes reading position and lesson completion.','התקדמות — מספר החזרות המתוכננות והנדרשות. בשיתוף הקטלוג יופיעו גם מיקום הקריאה וסיום השיעור.'],
    save:['Разрешить на 30 дней','Allow for 30 days','אישור ל־30 יום'],
    revoke:['Отозвать доступ','Revoke access','ביטול גישה'],
    saved:['Выбор сохранён. Вернитесь в чат и попросите составить план ещё раз.','Saved. Return to your chat and ask for a plan again.','נשמר. חזרו לצ׳אט ובקשו תוכנית מחדש.'],
    revoked:['Дополнительный доступ закрыт.','Extra access revoked.','הגישה הנוספת בוטלה.'],
    empty:['Сначала подключите помощника.','Connect an assistant first.','חברו עוזר תחילה.'],
    error:['Не удалось проверить доступ. Обновите страницу.','Could not verify access. Reload the page.','לא ניתן לאמת גישה. רעננו את הדף.'],
    active:['Разрешено до','Allowed until','גישה עד'],
    off:['Дополнительный доступ выключен','Extra access off','הגישה הנוספת כבויה'],
    missing:['Это подключение уже недоступно. Запросите новую ссылку в чате.','This connection is unavailable. Ask for a new link in chat.','החיבור אינו זמין. בקשו קישור חדש בצ׳אט.'],
    target:['Для всех чатов этого подключения','For all chats using this connection','לכל השיחות בחיבור הזה']
  };
  const lang=document.documentElement.lang;
  const t=key=>labels[key][Math.max(0,['ru','en','he'].indexOf(lang))];
  document.querySelectorAll('[data-study]').forEach(node=>node.textContent=t(node.dataset.study));
  const endpoint='/api/me/assistant/study-access';
  const target=()=>location.hash.startsWith('#mentor=')?location.hash.slice(8):'';
  const make=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
  let generation=0;
  async function load(note='') {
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
      for(const row of rows){
        const group=document.createElement('fieldset');
        const title=[row.name,row.client].filter((v,i,a)=>v&&a.indexOf(v)===i).join(' · ');
        group.append(make('legend',title+' · '+new Date(row.created).toLocaleString(lang)));
        if(selected){group.dataset.target='';group.append(make('b',t('target')));}
        const active=row.allowed&&Object.values(row.allowed).some(Boolean);
        group.append(make('p',active?t('active')+' '+new Date(row.expires).toLocaleString(lang):t('off')));
        const fields={};
        const save=make('button',t('save'));
        function changed(){save.disabled=!Object.values(fields).some(x=>x.checked);status.textContent='';}
        for(const key of ['catalog','words','progress']){
          const input=document.createElement('input');
          fields[key]=input;
          input.type='checkbox';
          input.name=key;
          input.disabled=key==='catalog'&&!state.cloud;
          input.checked=!input.disabled&&!!row.allowed?.[key];
          input.onchange=changed;
          const label=document.createElement('label');
          label.append(input,make('span',t(key)));
          group.append(label);
        }
        async function write(remove){
          group.disabled=true;
          const data={connection:row.id};
          for(const [name,node] of Object.entries(fields))data[name]=!remove&&node.checked;
          try {
            const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json','X-LP-CSRF':me.csrf},body:JSON.stringify(data)});
            if(!r.ok||!(await r.json()).ok) throw Error();
            await load(t(remove?'revoked':'saved'));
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
        list.append(group);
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
