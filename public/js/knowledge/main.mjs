import { languages,translator } from './strings.mjs';
import { fields,types } from './catalog.mjs';
import { requestLesson } from './lesson.mjs';

const $=id=>document.getElementById(id);
let lang='ru';
try{lang=localStorage.getItem('app.locale')||lang;}catch{}
if(!languages.includes(lang))lang='ru';
const t=translator(lang);
document.documentElement.lang=lang;
document.documentElement.dir=lang==='he'?'rtl':'ltr';
document.title=t('library')+' · LinguistPro';
$('lang').value=lang;
$('lang').onchange=()=>{
  if(scanning){$('lang').value=lang;return;}
  localStorage.setItem('app.locale',$('lang').value);
  location.reload();
};
for(const el of document.querySelectorAll('[data-t]'))el.textContent=t(el.dataset.t);
for(const el of document.querySelectorAll('[data-close]'))el.onclick=()=>el.closest('dialog').close();
function el(type,text,cls){
  const e=document.createElement(type);
  if(text!=null)e.textContent=text;
  if(cls)e.className=cls;
  return e;
}
function options(select,items,label){
  select.replaceChildren(...items.map(([key,value])=>new Option(value,key)));
  select.setAttribute('aria-label',label);
}
function button(label,fn,cls){
  const b=el('button',label,cls);
  b.type='button'; b.onclick=safe(fn);return b;
}
function show(id){
  if(!$(id).open)$(id).showModal();
  document.body.classList.add('modal-open');
}
document.addEventListener('close',()=>{
  if(!document.querySelector('dialog[open]'))document.body.classList.remove('modal-open');
},true);
function say(text=''){
  $('notice').hidden=!text;
  $('notice').classList.toggle('warn',!!text&&!text.startsWith(t('ready'))&&!text.startsWith(t('added')));
  $('notice').textContent=text;
}
function safe(fn){
  return async event=>{
    try{await fn(event);}
    catch(e){
      if(e.name==='AbortError')return;
      const msg=t(e.message==='backup'?'invalidBackup':e.known?e.message:'storage');
      if($('reader').open)$('readerStatus').textContent=msg;
      else {say(msg);document.querySelectorAll('dialog[open]').forEach(d=>d.close());}
    }
  };
}
const known=code=>Object.assign(Error(code),{known:true});
let engine,worker,owner,serial=0,snapshot={docs:[],sources:[],errors:[]},bySha=new Map();
let scanning=false,paused=false,refreshId=null,currentSource=null,full=false;
const pending=new Map();
function call(method,args={}){
  return new Promise((resolve,reject)=>{
    const id=++serial;
    pending.set(id,{resolve,reject});
    worker.postMessage({method,id,args});
  });
}
function fail(reason){
  worker?.terminate();
  engine?.destroy({forget:true});engine=null;
  pending.clear(); snapshot={docs:[],sources:[],errors:[]};bySha.clear();hits=[];current=currentSource=null;
  document.querySelectorAll('dialog[open]').forEach(d=>d.close());
  const artwork=$('empty')?.querySelector('svg');
  $('app').hidden=true;
  $('app').replaceChildren(); // never reveal stale DOM after a sign-out or a bfcache restore
  document.querySelectorAll('dialog').forEach(d=>d.remove());
  document.body.classList.remove('modal-open');
  $('gate').hidden=false;
  $('gate').replaceChildren(el('p',t(reason)));
  const link=el('a',t('signin'));
  const pc=new URLSearchParams(location.search).get('pc')==='1';
  link.href='/api/auth/google/start?return='+encodeURIComponent(pc?'/knowledge-classic.html?pc=1':'/knowledge-classic.html')+'&mode=login';
  if(reason==='signin'){
    const copy=el('div');
    link.className='signin';
    copy.append(el('h1',t('library')),el('p',t('accountIntro')),link);
    $('gate').className='welcome';
    $('gate').replaceChildren(...(artwork?[artwork]:[]),copy);
  }else $('gate').append(button(t('retry'),()=>location.reload()));
  document.documentElement.classList.remove('locked');
  owner=null;
}
async function account(){
  const r=await fetch('/api/auth/me',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(10000)});
  if(r.status===401||r.status===403)return null;
  if(!r.ok)throw Error('offline');
  return (await r.json()).user;
}
let checking;
async function verify(){
  if(!owner)return;
  if(!checking)checking=account().then(user=>{
    if(user?.id!==owner)fail('signin');
    else if(!document.hidden)document.documentElement.classList.remove('locked');
  }).catch(()=>fail('offline')).finally(()=>{checking=null;});
  await checking;
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&owner)document.documentElement.classList.add('locked');
  else verify();
});
addEventListener('pagehide',()=>document.documentElement.classList.add('locked'));
addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
addEventListener('focus',()=>{if(owner)verify();});
setInterval(()=>{if(owner&&!document.hidden)verify();},30000);

const typeOptions=types.map(k=>[k,t(k)]);
options($('field'),[['',t('field')],...['text','title','author','topic'].map(k=>[k,t(k)])],t('field'));
options($('type'),[['',t('types')],...typeOptions],t('types'));
options($('sort'),['recent','title','similar','exact','ocrPending'].map(k=>[k,t(k)]),t('documents'));
$('query').placeholder=t('placeholder');
$('query').setAttribute('aria-label',t('search'));
for(const id of ['field','type','source','sort'])$(id).onchange=safe(render);
$('search').onsubmit=safe(async e=>{e.preventDefault();await render();});
$('query').onsearch=safe(()=>{if(!$('query').value) return render();});
function sourceName(s){return s.kind==='backup'?t('backup'):s.name||t('localFiles');}
function stats(s) {
  return ['added','changed','unchanged','duplicates','errors','removed','ocr'].filter(k=>s[k])
    .map(k=>t(k==='ocr'?'ocrPending':k)+' '+s[k]).join(' · ');
}
function progress(s){
  $('pause').disabled=$('cancel').disabled=false;
  const bar=$('progress').querySelector('progress');
  if(s.total){bar.max=s.total;bar.value=s.done;}else bar.removeAttribute('value');
  $('task').textContent=[s.hashing?'SHA-256 · '+s.hashing+' / '+s.total:s.done+' / '+s.total,s.file,s.page&&s.page+' / '+s.count].filter(Boolean).join(' · ');
  $('stats').textContent=stats(s)+(s.total>s.done?' · '+t('pending')+' '+(s.total-s.done):'');
}
async function refresh(){
  snapshot=await call('list');
  bySha=new Map(snapshot.docs.map(d=>[d.sha256,d]));
  const value=$('source').value;
  options($('source'),[['',t('sources')],...snapshot.sources.map(s=>[s.id,sourceName(s)])],t('sources'));
  if(snapshot.sources.some(s=>s.id===value))$('source').value=value;
  $('empty').hidden=!!snapshot.docs.length;
  $('add').hidden=!snapshot.docs.length;
  $('catalog').hidden=!snapshot.docs.length;
  renderSources();
  await render();
}
function renderSources(){
  const box=$('sources');box.replaceChildren();
  for(const s of snapshot.sources){
    const block=el('div',null,'source');
    block.append(el('h3',sourceName(s)),el('small',t(s.state)+(s.stats?' · '+stats(s.stats):'')));
    if(s.updated)block.append(el('div',new Date(s.updated).toLocaleString(lang),'updated'));
    const errors=snapshot.errors.filter(e=>e.source===s.id);
    if(errors.length){
      const details=el('details');details.append(el('summary',t('errors')+' '+errors.length));
      for(const e of errors.slice(0,100))details.append(el('p',e.name+' · '+t(e.error),'warn'));
      block.append(details);
    }
    const actions=el('div',null,'actions');
    if(['folder','directory','files'].includes(s.kind)){
      for(const rebuild of [false,true])actions.append(button(t(rebuild?'rebuild':'scan'),async()=>{
        if(s.handle){
          if(await s.handle.requestPermission({mode:'read'})!=='granted')throw known('access');
          await scan({id:s.id,rebuild});
        }else{
          if(s.kind==='folder'&&!confirm(t('confirmFolder')))return;
          refreshId=s.id;currentSource=s;full=rebuild;
          $(s.kind==='folder'?'folder':'files').click();
        }
      }));
    }
    actions.append(button(t('disconnect'),async()=>{
      if(confirm(t('confirm'))){
        await call('disconnect',{id:s.id});await refresh();say();
      }
    }));
    block.append(actions);box.append(block);
  }
}
let hits=[],shown=0,renderVersion=0;
function locate(p) {
  return [p.physical?t('physical')+' '+p.physical:p.anchor,
    p.endAnchor&&'– '+p.endAnchor,p.printed?t('printed')+' '+p.printed:'',p.chapter,p.ocr&&('OCR · '+(p.ocr.includes('heb_rivok')?'Rivok Hebrew 2.2':p.ocr.join(' + ')))].filter(Boolean).join(' · ');
}
async function render(){
  const rev=++renderVersion;
  const sort=$('sort').value,query=$('query').value.trim();
  const list=snapshot.docs.filter(d=>(!$('type').value||d.metadata.type===$('type').value)
    && (!$('source').value||d.files.some(f=>f.source===$('source').value))
    && (sort!=='similar'||d.related.length)&&(sort!=='exact'||d.files.length>1)
    && (sort!=='ocrPending'||d.needsOcr));
  list.sort((a,b)=>sort==='title'?a.metadata.title.localeCompare(b.metadata.title,lang):
    (b.lastRead||b.updated).localeCompare(a.lastRead||a.updated));
  $('results').replaceChildren(); $('more').hidden=true;$('research').hidden=true;
  $('resultTitle').textContent=t('waiting');
  let dictionary=true;
  if(query){
    const data=await call('search',{lang,query,view:rev,ids:list.map(d=>d.sha256),field:$('field').value});
    if(rev!==renderVersion)return;
    hits=data.results;dictionary=data.dictionary;
  } else {
    call('stopSearch');
    hits=list.map(d=>({sha256:d.sha256,n:d.lastPage||0}));
  }
  $('results').replaceChildren();shown=0;
  $('resultTitle').textContent=hits.length?t(query?'results':'documents')+' · '+hits.length+(query&&hits.length===200?'+':''):t('none');
  $('explain').textContent=query?t('mode')+(dictionary?'':' '+t('basic')):'';
  $('research').hidden=!query||!hits.some(h=>h.field==='text');
  more();
}
function more(){
  for(const hit of hits.slice(shown,shown+30)){
    const d=bySha.get(hit.sha256),m=d.metadata;
    const item=el('article'),row=el('div',null,'row'),desc=el('div');
    const title=button(m.title,()=>d.count?openPage(hit):edit(d),'open');
    title.dir='auto';
    desc.append(title,el('small',[m.author,m.year,m.topic,d.format.toUpperCase(),m.type!=='unknown'&&t(m.type)].filter(Boolean).join(' · ')));
    row.append(desc,button(t('card'),()=>edit(d)));
    item.append(row);
    if(hit.snippet){
      const snippet=el('p',hit.snippet); snippet.dir='auto';
      item.append(snippet,el('bdi',[hit.reason,locate(hit)].filter(Boolean).join(' · ')));
    }
    const badges=[d.files.some(f=>f.error)&&t('stale'),d.files.length>1&&t('duplicates')+' '+d.files.length,d.related.length&&t('similar'),
      d.needsOcr&&t('ocrPending')+' '+d.needsOcr,d.warnings?.includes('ocr-error')&&t('ocrError'),
      d.warnings?.includes('partial-text')&&t('partialText')].filter(Boolean);
    if(badges.length)item.append(el('div',badges.join(' · '),'warn'));
    $('results').append(item);
  }
  shown+=30;$('more').hidden=shown>=hits.length;
}
$('more').onclick=more;
$('research').onclick=()=>{
  const box=$('citations'),unique=new Map();
  for(const hit of hits)if(hit.field==='text'&&!unique.has(hit.sha256))unique.set(hit.sha256,hit);
  box.replaceChildren(el('h3',t('quotes')));
  const evidence=new Map();
  let number=0;
  for(const hit of [...unique.values()].slice(0,5)){
    number++;
    const passage=el('blockquote',hit.snippet);passage.dir='auto';
    const doc=bySha.get(hit.sha256);
    const reference=button('['+number+'] '+[doc.metadata.title,doc.metadata.year,locate(hit),doc.sha256.slice(0,10)].filter(Boolean).join(' · '),()=>openPage(hit));
    box.append(reference,passage);
    const tokens=hit.snippet.normalize('NFKC').toLowerCase().replace(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/gu,'').match(/\p{L}{4,}|\b[12]\d{3}\b/gu)||[];
    for(const term of new Set(tokens)){
      if(!evidence.has(term))evidence.set(term,[]);
      evidence.get(term).push(number);
    }
  }
  const overlap=[...evidence].filter(([,refs])=>refs.length>1).sort((a,b)=>b[1].length-a[1].length).slice(0,8);
  box.append(el('h3',t('conclusion')),el('p',t('sample')+' '+number+' / '+unique.size));
  if(overlap.length){
    box.append(el('strong',t('overlap')));
    for(const [term,refs] of overlap)box.append(el('div',term+' ['+refs.join(', ')+']'));
  }
  box.append(el('p',t('caution')));
  show('evidence');
};
async function scan(args) {
  if(scanning)throw known('busy');
  $('settings').close();say();paused=false;scanning=true;previewTime=performance.now();
  $('pause').disabled=$('cancel').disabled=true;
  $('pause').textContent=t('pause');$('progress').hidden=false;
  for(const id of ['manage','add','pickFolder','pickFiles','lang'])$(id).disabled=true;
  try{
    const state=await call('scan',{...args,ocrFiles:[...$('ocrFiles').files]});
    await refresh();
    const s=snapshot.sources.find(s=>s.id===args.id)||snapshot.sources.find(s=>s.id===progressSource);
    say([t(state),s?.stats?.total===0?t('emptyFolder'):s?.stats&&stats(s.stats)].filter(Boolean).join(' · '));
  } finally {
    scanning=false;$('progress').hidden=true;
    for(const id of ['manage','add','pickFolder','pickFiles','lang'])$(id).disabled=false;
  }
}
let progressSource,previewing=false,previewTime=0;
$('pause').onclick=safe(async()=>{
  paused=!paused;$('pause').textContent=t(paused?'resume':'pause');
  await call('pause',{value:paused});
});
$('cancel').onclick=safe(()=>call('cancel'));
$('manage').onclick=$('add').onclick=()=>show('settings');
$('pickFolder').onclick=$('newFolder').onclick=safe(async()=>{
  refreshId=null;currentSource=null;full=false;
  if(!window.showDirectoryPicker){$('folder').click();return;}
  try{const handle=await showDirectoryPicker({mode:'read'});await scan({handle});}
  catch(e){if(e.name==='SecurityError')$('folder').click();else throw e;}
});
$('pickFiles').onclick=$('newFiles').onclick=()=>{refreshId=null;currentSource=null;full=false;$('files').click();};
function input(id,fn){
  $(id).onchange=safe(async e=>{
    const files=[...e.target.files];e.target.value='';
    if(files.length)await fn(files);
  });
}
for(const id of ['files','folder'])input(id,files=>{
  if(currentSource?.kind==='folder'&&files[0].webkitRelativePath.split('/')[0]!==currentSource.name)throw known('access');
  return scan({files,id:refreshId,rebuild:full});
});
$('ocrFiles').onchange=()=>{
  const models=[...$('ocrFiles').files];
  const rivok=models.some(f=>f.name.startsWith('heb_rivok.'));
  if(models.length>4||(rivok&&models.length!==1)||models.some(f=>!/^(?:[a-z]{3}|heb_rivok)\.traineddata(\.gz)?$/.test(f.name))){
    $('ocrFiles').value='';$('languages').textContent=t('ocrError');
  }else $('languages').textContent=models.map(f=>f.name.split('.')[0]).join(' + ');
};
$('importCsv').onclick=()=>$('csv').click();
$('import').onclick=()=>$('restore').click();
for(const id of ['csv','restore'])input(id,async([file])=>{
  $('settings').close();say(t('waiting'));
  const count=await call(id,{file});
  await refresh();say(t('added')+' '+count);
});
$('export').onclick=safe(async()=>{
  const name='LinguistPro-library.jsonl.gz';
  const handle=window.showSaveFilePicker?await showSaveFilePicker({suggestedName:name}):null;
  $('settings').close();say(t('waiting'));
  const blob=await call('backup',{handle});
  if(blob)download(blob,name);
  say(t('ready'));
});
function download(blob,name){
  const a=el('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}
function edit(doc){
  const m=doc.metadata;
  $('edition').textContent=[t('work')+' · '+doc.workId,t('edition')+' · '+doc.editionId,
    doc.format!=='csv'&&'SHA-256 · '+doc.sha256,
    ...doc.files.map(f=>f.path.replace(/#[0-9a-f]{64}$/,'')),
    m.difficulty&&t('complexity')+' · '+t(m.difficulty)].filter(Boolean).join('\n');
  const grid=$('edit').querySelector('.grid');grid.replaceChildren();
  for(const k of ['type',...fields,'work']){
    const label=el('label',t(k));
    const control=el(k==='type'||k==='work'?'select':k==='summary'?'textarea':'input');
    if(k==='type')options(control,typeOptions,t(k));
    if(k==='work')options(control,[[doc.workId,doc.workId],...doc.related.map(id=>{
      const other=bySha.get(id);return [other.workId,other.metadata.title+' · '+(other.metadata.year||other.workId)];
    })],t(k));
    control.value=k==='work'?doc.workId:m[k]||'';
    control.name=k;control.dir='auto';control.maxLength=k==='summary'?3000:400;
    control.required=k==='title';label.append(control);grid.append(label);
  }
  $('history').textContent=doc.history.map(h=>h.at+'\n'+(h.previous||JSON.stringify(h.metadata))).join('\n');
  $('edit').onsubmit=safe(async e=>{
    e.preventDefault();const data=Object.fromEntries(new FormData(e.target));
    if(!data.title.trim())return;
    await call('edit',{sha256:doc.sha256,metadata:data,workId:data.work});
    $('editor').close();await refresh();
  });
  show('editor');
}
let current,documentVersion=0;
async function openPage(hit){
  const version=++documentVersion;
  const doc=bySha.get(hit.sha256);
  if(!doc)throw known('unavailable');
  const page=await call('read',hit);
  if(version!==documentVersion)return;
  pointerSelection=null;
  current={doc,page};doc.lastPage=page.n;
  $('book').textContent=doc.metadata.title;
  $('locator').textContent=[locate(page),(page.n+1)+' / '+doc.count].join(' · ');
  $('readerStatus').textContent=hit.expand&&!page.endAnchor?t('boundary'):'';
  $('prev').disabled=page.n===0;$('next').disabled=(page.endN??page.n)===doc.count-1;
  $('expand').hidden=!!page.physical||page.n===doc.count-1||!!(hit.expand&&!page.endAnchor);
  $('expand').textContent=t(page.endAnchor?'collapse':'expand');
  $('expand').setAttribute('aria-pressed',String(!!page.endAnchor));
  const passage=$('passage');
  passage.hidden=false;$('pdf').hidden=true;
  $('context').textContent=page.needsOcr?t('ocrInfo'):t('selection');
  $('study').disabled=!page.text.trim();
  const {start,end}=hit;
  if(start>=0&&end>start&&end<=page.text.length){
    passage.replaceChildren(page.text.slice(0,start),el('mark',page.text.slice(start,end)),page.text.slice(end));
  }else passage.textContent=page.text||t('ocrPending');
  show('reader');$('paper').scrollTop=0;
  passage.querySelector('mark')?.scrollIntoView({block:'center'});
}
for(const id of ['next','prev'])$(id).onclick=safe(()=>openPage({sha256:current.doc.sha256,n:id==='next'?(current.page.endN??current.page.n)+1:current.page.n-1}));
$('expand').onclick=safe(()=>openPage({sha256:current.doc.sha256,n:current.page.n,expand:!current.page.endAnchor}));
$('metadata').onclick=()=>edit(bySha.get(current.doc.sha256));
$('reader').onclose=()=>{
  documentVersion++;$('pdf').width=1;
  if(location.hash)history.replaceState(null,'',location.pathname);
};
function selected(){
  const selection=getSelection(),root=$('passage');
  if(!selection.rangeCount||selection.isCollapsed||root.hidden)return {};
  const r=selection.getRangeAt(0);
  if(!root.contains(r.commonAncestorContainer))return {};
  const before=document.createRange();before.selectNodeContents(root);
  before.setEnd(r.startContainer,r.startOffset);
  const start=before.toString().length,end=start+r.toString().length;
  return {start,end};
}
// Moving focus to a button can collapse a selection before click.
let pointerSelection=null;
$('study').onpointerdown=()=>{pointerSelection=selected();};
$('study').onpointercancel=()=>{pointerSelection=null;};
$('study').onmousedown=e=>e.preventDefault();
$('study').onclick=safe(async event=>{
  const offsets=event.detail&&pointerSelection?pointerSelection:selected();
  pointerSelection=null;
  const {doc,page}=current;
  await requestLesson({ownerId:owner,documentId:doc.documentId,editionId:doc.editionId,
    sha256:doc.sha256,page,...offsets,lang});
});
async function displayOriginal(file,expected){
  if(expected!==documentVersion)return;
  const {page}=current;
  const rev=documentVersion;
  if(!page.physical){
    // Never navigate to a document-controlled blob, even if its MIME type says HTML.
    download(new Blob([file],{type:'application/octet-stream'}),file.name);
    return;
  }
  const pdf=await import('/vendor/study-pdf/4.10.38/pdf.min.mjs');
  pdf.GlobalWorkerOptions.workerSrc='/vendor/study-pdf/4.10.38/pdf.worker.min.mjs';
  const task=pdf.getDocument({data:await file.arrayBuffer(),isEvalSupported:false,enableXfa:false,maxImageSize:32000000});
  try{
    const book=await task.promise;
    const original=await book.getPage(page.physical);
    const {width,height}=original.getViewport({scale:1});
    const viewport=original.getViewport({scale:Math.min(2.5,3200/width,4000/height)});
    const canvas=el('canvas');canvas.width=viewport.width;canvas.height=viewport.height;
    await original.render({canvasContext:canvas.getContext('2d'),viewport,annotationMode:0}).promise;
    if(documentVersion===rev){
      canvas.id='pdf';$('pdf').replaceWith(canvas);$('passage').hidden=true;
      $('paper').scrollTop=0;
    }
  } finally {await task.destroy();}
}
$('original').onclick=safe(async()=>{
  if(!$('pdf').hidden){$('pdf').hidden=true;$('passage').hidden=false;return;}
  let file;
  const expected=documentVersion;
  try{file=await call('original',{sha256:current.doc.sha256});}
  catch{if(expected!==documentVersion)return;$('readerStatus').textContent=t('access');$('reopen').click();return;}
  await displayOriginal(file,expected);
});
input('reopen',async([file])=>{const rev=documentVersion;await displayOriginal(await call('original',{sha256:current.doc.sha256,file}),rev);});
async function start(){
  let user;
  try{user=await account();}catch{return fail('offline');}
  if(!user?.id)return fail('signin');
  owner=user.id;
  $('identity').textContent=[user.displayName,t('local')].filter(Boolean).join(' · ');
  worker=new Worker(new URL('./worker.mjs',import.meta.url),{type:'module'});
  worker.onerror=()=>fail('storage');
  worker.onmessage=({data})=>{
    if(data.event==='matches'){
      if(data.data.view===renderVersion){
        hits=data.data.results;shown=0;
        $('resultTitle').textContent=t('ranking');
        $('results').replaceChildren();more();
      }
      return;
    }
    if(data.event==='progress'){
      progressSource=data.data.source;progress(data.data);
      if(scanning&&!data.data.finished&&data.data.done>0&&!data.data.page&&
         !previewing&&performance.now()-previewTime>Math.max(3000,snapshot.docs.length*6)){
        previewTime=performance.now();previewing=true;
        call('list').then(data=>{
          if(!scanning||!data.docs.length)return;
          snapshot=data;bySha=new Map(data.docs.map(d=>[d.sha256,d]));
          $('empty').hidden=true;$('catalog').hidden=false;
          if(!$('query').value)return render();
        }).catch(()=>{}).finally(()=>{previewing=false;});
      }
      return;
    }
    const promise=pending.get(data.id);pending.delete(data.id);
    if(data.error)promise?.reject(known(data.error));else promise?.resolve(data.result);
  };
  await call('init',{user:owner});
  await refresh();
  $('gate').hidden=true;$('app').hidden=false;
  let link=null;
  if(location.hash){
    try{
      const [sha256,anchor,start,end,excerptSha256,endAnchor]=location.hash.slice(1).split('/').map(decodeURIComponent);
      if(/^[a-f0-9]{64}$/.test(sha256))link={sha256,anchor,start:+start,end:+end,excerptSha256,endAnchor};
    }catch{say(t('invalid'));}
  }
  const here=link&&bySha.has(link.sha256);
  try{
    const {connectLibrary}=await import('./local-engine.mjs');
    if(!owner)return;
    engine=await connectLibrary({lang,owner,root:$('engine'),pendingLink:here?null:link,
      async verifyOwner(){await verify();return !!owner&&!document.documentElement.classList.contains('locked');},
      onChange(active){
        $('browserLibrary').hidden=active;
        $('manage').hidden=active;
        $('add').hidden=active||!snapshot.docs.length;
      }});
  }catch{ /* Keep browser indexing independent of the optional local runtime. */ }
  if(here){
    try{await openPage(link);}
    catch(e){
      if(engine?.paired)await engine.open(link);
      else say(t(e.known?e.message:'unavailable'));
    }
  }
  else if(link&&!engine?.paired)say(t('unavailable'));
  navigator.storage?.estimate().then(({usage,quota})=>{
    if(quota)$('storage').textContent=[usage,quota].map(v=>Math.round(v/1048576)+' MB').join(' / ');
  }).catch(()=>{});
}
start().catch(()=>fail('storage'));
