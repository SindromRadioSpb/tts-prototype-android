'use strict';
// Deliberately synthetic storage fixture: not a deployed learner form or exam key.
module.exports=()=>{
  const titles={C:'Связки',R:'Переформулирование',G:'Чтение'};
  return {
    id:'yael-storage-fixture',
    specs:Object.fromEntries(Object.entries(titles).map(([id,title])=>[id,{title}])),
    blocks:Object.entries(titles).map(([id,title])=>({
      id,title,lines:id==='G'?[{id:'QA1',he:'קטע בדיקה'}]:[],
      items:[0,1,2,3].map(x=>({
        id:id+'0'+(x+1),stem:'שאלה לבדיקה '+(x+1),options:['א','ב','ג','ד'],correct:x,
        why:['QA explanation A','QA explanation B','QA explanation C','QA explanation D'],
        skill:'qa',review:[],evidence:[],
      })),
    })),
    writing:{title:'QA only',he:'תוכן בדיקה'},
  };
};
