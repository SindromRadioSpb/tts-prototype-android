import {Core,dictionary,t,el,div,hint,text,button,input,field,minutes,date,focus,confirmAction} from './ui.js?v=1134';

dictionary({
  searchSteps:'Найти занятие в программе|Find a session in the program|חיפוש מפגש בתוכנית',
  noSteps:'Совпадений нет. Измените поиск, чтобы увидеть остальные занятия.|No matches. Change the search to see other sessions.|לא נמצאה התאמה. שנו את החיפוש להצגת מפגשים נוספים.',
  emptyStep:'Новое занятие|New session|מפגש חדש',
  stepPage:'{0}–{1} из {2}|{0}–{1} of {2}|{0}–{1} מתוך {2}',
  previousSteps:'Предыдущие занятия|Previous sessions|למפגשים הקודמים',
  nextSteps:'Следующие занятия|Next sessions|למפגשים הבאים',
  clearSearch:'Сбросить поиск|Clear search|ניקוי החיפוש',
  futureDates:'По расписанию · {0} — {1}|Scheduled · {0} – {1}|לפי לוח הזמנים · {0} – {1}',
  openStep:'Открыть занятие|Open session|פתיחת מפגש'
});
const normalize=s=>String(s||'').normalize('NFD').replace(/[\u0591-\u05bd\u05bf-\u05c7]/gu,'').normalize('NFC').toLowerCase().trim();
const size=8;
export function agenda({a,draft,completed,makeFields,schedule,ready,onChange}){
  const entries=[];
  let active=null,page=0,dates=[];
  const list=div('stack');
  const summary=hint(''),range=el('span',{role:'status',class:'hint'});
  const filter=input('search_steps','',{type:'search',maxlength:120});
  const prev=button('',()=>turn(-1),'quiet','chevron-left',{'aria-label':t('previousSteps')});
  const next=button('',()=>turn(1),'quiet','chevron-right',{'aria-label':t('nextSteps')});
  const clear=button(t('clearSearch'),()=>{filter.value='';reset();focus(filter);},'quiet','close');
  const tools=div('agendaTools',field(t('searchSteps'),filter),
    div('spread',clear,div('actions',prev,range,next)));
  const root=div('agenda stack',summary,tools,list);
  const compact=()=>entries.length>4;
  const values=()=>entries.filter(x=>!filter.value.trim()||x.matches(normalize(filter.value)));
  function reset(){page=0;active=null;draw();}
  filter.oninput=reset;
  filter.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
  function turn(delta){page+=delta;active=null;draw();focus(list);}
  function reveal(entry){
    if(!entry)return;
    active=entry;filter.value='';
    page=Math.floor(entries.indexOf(entry)/size);
    draw();
  }
  function draw(){
    if(!compact()){page=0;filter.value='';}
    root.dataset.agendaTotal=String(entries.length);
    tools.hidden=!compact();root.hidden=!entries.length;
    const matches=values();
    page=Math.max(0,Math.min(page,Math.ceil(matches.length/size)-1));
    const start=page*size,end=Math.min(start+size,matches.length);
    clear.hidden=!filter.value;prev.disabled=!page;next.disabled=end>=matches.length;
    range.textContent=matches.length?t('stepPage',start+1,end,matches.length):t('none');
    list.replaceChildren(...(matches.length?matches.slice(start,end).map(x=>x.render(entries.indexOf(x))):[hint(t('noSteps'))]));
    list.className=compact()?'agendaList':'stack';
  }
  function scheduleUpdate(){
    const {start,weekdays,deadline}=schedule();
    try{dates=Core.dates(start,weekdays,entries.length);}catch{dates=[];}
    const final=dates.at(-1),late=!!(final&&deadline&&final>deadline);
    summary.hidden=!dates.length;
    summary.textContent=dates.length?(late?t('pastDue',date(final,null,true)):
      t('futureDates',date(dates[0],null,true),date(final,null,true))):'';
    summary.className=late?'notice':'hint';
    entries.forEach((entry,i)=>entry.refresh(i));
  }
  function update(){
    onChange();draw();scheduleUpdate();
  }
  function append(original){
    let inner;
    const toggle=el('button',{type:'button',class:'agendaToggle',onclick:()=>{
      active=active===entry?null:entry;draw();focus(toggle);
    }});
    const group=div('agendaEntry',toggle);
    const headline=div('grow'),meta=hint('');
    const summaryTitle=el('strong',{dir:'auto'});
    headline.append(summaryTitle,meta);
    const position=el('span',{class:'stepNumber'});
    toggle.append(position,headline,el('span',{'aria-hidden':'true',class:'openMark'},'＋'));
    const preview=()=>inner?inner.snapshot():original;
    function refresh(i){
      if(!group.parentElement)return;
      const item=preview();
      position.textContent=i+completed+1;
      summaryTitle.textContent=item.title||t('emptyStep');
      meta.textContent=[dates[i]&&date(dates[i]),t(item.skill||'reading'),minutes(item.minutes||schedule().minutes)].filter(Boolean).join(' · ');
    }
    function mount(){
      if(!inner){
        inner=makeFields(original,move,{a,draft});
        inner.root.addEventListener('input',()=>refresh(entries.indexOf(entry)));
        // An invalid value on another page must become editable before reportValidity.
        inner.root.addEventListener('plan-reveal',()=>reveal(entry));
      }
      const index=entries.indexOf(entry);
      inner.renumber(completed+index,completed,completed+entries.length);
      return inner;
    }
    async function move(direction){
      const i=entries.indexOf(entry);
      if(i<0)return;
      if(direction==='drop'){
        if(!await confirmAction(t('dropLesson'),t('dropHint'),t('dropLesson'),true))return;
        entries.splice(i,1);
        active=entries[i]||entries.at(-1)||null;
      }else{
        const j=i+(direction==='up'?-1:1);
        if(!entries[j])return;
        [entries[i],entries[j]]=[entries[j],entries[i]];active=entry;
      }
      filter.value='';
      page=active?Math.floor(entries.indexOf(active)/size):0;
      update();a.mark();
      if(active)focus(active.field().title);else focus(root.parentElement?.querySelector('button'));
    }
    const entry={
      field:mount,
      data(){
        const fields=mount();
        if(!ready(fields.root))return null;
        return fields.data();
      },
      raw:()=>mount().raw(),
      show(){reveal(entry);focus(mount().title);},
      chooseExisting(){reveal(entry);mount().chooseExisting();},
      matches(term){
        const x=preview();
        return normalize([x.title,x.task,x.module,x.source,x.keywords].join(' ')).includes(term);
      },
      render(i){
        if(!compact())return mount().root;
        toggle.setAttribute('aria-expanded',active===entry?'true':'false');
        toggle.lastElementChild.textContent=active===entry?'−':'＋';
        group.replaceChildren(toggle,...(active===entry?[mount().root]:[]));
        const x=preview();
        position.textContent=i+completed+1;summaryTitle.textContent=x.title||t('emptyStep');
        meta.textContent=[dates[i]&&date(dates[i]),t(x.skill||'reading'),minutes(x.minutes||schedule().minutes)].filter(Boolean).join(' · ');
        return group;
      },refresh
    };
    entries.push(entry);return entry;
  }
  return {root,entries,update,append,scheduleUpdate};
}
