// Durable saved-material identity is separate from each tab's private draft.
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.StudioSession=api;})(typeof globalThis==='object'?globalThis:this,function(){
  'use strict';
  const SESSION='ttsDashboard_session_state_v1', LAST='studio.lastMaterial.v1', MIGRATED='studio.sessionMigration.v2';
  const DRAFT_KEYS=['ttsDashboard_text_v1','ttsDashboard_table_cache_v1',SESSION,'ttsDashboard_last_selected_row_idx_v1'];
  const parse=raw=>{try{const value=JSON.parse(raw);return value&&typeof value==='object'?value:null;}catch(_){return null;}};
  function create(local,tab,now=()=>new Date().toISOString()) {
    const read=()=>{try{return parse(tab.getItem(SESSION));}catch(_){return null;}};
    function remember(id) { try {if(id)local.setItem(LAST,JSON.stringify({textId:String(id),updatedAt:now()}));}catch(_){} }
    function bootstrap() {
      try {
        if(!local.getItem(MIGRATED)) {
          // Upgrade once per browser; never revive the frozen pre-multitab cache again.
          if(!read()) for(const key of DRAFT_KEYS) { const value=local.getItem(key);if(value!==null&&tab.getItem(key)===null)tab.setItem(key,value); }
          const current=read();
          if(!local.getItem(LAST)&&current&&['library','saved'].includes(current.mode)&&current.textId)remember(current.textId);
          local.setItem(MIGRATED,'1');
        }
        if(!read()) {
          const last=parse(local.getItem(LAST));
          if(last?.textId)tab.setItem(SESSION,JSON.stringify({mode:'library',textId:String(last.textId),origin:'restore',openMode:'resume',resumeSentenceId:null}));
        }
      }catch(_){}
      return read();
    }
    function write(patch) {
      const next={...(read()||{}),...(patch||{}),updatedAt:now()};
      try {tab.setItem(SESSION,JSON.stringify(next));}catch(_){}
      return next;
    }
    function forget(id) {try{const last=parse(local.getItem(LAST));if(last&&String(last.textId)===String(id))local.removeItem(LAST);}catch(_){} }
    // A phone closes a page that takes too much memory and loads it again: the same heavy text would open and close
    // it once more, round and round. After such an end the text waits for the person's own press.
    // → {textId, times} of the text that waits, or null.
    function guard(win,doc,clock=Date.now) {
      const ALIVE='studio.alive.v1', SHORT=10*60000;
      let held=null, state={at:clock(),beat:clock(),clean:false,times:0};
      try {
        const was=parse(tab.getItem(ALIVE)), session=read();
        if(was&&!was.clean&&was.beat-was.at<SHORT&&clock()-was.beat<SHORT&&session&&['library','saved'].includes(session.mode)&&session.textId) {
          held={textId:String(session.textId),times:(Number(was.times)||0)+1};state.times=held.times;tab.removeItem(SESSION);
        }
      }catch(_){}
      const save=clean=>{state.beat=clock();state.clean=clean;if(state.beat-state.at>SHORT)state.times=0;try{tab.setItem(ALIVE,JSON.stringify(state));}catch(_){} };
      const look=()=>save(doc.visibilityState!=='visible');
      look();win.setInterval(look,5000);
      win.addEventListener('pagehide',()=>save(true));win.addEventListener('pageshow',look);doc.addEventListener('visibilitychange',look);
      return held;
    }
    return {bootstrap,read,write,remember,forget,guard};
  }
  return {create,keys:{SESSION,LAST,MIGRATED}};
});
