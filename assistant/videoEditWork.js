'use strict';
// Private, same-ID media edits. Preview is deterministic and never writes.
const crypto = require('node:crypto');
const P = require('../public/js/playback-source');
const R = require('../public/js/row-word-timing');
const V = require('./videoOrderSource');
const { onlyText } = require('../lib/assistantSyncLayer');
const { fromUrl } = require('./guideWork');
const clone = x => JSON.parse(JSON.stringify(x));
const hash = x => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const fail = code => { throw Object.assign(new Error(code), {code}); };
const own = (o,k) => Object.hasOwn(o,k);
const keys = (o,allowed) => o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).every(k=>allowed.includes(k));
const error = e => { if(e.code) return {ok:false,error:e.code}; throw e; };

function createVideoEditWork({artifacts, quotaFor=()=>null, now=()=>new Date().toISOString()}) {
  async function load(user,key) {
    if (!/^assistant:ao_[a-f0-9]{24}$/.test(key||'')) fail('VIDEO_LESSON_NOT_FOUND');
    if (!(await artifacts.hasConsentVersioned(user))?.ok) fail('CLOUD_CONSENT_REQUIRED');
    const stored=await artifacts.get(user,key);
    if (!stored) fail('VIDEO_LESSON_NOT_FOUND');
    const bundle=JSON.parse(await artifacts.payloadJsonFor(stored,false));
    const text=onlyText(bundle), meta=text?.source_meta;
    if (!text || text.text_key!==key || !P.assistantEligible(text,meta) || meta.source?.media_package_ref || meta.source?.audio?.media)
      fail('VIDEO_LESSON_READ_ONLY');
    if (!Array.isArray(text.rows) || !text.rows.length || text.rows.length>1000 || text.rows.some((r,i)=>r.order_index!==i)) fail('VIDEO_ROWS_INVALID');
    const record=meta.playback_source ? P.validate(meta.playback_source) : null;
    return {stored,bundle,text,meta,record,revision:record?.revision||0,version:hash([stored.updated_at,stored.payload_json])};
  }
  function state(s) {
    const active=s.record && P.selected(s.record);
    return {revision:s.revision,version:s.version,source:active?.source?{kind:'youtube',url:active.source.url,offset_seconds:active.offset_ms/1000}:null,
      rows_total:s.text.rows.length,can_undo:!!s.meta.assistant_video_timing?.previous};
  }
  async function read(user,key,{row_from=0,row_to}={}) {
    try {
      const s=await load(user,key); row_to=row_to??Math.min(row_from+99,s.text.rows.length-1);
      if(!Number.isInteger(row_from)||!Number.isInteger(row_to)||row_from<0||row_to<row_from||row_to>=s.text.rows.length||row_to-row_from>=100)fail('VIDEO_ROW_RANGE_INVALID');
      const spans=new Map((s.meta.source?.audio?.timing?.entries||[]).map(e=>[e.o,e]));
      const wordsFor=r=>{
        const morph=require('../public/js/reader-morph');
        const plain=morph.words(r.hebrew_plain??r.he_plain??''),pointed=morph.words(r.hebrew_niqqud??r.he_niqqud??'');
        const words=R.wordsFor(s.meta.word_timing,r.order_index,R.rowWords(plain,pointed));
        return words&&plain.length===words.length?plain.map((word,i)=>({word,start:words[i][0]/1000,end:words[i][1]/1000})):null;
      };
      return {ok:true,...state(s),rows:s.text.rows.slice(row_from,row_to+1).map(r=>({order_index:r.order_index,
        ru:r.russian??r.ru,en:r.english??r.en,translit:r.translit,translit_ru:r.translit_ru,
        context:s.text.word_gloss_ai_layer?.rows?.find(g=>g.order_index===r.order_index)||null,
        words:wordsFor(r),audio_review:s.meta.assistant_video_timing?.current?.audio_reviews?.find(v=>v.order_index===r.order_index)||null,
        he_plain:r.hebrew_plain??r.he_plain,he_niqqud:r.hebrew_niqqud??r.he_niqqud,
        timing:spans.has(r.order_index)?{start:spans.get(r.order_index).t,end:spans.get(r.order_index).end}:null})),
        next_row_from:row_to+1<s.text.rows.length?row_to+1:null};
    } catch(e){return error(e);}
  }
  function request(a) {
    if (!keys(a,['expected_revision','expected_version','action','source','rows','preview']) ||
        !Number.isSafeInteger(a.expected_revision)||a.expected_revision<0||!/^[a-f0-9]{64}$/.test(a.expected_version||'')) fail('VIDEO_EDIT_INVALID');
    const action=a.action||'edit';
    if(!['edit','undo'].includes(action))fail('VIDEO_EDIT_INVALID');
    if(action==='undo'&&(own(a,'source')||own(a,'rows')))fail('VIDEO_EDIT_INVALID');
    if(action==='edit'&&!own(a,'source')&&!own(a,'rows'))fail('VIDEO_EDIT_EMPTY');
    if(own(a,'source')&&(!keys(a.source,['url','offset_seconds'])||!Object.keys(a.source).length))fail('VIDEO_SOURCE_INVALID');
    if(own(a,'rows')&&(!Array.isArray(a.rows)||!a.rows.length||a.rows.length>1000))fail('VIDEO_ROWS_INVALID');
    const seen=new Set();
    for(const r of a.rows||[]){
      if(!keys(r,['order_index','timing','words','content','audio_review'])||!Number.isInteger(r.order_index)||r.order_index<0||seen.has(r.order_index)||!own(r,'timing')||
         (r.timing!==null&&!keys(r.timing,['start','end']))||(r.timing===null&&own(r,'words')))fail('VIDEO_ROWS_INVALID');
      if(r.audio_review!==undefined && (!keys(r.audio_review,['row','words','note']) || typeof r.audio_review.note!=='string' || !r.audio_review.note.trim() || r.audio_review.note.length>2000 || typeof r.audio_review.row!=='boolean' || typeof r.audio_review.words!=='boolean'))fail('VIDEO_AUDIO_REVIEW_INVALID');
      seen.add(r.order_index);
    }
    return {expected_revision:a.expected_revision,expected_version:a.expected_version,action,
      ...(a.source?{source:a.source}:{}),...(a.rows?{rows:a.rows}: {})};
  }
  async function plan(s,a) {
    if(s.revision!==a.expected_revision||s.version!==a.expected_version)fail('VIDEO_EDIT_CONFLICT');
    const editedRows=clone(s.text.rows);let glossLayer=clone(s.text.word_gloss_ai_layer||{schema:'word-gloss-ai-layer-v1',rows:[]});
    const changes=[];
    const meta=clone(s.meta), old=meta.assistant_video_timing, active=s.record&&P.selected(s.record);
    let nextSource, audio, wordLayer, current, previous;
    const rejected=[],cleared=[];
    if(a.action==='undo') {
      if(!old?.previous||old.playback_revision!==s.revision)fail('VIDEO_UNDO_UNAVAILABLE');
      const past=old.previous;
      for(const saved of past.editorial||[]){
        changes.push({order_index:saved.index,row_number:saved.index+1,before:clone(editedRows[saved.index]),after:clone(saved.row)});
        editedRows[saved.index]=clone(saved.row);
        glossLayer.rows=glossLayer.rows.filter(g=>g.order_index!==saved.index);
        if(saved.gloss)glossLayer.rows.push(clone(saved.gloss));
      }
      if(past.gloss_layer!==undefined)glossLayer=clone(past.gloss_layer);
      audio=past.audio;wordLayer=past.word_timing;current=past.current;previous=null;
      nextSource=past.source?{url:past.source.url,offset_ms:past.source.offset_ms}:{remove:true};
      if(current && await P.timingBasis(audio,editedRows)!==current.basis_sha256)fail('VIDEO_EDIT_CONFLICT');
    } else {
      const source=V.cleanYoutube({kind:'youtube',url:a.source?.url??active?.source?.url,
        offset_seconds:a.source?.offset_seconds??(active?.offset_ms||0)/1000});
      const changed=active?.source?.video_id!==source.video_id;
      const entries=new Map((changed?[]:meta.source?.audio?.timing?.entries||[]).map(e=>[e.o,clone(e)]));
      const reviews=new Map((changed?[]:old?.current?.audio_reviews||[]).map(r=>[r.order_index,r]));
      const words=new Map((changed?[]:meta.word_timing?.rows||[]).map(w=>[w.o,clone(w)]));
      if(changed)for(const e of meta.source?.audio?.timing?.entries||[])cleared.push(e.o);
      for(const r of a.rows||[]) {
        const i=r.order_index;if(i>=s.text.rows.length)fail('VIDEO_ROWS_INVALID');
        let keepWords=null,keepReview=null;
        if(r.content){
          const edit=require('./videoRowEdit').replace(editedRows[i],r.content,i);
          if(edit.lexical && r.timing && r.audio_review?.row!==true)fail('VIDEO_ROW_AUDIO_REVIEW_REQUIRED');
          if(edit.lexical && r.words?.length && r.audio_review?.words!==true)fail('VIDEO_WORD_AUDIO_REVIEW_REQUIRED');
          const previousTime=entries.get(i);
          if(!edit.lexical&&!own(r,'words')&&previousTime?.t===r.timing?.start&&previousTime?.end===r.timing?.end){keepWords=words.get(i);keepReview=reviews.get(i);}
          changes.push({order_index:i,row_number:i+1,before:clone(editedRows[i]),after:edit.row});
          editedRows[i]=edit.row;glossLayer.rows=glossLayer.rows.filter(g=>g.order_index!==i);glossLayer.rows.push(edit.gloss);
        }
        entries.delete(i);words.delete(i);reviews.delete(i);
        if(r.timing===null)continue;
        const row=editedRows[i];
        const t=V.rowTime(r,source,i,{hebrew_plain:row.hebrew_plain??row.he_plain,hebrew_niqqud:row.hebrew_niqqud??row.he_niqqud});
        entries.set(i,t.entry);if(t.audio_review)reviews.set(i,t.audio_review);else if(keepReview)reviews.set(i,keepReview);if(t.word)words.set(i,t.word);
        else if(keepWords){
          const morph=require('../public/js/reader-morph');
          const oldDisplay=R.rowWords(morph.words(s.text.rows[i].hebrew_plain),morph.words(s.text.rows[i].hebrew_niqqud));
          const spans=R.wordsFor({rows:[keepWords]},i,oldDisplay);
          const retained=spans&&R.buildVerifiedRow(i,row.hebrew_plain,row.hebrew_niqqud,morph.words(row.hebrew_plain).map((w,k)=>({w,s:spans[k][0],e:spans[k][1]})));
          if(retained)words.set(i,retained);
        }
        if(t.word_mismatch)rejected.push({order_index:i,reason:'WORD_TEXT_MISMATCH'});
      }
      const times=s.text.rows.map((_,i)=>entries.has(i)?{entry:entries.get(i),...(reviews.has(i)?{audio_review:reviews.get(i)}:{}),...(words.has(i)?{word:words.get(i)}:{})}:null);
      for(const t of times.filter(Boolean))if(t.entry.t+source.offset_seconds<0)fail('ORDER_VIDEO_TIMING_INVALID');
      const fresh=await V.mediaMeta(source,times,now(),editedRows);
      audio={...meta.source?.audio,...fresh.source.audio};
      if(!fresh.source.audio.timing){delete audio.timing;delete audio.timingMap;delete audio.timingSource;}
      wordLayer=fresh.word_timing;
      const shareStart=source.start_seconds??(!own(a.source||{},'url')?old?.current?.start_seconds:undefined);
      current={...fresh.assistant_video_timing.current,...(shareStart!=null?{start_seconds:shareStart}:{})};
      nextSource={url:source.url,offset_ms:Math.round(source.offset_seconds*1000)};
      previous={...(changes.length?{gloss_layer:clone(s.text.word_gloss_ai_layer||{schema:'word-gloss-ai-layer-v1',rows:[]})}:{}),editorial:changes.map(c=>({index:c.order_index,row:c.before,gloss:s.text.word_gloss_ai_layer?.rows?.find(g=>g.order_index===c.order_index)||null})),had_source:!!meta.source,audio:meta.source?.audio||null,word_timing:meta.word_timing||null,current:old?.current||null,
        source:active?.source?{url:active.source.url,offset_ms:active.offset_ms,basis_sha256:active.timing.basis_sha256}:null};
    }
    if(audio)meta.source={...meta.source,audio};else if(meta.source)delete meta.source.audio;
    if(wordLayer)meta.word_timing=wordLayer;else delete meta.word_timing;
    const equivalent=hash(editedRows)===hash(s.text.rows) && hash(glossLayer)===hash(s.text.word_gloss_ai_layer||{schema:'word-gloss-ai-layer-v1',rows:[]}) && hash([s.meta.source?.audio||null,s.meta.word_timing||null,active?.source?.url||null,active?.offset_ms||0,old?.current||null])===
      hash([audio||null,wordLayer||null,nextSource.url||null,nextSource.offset_ms||0,current||null]);
    if(!equivalent){
      const record=P.append(s.record,nextSource,{now:now(),basis_sha256:current?.basis_sha256||null});
      meta.playback_source=record;
      meta.assistant_video_timing={schema:'assistant-video-timing-v1',playback_revision:record.revision,current:current||null,previous,
        editorial_history:[...(old?.editorial_history||[]),{from_revision:s.revision,to_revision:record.revision,rows:changes}].slice(-20)};
    }
    const entries=audio?.timing?.entries||[];
    const valid=P.safeEntries({timing:{entries}},s.text.rows.length);
    if(entries.length&&(!valid||valid.some(e=>e.end_o!==e.o+1)))fail('ORDER_VIDEO_TIMING_CONFLICT');
    // Existing compact layers must also match the final Hebrew, not merely their row number.
    for(const w of wordLayer?.rows||[]) {
      const row=editedRows[w.o], morph=require('../public/js/reader-morph');
      const display=R.rowWords(morph.words(row.hebrew_plain??row.he_plain??''),morph.words(row.hebrew_niqqud??row.he_niqqud??''));
      if(!display||!R.wordsFor(wordLayer,w.o,display))fail('VIDEO_WORD_LAYER_STALE');
    }
    const times=s.text.rows.map((_,i)=>{const e=entries.find(e=>e.o===i),w=wordLayer?.rows.find(w=>w.o===i);return e?{entry:e,word:w,audio_review:current?.audio_reviews?.find(r=>r.order_index===i),...(rejected.some(r=>r.order_index===i)?{word_mismatch:true}:{})}:null;});
    const checked=V.finalTimes(times,editedRows,null);
    if(checked.some((t,i)=>times[i]?.word&&!t?.word))fail('VIDEO_WORD_LAYER_STALE');
    const coverage=V.timingCoverage(checked),quality=V.qualityReport(checked,editedRows,glossLayer.rows);
    return {meta,editedRows,glossLayer,changes,changed:!equivalent,coverage,quality,rejected,cleared:cleared.filter(i=>!(a.rows||[]).some(r=>r.order_index===i&&r.timing))};
  }
  async function preview(user,key,args) {
    try {
      const a=request(args),s=await load(user,key),p=await plan(s,a);
      return {ok:true,...state(s),changed:p.changed,preview:hash([user,key,a]),coverage:p.coverage,video_quality:p.quality,
        row_changes:p.changes,editorial_review:'Agent supplied; semantic accuracy and audio synchrony require listening and editorial review.',word_timing_rejected:p.rejected,cleared_timing_rows:p.cleared,
        proposed_source:p.meta.playback_source?P.selected(p.meta.playback_source):null};
    } catch(e){return error(e);}
  }
  async function apply(user,key,args) {
    try {
      const a=request(args),token=hash([user,key,a]);
      if(args.preview!==token)fail('VIDEO_PREVIEW_REQUIRED');
      const s=await load(user,key);
      if(s.meta.assistant_video_timing?.operation?.preview===token && s.meta.assistant_video_timing.playback_revision===s.revision)
        return {ok:true,status:'already_applied',...state(s)};
      const p=await plan(s,a);
      if(p.quality.rows_needing_boundary_review.length)fail('VIDEO_BOUNDARY_AUDIO_REVIEW_REQUIRED');
      if(!p.changed)return {ok:true,status:'unchanged',...state(s)};
      p.meta.assistant_video_timing.operation={preview:token,action:a.action};
      const at=new Date(Math.max(Date.parse(now()),Date.parse(s.stored.updated_at)+1)).toISOString();
      s.text.source_meta=p.meta;s.text.rows=p.editedRows;
      if(p.changes.length)s.text.word_gloss_ai_layer=p.glossLayer;
      s.text.updated_at=at;
      const saved=await artifacts.put(user,'assistant-video',{artifact_key:key,updated_at:at,payload:s.bundle,
        expected_updated_at:s.stored.updated_at,expected_payload_json:s.stored.payload_json},{quotaBytes:await quotaFor(user)});
      if(!saved?.ok)fail(saved?.error||'VIDEO_SAVE_FAILED');
      if(saved.stored===false){
        const latest=await load(user,key);
        if(latest.meta.assistant_video_timing?.operation?.preview===token && latest.meta.assistant_video_timing.playback_revision===latest.revision)
          return {ok:true,status:'already_applied',...state(latest)};
        fail('VIDEO_EDIT_CONFLICT');
      }
      return {ok:true,status:'applied',...(state(await load(user,key))),coverage:p.coverage,word_timing_rejected:p.rejected};
    } catch(e){return error(e);}
  }
  return {read,preview,apply};
}
module.exports={createVideoEditWork,fromUrl};
