// One worker operation owns the complete transaction; no page-side BEGIN/COMMIT.
const columns='id,order_index,he_plain,he_niqqud,ru,translit,translit_ru,edit_meta_json,meta_json,translation_provider,translation_meta_json';
export async function applyAssistantVideoEdit({request,query,run,exec,inTransaction}) {
  if(inTransaction())throw Object.assign(new Error('Video edit database busy'),{code:'VIDEO_EDIT_DB_BUSY'});
  const {id,key,updatedAt,sourceMeta,version,nextMeta,at,rows}=request||{};
  if(!id||!/^assistant:ao_[a-f0-9]{24}$/.test(key||'')||!Array.isArray(rows)||rows.length>1000)throw Error('VIDEO_EDIT_INVALID');
  await exec('BEGIN IMMEDIATE;');
  try{
    const head=(await query('SELECT text_key,updated_at,source_meta_json,is_archived FROM texts WHERE id=?',[id]))[0];
    const current=await query('SELECT '+columns+' FROM sentences WHERE text_id=? ORDER BY order_index',[id]);
    if(!head||head.is_archived||head.text_key!==key||head.updated_at!==updatedAt||head.source_meta_json!==sourceMeta||
      JSON.stringify(current.map(r=>columns.split(',').map(k=>r[k]??null)))!==version){await exec('ROLLBACK;');return 'stale';}
    if((await query('SELECT 1 FROM studio_learning_materials WHERE text_id=? LIMIT 1',[id])).length)throw Error('MATERIAL_REVISION_REQUIRED');
    const seen=new Set();
    for(const row of rows){
      if(!Number.isInteger(row.order_index)||seen.has(row.order_index)||!current.some(r=>r.order_index===row.order_index))throw Error('VIDEO_ROWS_INVALID');
      seen.add(row.order_index);
      const values=['hebrew_plain','hebrew_niqqud','russian','translit','translit_ru'].map(k=>row[k]);
      if(values.some(v=>typeof v!=='string'))throw Error('VIDEO_CONTENT_INVALID');
      await run('UPDATE sentences SET he_plain=?,he_niqqud=?,ru=?,translit=?,translit_ru=? WHERE text_id=? AND order_index=?',[...values,id,row.order_index]);
    }
    await run('UPDATE texts SET source_meta_json=?,updated_at=? WHERE id=?',[nextMeta,at,id]);
    await exec('COMMIT;');
    return 'applied';
  }catch(e){await exec('ROLLBACK;').catch(()=>{});throw e;}
}
