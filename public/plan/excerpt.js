import {Core,t,dictionary,el,div,p,hint,heading,row,button,link,text,select,field,input,fold,storage} from './ui.js?v=1136';

// A piece of a public video for the time at hand. The Reading room plays exactly this piece.
dictionary({
  clipTitle:'Отрывок видео под ваше время|A video excerpt for your time|קטע וידאו לפי הזמן שלכם',
  clipFacts:'{0}–{1} · {2} · {3}|{0}–{1} · {2} · {3}|{0}–{1} · {2} · {3}',
  clipLength:'{0} мин {1} с|{0} min {1} s|{0} דק׳ {1} שנ׳',
  clipSeconds:'{0} с|{0} s|{0} שנ׳',
  slow:'речь медленная|slow speech|דיבור איטי',
  medium:'речь обычная|normal speech|דיבור רגיל',
  fast:'речь быстрая|fast speech|דיבור מהיר',
  clipCommon:'Частых слов — {0} %|Frequent words: {0}%|מילים שכיחות: {0}%',
  clipSaid:'Тема звучит в строках: {0}|Lines that mention the topic: {0}|שורות שמזכירות את הנושא: {0}',
  clipWords:'Слов из темы занятия: {0}|Words of today’s theme: {0}|מילים מנושא השיעור: {0}',
  clipHow:'Посмотрите один раз, не читая строк, и перескажите суть. Потом ещё раз, со строками.|Watch once without reading the lines and say what it is about. Then watch again with the lines.|צפו פעם אחת בלי לקרוא את השורות וספרו במה מדובר. אחר כך צפו שוב עם השורות.',
  clipWatch:'Смотреть отрывок|Watch the excerpt|צפייה בקטע',
  clipNext:'Другой отрывок|Another excerpt|קטע אחר',
  clipSet:'Уровень и тема|Level and topic|רמה ונושא',
  clipLevel:'Уровень|Level|רמה',
  clipTopic:'О чём видео|Topic|נושא',
  clipTopicHelp:'Одно-два слова по-русски или на иврите. Можно оставить пустым.|One or two words in Russian or Hebrew. Optional.|מילה או שתיים ברוסית או בעברית. לא חובה.',
  clipFind:'Подобрать|Find|חיפוש',
  clipNone:'Видео с такой темой нет. Попробуйте другое слово.|No video mentions this topic. Try another word.|אין סרטון שמזכיר את הנושא. נסו מילה אחרת.',
  clipFailed:'Не удалось подобрать отрывок.|Could not find an excerpt.|לא ניתן למצוא קטע.',
  clipScale:'Уровень здесь — сравнение видео между собой по темпу речи и доле частых слов.|The level compares videos with each other by pace and share of frequent words.|הרמה כאן היא השוואה בין הסרטונים לפי קצב הדיבור ושיעור המילים השכיחות.'
});
const KEY='plan.clip.level';
const length=s=>s<60?t('clipSeconds',s):t('clipLength',Math.floor(s/60),s%60);
export const clipLine=x=>el('p',{class:'clipFacts'},t('clipFacts',x.start,x.end,length(x.seconds),t(x.pace)));

// situation — a theme of the program. Its words choose the clip until the learner types a topic.
export function clipCard({minutes,level,situation='',first=0}){
  const root=el('section',{class:'panel clip','aria-label':t('clipTitle')}),status=el('p',{role:'status',class:'hint'});
  const LEVELS=Core.levels,saved=storage.get(KEY);
  let skip=0,ticket=0;
  const levels=select('clipLevel',level||(LEVELS.includes(saved)?saved:'alef_plus'),LEVELS,t,()=>{storage.put(KEY,levels.value);load();});
  const topic=input('clipTopic','',{type:'search',maxlength:60,onkeydown:e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();load();}}});
  const body=div('stack');
  root.append(heading(t('clipTitle')),body,status,fold(t('clipSet'),div('fields',field(t('clipLevel'),levels),field(t('clipTopic'),topic,t('clipTopicHelp'))),
    row(button(t('clipFind'),()=>load(),'secondary','search')),hint(t('clipScale'))));
  async function load(from=0){
    const n=++ticket;
    skip=from;status.textContent='';root.setAttribute('aria-busy','true');
    let data;
    try{
      const r=await fetch('/api/video-excerpts?'+new URLSearchParams({minutes:String(minutes),level:levels.value,q:topic.value.trim()||situation,skip:String(skip)}),{credentials:'same-origin'});
      data=await r.json();
    }catch{data=null;}
    if(n!==ticket||!root.isConnected)return;
    root.setAttribute('aria-busy','false');
    if(!data?.ok){body.replaceChildren();status.textContent=t('clipFailed');return;}
    const x=data.items[0];
    // A library without videos has nothing to say here.
    root.hidden=!x&&!situation&&!topic.value.trim();
    if(!x){body.replaceChildren();status.textContent=t('clipNone');return;}
    body.replaceChildren(text(x.title,'h3'),clipLine(x),hint(t('clipCommon',x.common_words_pct)+(x.topic_lines>0?' · '+t('clipSaid',x.topic_lines):x.situation_words>0?' · '+t('clipWords',x.situation_words):'')),p(t('clipHow')),
      row(link(t('clipWatch'),x.path,'btn accent','play'),data.total>skip+1&&button(t('clipNext'),()=>load(skip+1),'secondary')));
  }
  queueMicrotask(()=>load(first));
  return root;
}

