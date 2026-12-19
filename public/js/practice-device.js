(function (root) {
  'use strict';
  const database='linguistpro.hebrew.practice.v1', bucket='profiles';
  const binding='cloud.account_user_id';
  const blocked=code=>Object.assign(new Error(code),{code});
  function account() {
    try {return localStorage.getItem(binding)||'';} catch {return null;}
  }
  async function space(name) {
    if (!name) return 'guest';
    const bytes=new TextEncoder().encode(database+'\n'+name);
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    return 'local-'+Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  }
  function connect() {
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open(database,1);
      let refused=false;
      const timeout=setTimeout(fail,3500);
      function fail() {
        clearTimeout(timeout);
        refused=true;
        reject(blocked('UNAVAILABLE'));
      }
      request.onupgradeneeded=()=>{
        if (!request.result.objectStoreNames.contains(bucket)) request.result.createObjectStore(bucket);
      };
      request.onblocked=request.onerror=fail;
      request.onsuccess=()=>{
        clearTimeout(timeout);
        if (refused) request.result.close();
        else resolve(request.result);
      };
    });
  }

  // Versioned compare-and-set stops a previous tab from overwriting a newer
  // exercise or resurrecting a deleted profile. Never persist drafts, mic data,
  // chat text, assistant IDs, credentials or the account binding itself.
  async function open(program,onChange=()=>{}) {
    let db,namespace,version=0,channel,closed=false,warning='';
    const user=account();
    function broadcast() {
      try {channel?.postMessage({version});} catch {}
    }
    function signal(reason) {
      if (!closed) onChange(reason);
    }
    const changed=()=>user!==account();
    function watch() {if (changed()) signal('ACCOUNT_CHANGED');}
    const storage=e=>{if (!e.key || e.key===binding) watch();};
    root.addEventListener('storage',storage);
    root.addEventListener('pageshow',watch);
    document.addEventListener('visibilitychange',watch);
    try {
      if (user===null) throw blocked('UNAVAILABLE');
      namespace=await space(user);
      db=await connect();
      db.onversionchange=()=>{db.close();db=null;signal('RELOAD');};
      try {
        channel=new BroadcastChannel(database+'.'+namespace);
        channel.onmessage=e=>{if(e.data?.version>version)signal('CONFLICT');};
      } catch {}
    } catch {warning='UNAVAILABLE';}
    function transact(mode,process) {
      return new Promise((resolve,reject)=>{
        const tx=db.transaction(bucket,mode);
        let value,failure;
        const store=tx.objectStore(bucket);
        tx.onabort=()=>reject(failure||blocked('UNAVAILABLE'));
        tx.oncomplete=()=>resolve(value);
        const read=store.get(namespace);
        read.onsuccess=()=>{
          try {
            if (changed()) throw blocked('ACCOUNT_CHANGED');
            const row=read.result||{version:0,data:null};
            if(!Number.isSafeInteger(row.version)||row.version<0) throw blocked('DAMAGED');
            value=process(row,store);
          } catch(e) {
            failure=e;tx.abort();
          }
        };
      });
    }
    function suspend(reason) {
      db?.close();
      db=null;
      warning=reason;
    }
    async function read() {
      if (changed())throw blocked('ACCOUNT_CHANGED');
      if (!db) return program.empty();
      try {
        const row=await transact('readonly',stored=>stored);
        version=row.version;
        return row.data==null?program.empty():program.restore(row.data);
      } catch(e) {
        if (e.code==='ACCOUNT_CHANGED') throw e;
        // Never replace unreadable stored records with an empty profile.
        suspend(e.message==='BAD_PRACTICE_DATA'||e.code==='DAMAGED'?'DAMAGED':'UNAVAILABLE');
        return program.empty();
      }
    }
    async function write(data) {
      if (changed())throw blocked('ACCOUNT_CHANGED');
      if (closed)throw blocked('RELOAD');
      if (!db) return false;
      const clean=data==null?null:program.restore(data);
      try {
        version=await transact('readwrite',(row,store)=>{
          if(row.version!==version)throw blocked('CONFLICT');
          const next=version+1;
          store.put({version:next,data:clean},namespace);
          return next;
        });
        broadcast();
        return true;
      } catch(e) {
        if(['CONFLICT','ACCOUNT_CHANGED','RELOAD'].includes(e.code))throw e;
        suspend('UNAVAILABLE');
        return false;
      }
    }
    function close() {
      closed=true;
      root.removeEventListener('storage',storage);
      root.removeEventListener('pageshow',watch);
      document.removeEventListener('visibilitychange',watch);
      channel?.close();
      db?.close();
    }
    return {read,write,close,changed,warning:()=>warning,persistent:()=>!!db,reset:()=>write(null)};
  }
  root.PracticeDevice=Object.freeze({open});
})(globalThis);
