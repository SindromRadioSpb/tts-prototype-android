// Opened by Studio after its own personal catalog has loaded. Nothing is sent to chat here.
import './materials.js?v=1094';
const R=window.StudyRequests, t=R.t;
const norm=value=>String(value||'').normalize('NFKD').replace(/[\u0591-\u05bd\u05bf-\u05c7]/g,'').toLowerCase().replace(/ё/g,'е').trim();
const visible=row=>!row._shared&&!row._corpus&&!row.is_archived;
const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
const button=(text,fn)=>{const b=node('button',text);b.type='button';b.onclick=fn;return b;};
const label=(text,input)=>{const l=node('label',text);l.append(input);return l;};
const title=r=>r.title||t('Без названия','Untitled','ללא שם');
const by=r=>r._catalog.book.author||r.channel||'';
const summary=r=>[by(r),r.topic,r.level].filter(Boolean).join(' · ');
let serial=0;

export async function open(rows,options,focus){
  const dialog=document.getElementById('scStudy');
  if(dialog.open)return;
  const ticket=++serial;
  const db=await window.ensureLocalDB();
  if(ticket!==serial||dialog.open||document.getElementById('v3LibraryModal').classList.contains('hidden'))return;
  let service,selected=null,skip=0,revision=0,results=[];
  const heading=node('h2',t('Мои материалы · Подбор','My materials · Choose','החומרים שלי · בחירה'));
  heading.id='scStudyHeading';
  const head=node('header');
  head.append(heading,button(t('Закрыть','Close','סגירה'),()=>dialog.close()));
  const main=node('div');main.className='study-body';
  const type=node('select'),search=node('input'),list=node('div'),pager=node('div');
  const action=node('select'),level=node('select'),preview=node('textarea'),status=node('p'),source=node('section');
  type.add(new Option(t('Тексты без видео','Texts without video','טקסטים ללא וידאו'),'text'));
  type.add(new Option(t('С видео','With video','עם וידאו'),'video'));
  type.value=options.get('study')==='video'?'video':'text';
  search.type='search';search.autocomplete='off';search.dir='auto';search.placeholder=R.lookup();
  if(options.get('task')==='find'){
    try{
      const data=JSON.parse(sessionStorage.getItem('lp.study.search'));
      sessionStorage.removeItem('lp.study.search');
      if(data&&Date.now()-data.time<60000&&typeof data.q==='string')search.value=data.q.slice(0,80);
    }catch{}
  }
  const suggest=button(t('Подобрать по знакомости слов','Find by familiar words','בחירה לפי מילים מוכרות'),rank);
  const filters=node('div');filters.className='study-filters';
  filters.append(label(t('Вид материала','Material type','סוג חומר'),type),label(R.lookup(),search),suggest);
  list.className='study-results';status.setAttribute('role','status');
  pager.className='study-controls';
  R.options(action,['card','retell','lesson']);
  if(R.creates(options.get('task')))action.value=options.get('task');
  for(const l of t(['Алеф','Алеф плюс','Бет','Гимел','Далет'],['Alef','Alef Plus','Bet','Gimel','Dalet'],['א','א פלוס','ב','ג','ד']))level.add(new Option(l,l));
  level.selectedIndex=/^[0-4]$/.test(options.get('level'))?Number(options.get('level')):1;
  const settings=node('div');settings.className='study-controls';
  settings.append(label(t('Задание','Task','משימה'),action),label(t('Уровень','Level','רמה'),level));
  preview.dir='rtl';preview.lang='he';preview.rows=5;
  const help=node('p',t('Проверьте текст перед копированием. В ChatGPT попадёт только то, что вы сами вставите в чат.','Review the text first. Only what you paste into chat goes to ChatGPT.','בדקו את הטקסט. רק מה שתדביקו בשיחה יישלח ל־ChatGPT.'));
  const message=node('p');message.setAttribute('role','status');
  const selectedTitle=node('h3');selectedTitle.dir='auto';
  const copy=button(t('Скопировать для ChatGPT','Copy for ChatGPT','העתקה ל־ChatGPT'),async()=>{
    const prompt=R.prompt({task:action.value,level:level.value,video:type.value==='video',source:preview.value});
    try{
      await navigator.clipboard.writeText(prompt);
      message.textContent=t('Готово. Вставьте запрос в чат.','Copied. Paste into chat.','הועתק. הדביקו בשיחה.');
    }catch{
      manual.value=prompt;manual.hidden=false;manual.focus();manual.select();
      message.textContent=t('Скопируйте выделенный запрос.','Copy the selected prompt.','העתיקו את הבקשה המסומנת.');
    }
  });
  const manual=node('textarea');manual.hidden=true;manual.readOnly=true;manual.dir='auto';manual.setAttribute('aria-label','ChatGPT');
  function clearStatus(){manual.hidden=true;manual.value='';message.textContent='';copy.disabled=!preview.value.trim();}
  action.onchange=level.onchange=preview.oninput=clearStatus;
  const openChat=node('a',t('Перейти в ChatGPT','Open ChatGPT','מעבר ל־ChatGPT'));
  openChat.href='https://chatgpt.com/plugins/plugin_asdk_app_6b1c03877ff0819196088765f24a56bc';openChat.target='_blank';openChat.rel='noopener noreferrer';
  const buttons=node('div');buttons.className='study-controls';buttons.append(copy,openChat);
  source.append(selectedTitle,settings,label(t('Иврит для разбора','Hebrew to study','טקסט ללימוד'),preview),help,buttons,manual,message);
  source.hidden=true;
  main.append(filters,status,list,pager,source);
  dialog.replaceChildren(head,main);
  dialog.onclose=()=>{serial++;revision++;service?.cancel();dialog.replaceChildren();if(focus?.isConnected)focus.focus();};
  dialog.showModal();
  status.textContent=t('Открываем каталог…','Opening the catalog…','פתיחת הקטלוג…');
  const media=new Map();
  try{
    let after='';
    for(;;){
      const page=await db.listMediathequeMaterials({after,limit:500});
      if(serial!==ticket)return;
      for(const row of page)if(!row.public_slug)media.set(row.id,row.media);
      if(page.length<500)break;
      after=page[page.length-1].id;
    }
  }catch{
    status.textContent=t('Не удалось прочитать каталог. Откройте его заново.','Cannot load the catalog. Reopen it.','טעינת הקטלוג נכשלה. נסו שוב.');
    return;
  }
  if(serial!==ticket)return;
  const items=rows.filter(r=>visible(r)&&media.has(r.id)).map(r=>{
    const m=media.get(r.id);
    return {...r,video:m.kind==='video',channel:m.source,terms:norm([r.title,r.topic,r._catalog.search,m.source,...(r.tags||[])].join(' '))};
  });
  function reset(){
    revision++;service?.cancel();service=null;skip=0;selected=null;source.hidden=true;preview.value='';clearStatus();
    const tokens=norm(search.value).split(/\s+/);
    results=items.filter(r=>r.video===(type.value==='video')&&tokens.every(word=>r.terms.includes(word)));
    suggest.disabled=!results.some(r=>!r.finished_at);
    status.textContent=results.length?t('Найдено','Matches','נמצאו')+' · '+results.length:
      t('На этом устройстве таких материалов нет. Измените поиск или добавьте материал в Студии.','No matching materials on this device. Change the search or add a material in Studio.','לא נמצאו חומרים במכשיר. שנו את החיפוש או הוסיפו חומר בסטודיו.');
    draw();
  }
  function draw(){
    list.replaceChildren();pager.replaceChildren();
    for(const r of results.slice(skip,skip+6)){
      const row=node('div');
      const choose=button('',()=>select(r));
      choose.setAttribute('aria-pressed',String(selected===r));
      const name=node('b',title(r));name.dir='auto';choose.append(name);
      const info=node('small',[summary(r),r.fit!=null?t('Знакомо не менее '+Math.floor(r.fit)+'%','At least '+Math.floor(r.fit)+'% familiar','לפחות '+Math.floor(r.fit)+'% מוכרות'):''].filter(Boolean).join(' · '));
      info.dir='auto';choose.append(info);
      const read=node('a',t('Открыть','Open','פתיחה'));
      read.href='/library.html?my_text='+encodeURIComponent(r.id);read.target='_blank';read.rel='noopener noreferrer';
      row.append(choose,read);list.append(row);
    }
    if(skip)pager.append(button(t('Назад','Back','הקודם'),()=>{skip-=6;draw();}));
    if(skip+6<results.length)pager.append(button(t('Дальше','Next','הבא'),()=>{skip+=6;draw();}));
  }
  async function select(r){
    const seq=++revision;
    service?.cancel();suggest.disabled=!results.some(x=>!x.finished_at);
    selected=r;source.hidden=true;draw();
    try{
      const data=await db.getMaterialForOpen(r.id);
      if(seq!==revision)return;
      if(!data?.text||data.text.is_archived||data.text.text_key!==r.text_key||data.text.updated_at!==r.updated_at)throw Error();
      const meta=JSON.parse(data.text.source_meta_json||'{}')||{};
      if(meta.corpus||meta.public_corpus||meta.group_corpus)throw Error();
      const text=data.sentences.map(s=>s.he_niqqud||s.he_plain||'').filter(x=>x.trim()).join('\n')||(!r.video?data.text.source_text:'')||'';
      selectedTitle.textContent=title(r);preview.value=text;source.hidden=false;clearStatus();
      if(!text)message.textContent=t('Вставьте текст или субтитры для разбора.','Paste text or subtitles to continue.','הדביקו טקסט או כתוביות.');
      source.scrollIntoView({block:'nearest'});action.focus({preventScroll:true});
    }catch{if(seq===revision)status.textContent=t('Материал изменился. Обновите каталог.','Reload the catalog to see changes.','רעננו את הקטלוג.');}
  }
  async function rank(){
    const seq=++revision;
    source.hidden=true;selected=null;
    const candidates=results.filter(r=>!r.finished_at);
    service?.cancel();
    suggest.disabled=true;
    const progress=t('Сравниваем','Comparing','משווים');
    try{
      service=window.LocalTextFamiliarity.createService({db,compass:window.LearningCompassCore,onUpdate:({done,total})=>{
        if(seq===revision)status.textContent=progress+' · '+done+' / '+total;
      }});
      await service.prepare(candidates);
      if(seq!==revision)return;
      const ordered=[];
      for(const r of candidates){
        const score=service.get(r.id);
        if(score?.status==='AVAILABLE'&&score.rank_eligible&&Number.isFinite(score.recorded_familiar_pct_lower_bound))
          ordered.push({...r,fit:score.recorded_familiar_pct_lower_bound});
      }
      if(ordered.length){
        results=ordered.sort((a,b)=>b.fit-a.fit||a.catalog_rows-b.catalog_rows);
        skip=0;source.hidden=true;selected=null;draw();
        status.textContent=t('Сначала незавершённые материалы с большей долей знакомых слов. Надёжная оценка есть у ','Unfinished materials with more familiar words come first. Reliable estimates for ','חומרים שלא סיימתם עם יותר מילים מוכרות מוצגים קודם. הערכה אמינה עבור ')+results.length+' / '+candidates.length;
      }else throw Error();
    }catch{if(seq===revision)status.textContent=t('Пока мало данных для подбора. Отмечайте знакомые слова при чтении или выберите материал сами.','No reliable estimate yet. Mark words you know while reading, or pick a material.','אין עדיין די נתונים. סמנו מילים מוכרות או בחרו חומר בעצמכם.');}
    finally{if(seq===revision)suggest.disabled=false;}
  }
  type.onchange=search.oninput=reset;
  reset();
  if(options.get('task')==='next'&&!suggest.disabled)rank();
}
