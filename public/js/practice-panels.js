(function(root){
  'use strict';
  const {t,lang}=PracticeCopy;
  const {$,el,ru,he,icon,control,link,details,picture,formatDate,learnLink}=PracticeUI;
  const {skills}=PracticeProgram;
  const btn=(key,fn,klass,symbol)=>control(t(key),fn,klass,symbol);
  const group=(...nodes)=>{const a=el('div','actions');a.append(...nodes);return a;};
  const text=(key,klass='sub')=>el('p',klass,t(key));
  const hasResult=s=>s.kind!=='new';
  const stateLabel=s=>t('status_'+(s.transfer&&PracticeProgram.success.has(s.kind)?'transfer':s.kind));
  const dueLabel=s=>!hasResult(s)?t('status_new'):s.ready?t('dueNow'):s.problem&&s.failures===1?t('inTen'):
    t('againWhen',{date:formatDate(s.due)});
  function mark(e) {
    const key=e.kind==='guided' ? e.method==='choice'?'afterIntro':e.method==='voice'?'afterIntroVoice':
      e.method==='typed'?'afterIntroText':'status_guided' : 'status_'+e.kind;
    return el('span','mark mark-'+e.kind,t(key));
  }
  function download(filename,type,data){
    const url=URL.createObjectURL(new Blob([data],{type}));
    const a=el('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),4000);
  }
  function attach(ctx) {
    const {course,get,app,store,media,go,begin,save,notice,ready,smallPlayer,stopAudio}=ctx;
    const panel=$('panel'),body=$('panelBody');
    const lesson=id=>course.lessons.find(l=>l.id===id);
    const theTrack=id=>course.tracks.find(x=>x.id===id);
    let filter='all',searchText='';
    function dialog(title,...contents) {
      if (!ready())return;
      stopAudio();
      $('panelTitle').textContent=title;
      $('panelTitle').dir='auto';
      body.replaceChildren(...contents);
      if(!panel.open)panel.showModal();
      document.body.classList.add('practice-modal');
      panel.scrollTop=0;
    }
    $('panelClose').onclick=()=>panel.close();
    panel.addEventListener('close',()=>{if(!panel.open){document.body.classList.remove('practice-modal');stopAudio();body.replaceChildren();}});
    panel.addEventListener('click',e=>{
      if(e.target!==panel)return;
      const r=panel.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)panel.close();
    });
    function picker(label,items,value,fn){
      const box=el('label','field');
      const input=el('select');
      for (const option of items){
        const o=el('option','',option.title);o.value=String(option.id);
        o.selected=String(value)===String(option.id);input.append(o);
      }
      input.onchange=()=>fn(input.value);
      box.append(el('span','',t(label)),input);return box;
    }
    function toggle(label,value,fn) {
      const box=el('label','switch');
      const input=el('input');input.type='checkbox';input.checked=value;
      input.onchange=()=>fn(input.checked);
      box.append(input,el('span','',t(label)));return box;
    }
    function resumeButton(){
      return btn('resume',ctx.resume,'outlined','back');
    }
    function settings(planOnly=false) {
      if(!ready())return;
      const p=get(),settings={...p.settings};
      const s=el('div','form-stack');
      s.append(picker('track',[{id:'all',title:t('all')},...course.tracks],settings.track,v=>settings.track=v),
        picker('planCount',PracticeProgram.lengths.map(id=>({id,title:t('tasks',{n:id})+' · '+t('minutes',{n:Math.round(id*.85)})})),settings.length,v=>settings.length=Number(v)));
      let locale=lang;
      if(!planOnly){
        s.append(toggle('pointed',settings.pointed,v=>settings.pointed=v),
          toggle('slow',settings.slow,v=>settings.slow=v),
          picker('interface',[{id:'ru',title:'Русский'},{id:'en',title:'English'},{id:'he',title:'עברית'}],lang,v=>locale=v),
          text('courseLang'));
      }
      const apply=newPlan=>{
        if(!ready())return;
        const next={...get(),settings:app.settings(settings)};
        const active=get().current;
        if(newPlan && get().paused && !window.confirm(t('pausedConfirm')))return;
        const state=newPlan?app.begin(next,{origin:'today',pause:!!active&&active.pos<active.items.length&&
          !!(active.pos||active.step.help||active.step.result||active.step.phrase)}):next;
        save(state,()=>{
          if(newPlan)ctx.removeAssignment();
          if(locale!==lang) {
            try {localStorage.setItem('app.locale',locale);location.reload();return;} catch { notice(t('unavailable')); }
          }
          if(!newPlan)notice(t('settingsLater'));
          go();
        });
      };
      s.append(group(btn(planOnly?'applyPlan':'ready',()=>apply(planOnly),'primary','check'),
        btn(planOnly?'ready':'applyPlan',()=>apply(!planOnly),'quiet')));
      if(!planOnly) {
        s.append(audioSettings(),dataSettings());
      }
      dialog(t(planOnly?'choosePlan':'settings'),s);
    }
    // Test the actual shell in the controlling worker. A previous release's
    // cache or an unversioned copy of just one script is insufficient.
    async function offlineReady(prepare) {
      const worker=navigator.serviceWorker?.controller;
      if(!worker||!globalThis.caches)return false;
      try{
        const version=await new Promise(resolve=>{
          const channel=new MessageChannel();
          const done=v=>{clearTimeout(timer);channel.port1.close();resolve(v);};
          const timer=setTimeout(()=>done(''),2500);
          channel.port1.onmessage=e=>done(e.data?.version);
          worker.postMessage({type:'GET_VERSION'},[channel.port2]);
        });
        if(!/^\d+\.\d+\.\d+$/.test(version)||worker!==navigator.serviceWorker.controller)return false;
        const cacheName='linguistpro-precache-v'+version;
        if(!await caches.has(cacheName))return false;
        const shelf=await caches.open(cacheName);
        const linked=Array.from(document.querySelectorAll('script[src],link[rel=stylesheet]'),
          el=>new URL(el.src||el.href)).filter(u=>u.origin===location.origin && /^\/(?:js|css)\//.test(u.pathname));
        const files=['/practice.html',...ctx.lessonFiles,...linked.map(u=>u.pathname+u.search)];
        const entries=new Set((await shelf.keys()).map(r=>r.url));
        if(files.some(p=>!entries.has(new URL(p,location.href).href)))return false;
        // Pictures are on-demand and optional for speech. Warm both atlases
        // only on the learner's explicit request to practise offline.
        if(prepare)await Promise.allSettled(PracticeUI.atlases.map(async path=>{
          const r=await fetch(path,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(8500)});
          if(r.ok)await r.arrayBuffer();
        }));
        return worker===navigator.serviceWorker.controller;
      }catch{return false;}
    }
    function audioSettings() {
      const box=el('div','form-stack');
      const status=el('p','sub');status.setAttribute('role','status');
      const total=(media.totalBytes/1e6).toFixed(1);
      const action=control(t('downloadAudio',{size:total}),null,'outlined','download');
      const clear=btn('clearAudio',null,'quiet danger');
      const label=n=>t('offlineCount',{n,total:media.total});
      let running=false,counter=0;
      const count=async(prepare=false)=>{
        const ticket=++counter;
        const n=await media.count().catch(()=>null);
        const report=n===media.total ? t(await offlineReady(prepare)?'cached':'audioOnly') :
          n==null?t('offlineFailed'):label(n);
        if(ticket!==counter)return;
        status.textContent=report;
        clear.hidden=!n;
        action.disabled=n==null;
      };
      const normal=()=>{action.querySelector('span').textContent=t('downloadAudio',{size:total});};
      action.onclick=async()=>{
        if(running){media.cancel();return;}
        running=true;counter++;clear.disabled=true;
        action.querySelector('span').textContent=SpeakingCopy.t('cancel');
        try{
          const ok=await media.download(n=>{status.textContent=label(n);});
          await count(ok);
        } catch {status.textContent=t('offlineFailed');}
        finally{running=false;clear.disabled=false;normal();}
      };
      clear.onclick=async()=>{
        if (!window.confirm(t('clearConfirm')))return;
        try{stopAudio();await media.clear();await count();}catch{status.textContent=t('offlineFailed');}
      };
      box.append(text('offlineExplain'),status,group(action,clear));
      const card=details(t('offlineHeading'),box,'fold');
      card.ontoggle=()=>{if(card.open&&!running)count();};
      const refresh=()=>{if(!running&&card.open&&card.isConnected)count();};
      navigator.serviceWorker?.addEventListener('controllerchange',refresh);
      panel.addEventListener('close',()=>navigator.serviceWorker?.removeEventListener('controllerchange',refresh),{once:true});
      return card;
    }
    function dataSettings() {
      const box=el('div','form-stack');
      const file=el('input');file.type='file';file.accept='application/json,.json';file.hidden=true;
      const feedback=el('p','sub');feedback.setAttribute('role','status');
      const saveFile=btn('backup',()=>download('linguistpro-practice.json','application/json',app.backup(get())),'outlined','download');
      const load=btn('import',()=>file.click(),'outlined');
      const erase=btn('erase',async()=>{
        if(!ready()||!window.confirm(t('eraseConfirm')))return;
        const did=await save(null,()=>{ctx.removeAssignment();go();});
        if(did && store.persistent())notice(t('erased'));
      },'quiet danger');
      load.disabled=erase.disabled=!store.persistent();
      file.onchange=async()=>{
        const input=file.files[0];file.value='';
        if (!input) return;
        try{
          if(input.size>1500000)throw Error();
          const copy=app.fromBackup(await input.text());
          if(!panel.open||!window.confirm(t('importConfirm')))return;
          await save(app.today(copy),()=>{ctx.removeAssignment();go();notice(t('imported'));});
        } catch {feedback.textContent=t('badBackup');}
      };
      box.append(text('dataPrivacy'),text('voicePrivacy'),group(saveFile,load,erase),file,feedback);
      return details(t('savedHere'),box,'fold');
    }

    function coach(id,no=0) {
      const l=lesson(id)||course.lessons[0],s=l.scenes[no]||l.scenes[0];
      const next=(no+1)%l.scenes.length;
      const url=location.origin+'/practice.html#'+new URLSearchParams({lesson:l.id,scene:String(next),skill:'use',from:'chat'});
      const task=[
        'Учу иврит. Разыграй со мной ситуацию «'+s.place+'». Дай мне задание «'+s.goal+'»',
        'Если подключён LinguistPro, возьми задание через start_hebrew_practice (lesson_id '+l.id+', scene '+no+').',
        'Начни с короткой реплики на иврите «'+s.prompt.he+'». Дождись моего ответа. Не показывай перевод и образец до попытки.',
        'Отреагируй на смысл, прими уместный синоним. Дай одну полезную поправку по-русски, предложи повторить и задай следующий вопрос по моему ответу. Если у тебя только расшифровка, не оценивай произношение.',
        'После беседы дай мне эту точную ссылку на новую ситуацию без подсказки. Не передавай мои ответы в инструменты LinguistPro.',
        url
      ].join('\n\n');
      const preview=el('textarea','coach-preview');preview.dir='ltr';preview.lang='ru';preview.readOnly=true;
      preview.value=task;preview.rows=7;preview.setAttribute('aria-label',t('coachPreview'));
      const fold=details(t('coachPreview'),preview,'fold');
      const status=el('p','sub');status.setAttribute('role','status');
      const copy=btn('copy',async()=>{
        try{await navigator.clipboard.writeText(task);status.textContent=t('copied');}
        catch{fold.open=true;preview.focus();preview.select();status.textContent=t('copyManual');}
      },'primary','copy');
      const setup=link(t('coachSetup'),'/assistant.html','quiet','open');setup.target='_blank';setup.rel='noopener noreferrer';
      const box=el('div','form-stack');
      box.append(picture(s.art),ru(s.place,'panel-place','h3'),ru(s.goal,'task'),
        text('coachExplain'),group(copy,setup),status,fold,text('coachPrivacy'),
        btn('ownTry',()=>begin({lesson:l.id,scene:next,origin:'chat',single:true,skill:'use'}),'outlined','next'));
      dialog(t('coachTitle'),box);
    }
    function choose(l,no=0) {
      const box=el('div','form-stack');
      const place=el('div'),goal=ru('','task');
      const pair=link(t('withPartner'),'/together/','quiet','pair');
      const show=()=>{
        pair.href='/together/'+l.id+'/'+(no+1);
        const s=l.scenes[no];place.replaceChildren(picture(s.art));goal.textContent=s.goal;
      };
      const select=picker('chooseScene',l.scenes.map((s,i)=>({id:i,title:s.place})),no,value=>{no=Number(value);show();});
      const one=el('div','start-grid');
      for(const skill of skills){
        one.append(btn(skill,()=>begin({lesson:l.id,scene:no,skill,single:true,origin:'topic'}),'outlined',skill));
      }
      box.append(place,select,goal,btn('learn',()=>begin({lesson:l.id,scene:no,origin:'topic'}),'primary','next'),
        el('h3','small-title',t('pickOne')),one,group(btn('myCoach',()=>coach(l.id,no),'quiet','chat'),pair));
      show();dialog(l.title,box);
    }
    function topics() {
      const box=$('collection');
      box.replaceChildren(el('h1','',t('topics')),text('topicLead','page-lead'));
      const filters=el('div','filters'),list=el('div','topic-list');
      const find=el('label','find');
      const input=el('input');input.type='search';input.autocomplete='off';input.dir='auto';
      input.value=searchText;input.placeholder=t('find');input.setAttribute('aria-label',t('find'));
      find.append(icon('search'),input);
      const buttons=el('div','topics-filter');
      for(const tr of [{id:'all',title:t('all')},...course.tracks]) {
        const b=control(tr.title,()=>{filter=tr.id;fill();},'filter');
        b.dataset.filter=tr.id;
        if(tr.id!=='all'){b.lang='ru';b.dir='ltr';}
        buttons.append(b);
      }
      filters.append(find,buttons);box.append(filters,list);
      const normalize=v=>PracticeLanguage.unpoint(v).trim().toLowerCase().replaceAll('ё','е');
      function fill(){
        buttons.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.filter===filter)));
        list.replaceChildren();
        const q=normalize(searchText);
        for(const l of course.lessons){
          if(filter!=='all' && filter!==l.track)continue;
          const track=theTrack(l.track);
          const scene=l.scenes.findIndex(s=>normalize([s.place,s.goal,s.line.ru,s.line.he,s.line.plain,s.example.he,s.example.ru].join(' ')).includes(q));
          if(scene<0 && !normalize([l.word,l.forms.join(' '),l.pronounce,l.sense,l.title,track.title].join(' ')).includes(q)) continue;
          const i=Math.max(0,scene),card=el('button','topic');card.type='button';card.dataset.lesson=l.id;
          card.onclick=()=>choose(l,i);
          const note=el('span','topic-body');
          const label=ru(l.title,'','strong');
          const rows=Object.values(app.describe(get(),l.id));
          const due=rows.some(x=>x.ready);
          const sub=ru(l.scenes[i].place,'sub','span');
          note.append(label,sub);
          if(due)note.append(el('small','tag',t('dueNow')));
          card.append(picture(l.scenes[i].art),note,icon('arrow'));
          list.append(card);
        }
        if(!list.childElementCount)list.append(text('empty','empty'));
      }
      input.oninput=()=>{searchText=input.value;fill();};
      fill();
    }

    function savedExamples() {
      const list=PracticeBridge.examples();
      if(!list.length)return null;
      const box=el('div','saved-examples');box.append(text('shelfExplain'));
      for(const x of list.slice(0,12)) {
        const params=new URLSearchParams({q:x.q,prefixes:x.prefixes?'1':'0',focus:x.id,hit:String(Number(x.occurrence)||0),...(x.reading?{reading:x.reading}:{})});
        const a=link(String(x.display||x.form||x.q).slice(0,70)+' · '+String(x.title||'').slice(0,120),
          '/speaking.html#'+params,'saved-example','open');
        a.querySelector('span').dir='auto';
        const badges=el('div','badges');
        for(const k of skills){
          const s=SpokenSkills.status(x.skills,k);
          if(s.label!=='unknown')badges.append(el('small','',t(k)+' · '+
            (s.due<=Date.now()?t('dueNow'):s.label==='needs'?t('status_different'):
              t('status_'+(s.label==='transfer'?'transfer':s.label)))));
        }
        box.append(a,badges);
      }
      box.append(link(t('dictionary'),'/speaking.html','quiet','dictionary'));
      const fold=details(t('shelf')+' · '+list.length,box,'fold');
      fold.ontoggle=()=>{if(fold.open)PracticeBridge.preview(list.slice(0,12));};
      return fold;
    }
    function evidence(l,skill) {
      const p=get();
      const list=app.history(p,l.id,skill).slice(-8).reverse();
      const status=app.describe(p,l.id)[skill];
      const box=el('div','form-stack');
      const target=he(p.settings.pointed?l.word:l.recall[0],'target-title');
      const head=el('div','evidence-target');
      head.append(target,ru(l.sense,'','span'),smallPlayer(l.id,l.id+'.word','playWord'));
      box.append(head,ru(l.tip,'tip'),el('p','sub',dueLabel(status)));
      const next=app.plan(p,{lesson:l.id,skill,single:true}).items[0];
      box.append(group(btn('againTask',()=>begin({...next,origin:'review',single:true}),'primary','next'),
        link(t('native'),learnLink(l),'outlined','open')));
      if(list.length) {
        box.append(el('h3','small-title',t('log')));
        for(const e of list) {
          const entry=el('div','record');
          const label=el('div');
          label.append(ru(l.scenes[e.scene].place,'','strong'),el('span','sub',formatDate(e.at,true)));
          entry.append(label,mark(e));box.append(entry);
          if(e.phrase)box.append(el('p','sub',t('phraseQuestion')+' · '+t(e.phrase==='hit'?'yes':'status_different')));
        }
      }
      dialog(t(skill),box);
    }
    function stats(report) {
      const fields=el('div','form-stack');
      const {days,day1,day7,situations,totals}=report;
      const yesNo=value=>t(value==null?'na':value?'ok':'no');
      fields.append(text('detailsLocal'),el('p','',t('days',{n:days})+' · '+t('talks',{n:situations})),
        el('p','',t('d1')+' — '+yesNo(day1)),el('p','',t('d7')+' — '+yesNo(day7)));
      const table=el('table','pilot');
      const headings=el('tr');
      for(const k of ['skills','tried','known','transfers']) headings.append(el('th','',t(k)));
      table.append(headings);
      for (const key of skills) {
        const r=el('tr'),s=totals[key];
        r.append(el('th','',t(key)),el('td','',s.tried),el('td','',s.independent),el('td','',s.transfer));table.append(r);
      }
      fields.append(table,btn('summaryDownload',()=>{
        download('linguistpro-summary.json','application/json',JSON.stringify({
          schema:'practice.indicators.1',days,day1,day7,situations,totals},null,2));
      },'outlined','download'));
      return details(t('localStats'),fields,'fold');
    }
    function afterChat(p) {
      const latest=new Map();
      for(const e of [...p.log].reverse()){
        if(e.from==='chat' && !latest.has(e.lesson))latest.set(e.lesson,e);
        if(latest.size>=4)break;
      }
      if(!latest.size)return null;
      const content=el('div','form-stack');
      content.append(text('afterChatTip'));
      for(const event of latest.values()){
        const l=lesson(event.lesson),row=el('div','record');
        const label=el('div');
        label.append(ru(l.scenes[event.scene].place,'','strong'),
          el('span','sub',formatDate(event.at)+' · '+t(event.skill)+' · '+t('status_'+event.kind)));
        row.append(label,btn('newChat',()=>coach(event.lesson,(event.scene+1)%l.scenes.length),'quiet','chat'));
        content.append(row);
      }
      return details(t('afterChat'),content,'fold');
    }
    function progress() {
      const p=get(),report=app.report(p),root=$('results'),list=el('div','word-list');
      root.replaceChildren(el('h1','',t('progress')),text('coverage','page-lead'));
      const strip=el('div','report-strip');
      strip.append(el('span','',t('wordTotal',{n:report.rows.length})),el('span','',t('days',{n:report.days})),
        el('span','',t('talks',{n:report.situations})));
      root.append(strip);
      if (!report.rows.length)root.append(text('noProgress','empty'),btn('viewToday',()=>go(),'primary','next'));
      for(const row of report.rows) {
        const {lesson:l,states}=row;
        const card=el('section','word-report'),caption=el('div','word-heading');
        caption.append(he(p.settings.pointed?l.word:l.recall[0],'','h2'),ru(l.sense,'','span'),
          smallPlayer(l.id,l.id+'.word','playWord','sound-only'));
        const group=el('div','skills');
        for(const k of skills) {
          const q=states[k];
          const c=el('button','skill-status');c.type='button';
          c.dataset.skill=k;c.dataset.lesson=l.id;
          c.dataset.tone=q.problem?'warm':q.visits?'positive':hasResult(q)?'tried':'new';
          c.append(icon(k),el('b','',t(k)),el('span','',stateLabel(q)));
          if(hasResult(q))c.append(el('small','sub',dueLabel(q)));
          c.onclick=()=>evidence(l,k);
          group.append(c);
        }
        card.append(caption,group);list.append(card);
      }
      if(report.rows.length)root.append(list,text('transferExplain'));
      const viaChat=afterChat(p);if(viaChat)root.append(viaChat);
      const shelf=savedExamples();
      if(shelf) {
        const review=PracticeBridge.next(PracticeBridge.examples());
        if(review) {
          const action=link(t('savedPractice')+' · '+t(review.skill),PracticeBridge.link(review),'outlined','bookmark');
          // Once the learner elects to see the words, direct them back to
          // extra practice in the dictionary instead of implying a blind test.
          shelf.addEventListener('toggle',()=>{if(shelf.open)action.remove();});
          root.append(action);
        }
        root.append(shelf);
      }
      root.append(stats(report),dataSettings());
    }
    function summary() {
      ctx.removeAssignment();
      const p=get(),s=p.current,root=$('summary');
      const events=s.ids.map(id=>p.log.find(e=>e.id===id));
      const n=events.filter(Boolean).length;
      const first=lesson(s.items[0].lesson);
      const wrap=el('div','end-paper');
      const cap=el('div','kicker');
      cap.append(el('span','mode',t('results')),el('span','sub',n+' / '+s.items.length));
      const title=el('h1','',n?t('resultDetail'):t('skipped'));
      const rows=el('div','session-results');
      s.items.forEach((x,i)=>{
        const l=lesson(x.lesson),event=events[i],row=el('div','summary-line');
        const label=el('div');
        label.append(el('b','',t(x.skill)),ru(l.scenes[x.scene].place,'sub','span'));
        row.append(icon(x.skill),label);
        if(event) {
          row.append(he(p.settings.pointed?l.word:l.recall[0],'','strong'),mark(event));
        }else row.append(el('span','sub',t('skipped')));
        rows.append(row);
      });
      const next=el('div','rehearse');
      const goal=events.find(x=>x&&['different','forgot'].includes(x.kind))||
        events.find(x=>x&&x.kind==='guided')||events.filter(Boolean).at(-1);
      if(goal) {
        const l=lesson(goal.lesson),s=app.describe(p,l.id)[goal.skill];
        next.append(el('h2','',t('rehearsal')),ru(l.title,'','strong'),el('p','',t(goal.skill)+' · '+dueLabel(s)));
      }
      next.append(text(n?'endNote':'allSkipped'));
      const actions=group(p.paused?resumeButton():btn('newLesson',()=>begin({origin:'today'}),'primary','next'),
        btn('progress',()=>go('progress'),'outlined','grid'));
      const nextScene=s.origin==='chat'?(s.items[0].scene+1)%first.scenes.length:s.items[0].scene;
      const more=group(btn(s.origin==='chat'?'newChat':'myCoach',()=>coach(first.id,nextScene),'quiet','chat'),btn('undo',ctx.undo,'quiet','undo'));
      more.append(link(t('withPartner'),'/together/'+first.id+'/'+(nextScene+1),'quiet','pair'));
      wrap.append(cap,title,rows,next,actions,more);
      const due=PracticeBridge.next(PracticeBridge.examples());
      if(due)wrap.append(link(t('savedPractice')+' · '+t(due.skill),PracticeBridge.link(due),'outlined','bookmark'));
      root.replaceChildren(picture(first.scenes[s.items[0].scene].art),wrap);
    }
    return {topics,settings,coach,progress,summary};
  }
  root.PracticePanels={attach};
})(globalThis);
