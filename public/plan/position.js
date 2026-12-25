import {Core,dictionary,t,el,div,input,field,button,ref,link,focus} from './ui.js?v=1124';

dictionary({
  rowNumber:'Строка в материале|Line in the material|שורה בחומר',
  rowNote:'Необязательно. Нумерация начинается с 1. После сохранения номер увидят помощники с доступом к плану.|Optional, starting at 1. Saving shares this line number with assistants who have plan access.|לא חובה. המספור מתחיל מ־1. לאחר השמירה עוזרים עם גישה לתוכנית יראו את מספר השורה.',
  usePosition:'Взять из Зала|Use Reading room position|שימוש במיקום מאולם הקריאה',
  pointPreview:'Открыть со строки {0}|Open at line {0}|פתיחה משורה {0}',
  pointRead:'В облаке отмечена строка {0} из {1}. Сверьте номер и сохраните место.|Synced position is line {0} of {1}. Check the number and save the checkpoint.|המיקום המסונכרן הוא שורה {0} מתוך {1}. בדקו את המספר ושמרו את נקודת העצירה.',
  pointAbsent:'Синхронизированное место не найдено. Укажите строку вручную или оставьте поле пустым.|No synced position found. Enter the line number or leave it blank.|לא נמצא מיקום מסונכרן. הזינו את מספר השורה או השאירו את השדה ריק.',
  invalidPosition:'Проверьте номер строки и материал.|Check the material and line number.|בדקו את החומר ואת מספר השורה.'
});
export function jumpLink(ck){
  const path=ck?.line&&Core.lineLink(ck.link,ck.line);
  return path?link(t('pointPreview',ck.line),path,'btn secondary','bookmark',true):null;
}
export function readingPosition(a,v){
  const line=input('line','',{type:'number',min:1,max:999999,inputmode:'numeric'});
  const note=el('p',{role:'status',class:'hint'});
  const read=button(t('usePosition'),lookup,'secondary','sync');
  const preview=div('actions');
  const root=div('readingPoint',field(t('rowNumber'),line,t('rowNote')),div('actions',read,preview),note);
  let serial=0,path='';
  function render(){
    const jump=path&&line.value&&line.validity.valid&&jumpLink({link:path,line:Number(line.value)});
    preview.replaceChildren(...(jump?[jump]:[]));
  }
  function reset(link,position){
    ++serial;path=link||'';line.value=position??'';line.max='999999';
    root.hidden=!Core.lineLink(path,1);read.disabled=false;
    read.hidden=!path.includes('?open=');note.textContent='';
    render();
  }
  async function lookup(){
    const version=++serial;read.disabled=true;note.textContent=t('loading');
    try{
      const data=await a.request('/position',{plan:ref(v),link:path});
      if(version!==serial||!root.isConnected)return;
      const point=data.position;
      if(!point){note.textContent=t('pointAbsent');return;}
      line.value=String(point.line);line.max=String(Math.min(999999,point.total));
      note.textContent=t('pointRead',point.line,point.total);
      a.mark();render();focus(line);
    }catch(e){
      if(version===serial&&root.isConnected){note.textContent=t('pointAbsent');a.fail(e);}
    }finally{if(version===serial)read.disabled=false;}
  }
  line.oninput=()=>{++serial;read.disabled=false;note.textContent='';a.mark();render();};
  function value(){
    if(root.hidden)return {};
    if(!line.reportValidity()){focus(line);return null;}
    return line.value?{line:+line.value}:{};
  }
  return {root,reset,value};
}
