import { all,get,put,request,store,open,write,commit,prune,pageAt } from './db.mjs';
import { uuid,clean,csvRows,digest,enrich,candidates } from './catalog.mjs';
import { plan,rank,prepareSearch,metadataText,terms } from './search.mjs';

let db,owner,job,revision=0;
const transient=new Map();
const supported=/\.(pdf|html?|epub|txt|docx)$/i;
const progress=data=>postMessage({event:'progress',data});
const stamp=()=>new Date().toISOString();
const supportedSize=256*1024*1024;
async function hash(file){
  if(file.size>supportedSize) throw Error('size');
  return digest(await file.arrayBuffer());
}
async function* walk(dir,prefix=''){
  for await (const [name,h] of dir.entries()){
    if(h.kind==='directory') yield* walk(h,prefix+name+'/');
    else if(supported.test(name)) yield {path:prefix+name,handle:h};
  }
}
async function checkpoint(){
  const {signal}=job.controller;
  while(job.paused&&!signal.aborted) await new Promise(resolve=>setTimeout(resolve,120));
  signal.throwIfAborted();
}
async function indexFile(source,entry,options,stats) {
  const {path,handle}=entry;
  const key=[source.id,path],prev=await get(db,'files',key);
  const row={source:source.id,path,id:prev?.id||uuid(),handle,updated:stamp()};
  let file;
  try {
    file=entry.file||await handle.getFile();
    row.size=file.size; row.modified=file.lastModified;
    const sha=row.sha256=entry.sha256||await hash(file);
    const stored=await get(db,'docs',sha);
    const ocr=options.ocrFiles?.length && stored?.needsOcr;
    if (stored && ((!ocr && !options.rebuild)||job.processed.has(sha))) {
      if (prev?.sha256===sha&&!prev.error) stats.unchanged++;
      else stats.duplicates++;
      await put(db,'files',row);
    } else {
      const {extract}=await import('./extract.mjs');
      const result=await extract(file,{...options,signal:job.controller.signal,
        checkpoint,onProgress:(page,count)=>progress({...stats,page,count})});
      await checkpoint();
      if(!result.pages.length)throw Error('empty');
      const needsOcr=result.pages.filter(p=>p.needsOcr).length;
      const metadata={...enrich(file,result.metadata,result.pages),...stored?.edits};
      const doc={sha256:sha,documentId:stored?.documentId||uuid(),editionId:stored?.editionId||uuid(),
        workId:stored?.workId||uuid(),format:file.name.split('.').pop().toLowerCase(),
        metadata,edits:stored?.edits,history:stored?.history||[],count:result.pages.length,needsOcr,
        warnings:result.warnings||[],updated:stamp(),lastRead:stored?.lastRead,lastPage:stored?.lastPage};
      if (prev?.sha256&&prev.sha256!==sha) {
        // A replacement at the same path may be a different edition. Preserve
        // prior metadata for inspection without asserting that it applies.
        const prior=await get(db,'docs',prev.sha256);
        if(prior)doc.history.push({at:stamp(),metadata:prior.metadata,workId:prior.workId});
        doc.history.push({at:stamp(),previous:prev.sha256});
      }
      if (stored && needsOcr>stored.needsOcr) throw Error('ocr');
      await commit(db,row,doc,result.pages,!!stored);
      job.processed.add(sha);
      if (prev) stats.changed++; else stats.added++;
      if (needsOcr) stats.ocr++;
    }
    if(entry.file)transient.set(row.id,file);
  } catch(e) {
    job.controller.signal.throwIfAborted();
    if(e.name==='QuotaExceededError'||e.name==='AbortError')throw e;
    stats.errors++;
    // Keep the last verified version, including annotations, if a replacement fails.
    if(prev?.sha256)row.sha256=prev.sha256;
    else delete row.sha256;
    row.error=['size','too-large'].includes(e.message)?'size':e.name==='NotAllowedError'?'access':'invalid';
    row.name=file?.name||path.split('/').pop();
    await put(db,'files',row);
  }
}
async function scan({id,handle,files,label,rebuild=false,ocrFiles=[]}) {
  const sources=await all(db,'sources');
  let source=sources.find(s=>s.id===id);
  if (!source&&handle) for(const s of sources) {
    if (s.handle && await s.handle.isSameEntry(handle)){source=s;break;}
  }
  if(!source&&files?.length&&!id) {
    // A flat selection is additive. A directory selection is always a new
    // source unless the user explicitly refreshes an existing source.
    if(!files[0].webkitRelativePath)source=sources.find(s=>s.kind==='files');
  }
  source||={id:uuid(),kind:handle?'directory':files?.[0]?.webkitRelativePath?'folder':'files',
    name:label||handle?.name||files?.[0]?.webkitRelativePath?.split('/')[0]||''};
  if(handle)source.handle=handle;
  const stats={source:source.id,done:0,total:0,added:0,changed:0,unchanged:0,duplicates:0,errors:0,ocr:0,removed:0};
  source.state='interrupted';source.stats=stats;
  await put(db,'sources',source);
  job={controller:new AbortController(),paused:false,processed:new Set()};
  try {
    progress(stats);
    let entries=[];
    if(source.handle) {
      if(await source.handle.queryPermission({mode:'read'})!=='granted')throw Error('access');
      for await (const e of walk(source.handle)){
        await checkpoint(); entries.push(e);
        if(entries.length%100===0)progress({...stats,total:entries.length});
      }
    } else {
      const names=new Set();
      for(const file of files||[]){
        await checkpoint();
        if(!supported.test(file.name))continue;
        const name=file.webkitRelativePath||file.name;
        let path=name;
        // Flat selections provide no paths. Never silently overwrite two different editions.
        let sha256;
        if (source.kind==='files') {
          if(file.size<=supportedSize)sha256=await hash(file).catch(()=>null);
          path=name+'#'+(sha256||file.size);
        }
        if(!names.has(path)){entries.push({file,path,sha256});names.add(path);}
        if(entries.length%50===0)progress({...stats,hashing:entries.length,total:files.length});
      }
    }
    entries.sort((a,b)=>Number(/excerpt|sample|фрагмент|оглавление/i.test(a.path))-Number(/excerpt|sample|фрагмент|оглавление/i.test(b.path)));
    stats.total=entries.length;
    const seen=new Set();
    const options={rebuild,ocrFiles,ocrLanguages:ocrFiles.map(f=>f.name.split('.')[0])};
    for(const entry of entries) {
      await checkpoint();
      seen.add(entry.path);
      stats.file=entry.file?.name||entry.handle.name;
      progress(stats);
      await indexFile(source,entry,options,stats);
      stats.done++;
      if(stats.done%10===0)await put(db,'sources',source);
    }
    await checkpoint();
    if(source.kind!=='files') stats.removed=await prune(db,source.id,seen);
    source.state='ready';source.updated=stamp();
  } catch(error) {
    source.state=job.controller.signal.aborted?'stopped':error.name==='QuotaExceededError'?'quota':'access';
  } finally {
    job=null;
    delete stats.file;
    await put(db,'sources',source);
    progress({...stats,finished:true});
  }
  return source.state;
}
async function listing() {
  const [docs,files,sources]=await Promise.all(['docs','files','sources'].map(name=>all(db,name)));
  const map=new Map(docs.map(d=>[d.sha256,{...d,files:[]}]));
  const errors=[];
  for(const f of files) {
    if(f.error)errors.push({name:f.name,error:f.error,source:f.source});
    map.get(f.sha256)?.files.push({id:f.id,source:f.source,path:f.path,error:f.error});
  }
  return {docs:candidates([...map.values()].filter(d=>d.files.length)),sources,errors};
}
async function search({query,lang,ids,field,view}) {
  const version=++revision;
  const dictionary=await prepareSearch(),q=plan(query,lang);
  const selected=new Set(ids),results=[];
  if(!q.keys.length)return {results,dictionary};
  if(field!=='text')for(const d of await all(db,'docs')){
    if(!selected.has(d.sha256))continue;
    const metadata=field==='title'?{title:d.metadata.title,titleRu:d.metadata.titleRu,titleEn:d.metadata.titleEn}:field?{[field]:d.metadata[field]}:d.metadata;
    const keys=new Set(terms(metadataText(metadata)));
    if(!q.groups.every(g=>g.some(k=>keys.has(k))))continue;
    const hit=rank(q,{text:''},metadata);
    if(hit)results.push({...hit,sha256:d.sha256,n:0});
  }
  if(!field||field==='text') {
    // Fetch just the shortest posting list. Ranking checks every remaining
    // term including repetitions and token order in a quoted phrase.
    const index=store(db,'pages').index('term');
    const counts=new Map(await Promise.all(q.keys.map(async k=>[k,await request(index.count(k))])));
    const size=group=>group.reduce((n,k)=>n+counts.get(k),0);
    const rare=q.groups.reduce((a,b)=>size(a)<=size(b)?a:b);
    const idx=store(db,'pages').index('term');
    const ids=[...new Set((await Promise.all(rare.map(k=>request(idx.getAllKeys(k))))).flat())];
    let preview=false;
    for(let i=0;i<ids.length;i+=150){
      if(version!==revision) return {results:[]};
      const pages=store(db,'pages');
      for(const p of await Promise.all(ids.slice(i,i+150).map(k=>request(pages.get(k))))) {
        if(!p||!selected.has(p.sha256))continue;
        if(!q.groups.every(g=>g.some(k=>p.terms.includes(k))))continue;
        const hit=rank(q,p,{});
        if(hit)results.push({...hit,n:p.n,sha256:p.sha256,anchor:p.anchor,physical:p.physical,printed:p.printed});
      }
      if(results.length>500)results.sort((a,b)=>b.score-a.score).splice(200);
      if(!preview&&ids.length>3000&&results.length>=10&&version===revision){
        preview=true;
        postMessage({event:'matches',data:{view,results:results.sort((a,b)=>b.score-a.score).slice(0,30)}});
      }
    }
  }
  return {results:results.sort((a,b)=>b.score-a.score).slice(0,200),dictionary};
}
async function original({sha256,file}) {
  if(file) {
    if(await hash(file)!==sha256) throw Error('version');
    return file;
  }
  for(const f of await request(store(db,'files').index('sha').getAll(sha256))){
    try{
      const original=f.handle?await f.handle.getFile():transient.get(f.id);
      if(!original)continue;
      if(await hash(original)===sha256)return original;
    }catch{}
  }
  throw Error('access');
}
async function csv({file}) {
  if(file.size>16*1024*1024)throw Error('size');
  const rows=csvRows(await file.text());
  if(!rows.length)throw Error('csv');
  const source={id:'csv',kind:'csv',name:'CSV',state:'ready'};
  await put(db,'sources',source);
  let added=0;
  for(const metadata of rows) {
    metadata.type||=/^https?:\/\//i.test(metadata.source)?'online':'unknown';
    const sha256=await digest(new TextEncoder().encode('csv:'+JSON.stringify(metadata)));
    if(await get(db,'docs',sha256))continue;
    const doc={documentId:uuid(),editionId:uuid(),workId:uuid(),sha256,metadata,format:'csv',history:[],count:0,updated:stamp()};
    await commit(db,{source:'csv',path:sha256,id:uuid(),sha256},doc,[]);
    added++;
  }
  return added;
}
const methods={
  async init({user}){owner=String(user);db=await open(owner);},
  list:listing,scan,search,original,csv,
  stopSearch(){revision++;},
  pause({value}){if(job)job.paused=value;},
  cancel(){job?.controller.abort();},
  async disconnect({id}){
    for(const f of await request(store(db,'files').index('source').getAll(id)))transient.delete(f.id);
    return prune(db,id);
  },
  async edit({sha256,metadata,workId}){
    const doc=await get(db,'docs',sha256);
    doc.history.push({at:stamp(),metadata:doc.metadata,workId:doc.workId});
    doc.edits={...doc.edits,...clean(metadata)};
    doc.metadata={...doc.metadata,...doc.edits};
    if(workId)doc.workId=workId;
    await put(db,'docs',doc);
  },
  async read({sha256,n=0,anchor,excerptSha256,start,end,expand,endAnchor}){
    const doc=await get(db,'docs',sha256);
    if(!doc)throw Error('unavailable');
    let page=await pageAt(db,sha256,n);
    if(anchor&&anchor!==page?.anchor) {
      page=await request(store(db,'pages').index('anchor').get([sha256,anchor]));
    }
    if(!page)throw Error('unavailable');
    if((expand||endAnchor)&&!page.physical){
      const endN=Math.min(doc.count-1,page.n+(page.chapter?99:7));
      const batch=await request(store(db,'pages').index('loc').getAll(IDBKeyRange.bound([sha256,page.n],[sha256,endN])));
      for(const next of batch.slice(1)){
        if(next.chapter!==page.chapter||page.text.length+1+next.text.length>24000)break;
        if(doc.format==='epub'&&page.anchor.split(':')[1]!==next.anchor.split(':')[1])break;
        page.text+='\n'+next.text;
        page.endAnchor=next.anchor;
        page.endN=next.n;
        if(endAnchor===next.anchor)break;
      }
      if(endAnchor&&page.endAnchor!==endAnchor)throw Error('version');
    }
    if(excerptSha256 && await digest(new TextEncoder().encode(page.text.slice(start,end)))!==excerptSha256)throw Error('version');
    // Reading must not wait on a long scan, or overwrite a concurrent metadata change.
    await write(db,['docs'],docs=>{
      const r=docs.get(sha256);
      r.onsuccess=()=>{if(r.result)docs.put({...r.result,lastRead:stamp(),lastPage:page.n});};
    });
    delete page.terms;
    return page;
  },
  // A book already read in this browser, ready for the account library.
  async book({sha256}){
    const doc=await get(db,'docs',sha256);
    if(!doc)throw Error('unavailable');
    const pages=await request(store(db,'pages').index('loc').getAll(IDBKeyRange.bound([sha256,0],[sha256,Infinity])));
    const m=doc.metadata,text=v=>String(v??'');
    const meta={title:text(m.title),titleRu:text(m.titleRu),author:text(m.author),authorRu:'',year:text(m.year),
      kind:['story','article','monograph'].includes(m.type)?m.type:'',section:'',description:text(m.summary).slice(0,1600),format:doc.format};
    const body=JSON.stringify({pages:pages.map((p,n)=>({n,anchor:p.anchor,printed:p.printed??null,chapter:p.chapter??null,text:p.text,needsOcr:!!p.needsOcr,ocr:!!p.ocr}))});
    return {meta,book:await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).blob()};
  },
  async backup(args){return (await import('./backup.mjs')).backup(db,owner,args);},
  async restore(args){return (await import('./backup.mjs')).restore(db,owner,args);}
};
const writes=new Set(['disconnect','edit','scan','csv','restore','backup']);
self.onmessage=async({data:{id,method,args}})=>{
  try {
    const run=()=>methods[method](args);
    let result;
    if(writes.has(method)&&navigator.locks) {
      result=await navigator.locks.request('lp-knowledge-'+owner,{ifAvailable:true},lock=>{
        if(!lock)throw Error('busy');
        return run();
      });
    } else result=await run();
    self.postMessage({id,result});
  }catch(e){self.postMessage({id,error:['unavailable','access','busy','version','csv','backup','size','quota'].includes(e.message)?e.message:'storage'});}
};
