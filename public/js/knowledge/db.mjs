import {terms} from './search.mjs';

export function request(r){
  return new Promise((resolve,reject)=>{
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(r.error);
  });
}
export async function open(owner) {
  const r=indexedDB.open('lp-knowledge-'+owner,2);
  r.onupgradeneeded=event=>{
    if (event.oldVersion===0) {
      const db=r.result;
      db.createObjectStore('sources',{keyPath:'id'});
      const files=db.createObjectStore('files',{keyPath:['source','path']});
      files.createIndex('sha','sha256');
      files.createIndex('source','source');
      db.createObjectStore('docs',{keyPath:'sha256'});
      const pages=db.createObjectStore('pages',{autoIncrement:true});
      pages.createIndex('loc',['sha256','n'],{unique:true});
      pages.createIndex('term','terms',{multiEntry:true});
    }
    // v2 is additive. IDB backfills this locator in the upgrade transaction.
    if (event.oldVersion<2) {
      r.transaction.objectStore('pages').createIndex('anchor',['sha256','anchor'],{unique:true});
    }
  };
  const db=await request(r);
  db.onversionchange=()=>db.close();
  return db;
}
export function store(db,name){return db.transaction(name).objectStore(name);}
export function write(db,names,fn){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(names,'readwrite');
    tx.onabort=()=>reject(tx.error||Error('storage'));
    tx.oncomplete=()=>resolve();
    try{fn(...names.map(n=>tx.objectStore(n)));}
    catch(e){tx.abort();reject(e);}
  });
}
export const get=(db,name,key)=>request(store(db,name).get(key));
export const all=(db,name)=>request(store(db,name).getAll());
export const put=(db,name,row)=>write(db,[name],s=>s.put(row));
export const range=sha=>IDBKeyRange.bound([sha,0],[sha,Number.MAX_SAFE_INTEGER]);
export const pageAt=(db,sha,n)=>request(store(db,'pages').index('loc').get([sha,n]));
export function removePages(pages,sha,done) {
  const cursor=pages.index('loc').openCursor(range(sha));
  cursor.onsuccess=()=>{
    const c=cursor.result;
    if(c){c.delete();c.continue();}
    else done();
  };
}
// Extraction and term generation finish before opening the write transaction.
// A crash cannot leave a visible file pointing at half a book.
export function commit(db,row,doc,parts,replace=false) {
  const pages=parts?.map((p,n)=>({...p,n,sha256:doc.sha256,terms:terms(p.text)}));
  return write(db,['docs','pages','files'],(d,p,f)=>{
    f.put(row);
    if (!doc) return;
    d.put(doc);
    const add=()=>pages.forEach(page=>p.add(page));
    if (replace) removePages(p,doc.sha256,add);
    else add();
  });
}
export async function prune(db,source,seen) {
  const rows=await request(store(db,'files').index('source').getAll(source));
  const missing=rows.filter(r=>!seen?.has(r.path));
  await write(db,['sources','files'],(s,f)=>{
    if(!seen)s.delete(source);
    for(const r of missing)f.delete([source,r.path]);
  });
  await vacuum(db);
  return missing.length;
}
export async function vacuum(db){
  const hashes=await request(store(db,'docs').getAllKeys());
  const active=new Set((await all(db,'files')).map(r=>r.sha256));
  for (const sha of hashes) if(!active.has(sha)) {
    await write(db,['docs','pages'],(d,p)=>{
      d.delete(sha);removePages(p,sha,()=>{});
    });
  }
}
