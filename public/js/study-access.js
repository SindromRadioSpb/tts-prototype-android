(() => {
  'use strict';
  const el=id=>document.getElementById(id);
  const box=el('mentor'), list=el('mentorList'), status=el('mentorStatus');
  const labels={
    resetDrafts:['При изменении или отзыве доступа черновики этого помощника будут удалены. Утверждённый план и итоги сохранятся.','Changing or revoking access deletes pending drafts from this connection. Your approved plan and results stay saved.','שינוי או ביטול הרשאה ימחקו את הטיוטות של החיבור הזה. התוכנית והתוצאות שאושרו יישמרו.'],
    title:['Что видит мой наставник','What my mentor can see','מה המורה האישי יכול לראות'],
    intro:['Чтобы занятия шли по вашему уровню, откройте наставнику данные об учёбе. Хватит одной кнопки. Доступ действует, пока вы его не отзовёте.','To get lessons at your level, let your tutor see your study data. One button is enough. Access lasts until you revoke it.','כדי לקבל שיעורים ברמה שלכם, אפשרו למורה לראות את נתוני הלימוד. לחיצה אחת מספיקה. הגישה בתוקף עד שתבטלו אותה.'],
    limits:['Доступ к плану и доступ к вашему каталогу выдаются отдельно. Сведения о материалах и прогрессе доступны только для чтения после синхронизации. Тексты уроков, файлы, заметки и записи голоса через эту настройку не передаются. Отзыв остановит новые запросы, но предыдущие ответы могут остаться в чате.','Plan and catalog permissions are separate. Synced catalog and progress data are read-only. It excludes lesson content, files, notes and voice recordings. Revocation stops future access. Earlier replies may remain in chat.','הרשאות התוכנית והקטלוג נפרדות. נתוני הקטלוג וההתקדמות שסונכרנו הם לקריאה בלבד. היא אינה כוללת תוכן שיעורים, קבצים, הערות או הקלטות. ביטול הגישה עוצר בקשות חדשות. תשובות קודמות עשויות להישאר בצ׳אט.'],
    cloud:['Для каталога включите облачное хранение','Enable cloud storage for the catalog','הפעלת אחסון בענן לשיתוף הקטלוג'],
    save:['Разрешить выбранное','Allow selected','אישור הבחירה'],
    all:['Разрешить всё','Allow all','אישור הכול'],
    renew:['Сделать доступ бессрочным','Remove the time limit','גישה ללא הגבלת זמן'],
    update:['Сохранить выбор','Save choice','שמירת הבחירה'],
    will:['Наставник увидит','Your tutor will see','המורה יראה'],
    sees:['Наставник видит','Your tutor can see','המורה רואה'],
    more:['Подробнее о доступе','More about access','עוד על הגישה'],
    revoke:['Отозвать доступ','Revoke access','ביטול גישה'],
    conflict:['Разрешения изменились или истекли. Показан актуальный выбор. Проверьте его и подтвердите заново.','Permissions changed or expired. Review the updated selection before confirming again.','ההרשאות השתנו או פג תוקפן. בדקו את הבחירה העדכנית ואשרו שוב.'],
    saved:['Выбор сохранён. Вернитесь в чат и повторите запрос.','Saved. Return to your chat and repeat your request.','נשמר. חזרו לשיחה וחזרו על הבקשה.'],
    revoked:['Дополнительный доступ закрыт.','Extra access revoked.','הגישה הנוספת בוטלה.'],
    empty:['Сначала подключите помощника.','Connect an assistant first.','חברו עוזר תחילה.'],
    error:['Не удалось проверить доступ. Обновите страницу.','Could not verify access. Reload the page.','לא ניתן לאמת גישה. רעננו את הדף.'],
    active:['Разрешено до','Allowed until','גישה עד'],
    open:['Доступ открыт, пока вы его не отзовёте','Access is open until you revoke it','הגישה פתוחה עד שתבטלו אותה'],
    off:['Дополнительный доступ выключен','Extra access off','הגישה הנוספת כבויה'],
    missing:['Этот чат подключён не к тому аккаунту LinguistPro, в который вы вошли здесь, или уже отключён. В настройках чата отключите плагин LinguistPro и подключите его заново: на экране подключения будет видно, какой это аккаунт.','This chat is connected to a different LinguistPro account from the one you are signed in to here, or it is already disconnected. In the chat settings, disconnect the LinguistPro plugin and connect it again: the connection screen shows which account it is.','הצ׳אט הזה מחובר לחשבון LinguistPro אחר מזה שאליו נכנסתם כאן, או שכבר נותק. בהגדרות הצ׳אט נתקו את התוסף LinguistPro וחברו אותו מחדש: במסך החיבור רואים לאיזה חשבון.'],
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
        group.append(make('p',active?!row.expires?t('open'):t('active')+' '+new Date(row.expires).toLocaleDateString(lang,{day:'numeric',month:'long',year:'numeric'}):t('off')));
        // Everything is chosen in advance and described. Nothing opens until the button is pressed.
        const save=make('button',''),title2=make('p','');
        title2.className='study-will';
        const items=window.StudyItems.chooser({cloud:state.cloud,start:key=>active?!!row.allowed[key]:true,changed(on){
          const same=active&&items.keys.every(key=>on.includes(key)===!!row.allowed[key]);
          title2.textContent=t(same?'sees':'will')+':';title2.hidden=!on.length;
          save.textContent=t(active?same?'renew':'update':on.length===items.keys.length?'all':'save');
          save.disabled=!on.length;
          // An unchanged choice with no end date needs no button.
          save.hidden=same&&!row.expires;
          status.textContent='';
        }});
        items.refresh();
        if(row.allowed?.plan)items.choose.append(make('small',t('resetDrafts')));
        group.append(title2,items.seen);
        async function write(remove){
          group.disabled=true;
          const data={connection:row.id,expected:row.expected,...items.values()};
          if(remove)for(const name of items.keys)data[name]=false;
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
        group.append(items.choose);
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
