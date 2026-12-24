import {lang,dictionary,t,el,div,heading,eyebrow,p,hint,badge,button,select,field,weekday,date,fullDate,minutes,text,material} from './ui.js?v=1107';
dictionary({
  calendar:'Календарь занятий|Session calendar|לוח המפגשים',
  month:'Месяц занятий|Study month|חודש לימוד',
  earlierMonth:'Предыдущий месяц занятий|Previous study month|חודש הלימוד הקודם',
  laterMonth:'Следующий месяц занятий|Next study month|חודש הלימוד הבא',
  selectDate:'Выберите дату с занятием. Даты указаны по расписанию программы.|Choose a scheduled day to see its sessions. Dates follow the program schedule.|בחרו תאריך מסומן להצגת המפגש. התאריכים לפי התוכנית.',
  recordedAt:'Итог подтверждён {0}|Result confirmed on {0}|התוצאה אושרה ב־{0}',
  criterion:'Запланировано|Scheduled|מתוכנן',
  backToNext:'К ближайшему занятию|Jump to next session|למפגש הבא',
  weekStart:'Начало недели|Week starts on|תחילת השבוע'
});
const monthKey=day=>day.slice(0,7);
export function calendar(v){
  const p1=v.program,events=new Map(),months=new Set();
  const n=v.log.length;
  for(const [i,lesson] of p1.lessons.entries()){
    if(!events.has(lesson.date))events.set(lesson.date,[]);
    events.get(lesson.date).push({lesson,index:i,r:v.log[i]});
    months.add(monthKey(lesson.date));
  }
  const options=[...months].sort();
  if(!options.length)return null;
  const current=v.next?.date||p1.lessons.at(-1).date;
  const format=new Intl.DateTimeFormat(lang,{year:'numeric',month:'long',timeZone:'UTC'});
  const grid=div('calendarGrid');
  const details=el('div',{class:'calendarNotes','aria-live':'polite','aria-atomic':'true'});
  const selectMonth=select('study_month',monthKey(current),options,k=>format.format(new Date(k+'-01T00:00:00Z')));
  selectMonth.setAttribute('aria-label',t('month'));
  const prev=button('',()=>move(-1),'quiet','chevron-left',{'aria-label':t('earlierMonth')});
  const next=button('',()=>move(1),'quiet','chevron-right',{'aria-label':t('laterMonth')});
  const changeMonth=value=>{
    selectMonth.value=value;
    const dates=[...events.keys()].filter(x=>monthKey(x)===value);
    draw(dates.includes(current)?current:dates[0]);
  };
  function move(by){
    const value=options[selectMonth.selectedIndex+by];
    if(value)changeMonth(value);
  }
  function show(day){
    const items=events.get(day);
    for(const node of grid.querySelectorAll('button'))node.setAttribute('aria-pressed',String(node.dataset.date===day));
    details.replaceChildren(eyebrow(date(day,null,true)),...items.map(({lesson,index,r})=>{
      const state=r?'alreadyDone':index===n?'next':'coming';
      return div('note',badge(t(state),r?'positive':index===n?'amber':''),text(lesson.title,'h3'),
        hint([t('lesson',index+1),t(lesson.skill),minutes(lesson.minutes||p1.minutes)].join(' · ')),
        lesson.task!==lesson.title&&text(lesson.task,'p'),
        r&&(r.material||r.link)?material(r.material,r.link):material(lesson.source,lesson.link),
        r&&hint(t('recordedAt',fullDate(r.at))),r&&text(r.summary,'p'));
    }));
  }
  function draw(day){
    const month=monthKey(day);
    selectMonth.value=month;
    const [y,m]=month.split('-').map(Number);
    const offset=new Date(Date.UTC(y,m-1,1)).getUTCDay();
    const count=new Date(Date.UTC(y,m,0)).getUTCDate();
    prev.disabled=selectMonth.selectedIndex===0;next.disabled=selectMonth.selectedIndex===options.length-1;
    const all=[0,1,2,3,4,5,6].map(d=>el('span',{class:'weekday'},weekday(d)));
    for(let i=0;i<offset;i++)all.push(el('span',{'aria-hidden':'true'}));
    for(let i=1;i<=count;i++){
      const iso=month+'-'+String(i).padStart(2,'0'),items=events.get(iso);
      if(!items){all.push(el('span',{'aria-hidden':'true',class:'day'},String(i)));continue;}
      const status=items.some(x=>x.index===n)?'next':items.every(x=>x.r)?'alreadyDone':'coming';
      const title=[date(iso,null,true),t(status),...items.map(x=>x.lesson.title)].join(' · ');
      all.push(el('button',{type:'button',class:'day '+status,'aria-current':iso===v.today?'date':null,
        'aria-label':title,title,'data-date':iso,onclick:()=>show(iso)},String(i)));
    }
    grid.replaceChildren(...all);
    show(day);
  }
  selectMonth.onchange=()=>changeMonth(selectMonth.value);
  grid.onkeydown=e=>{
    const direction=lang==='he'?-1:1;
    const keys={ArrowRight:direction,ArrowLeft:-direction};
    const nodes=[...grid.querySelectorAll('button')],i=nodes.indexOf(e.target);
    if(i<0)return;
    let target;
    if(Object.hasOwn(keys,e.key))target=nodes[i+keys[e.key]];
    else if(e.key==='Home')target=nodes[0];
    else if(e.key==='End')target=nodes.at(-1);
    else if(e.key==='ArrowUp'||e.key==='ArrowDown'){
      const d=e.key==='ArrowUp'?-1:1;
      const ref=Number(nodes[i].dataset.date.slice(-2))+7*d;
      target=nodes.filter((_,j)=>(j-i)*d>0).sort((a,b)=>Math.abs(+a.dataset.date.slice(-2)-ref)-Math.abs(+b.dataset.date.slice(-2)-ref))[0];
    }else return;
    e.preventDefault();
    if(target){target.focus();show(target.dataset.date);}
  };
  draw(current);
  return el('section',{class:'panel calendar'},
    div('spread',heading(t('calendar')),v.next&&button(t('backToNext'),()=>draw(current),'quiet','calendar')),
    hint(t('selectDate')),div('calLayout',div('stack',div('monthNav',prev,selectMonth,next),grid,
      div('legend',...['alreadyDone','next','coming'].map(k=>el('span',{class:k},t(k))))),details));
}
