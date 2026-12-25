/* One line about today's session for the start screens of the Room and the Studio.
   It asks the learner's own page and stores nothing on the device. Guests see nothing. */
(function(){
  'use strict';
  const TTL=60000;
  const words={
    waiting:['Итог прошлого занятия ждёт подтверждения','Your last session awaits confirmation','סיכום המפגש הקודם ממתין לאישור'],
    title:['Занятие на сегодня','Today’s session','המפגש להיום'],
    plain:['С наставником в чате или прямо на сайте','With your tutor in a chat or right here','עם המורה בצ׳אט או כאן באתר'],
    topic:['Грамматика: ','Grammar: ','דקדוק: '],again:['Повторить: ','Review: ','לחזור: '],
    lesson:['Урок: ','Lesson: ','שיעור: '],step:['По программе: ','Program: ','לפי התוכנית: ']
  };
  let state=null,running=null,turn=0;
  const say=k=>words[k][Math.max(0,['ru','en','he'].indexOf(String(document.documentElement.lang||'ru').slice(0,2)))];
  const get=async(url,headers)=>{
    const r=await fetch(url,{credentials:'same-origin',cache:'no-store',headers});
    return r.ok?r.json():null;
  };
  async function read(){
    const mine=++turn;
    let next=null;
    try{
      const me=await get('/api/auth/me');
      if(me&&me.user&&me.csrf){
        // The header binds the answer to this session: another account cannot fill this line.
        const data=await get('/api/me/learning-plan/today?brief=1',{'X-LP-CSRF':me.csrf});
        next={at:Date.now(),data:data&&data.ok?data:null};
      }
    }catch{ /* Offline: the line is not shown. */ }
    if(mine===turn)state=next;
    return state;
  }
  function load(){
    if(state&&Date.now()-state.at<TTL)return Promise.resolve(state);
    if(!running)running=read().finally(()=>{running=null;});
    return running;
  }
  function clear(){++turn;state=null;}
  // Text for the line, or null when there is no signed-in learner.
  function peek(){
    if(!state)return null;
    const he=say('title')===words.title[2],d=state.data,name=x=>he&&x.title_he||x.title;
    let meta=say('plain');
    // One press there, and the next session continues from the last one.
    if(d&&d.waiting)return {title:say('title'),meta:say('waiting'),href:'/plan/?offer='+encodeURIComponent(d.waiting)};
    if(d&&d.warm_up)meta=say(d.warm_up.again?'again':'topic')+name(d.warm_up);
    else{
      const x=d&&d.items.find(i=>i.kind!=='text');
      if(x)meta=say(x.kind)+name(x);
    }
    return {title:say('title'),meta,href:'/plan/'};
  }
  try{new BroadcastChannel('lp-mentor-refresh').onmessage=clear;}catch{ /* The line refreshes by age. */ }
  window.MentorToday={load,peek,clear};
})();
