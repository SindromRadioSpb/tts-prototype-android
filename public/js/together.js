(function(){
  'use strict';
  // A public scene is the only thing the two sides share. Role, current
  // turn, branch, help and the speaker's actual reply never enter a request.
  const {t,lang}=TogetherCopy;
  const {$,el,he,ru,control,link,icon,details}=PracticeUI;
  const scene=JSON.parse($('publicScene').textContent);
  const panel=$('partnerPanel'),board=$('turns'),branch=scene.branch;
  const first=scene.id+'.'+scene.index,base=location.origin;
  const roleFromHash=()=>location.hash==='#lead'?'lead':'reply';
  const other=()=>role==='lead'?'reply':'lead';
  const secondUrl=()=>base+scene.path+'#'+other();
  const assignment=(i,source)=>'/practice.html#'+new URLSearchParams({
    lesson:scene.id,scene:String(i),skill:'use',from:source
  });
  const button=(label,fn,cls='primary',ic='next')=>control(t(label),fn,cls,ic);
  const row=(...nodes)=>{const group=el('div','pair-actions');group.append(...nodes);return group;};
  let role=roleFromHash(),step=0,pick=-1,early=false,slow=false,epoch=0;
  let player,pending,playing=null,serial=0,qrLoader;
  function stop(){
    serial++;
    player?.stop();
    if(playing){
      playing.setAttribute('aria-pressed','false');
      playing.replaceChildren(icon('volume'),el('span','',t('play')));
    }
    playing=null;
  }
  async function play(ref,btn){
    const pause=playing===btn;
    stop();if(pause)return;
    $('audioNote').textContent='';
    const n=serial;
    playing=btn;
    btn.setAttribute('aria-pressed','true');
    btn.replaceChildren(icon('stop'),el('span','',t('stop')));
    try{
      if(!player){
        if(!pending)pending=fetch('/practice/clips.json?v=1070',{
          credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(15000)
        }).then(r=>{if(!r.ok)throw Error();return r.json();})
          .then(data=>{player=PracticeAudio.create(data);}).finally(()=>{pending=null;});
        await pending;
      }
      if(n===serial&&!document.hidden)await player.play(scene.id,ref,slow);
    }catch{
      if(n===serial)$('audioNote').textContent=t('broken');
    }finally{if(n===serial)stop();}
  }
  function sample(text,ref,model=false){
    const group=el('div','pair-sample');
    const listen=button('play',()=>play(ref,listen),'pair-playback','volume');
    listen.dataset.ref=ref;listen.setAttribute('aria-pressed','false');
    const pace=control('0.8×',()=>{
      stop();slow=!slow;pace.setAttribute('aria-pressed',String(slow));
      if(!document.hidden)play(ref,listen);
    },'pace');
    pace.setAttribute('aria-label','0.8× · '+t('slow'));pace.setAttribute('aria-pressed',String(slow));
    group.append(he(text.he,'pair-he'),row(listen,pace));
    if(model) {
      if(text.how)group.append(ru(text.how,'pair-how'));
      group.append(ru(text.ru,'pair-translation'));
    }else{
      group.append(details(t('meaning'),ru(text.ru,'pair-translation')));
    }
    return group;
  }
  function hint(text,ref) {
    const box=details(t('model'),sample(text,ref,true),'example-help');
    box.ontoggle=()=>{if(!box.open)stop();};
    return box;
  }
  function line(key){return el('p','pair-note',t(key));}
  function go(n,selected=pick){
    stop();step=n;pick=selected;render(true);
  }
  function back(){
    if(step===1) {early=false;go(0,-1);}
    else go(step-1,pick);
  }
  function subheading(key) {
    const h=el('h2','turn-heading',t(key));h.tabIndex=-1;
    board.append(h);
  }
  function lead(){
    if(step===0){
      subheading('start');board.append(line('askFirst'),sample(scene.prompt,first+'.prompt'),
        row(button('next',()=>go(1,-1)),button('heardBoth',()=>{early=true;go(1,-1);},'quiet','')));
    }else if(step===1){
      subheading(early?'heard':'askNext');
      if(!early)board.append(sample(branch,scene.follow+'.question'),line('heard'));
      const answers=el('div','pick');
      branch.choices.forEach((choice,i)=>{
        const b=control(choice.ru,()=>go(2,i),'outlined','arrow');
        b.dir='ltr';b.lang='ru';b.dataset.pick=i;
        answers.append(b);
      });
      board.append(answers);
    }else{
      subheading('confirm');
      board.append(sample(branch.choices[pick].end,scene.follow+'.'+pick+'.end'),line('match'),
        row(button('done',()=>go(3),'primary','check'),button('retry',()=>{early=false;go(1,-1);},'quiet','undo')));
    }
  }
  function reply(){
    if(step===0){
      subheading('respond');
      board.append(line('listenFirst'),ru(scene.goal,'my-goal'),hint(scene.example,first+'.example'),row(button('said',()=>go(1))));
    }else if(step===1){
      subheading('follow');board.append(line('private'));
      const group=el('div','pick'),answer=el('div','picked-example');
      group.setAttribute('role','group');group.setAttribute('aria-label',t('detail'));
      function show(i){
        stop();
        pick=i;
        for(const b of group.children)b.setAttribute('aria-pressed',String(+b.dataset.pick===i));
        answer.replaceChildren(hint(branch.choices[i],scene.follow+'.'+i+'.say'),
          row(button('said',()=>go(2))));
      }
      branch.choices.forEach((choice,i)=>{
        const b=control(choice.ru,()=>show(i),'outlined','check');
        b.setAttribute('aria-pressed','false');b.lang='ru';b.dir='ltr';b.dataset.pick=i;group.append(b);
      });
      board.append(group,answer);if(pick>=0)show(pick);
    }else{
      subheading('listenEnd');
      board.append(ru(branch.choices[pick].ru,'my-goal'),line('check'),
        row(button('done',()=>go(3),'primary','check'),button('retry',()=>go(1,pick),'quiet','undo')));
    }
  }
  function complete(){
    subheading('finish');board.append(line('after'));
    const swap=link(t('swap'),scene.swap+'#'+other(),'primary','pair');
    swap.id='swapRole';
    const task=link(t('checkSolo'),assignment(scene.check,'pair'),'outlined','mic');
    task.id='checkSolo';
    board.append(row(swap,task),button('again',()=>{early=false;go(0,-1);},'quiet','undo'));
  }
  function render(focus=false){
    epoch++;
    $('audioNote').textContent='';
    board.dir=document.documentElement.dir;board.lang=lang;
    board.replaceChildren();
    $('roles').querySelectorAll('a').forEach(a=>{
      const selected=a.hash==='#'+role;
      if(selected)a.setAttribute('aria-current','true');else a.removeAttribute('aria-current');
    });
    $('duo').dataset.role=role;
    $('duo').dataset.step=step;
    $('position').textContent=step<3?(step+1)+' / 3':'';
    $('position').dir=step<3?'ltr':document.documentElement.dir;
    $('rolesReady').textContent=t('myRole')+' · '+scene[role];
    $('joinTitle').replaceChildren(document.createTextNode(t('inviteTitle')+' · '),ru(scene[other()],'','bdi'));
    $('inviteQuick').hidden=$('invite').hidden=$('coachPair').hidden=false;
    $('soloPair').href=assignment(scene.index,'pair');
    if(step===3)complete();
    else if(role==='lead')lead();
    else reply();
    if(step>0&&step<3)board.append(button('back',back,'quiet turn-back','back'));
    if(focus){
      const heading=board.querySelector('h2');heading.focus({preventScroll:true});
      if(heading.getBoundingClientRect().top<6||heading.getBoundingClientRect().top>innerHeight*.5)
        $('roles').scrollIntoView({block:'start'});
    }
  }
  function showDialog(title,content){
    stop();
    $('inviteName').textContent=t(title);
    $('inviteBody').replaceChildren(content);
    panel.showModal();panel.scrollTop=0;document.body.classList.add('practice-modal');
  }
  function feedback(){
    const n=el('p','sub copy-feedback');n.setAttribute('role','status');return n;
  }
  function copyField(value,label,fold=false){
    const input=el(fold?'textarea':'input','copy-address');
    input.value=value;input.readOnly=true;input.dir='ltr';
    if(fold){input.lang='ru';input.rows=8;}
    input.setAttribute('aria-label',t(fold?'coachView':'partnerLink'));
    const preview=fold?details(t('coachView'),input,'prompt-address'):input;
    const status=feedback();
    const copy=button(label,async()=>{
      try{await navigator.clipboard.writeText(value);status.textContent=t('copied');}
      catch{
        if(!panel.open||!input.isConnected)return;
        if(fold)preview.open=true;
        input.focus();input.select();status.textContent=t('manual');
      }
    },'primary','copy');
    copy.id='copyInvite';
    return {preview,copy,status};
  }
  function loadQR(){
    if(window.qrcode)return Promise.resolve(window.qrcode);
    if(!qrLoader)qrLoader=new Promise((resolve,reject)=>{
      const s=document.createElement('script');s.src='/db/qrcode.js';
      const fail=()=>{s.remove();qrLoader=null;reject(Error('QR'));};
      s.onerror=fail;s.onload=()=>window.qrcode?resolve(window.qrcode):fail();
      document.head.append(s);
    });
    return qrLoader;
  }
  async function drawCode(box,url,version){
    try{
      const qr=(await loadQR())(0,'M');
      if(!box.isConnected||version!==epoch||!panel.open)return;
      qr.addData(url);qr.make();
      const canvas=el('canvas'),n=qr.getModuleCount(),unit=9;
      canvas.width=canvas.height=(n+8)*unit;
      const c=canvas.getContext('2d');
      c.fillStyle='#ffffff';c.fillRect(0,0,canvas.width,canvas.height);
      c.fillStyle='#102846';
      for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(qr.isDark(y,x))c.fillRect((x+4)*unit,(y+4)*unit,unit,unit);
      canvas.setAttribute('role','img');canvas.setAttribute('aria-label',t('qr'));
      box.replaceChildren(canvas);
    }catch{if(box.isConnected)box.replaceChildren(line('noQr'));}
  }
  function invite(){
    const box=el('div','party'),address=secondUrl();
    const roleLine=ru(scene.place+' · '+scene[other()],'role-tag','p');
    const qr=el('div','invite-code');
    const {preview,copy,status}=copyField(address,'copy');
    const actions=row(copy);
    if(typeof navigator.share==='function'&&window.ShareService){
      const share=button('share',async()=>{
        const result=await ShareService.shareLink({url:address,title:t('name')+' · '+scene.place,text:roleLine.textContent});
        if(!['handed-off','cancelled'].includes(result.status))status.textContent=t('shareFailed');
      },'outlined','share');
      share.id='nativeShare';actions.prepend(share);
    }
    box.append(roleLine,line('scan'),qr,preview,actions,status,el('p','sub',t('privacy')));
    showDialog('partnerLink',box);
    drawCode(qr,address,epoch);
  }
  function coach(){
    if(role==='lead'){
      const wrap=el('div','party');
      const switchRole=button('roleReply',()=>{
        panel.close();role='reply';step=0;pick=-1;early=false;
        history.replaceState(null,'',scene.path+'#reply');render();
        requestAnimationFrame(coach);
      });
      wrap.append(line('coachLead'),switchRole);showDialog('coach',wrap);return;
    }
    // Both public endings appear in the instructions. Never interpolate
    // which option the learner selected, the current step or their notes.
    const script=[
      'Разыграй со мной разговор «'+scene.place+'». Твоя роль — '+scene.lead+'. Моя роль — '+scene.reply+'.',
      'Говори со мной на иврите по одной короткой реплике и жди ответа. Начни ровно так — «'+scene.prompt.he+'». Перевод только по моей просьбе.',
      'Моя задача — '+scene.goal+' Не подсказывай заранее, прими естественную формулировку. Если смысл непонятен, уточни его.',
      'Затем спроси «'+branch.he+'». Если я уже назвал нужную деталь, сразу отреагируй на неё. Вот два возможных варианта твоего ответа.',
      ...branch.choices.map(x=>'Если отвечу в смысле «'+x.ru+'», скажи «'+x.end.he+'»'),
      'Если ответ другой, отреагируй по смыслу. После диалога предложи одну полезную поправку по-русски. Не оценивай произношение по тексту и не отправляй мои ответы в инструменты.',
      'Затем дай точную ссылку на новое задание — '+base+assignment(scene.check,'chat')
    ].join('\n\n');
    const box=el('div','party');
    const {preview,copy,status}=copyField(script,'coachCopy',true);
    box.append(ru(scene.place+' · '+scene.lead,'role-tag','p'),line('coachGuide'),copy,status,preview,el('p','sub',t('coachPrivate')));
    showDialog('coach',box);
  }
  $('inviteQuick').onclick=$('invite').onclick=invite;
  $('coachPair').onclick=coach;
  $('leave').onclick=()=>panel.close();
  panel.addEventListener('close',()=>{
    if(panel.open)return;
    epoch++;document.body.classList.remove('practice-modal');$('inviteBody').replaceChildren();
  });
  document.querySelector('.skip-link').onclick=e=>{e.preventDefault();$('duo').focus();};
  window.addEventListener('hashchange',()=>{
    if(panel.open)panel.close();
    if(roleFromHash()===role)return;
    role=roleFromHash();early=false;go(0,-1);
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
  window.addEventListener('pagehide',stop);
  render();
})();
