// Structural public lesson projection. Removed sentences move to a private local
// archive text rather than being deleted, preserving IDs and FK anchored rows.
const F=['he_plain','he_niqqud','ru','translit','translit_ru'];
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const rowId=x=>typeof x==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(x);
const fail=code=>{throw Object.assign(new Error(code),{code});};
const val=(r,k)=>r[k]??'';
const same=(a,b)=>!!a&&!!b&&F.every(k=>val(a,k)===val(b,k));
const anchors=['bookmarks','sentence_notes','history_events','recent_rows','sentence_morph','note_occurrences','events','review_log','word_listening','lexical_resolution_events'];
function side(rs,k){
  const entries=rs.filter(r=>r[k]).sort((a,b)=>a[k].order_index-b[k].order_index);
  if(!entries.length||entries.length>1000||entries.some((r,i)=>r[k].order_index!==i||F.some(f=>typeof r[k][f]!=='string')))
    fail('PUBLIC_STRUCTURAL_INVALID');
  return entries;
}
export async function applyPublicStructuralRevision({request,query:q,run:r,exec:x,inTransaction,uuid=()=>crypto.randomUUID()}){
  if(inTransaction())fail('PUBLIC_STRUCTURAL_DB_BUSY');
  const {id,scope,fromKey,toKey,delta,remoteRows,nextMeta,title}=request||{};
  if((id!==null&&(typeof id!=='string'||!id))||typeof scope!=='string'||!scope.startsWith('public:')||
    !hex(delta?.from_snapshot_sha256)||!hex(delta?.to_snapshot_sha256)||delta.from_snapshot_sha256===delta.to_snapshot_sha256||
    fromKey!==scope+delta.from_snapshot_sha256.slice(0,12)||toKey!==scope+delta.to_snapshot_sha256.slice(0,12)||fromKey===toKey||
    delta.schema!=='STRUCTURAL_ROWS_V1'||!Array.isArray(delta.rows)||delta.rows.length>2000||new Set(delta.rows.map(e=>e?.stable_row_id)).size!==delta.rows.length||
    delta.rows.some(e=>!rowId(e?.stable_row_id)||(!e.from&&!e.to)||[e.from,e.to].some(v=>v!==null&&(typeof v!=='object'||!v))||
      (e.from&&e.to&&e.from.he_plain!==e.to.he_plain)))fail('PUBLIC_STRUCTURAL_INVALID');
  const old=side(delta.rows,'from'), next=side(delta.rows,'to');
  if(!Array.isArray(remoteRows)||remoteRows.length!==next.length||next.some((e,i)=>!same(e.to,remoteRows[i])))fail('PUBLIC_STRUCTURAL_PROJECTION');
  const meta=nextMeta?.public_corpus;
  if(!meta||meta.snapshot_sha256!==delta.to_snapshot_sha256||scope!=='public:'+meta.slug+':'+meta.public_work_id+':')
    fail('PUBLIC_STRUCTURAL_PROJECTION');
  const one=async(sql,args)=> (await q(sql,args))[0]||null;
  await x('BEGIN IMMEDIATE;');
  try{
    if(id===null){
      // Cold install is safe only when the whole work family is absent locally.
      // Checking under the same write lock closes a second-tab race.
      if(await one(`SELECT id FROM texts WHERE substr(text_key,1,length(?))=? OR
        (json_valid(source_meta_json) AND json_extract(source_meta_json,'$.public_corpus.slug')=? AND json_extract(source_meta_json,'$.public_corpus.public_work_id')=?) LIMIT 1`,
        [scope,scope,meta.slug,meta.public_work_id]))fail('PUBLIC_STRUCTURAL_PREDECESSOR_REQUIRED');
      if(typeof title!=='string'||!title.trim())fail('PUBLIC_STRUCTURAL_PROJECTION');
      const localId=uuid(),at=new Date().toISOString();
      await r('INSERT INTO texts(id,text_key,title,source_text,source_meta_json,updated_at) VALUES(?,?,?,?,?,?)',
        [localId,toKey,title,next.map(e=>e.to.he_plain).join('\n'),JSON.stringify(nextMeta),at]);
      for(const e of next){
        const sid=uuid();
        await r('INSERT INTO sentences(id,text_id,order_index,he_plain,he_niqqud,ru,translit,translit_ru) VALUES(?,?,?,?,?,?,?,?)',
          [sid,localId,e.to.order_index,...F.map(k=>e.to[k])]);
        await r('INSERT INTO lp_public_structural_rows(scope,stable_id,sentence_id,canon_json,archive_id) VALUES(?,?,?,?,NULL)',
          [scope,e.stable_row_id,sid,JSON.stringify(e.to)]);
      }
      await x('COMMIT;');
      return {localId,imported:true,rebased:false,archivedRows:0};
    }
    const head=await one('SELECT id,text_key,title,source_meta_json,is_archived FROM texts WHERE id=?',[id]);
    const current=JSON.parse(head?.source_meta_json||'{}')?.public_corpus;
    if(!head||head.is_archived||head.text_key!==fromKey||current?.snapshot_sha256!==delta.from_snapshot_sha256||
      current.slug!==meta.slug||current.public_work_id!==meta.public_work_id||await one('SELECT id FROM texts WHERE text_key=?',[toKey]))
      fail('PUBLIC_STRUCTURAL_STALE');
    if(await one('SELECT 1 FROM studio_learning_materials WHERE text_id=?',[id]))fail('PUBLIC_STRUCTURAL_UNSUPPORTED');
    const rows=await q('SELECT * FROM sentences WHERE text_id=? ORDER BY order_index',[id]);
    if(rows.length!==old.length)fail('PUBLIC_STRUCTURAL_STALE');
    const known=await q('SELECT * FROM lp_public_structural_rows WHERE scope=?',[scope]);
    const byStable=new Map(known.map(o=>[o.stable_id,o]));
    const byLocal=new Map(known.map(o=>[o.sentence_id,o]));
    // Bootstrapping permits unique exact canonical lines only. Position alone
    // cannot disambiguate identical Hebrew occurrences on an old client.
    const freqs=new Map();
    for(const e of old)freqs.set(e.from.he_plain,(freqs.get(e.from.he_plain)||0)+1);
    for(const e of old){
      const local=rows[e.from.order_index], existing=byStable.get(e.stable_row_id);
      if(!local||local.order_index!==e.from.order_index||
        (existing?existing.sentence_id!==local.id||!!existing.archive_id||!same(JSON.parse(existing.canon_json),e.from):
          (!!byLocal.get(local.id)||freqs.get(e.from.he_plain)!==1||!same(local,e.from))))
        fail('PUBLIC_STRUCTURAL_ROW_ID_UNPROVEN');
      e.local=local; e.existing=existing;
    }
    for(const e of next.filter(o=>!o.from)){
      const prior=byStable.get(e.stable_row_id);
      if(prior&&!prior.archive_id)fail('PUBLIC_STRUCTURAL_ROW_ID_UNPROVEN');
      if(prior&&!same(JSON.parse(prior.canon_json),e.to))fail('PUBLIC_STRUCTURAL_ROW_ID_UNPROVEN');
      e.existing=prior;
    }
    const removed=old.filter(e=>!e.to), movedTables=[];
    // Retain every anchored object and ID. For dual text/sentence references
    // maintain equality; links only to sentence IDs need no changes at all.
    for(const table of anchors){
      if(!await one("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",[table]))continue;
      const columns=new Set((await q('PRAGMA table_info('+table+')')).map(v=>v.name));
      if(columns.has('text_id')&&columns.has('sentence_id'))movedTables.push(table);
    }
    const move=async(sid,from,to,idx,key)=>{
      const changed=await r('UPDATE sentences SET text_id=?,order_index=? WHERE id=? AND text_id=?',[to,idx,sid,from]);
      if(changed!==1)fail('PUBLIC_STRUCTURAL_STALE');
      for(const table of movedTables){
        if(table==='bookmarks'||table==='lexical_resolution_events'){
          await r('UPDATE '+table+' SET text_id=?,text_key=?,order_index=? WHERE text_id=? AND sentence_id=?',[to,key,idx,from,sid]);
        }else await r('UPDATE '+table+' SET text_id=? WHERE text_id=? AND sentence_id=?',[to,from,sid]);
      }
      await r("UPDATE notes_v2 SET text_id=? WHERE text_id=? AND target_kind='sentence' AND target_id=?",[to,from,sid]);
    };
    // An older bookmark with only an ordinal has no safe anchor.
    if(await one('SELECT 1 FROM bookmarks WHERE text_id=? AND sentence_id IS NULL AND order_index IS NOT NULL',[id]))
      fail('PUBLIC_STRUCTURAL_ROW_ID_UNPROVEN');
    const progress=await one('SELECT * FROM text_progress WHERE text_id=?',[id]);
    const position=progress?.last_row_idx==null?null:old[progress.last_row_idx];
    if(progress?.last_row_idx!=null&&!position)fail('PUBLIC_STRUCTURAL_ROW_ID_UNPROVEN');
    let archive=null;
    if(removed.length){
      archive=uuid();
      await r('INSERT INTO texts(id,text_key,title,source_text,source_meta_json,is_archived) VALUES(?,?,?,?,?,1)',
        [archive,'public-row-archive:'+archive,head.title,'',JSON.stringify({public_corpus:current})]);
    }
    await r('UPDATE sentences SET order_index=-(order_index+1) WHERE text_id=?',[id]);
    for(const e of removed){
      await move(e.local.id,id,archive,e.from.order_index,'public-row-archive:'+archive);
      await r('UPDATE recent_texts SET last_sentence_id=NULL WHERE text_id=? AND last_sentence_id=?',[id,e.local.id]);
      await r('INSERT INTO lp_public_structural_rows(scope,stable_id,sentence_id,canon_json,archive_id) VALUES(?,?,?,?,?) ON CONFLICT(scope,stable_id) DO UPDATE SET canon_json=excluded.canon_json,archive_id=excluded.archive_id',
        [scope,e.stable_row_id,e.local.id,JSON.stringify(e.from),archive]);
    }
    for(const e of next){
      const i=e.to.order_index,sid=e.local?.id||e.existing?.sentence_id||uuid();
      if(e.local){
        const values=F.map(k=>val(e.local,k)===e.from[k]?e.to[k]:e.local[k]);
        if(val(e.local,'he_niqqud')!==val({he_niqqud:values[1]},'he_niqqud')||val(e.local,'translit')!==val({translit:values[3]},'translit')||val(e.local,'translit_ru')!==val({translit_ru:values[4]},'translit_ru')){
          if(movedTables.includes('sentence_morph'))await r('DELETE FROM sentence_morph WHERE sentence_id=? AND text_id=?',[sid,id]);
          await r(`UPDATE sentences SET meta_json=json_remove(meta_json,'$.niqqud_derived') WHERE id=? AND text_id=? AND json_valid(meta_json)`,[sid,id]);
        }
        if(val(e.local,'he_niqqud')!==(values[1]??'')||val(e.local,'ru')!==(values[2]??'')){
          // Keep the actual former occurrence key fetchable after a reload or
          // partial sidecar failure; IndexedDB manual values are never deleted.
          await r('INSERT INTO lp_public_structural_rows(scope,stable_id,sentence_id,canon_json,prior_json,archive_id) VALUES(?,?,?,?,?,NULL) ON CONFLICT(scope,stable_id) DO UPDATE SET prior_json=excluded.prior_json',
            [scope,e.stable_row_id,sid,JSON.stringify(e.from),JSON.stringify({id:sid,he_plain:e.local.he_plain,he_niqqud:e.local.he_niqqud,ru:e.local.ru,meta_json:e.local.meta_json,edit_meta_json:e.local.edit_meta_json})]);
        }
        await r('UPDATE sentences SET order_index=?,he_plain=?,he_niqqud=?,ru=?,translit=?,translit_ru=? WHERE text_id=? AND id=?',
          [i,...values,id,sid]);
        await r('UPDATE bookmarks SET text_key=?,order_index=? WHERE text_id=? AND sentence_id=?',[toKey,i,id,sid]);
        if(movedTables.includes('lexical_resolution_events'))await r('UPDATE lexical_resolution_events SET text_key=?,order_index=? WHERE text_id=? AND sentence_id=?',[toKey,i,id,sid]);
      }else if(e.existing){
        await move(sid,e.existing.archive_id,id,i,toKey);
      }else{
        await r('INSERT INTO sentences(id,text_id,order_index,he_plain,he_niqqud,ru,translit,translit_ru) VALUES(?,?,?,?,?,?,?,?)',
          [sid,id,i,...F.map(k=>e.to[k])]);
      }
      await r('INSERT INTO lp_public_structural_rows(scope,stable_id,sentence_id,canon_json,archive_id) VALUES(?,?,?,?,NULL) ON CONFLICT(scope,stable_id) DO UPDATE SET canon_json=excluded.canon_json,archive_id=NULL',
        [scope,e.stable_row_id,sid,JSON.stringify(e.to)]);
    }
    if(position){
      if(position.to)await r('UPDATE text_progress SET last_row_idx=? WHERE text_id=?',[position.to.order_index,id]);
      else {
        await r('INSERT INTO text_progress(text_id,last_row_idx,last_step_id,updated_at) VALUES(?,?,?,?)',
          [archive,progress.last_row_idx,progress.last_step_id,progress.updated_at]);
        await r('INSERT INTO lp_public_archived_progress(scope,stable_id,archive_id,active_updated_at) VALUES(?,?,?,?) ON CONFLICT(scope,stable_id) DO UPDATE SET archive_id=excluded.archive_id,active_updated_at=excluded.active_updated_at',
          [scope,position.stable_row_id,archive,progress.updated_at]);
        await r('UPDATE text_progress SET last_row_idx=NULL,last_step_id=NULL WHERE text_id=?',[id]);
      }
    }else if(progress){
      for(const e of next.filter(o=>!o.from&&o.existing)){
        const saved=await one('SELECT p.* FROM lp_public_archived_progress a JOIN text_progress p ON p.text_id=a.archive_id WHERE a.scope=? AND a.stable_id=? AND a.active_updated_at=?',
          [scope,e.stable_row_id,progress.updated_at]);
        if(saved)await r('UPDATE text_progress SET last_row_idx=?,last_step_id=? WHERE text_id=? AND last_row_idx IS NULL',
          [e.to.order_index,saved.last_step_id,id]);
      }
    }
    await r('UPDATE bookmarks SET text_key=? WHERE text_id=? AND sentence_id IS NULL',[toKey,id]);
    await r('UPDATE texts SET text_key=?,source_meta_json=?,source_text=?,updated_at=? WHERE id=?',
      [toKey,JSON.stringify(nextMeta),next.map(e=>e.to.he_plain).join('\n'),new Date().toISOString(),id]);
    await x('COMMIT;');
    return {localId:id,imported:false,rebased:true,archivedRows:removed.length};
  }catch(e){await x('ROLLBACK;').catch(()=>{});throw e;}
}
