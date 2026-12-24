// What a tutor can be allowed to see: one list for the assistant page and for the connection screen.
(() => {
  'use strict';
  const labels={
    plan:['Учебный план — цель, программа, место остановки и подтверждённые итоги. Наставник предлагает изменения, сохраняете их вы.','Study plan — your goal, program, stopping place and confirmed results. Your tutor suggests changes, you decide what to save.','תוכנית הלימודים — היעד, התוכנית, נקודת העצירה והסיכומים שאישרתם. המורה מציע שינויים, ואתם מחליטים מה יישמר.'],
    review:['Повторение слов в чате — до 15 слов с переводом за раз. Ответы меняют расписание повторений, отменить можно в течение суток.','Word review in the chat — up to 15 words with meanings at a time. Answers change your review schedule. You can undo them within 24 hours.','חזרה על מילים בצ׳אט — עד 15 מילים עם תרגום בכל פעם. התשובות משנות את לוח החזרות, ואפשר לבטל בתוך 24 שעות.'],
    catalog:['Каталог — названия ваших текстов, аудио, видео и атласов, их объём и ссылки. Без содержания.','Catalog — titles, length and links of your texts, audio, videos and atlases. Not their content.','קטלוג — כותרות, אורך וקישורים של הטקסטים, השמע, הסרטונים והאטלסים שלכם. ללא התוכן.'],
    selection:['Подбор материалов — поиск по автору и теме и доля знакомых слов в тексте.','Choosing materials — search by author and topic, and the share of familiar words in a text.','בחירת חומרים — חיפוש לפי מחבר ונושא ושיעור המילים המוכרות בטקסט.'],
    words:['Знакомые слова — те, что вы отметили сами.','Known words — the ones you marked yourself.','מילים מוכרות — אלה שסימנתם בעצמכם.'],
    progress:['Прогресс — сколько слов пора повторить, где вы остановились в тексте и что закончили.','Progress — how many words are due, where you stopped in a text and what you finished.','התקדמות — כמה מילים ממתינות לחזרה, איפה עצרתם בטקסט ומה סיימתם.'],
    pick:['Выбрать отдельно','Choose separately','בחירה פרטנית']
  };
  const keys=['plan','review','catalog','selection','words','progress'];
  const locale=()=>window.appGetLocale?.()||document.documentElement.lang;
  const t=key=>labels[key][Math.max(0,['ru','en','he'].indexOf(locale()))];
  const make=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
  // Everything is described; the choice itself stays folded. start says which items are on, changed hears every change.
  function chooser({cloud,start=()=>true,changed=()=>{}}){
    const fields={},seen=document.createElement('ul'),choose=document.createElement('details');
    seen.className='study-seen';
    choose.append(make('summary',t('pick')));
    const allowed=key=>!fields[key].disabled&&fields[key].checked;
    function refresh(){
      fields.selection.disabled=!fields.catalog.checked;
      if(fields.selection.disabled)fields.selection.checked=false;
      const on=keys.filter(allowed);
      seen.replaceChildren(...on.map(key=>make('li',t(key))));
      changed(on);
    }
    for(const key of keys){
      const input=fields[key]=document.createElement('input');
      input.type='checkbox';
      input.name=key;
      input.disabled=['catalog','selection'].includes(key)&&!cloud;
      input.checked=!input.disabled&&start(key);
      input.onchange=()=>{
        // The search needs the catalog, so it comes back together with it.
        if(key==='catalog'&&input.checked){fields.selection.disabled=false;fields.selection.checked=true;}
        refresh();
      };
      const label=document.createElement('label');
      label.append(input,make('span',t(key).split(' — ')[0]));
      choose.append(label);
    }
    return {seen,choose,keys,refresh,values:()=>Object.fromEntries(keys.map(key=>[key,allowed(key)]))};
  }
  window.StudyItems={chooser};
})();
