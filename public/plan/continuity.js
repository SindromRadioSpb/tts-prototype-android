import {Core,dictionary,t,el,div,card,row,text,hint,p,badge,button,fold,heading,eyebrow,ref,minutes,weekday,
  date,fullDate,material,confirmAction,info} from './ui.js?v=1136';

dictionary({
  myDraft:'Личный черновик|Private draft|טיוטה אישית',
  myDrafts:'Мои черновики|My drafts|הטיוטות שלי',
  draftHelp:'Черновик хранится в вашей учётной записи. Его видите только вы. Программа изменится после утверждения.|Your draft is private to your account. Only approval changes the program.|הטיוטה נשמרת בחשבון שלכם ורק אתם רואים אותה. התוכנית תשתנה רק אחרי אישור.',
  saveDraft:'Сохранить черновик|Save draft|שמירת טיוטה',
  savedDraft:'Черновик сохранён. Его можно открыть на любом вашем устройстве.|Draft saved. You can reopen it on any of your devices.|הטיוטה נשמרה. אפשר לפתוח אותה בכל מכשיר שלכם.',
  draftStored:'Черновик · {0}|Draft · {0}|טיוטה · {0}',
  draftOpen:'Продолжить правку|Continue editing|המשך עריכה',
  draftDelete:'Удалить черновик|Delete draft|מחיקת טיוטה',
  draftDeleteNote:'Эта копия будет удалена на всех устройствах. Утверждённый план сохранится.|This copy will be deleted on all your devices. The approved plan stays as it is.|העותק יימחק בכל המכשירים. התוכנית שאושרה תישמר ללא שינוי.',
  draftRemoved:'Личный черновик удалён.|Private draft deleted.|הטיוטה האישית נמחקה.',
  draftConflict:'Этот черновик уже изменён на другом устройстве. Сверьте две копии или сохраните эту как отдельный черновик.|The draft changed on another device. Compare both copies or save this one separately.|הטיוטה שונתה במכשיר אחר. השוו בין העותקים או שמרו את העותק הזה בנפרד.',
  draftSeparate:'Сохранить отдельную копию|Save a separate copy|שמירת עותק נפרד',
  draftDetached:'Исходный план изменился, приостановлен или его прежняя версия удалена. Можно использовать черновик для отдельной программы. Пройденные занятия останутся в исходном плане.|The source plan changed, was paused, or its earlier version was removed. You can use the draft as a separate program. Completed sessions stay in the original plan.|התוכנית המקורית השתנתה, הושהתה או שגרסתה הקודמת נמחקה. אפשר להשתמש בטיוטה ליצירת תוכנית נפרדת. המפגשים שהושלמו נשארים בתוכנית המקורית.',
  draftMissing:'Черновик уже утверждён или удалён. Откройте актуальный план.|The draft was approved or deleted. Open the current plan.|הטיוטה אושרה או נמחקה. פתחו את התוכנית העדכנית.',
  draftInvalid:'Проверьте заполненные данные черновика.|Check the draft fields.|בדקו את שדות הטיוטה.',
  draftLimit:'Можно хранить 12 черновиков. Удалите ненужную копию после проверки.|You can keep up to 12 drafts. Review and remove an unused copy.|אפשר לשמור עד 12 טיוטות. בדקו אם יש טיוטה שאפשר למחוק.',
  untitled:'Цель пока не указана|No goal yet|טרם הוגדר יעד',
  historyProgram:'Версии программы|Program versions|גרסאות התוכנית',
  historyHint:'Здесь доступны до 12 предыдущих версий. Можно пересмотреть будущие занятия, сохранив все подтверждённые результаты.|Up to 12 previous versions are available. Review earlier sessions without overwriting completed work.|נשמרות עד 12 גרסאות קודמות. אפשר לשחזר מפגשים עתידיים בלי לדרוס עבודה שכבר הושלמה.',
  archivedSchedule:'До переноса дат|Before rescheduling|לפני שינוי המועדים',
  archivedProgram:'До изменения программы|Before editing|לפני העריכה',
  inspectVersion:'Сравнить|Compare|השוואה',
  restoreVersion:'Подготовить восстановление|Review for restoration|בדיקה לפני שחזור',
  restoredFrom:'На основе версии {0}. Сверьте оставшиеся занятия и даты. Утверждённые итоги останутся на месте.|Based on version {0}. Check the upcoming sessions and dates. Confirmed results will be preserved.|מבוסס על גרסה {0}. בדקו את המפגשים והמועדים העתידיים. התוצאות שאושרו יישמרו.',
  restoreLimit:'С учётом пройденных занятий этот вариант превышает 90 занятий. Можно вручную перенести нужные шаги в текущую программу.|Including completed sessions, this version exceeds the 90-session limit. You can copy selected steps into the current program.|כולל המפגשים שהושלמו, הגרסה הזו חורגת מ־90 מפגשים. אפשר להעתיק מפגשים נבחרים לתוכנית הפעילה.',
  removeVersions:'Удалить прошлые версии|Delete older versions|מחיקת גרסאות קודמות',
  removeVersionsHint:'Все предыдущие версии этой программы будут удалены без возможности восстановления. Текущая программа и итоги останутся.|Permanently delete all older versions of this program. Current sessions and results stay saved.|כל הגרסאות הקודמות יימחקו לצמיתות. התוכנית הנוכחית והתוצאות יישמרו.',
  versionsRemoved:'Предыдущие версии удалены.|Older versions deleted.|הגרסאות הקודמות נמחקו.',
  versionMissing:'Такой версии уже нет. Откройте текущую программу.|That version is no longer available. Open your current plan.|הגרסה אינה זמינה עוד. פתחו את התוכנית העדכנית.',
  diffTitle:'Что изменится|What will change|מה ישתנה',
  diffOffer:'Что предложил помощник|Assistant’s suggested changes|השינויים שהציע העוזר',
  compareVersion:'Что отличает предыдущую версию|How this earlier version differs|מה שונה בגרסה הקודמת',
  originalValue:'Сейчас|Current|כעת',
  submittedValue:'После утверждения|If approved|לאחר אישור',
  olderValue:'В выбранной версии|Earlier version|בגרסה שנבחרה',
  added:'Добавится|Added|יתווסף',
  removedStep:'Убирается|Removed|יוסר',
  rewritten:'Изменится задание|Revised task|משימה מעודכנת',
  rescheduled:'Меняется дата или порядок|Date or order changed|שינוי מועד או סדר',
  studyProfile:'Цель и график|Goal and schedule|יעד ולוח זמנים',
  noDiff:'Утверждённые данные совпадают.|No changes to the approved program.|אין שינוי בתוכנית שאושרה.',
  noDiffPending:'Чтобы сохранить, сначала измените программу.|Change the program before saving.|יש לערוך את התוכנית לפני שמירתה.',
  editFuture:'Изменения предстоящих занятий · {0}|Changes to future sessions · {0}|שינויים במפגשים עתידיים · {0}',
  recoveredSave:'Первый запрос уже был принят. Данные обновлены без повторной записи.|Your first request succeeded. The plan was refreshed without saving twice.|הבקשה הראשונה התקבלה. התוכנית רועננה בלי שמירה כפולה.',
  sessionPreserved:'Перейти к текущей программе|Open current program|פתיחת התוכנית הנוכחית',
  compareDraft:'Открыть сохранённую копию|Open the saved copy|פתיחת העותק השמור',
  paragraph:'Раздел|Section|פרק'
});

export function draftList(a){
  const drafts=a.board.drafts||[];
  if(!drafts.length)return null;
  return card(heading(t('myDrafts')+' · '+drafts.length),hint(t('draftHelp')),
    drafts.map(x=>div('listRow',div('grow',text(x.goal.trim()||t('untitled'),'h3'),
      hint(t('draftStored',fullDate(x.updated))+' · '+t('sessionCount',x.total)),
      x.stale&&hint(t('draftDetached'))),
      row(button(t('draftOpen'),()=>a.openDraft(x.id),'secondary','note'),
        button(t('draftDelete'),async()=>{
          if(await confirmAction(t('draftDelete'),t('draftDeleteNote'),t('draftDelete'),true))
            a.command({action:'discard_draft',draft:ref(x)},a.tab);
        },'quiet red')))));
}
export function historyList(a,v){
  const items=a.board.versions||[];
  if(!items.length)return null;
  return fold(t('historyProgram')+' · '+items.length,hint(t('historyHint')),
    ...items.map(item=>div('listRow',div('grow',text(item.goal,'h3'),
      hint([t('version',item.revision),fullDate(item.saved_at),t(item.change_kind==='edit'?'archivedProgram':'archivedSchedule')].join(' · '))),
      button(t('inspectVersion'),()=>a.compareVersion(item.revision),'secondary'))),
    button(t('removeVersions'),async()=>{
      if(await confirmAction(t('removeVersions'),t('removeVersionsHint'),t('removeVersions'),true))
        a.command({action:'clear_versions',plan:ref(v),confirm:v.id},'program');
    },'quiet red'));
}
function describe(field,value){
  if(value==null||value==='')return t('none');
  if(['target','level','mode'].includes(field))return t(value);
  if(field==='minutes'||field==='long_minutes')return minutes(value);
  if(field==='targets')return Core.modes.map(k=>t(k)+' '+value[k]+'%').join(' · ');
  if(field==='weekdays'||field==='long_days')return value.map(weekday).join(' · ')||t('none');
  if(field==='priority_skills')return value.map(k=>t(k)).join(' · ')||t('none');
  if(field==='deadline')return date(value,null,true);
  return Array.isArray(value)?value.join(', ')||t('none'):String(value);
}
function stepInfo(x,i,program){
  if(!x)return hint(t('none'));
  return div('grow',text(x.title,'h3'),x.module&&text(x.module,'span','hint'),
    hint([t('lesson',i+1),date(x.date,null,true),minutes(x.minutes||Core.dayMinutes(program,x.date)),t(x.skill)].join(' · ')),
    text(x.task,'p'),x.keywords?.length>0&&text(x.keywords.join(', '),'span','hint'),
    material(x.source,x.link));
}
export function diffPanel(before,after,done,screen='diffTitle'){
  const {fields,edits}=Core.changeSet(before,after,done);
  const old=t('originalValue'),next=t(screen==='compareVersion'?'olderValue':'submittedValue');
  const label={minutes:'lessonTime',priority_skills:'priorities',targets:'targetsDisplay',long_days:'longDays',long_minutes:'longTime'};
  const pair=(left,right)=>div('comparePair',div('prior',eyebrow(old),left),div('changed',eyebrow(next),right));
  const summary=fields.length&&fold(t('studyProfile')+' · '+fields.length,
    ...fields.map(key=>div('difference',heading(t(label[key]||key),3),
      pair(text(describe(key,before[key])),text(describe(key,after[key]))))));
  if(summary)summary.open=true;
  const list=edits.map(x=>{
    const prev=before.lessons[x.from],change=after.lessons[x.to];
    const name=change?.title||prev.title;
    const entry=fold([t(x.kind),' · ',text(name)],
      pair(stepInfo(prev,x.from,before),stepInfo(change,x.to,after)));
    entry.className='diffStep '+x.kind;entry.open=x.kind==='removedStep'||edits.length===1;
    return entry;
  });
  const counts=['added','rewritten','rescheduled','removedStep'].map(k=>[k,edits.filter(x=>x.kind===k).length]);
  return div('changes',heading(t(screen)),fields.length>0&&summary,
    edits.length>0&&[p(t('editFuture',edits.length)),div('chips',counts.filter(([,n])=>n)
      .map(([k,n])=>badge(t(k)+' · '+n,k==='removedStep'?'amber':''))),...list],
    !edits.length&&!fields.length&&hint(t('noDiff')));
}
// Only the unfinished part can ever be restored. Completed work is taken
// from the active version and validated again in the transaction.
export function fromVersion(v,older){
  const prefix=v.program.lessons.slice(0,v.log.length);
  const earliest=prefix.at(-1)?.date;
  const start=[v.next?.date||v.today,v.today,earliest].filter(Boolean).sort().at(-1);
  const p={...older.program,start:prefix.length?v.program.start:start,
    targets:older.program.targets||Core.defaults,profession:older.program.profession||'',
    priority_skills:older.program.priority_skills||[],lessons:[...prefix,...older.remaining]};
  if(p.lessons.length>90)return null;
  if(older.remaining.length)Object.assign(p,Core.shift(p,prefix.length,start));
  return p;
}
