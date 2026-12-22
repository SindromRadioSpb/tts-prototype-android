'use strict';
const {createHash} = require('node:crypto');
const hex = /^[a-f0-9]{64}$/;
const fail = () => { throw Object.assign(new Error('MATERIAL_REVISION_CONTINUITY_REQUIRED'),{code:'MATERIAL_REVISION_CONTINUITY_REQUIRED',status:409}); };
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const get = (db,sql,p=[]) => new Promise((resolve,reject)=>db.get(sql,p,(e,row)=>e?reject(e):resolve(row||null)));
const run = (db,sql,p=[]) => new Promise((resolve,reject)=>db.run(sql,p,e=>e?reject(e):resolve()));

function rows(snapshot) {
  const text=snapshot?.library?.texts?.[0], audio=text?.source_meta?.source?.audio;
  const ids=audio?.timingMap?.row_caption_segment_ids, segment=new Map((audio?.segments||[]).map(s=>[s.caption_segment_id,s]));
  if (!Array.isArray(text?.rows)||!text.rows.length||text.rows.length>1000||!Array.isArray(ids)||ids.length!==text.rows.length) fail();
  const seen=new Set();
  return text.rows.map((r,i)=>{
    const span=segment.get(ids[i]), fields={order_index:i,he_plain:r.hebrew_plain,he_niqqud:r.hebrew_niqqud,ru:r.russian,translit:r.translit,translit_ru:r.translit_ru};
    if (r.order_index!==i || !Number.isFinite(span?.start)||!Number.isFinite(span?.end)||span.start<0||span.end<=span.start||
        Object.values(fields).slice(1).some(x=>typeof x!=='string'||!x.trim())) fail();
    // Preserve identity only when exact immutable audio interval and plain Hebrew agree.
    // Lexical substitutions and all ambiguous joins/splits are remove+insert (old IDs archived).
    const stable='rw_'+hash([Math.round(span.start*1000),Math.round(span.end*1000),fields.he_plain]);
    if (seen.has(stable)) fail();
    seen.add(stable);
    return [stable,fields];
  });
}
function delta({before,after,fromSnapshotHash,toSnapshotHash}) {
  if (!(hex.test(fromSnapshotHash)&&hex.test(toSnapshotHash))||fromSnapshotHash===toSnapshotHash) fail();
  const b=new Map(rows(before)),a=new Map(rows(after));
  return {schema:'STRUCTURAL_ROWS_V1',from_snapshot_sha256:fromSnapshotHash,to_snapshot_sha256:toSnapshotHash,
    rows:[...new Set([...b.keys(),...a.keys()])].map(stable_row_id=>({stable_row_id,from:b.get(stable_row_id)||null,to:a.get(stable_row_id)||null}))};
}
function buildContinuity(input) {
  const out=delta(input);
  return {persist:async(db,{slug,workId,fromSnapshotHash,toSnapshotHash})=>{
    if (out.from_snapshot_sha256!==fromSnapshotHash||out.to_snapshot_sha256!==toSnapshotHash) fail();
    await run(db,'INSERT INTO publication_structural_lineage(slug,public_work_id,from_sha256,to_sha256,delta_json) VALUES(?,?,?,?,?)',
      [slug,workId,fromSnapshotHash,toSnapshotHash,JSON.stringify(out)]);
  }};
}
// An older hash must be a proven ancestor (including text-only hops). Never
// derive a map from a snapshot just because its slug/hash happens to exist.
async function structuralFor(db,{slug,workId,snapshot,snapshotHash,from}) {
  if (from===snapshotHash) return null;
  if (from!=null && !hex.test(from)) return null;
  const structural=async cursor=>get(db,'SELECT from_sha256,delta_json FROM publication_structural_lineage WHERE slug=? AND public_work_id=? AND to_sha256=?',[slug,workId,cursor]);
  const textOnly=async cursor=>get(db,'SELECT from_sha256 FROM publication_snapshot_lineage WHERE slug=? AND public_work_id=? AND to_sha256=?',[slug,workId,cursor]);
  const direct=await structural(snapshotHash);
  if (direct && (from==null||from===direct.from_sha256)) return JSON.parse(direct.delta_json);
  // The snapshot's structural marker survives ordinary corrections. A verified
  // text-only hop on that same branch still has an exact structural projection.
  const target=from || (await textOnly(snapshotHash))?.from_sha256;
  if (!target) return null;
  const seen=new Set([snapshotHash]);
  let cursor=snapshotHash;
  for (let n=0;n<32;n++) {
    const hop=await structural(cursor)||await textOnly(cursor);
    if (!hop||seen.has(hop.from_sha256)) return null;
    cursor=hop.from_sha256;
    seen.add(cursor);
    if (cursor!==target) continue;
    const base=await get(db,`SELECT ei.snapshot_json FROM published_corpus_edition_items ei
      JOIN published_corpus_editions e ON e.edition_id=ei.edition_id JOIN published_corpora c ON c.corpus_id=e.corpus_id
      WHERE c.slug=? AND ei.public_work_id=? AND ei.snapshot_sha256=? AND ei.public_read_allowed=1
      AND NOT EXISTS(SELECT 1 FROM published_corpus_edition_purges p WHERE p.edition_id=ei.edition_id AND p.public_work_id=ei.public_work_id) LIMIT 1`,
      [slug,workId,target]);
    return base ? delta({before:JSON.parse(base.snapshot_json),after:snapshot,fromSnapshotHash:target,toSnapshotHash:snapshotHash}) : null;
  }
  return null;
}
async function purgeStructural(db,slug,workId){
  const table=await get(db,"SELECT 1 ok FROM sqlite_master WHERE type='table' AND name='publication_structural_lineage'");
  if (table) await run(db,'DELETE FROM publication_structural_lineage WHERE slug=? AND public_work_id=?',[slug,workId]);
}
module.exports={buildContinuity,structuralFor,purgeStructural};
