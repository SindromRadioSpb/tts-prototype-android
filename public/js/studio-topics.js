/* Topic navigation for Studio. Material locations are portable arrays of section names. */
window.createStudioTopics = function ({node,button,tr,enter,globalSearch,refresh}) {
  const rootKey = '[]';
  const key = JSON.stringify;
  const caption = path => path.join(' › ');
  const same = (a,b)=>key(a)===key(b);
  const below = (path,parent)=>path.length>=parent.length && parent.every((name,i)=>name===path[i]);
  const dialog = ()=>document.getElementById('scTopicDialog');
  let sections = new Map(), known = [], current = [], direct = null, more = 12, unfiled = 0;
  let lastMove = null, lastAction = '', activeOnStart = false;
  let lastPage = null, restorePage = false;
  try {
    const saved = JSON.parse(sessionStorage.getItem('studioTopicLocation') || 'null');
    if (saved && (saved.path===null || Array.isArray(saved.path))) {
      current=saved.path; direct=typeof saved.direct==='boolean' ? saved.direct : null; activeOnStart=!!saved.active;
      lastPage=saved.page || null;restorePage=activeOnStart;
    }
  } catch (_) {}

  function remember(active) {
    try {sessionStorage.setItem('studioTopicLocation',JSON.stringify({path:current,direct,active,page:lastPage}));} catch (_) {}
  }
  function go(path,clearSearch=false) {
    current=path; more=12; lastPage=null;restorePage=false;
    remember(true);
    enter(clearSearch);
    const h=document.querySelector('#scGroup h3');
    h?.focus({preventScroll:true});
    h?.scrollIntoView({block:'nearest'});
  }
  function directOnly() {return direct ?? !!current?.length;}
  function index(rows,registered) {
    known=registered;
    sections=new Map();
    unfiled=0;
    function add(path,count) {
      let parent=rootKey;
      for(let i=0;i<path.length;i++) {
        const prefix=path.slice(0,i+1), id=key(prefix);
        if(!sections.has(id)) sections.set(id,{id,path:prefix,name:path[i],parent,total:0});
        sections.get(id).total+=count;
        parent=id;
      }
    }
    for(const path of known) add(path,0);
    for(const row of rows) {
      if(row._shared || row._corpus) continue;
      if(!row._catalog.path.length) unfiled++;
      else add(row._catalog.path,1);
    }
    // A branch might have moved in a second tab. Keep the nearest surviving parent.
    while(current?.length && !sections.has(key(current))) current=current.slice(0,-1);
  }
  function pathOf(raw,legacy) {
    if(Array.isArray(raw) && raw.every(s=>typeof s==='string' && s.trim()===s && s)) return raw;
    return typeof legacy==='string' && legacy.trim() ? [legacy.trim()] : [];
  }
  function crumbs(path,action,ancestorsOnly=false) {
    const bar=node('nav',null,'sc-topic-crumbs');
    bar.setAttribute('aria-label',tr('location'));
    const parts=[tr('topics'),...(path===null ? [tr('unfiled')] : path)];
    if(ancestorsOnly)parts.pop();
    parts.forEach((part,i)=>{
      if(i) {const mark=node('span','›'); mark.setAttribute('aria-hidden','true');bar.append(mark);}
      const b=button(part,()=>action(path===null && i ? null : (path || []).slice(0,i)));
      b.dir='auto';
      if(!ancestorsOnly && i===parts.length-1) b.setAttribute('aria-current','location');
      bar.append(b);
    });
    return bar;
  }
  function sorted(items) {
    return items.sort((a,b)=>a.name.localeCompare(b.name,document.documentElement.lang || 'ru') || a.id.localeCompare(b.id));
  }
  function newDialog(title) {
    const d=dialog();
    const head=node('header');
    const h=node('h3',title); h.id='scTopicDialogTitle';
    head.append(h,button(tr('close'),()=>d.close()));
    const body=node('div',null,'sc-topic-body');
    d.replaceChildren(head,body);
    if(!d.open) d.showModal();
    return body;
  }
  function message(error) {
    return tr(String(error?.message).includes('TOPIC_EXISTS') ? 'sectionExists' :
      String(error?.message).includes('TOPIC_NOT_EMPTY') ? 'cannotRemove' :
      String(error?.message).includes('TOPIC_CYCLE') ? 'cycle' : 'topicError');
  }
  function formAction(host,label,fn) {
    const status=node('p',null,'sc-topic-error'); status.setAttribute('role','alert');
    const submit=node('button',label); submit.type='submit'; submit.className='sc-topic-submit';
    host.append(status,submit);
    host.onsubmit=async e=>{
      e.preventDefault();if(submit.disabled)return;
      submit.disabled=true; status.textContent='';
      try {await fn();} catch(error) {status.textContent=message(error);}
      finally {submit.disabled=false;}
    };
  }
  function field(label,value='') {
    const wrap=node('label',label,'sc-topic-field'),input=node('input');
    input.type='text'; input.value=value; input.dir='auto'; wrap.append(input);
    return {wrap,input};
  }
  // A bounded picker also finds deep branches by any ancestor or leaf, with native buttons.
  function chooser(host,select,{root=false,exclude=null,initial=null}={}) {
    const search=field(tr('findSection'));
    search.input.type='search';
    const list=node('div',null,'sc-topic-options');
    const picked=node('p',null,'sc-topic-picked'); picked.setAttribute('role','status');
    let selected=initial,limit=30;
    const choices=sorted([...sections.values()].filter(s=>!exclude || !below(s.path,exclude)));
    if(root)choices.unshift({path:[],id:rootKey,name:tr('catalogRoot')});
    function paint() {
      list.replaceChildren();
      const tokens=search.input.value.toLocaleLowerCase().split(/\s+/).filter(Boolean);
      const hits=choices.filter(s=>tokens.every(t=>(caption(s.path)||s.name).toLocaleLowerCase().includes(t)));
      for(const item of hits.slice(0,limit)) {
        const b=button(caption(item.path)||item.name,()=>{
          selected=item.path; select(item.path);
          if(dialog().open) {paint();list.querySelector('[aria-pressed=true]')?.focus();}
        });
        b.dir='auto';b.setAttribute('aria-pressed',String(same(selected,item.path)));
        list.append(b);
      }
      if(!hits.length)list.append(node('p',tr('noSectionsFound')));
      if(hits.length>limit)list.append(button(tr('showMore'),()=>{limit+=30;paint();}));
      picked.textContent=selected===null?'':tr('destination',{path:caption(selected)||tr('catalogRoot')});
    }
    search.input.oninput=()=>{limit=30;paint();};
    host.append(search.wrap,list,picked);paint();search.input.focus();
  }
  function locate() {
    const body=newDialog(tr('findSection'));
    chooser(body,path=>{dialog().close();go(path,true);},{root:true});
  }
  function editSection(mode) {
    const source=current || [];
    const body=newDialog(tr(mode));
    const form=node('form');
    let parent=mode==='createSection' ? source : source.slice(0,-1);
    const name=field(tr('sectionName'),mode==='createSection' ? '' : source.at(-1));
    name.input.required=true;
    body.append(form);
    if(mode==='moveSection')chooser(form,path=>{parent=path;},{root:true,exclude:source,initial:parent});
    else form.append(node('p',caption(parent)||tr('catalogRoot'),'sc-topic-picked'));
    form.append(name.wrap);
    formAction(form,tr('saveSection'),async()=>{
      if(!name.input.value.trim()){name.input.focus();return;}
      const to=[...parent,name.input.value.trim()];
      const db=await ensureLocalDB();
      if(mode==='createSection')await db.createStudioSection(to);
      else if(!same(source,to)) await db.moveStudioSection(source,to);
      dialog().close();await refresh();go(to,true);
    });
    name.input.focus(); if(mode!=='createSection')name.input.select();
  }
  function canMove(r) {return !r.is_archived && !r._shared && !r._corpus;}
  function offerMove(rows) {
    const items=rows.filter(canMove);
    if(!items.length)return null;
    const b=button(tr('assignTopic',{count:items.length}),()=>assign(items));
    b.className='sc-topic-assign';
    return b;
  }
  function assign(items) {
    const body=newDialog(tr('assignTopic',{count:items.length}));
    const form=node('form');body.append(form);
    let destination=null;
    chooser(form,path=>{destination=path;},{root:true});
    const extra=field(tr('newChildOptional'));form.append(extra.wrap);
    formAction(form,tr('moveItems'),async()=>{
      if(destination===null){form.querySelector('[role=alert]').textContent=tr('chooseDestination');return;}
      const to=extra.input.value.trim() ? [...destination,extra.input.value.trim()] : destination;
      const changes=items.filter(row=>!same(row._catalog.path,to)).map(row=>({
        id:row.id,expected:row._catalog.path,to,old:row._catalog.rawPath
      }));
      const db=await ensureLocalDB();
      const changed=new Set(await db.relocateStudioMaterials(changes));
      if(changed.size)lastMove=changes.filter(c=>changed.has(String(c.id))).map(c=>({id:c.id,expected:to,old:to,to:c.old}));
      lastAction=tr('movedCount',{count:changed.size,total:items.length});
      dialog().close();await refresh();showToast(lastAction);
    });
  }
  function feedback(host) {
    host.replaceChildren();
    if(!lastAction)return;
    host.append(node('span',lastAction));
    if(lastMove)host.append(button(tr('undoMove'),async e=>{
      const undo=e.currentTarget; undo.disabled=true;
      try {
        const changes=lastMove;const db=await ensureLocalDB();
        const changed=await db.relocateStudioMaterials(changes);
        lastMove=null;lastAction=tr('undoneCount',{count:changed.length,total:changes.length});
        await refresh();
      } catch(error){showToast(message(error),'error');undo.disabled=false;}
    }));
    host.append(button(tr('close'),()=>{lastAction='';lastMove=null;feedback(host);}));
  }
  function sheetPath(row) {
    if(!canMove(row) && (row._corpus || row._shared))return null;
    return crumbs(row._catalog.path.length ? row._catalog.path : null,path=>{
      window.StudioCatalog.closeProof();go(path,true);
    });
  }
  function render(host,rows) {
    const personal=rows.filter(r=>!r._corpus && !r._shared);
    const entries=personal.filter(r=>{
      const path=r._catalog.path;
      if(current===null)return !path.length;
      return directOnly() ? same(path,current) : below(path,current);
    });
    const box=node('section',null,'sc-topic-panel');
    const title=current===null?tr('unfiled'):current.at(-1)||tr('topics');
    const heading=node('h3',title);heading.tabIndex=-1;heading.dir='auto';
    if(current===null || current.length)box.append(crumbs(current,p=>go(p),true));
    const headingRow=node('div',null,'sc-topic-heading');
    headingRow.append(heading,button(tr('findSection'),locate));box.append(headingRow);
    const id=key(current);
    const children=current===null ? [] : sorted([...sections.values()].filter(s=>s.parent===id));
    if(current?.length===0)children.push({path:null,name:tr('unfiled'),total:unfiled});
    if(children.length) {
      const grid=node('div',null,'sc-topic-children');
      for(const child of children.slice(0,more)) {
        const b=button('',()=>go(child.path));
        const name=node('bdi',child.name);
        const count=node('small',child.total.toLocaleString(document.documentElement.lang));
        count.title=tr('branchTotal'); b.append(name,count);grid.append(b);
      }
      if(children.length>more)grid.append(button(tr('showMore'),()=>{more+=24;enter(false,false);}));
      box.append(grid);
    }
    const tools=node('div',null,'sc-topic-toolbar');
    if(current!==null && children.length){
      const scope=node('label');
      const check=node('input');check.type='checkbox'; check.checked=!directOnly();
      check.onchange=()=>{direct=!check.checked;remember(true);enter(false,false);document.querySelector('.sc-topic-toolbar input')?.focus();};
      scope.append(check,document.createTextNode(tr('withChildren')));tools.append(scope);
    }
    if((current===null || current.length) && document.getElementById('v3LibrarySearch').value.trim()){
      tools.append(button(tr('globalResults'),globalSearch));
    }
    const menu=node('details'),sum=node('summary',tr('sectionActions'));
    const panel=node('div',null,'sc-topic-menu');
    if(current!==null) {
      panel.append(button(tr('createSection'),()=>editSection('createSection')));
      if(current.length)panel.append(button(tr('renameSection'),()=>editSection('renameSection')),button(tr('moveSection'),()=>editSection('moveSection')));
    }
    if(current?.length && !children.length && !sections.get(id)?.total) {
      panel.append(button(tr('removeEmpty'),async()=>{
        const before=current;
        try {await (await ensureLocalDB()).removeEmptyStudioSection(before);await refresh();go(before.slice(0,-1));}
        catch(error){showToast(message(error),'error');}
      }));
    }
    if(entries.length) {
      const move=offerMove(entries);if(move) panel.append(move);
      panel.append(button(tr('exportGroup',{count:entries.length}),()=>v3LibraryExport(entries.map(r=>r.id))));
    }
    if(panel.children.length){menu.append(sum,panel);tools.append(menu);}
    box.append(tools);
    if(!entries.length)box.append(node('p',tr(current===null?'noUnfiled':'topicEmpty'),'sc-empty'));
    host.append(box);
    return entries;
  }
  function resumeOffset(fingerprint,fallback) {
    if(!restorePage)return fallback;
    restorePage=false;
    return lastPage?.key===fingerprint && Number.isSafeInteger(lastPage.offset) && lastPage.offset>=0 ? lastPage.offset : fallback;
  }
  function storeOffset(fingerprint,offset) {
    if(lastPage?.key===fingerprint && lastPage.offset===offset)return;
    lastPage={key:fingerprint,offset};remember(true);
  }
  return {resumeOffset,storeOffset,index,pathOf,render,offerMove,feedback,sheetPath,remember,go,assign,caption,
    inBranch:()=>current===null || !!current.length,
    relativePath(path) {return current && below(path,current) ? caption(path.slice(current.length)) : caption(path);},
    activeOnStart, reindex:(rows)=>index(rows,known)};
};
