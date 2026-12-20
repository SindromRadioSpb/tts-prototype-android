(function (root) {
  'use strict';
  const cacheName='linguistpro-practice-voices-v1';
  const failure=s=>Object.assign(new Error(s),{code:s});
  const path=pack=>'/practice/packs/'+pack.sha256+'.bin';
  const hex=a=>Array.from(new Uint8Array(a),n=>n.toString(16).padStart(2,'0')).join('');
  async function verify(pack,buf) {
    if(buf.byteLength!==pack.length ||
       (crypto.subtle && hex(await crypto.subtle.digest('SHA-256',buf))!==pack.sha256)) {
      throw failure('BAD_VOICE_PACK');
    }
    return buf;
  }
  async function cache() {
    try{return await caches.open(cacheName);}catch{return null;}
  }
  function create(manifest,hooks={}) {
    if(manifest.schema!=='practice.he-ru.audio.2')throw failure('BAD_VOICE_PACK');
    const {packs}=manifest;
    const loading=new Map(),memory=new Map();
    let active=null,version=0,bulk=false,interrupt=false;
    const all=Object.keys(packs);
    const descriptor=id=>{
      const p=Object.hasOwn(packs,id)&&packs[id];
      if(!p || !/^[0-9a-f]{64}$/.test(p.sha256) ||
         !Number.isInteger(p.length)||p.length<1||p.length>2000000)throw failure('BAD_VOICE_PACK');
      return p;
    };
    const totalBytes=all.reduce((sum,id)=>sum+descriptor(id).length,0);
    async function read(id,ensureSaved) {
      const p=descriptor(id),key=path(p);
      const store=await cache();
      if (store) {
        try{
          const existing=await store.match(key);
          if (existing) return await verify(p,await existing.arrayBuffer());
        } catch {await store.delete(key).catch(()=>{});}
      } else if (ensureSaved) throw failure('NO_CACHE');
      let data=memory.get(id);
      if (!data) {
        const controller=new AbortController();
        const timer=setTimeout(()=>controller.abort(),12000);
        try{
          const response=await fetch(key,{credentials:'omit',referrerPolicy:'no-referrer',
            signal:controller.signal,cache:'no-cache'});
          if (!response.ok || response.status!==200)throw failure('NO_AUDIO');
          data=await verify(p,await response.arrayBuffer());
        } finally {clearTimeout(timer);}
      }
      if (store) {
        try{
          await store.put(key,new Response(data.slice(0),{headers:{'Content-Type':'application/octet-stream'}}));
        } catch {if (ensureSaved) throw failure('NO_CACHE');}
      }
      return data;
    }
    async function warm(id,ensureSaved=false) {
      if (!ensureSaved && memory.has(id))return memory.get(id);
      if (loading.has(id)) {
        const bytes=await loading.get(id);
        if(!ensureSaved)return bytes;
      }
      const promise=read(id,ensureSaved);
      loading.set(id,promise);
      try {
        const bytes=await promise;
        memory.set(id,bytes);
        while (memory.size>3) memory.delete(memory.keys().next().value);
        return bytes;
      } finally {if(loading.get(id)===promise)loading.delete(id);}
    }
    function stop() {
      version++;
      // A slow first download can still be pending before an Audio element
      // exists. Invalidate its ticket AND release the visible stop control.
      if (!active) {hooks.change?.('',false);return;}
      const a=active;
      active=null;
      clearTimeout(a.deadline);
      cancelAnimationFrame(a.frame);
      a.el.onended=a.el.onplaying=a.el.onpause=a.el.onerror=null;
      a.el.pause();
      a.el.removeAttribute('src');
      a.el.load();
      URL.revokeObjectURL(a.url);
      a.resolve(false);
      hooks.change?.('',false);
    }
    function play(id,ref,slow=false) {
      if(!descriptor(id).entries[ref])return Promise.reject(failure('BAD_VOICE_PACK'));
      stop();
      const ticket=version;
      hooks.change?.(ref,true);
      function start(data) {
        if (ticket!==version)return false;
        const [start,length]=descriptor(id).entries[ref]||[];
        if(!Number.isInteger(start)||!Number.isInteger(length)||start<0||length<1||
           start+length>data.byteLength)throw failure('BAD_VOICE_PACK');
        const url=URL.createObjectURL(new Blob([new Uint8Array(data,start,length)],{type:'audio/mpeg'}));
        const el=new Audio();
        el.preload='auto';
        el.setAttribute('playsinline','');
        el.src=url;
        el.defaultPlaybackRate=el.playbackRate=slow ? 0.8 : 1;
        el.preservesPitch=true;
        return new Promise((resolve,reject)=>{
          const a=active={el,url,resolve};
          const fail=error=>{
            if (active!==a)return;
            reject(error);
            stop();
          };
          const measure=()=>{
            if(active!==a)return;
            if(el.duration>0) hooks.time?.(ref,el.currentTime/el.duration);
            a.frame=requestAnimationFrame(measure);
          };
          el.onplaying=()=>{
            if(active!==a || el.muted || el.volume<=0)return;
            a.playing=true;
            cancelAnimationFrame(a.frame);
            measure();
          };
          el.onended=()=>{
            if(active!==a)return;
            if (!a.playing || el.muted || !Number.isFinite(el.duration) || el.duration<=0 ||
                el.currentTime+.12<el.duration) {fail(failure('NO_AUDIO'));return;}
            resolve(true);
            stop();
          };
          el.onerror=()=>fail(failure('NO_AUDIO'));
          el.onpause=()=>{if(!el.ended && active===a)stop();};
          a.deadline=setTimeout(()=>fail(failure('NO_AUDIO')),20000);
          try {el.play()?.catch(fail);} catch(e){fail(e);}
        });
      }
      if(memory.has(id)) {
        try{return Promise.resolve(start(memory.get(id)));}catch(e){stop();return Promise.reject(e);}
      }
      return warm(id).then(start).catch(e=>{
        if(ticket!==version && e?.code!=='NO_AUDIO' && e?.name!=='NotAllowedError')return false;
        if (ticket===version)hooks.change?.('',false);
        throw e;
      });
    }
    async function count() {
      const store=await cache();
      if (!store)return null;
      const entries=await store.keys();
      const paths=new Set(entries.map(x=>new URL(x.url).pathname));
      return all.filter(id=>paths.has(path(packs[id]))).length;
    }
    async function download(progress) {
      if (bulk) return false;
      bulk=true;interrupt=false;
      let done=0;
      const queue=all.slice();
      async function take() {
        while (!interrupt && queue.length) {
          const id=queue.shift();
          try {
            await warm(id,true);
            progress(++done,all.length);
          } catch (e) {interrupt=true;throw e;}
        }
      }
      try {
        const result=await Promise.allSettled([take(),take(),take()]);
        const error=result.find(x=>x.status==='rejected');
        if(error)throw error.reason;
        return !interrupt && (await count())===all.length;
      } finally {bulk=false;}
    }
    async function clear() {
      if(bulk)throw failure('BUSY');
      await Promise.allSettled([...loading.values()]);
      memory.clear();
      await caches.delete(cacheName);
    }
    root.addEventListener('pagehide',()=>{interrupt=true;stop();});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
    return {warm,play,stop,count,download,clear,cancel:()=>{interrupt=true;},total:all.length,totalBytes};
  }
  root.PracticeAudio=Object.freeze({create});
})(globalThis);
