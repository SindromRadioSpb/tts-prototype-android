/* Local first-save selector. Not an upload, an authorization grant, or timing proof. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  else root.FreshMediaNativeSource=api;
})(globalThis,function(){
  'use strict';
  const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  const id=v=>typeof v==='string'&&/^[A-Za-z0-9._~:-]{1,200}$/.test(v);
  const fail=code=>{throw Object.assign(new Error(code),{code});};
  const copy=v=>JSON.parse(JSON.stringify(v));
  const pick=(o,keys)=>Object.fromEntries(keys.map(k=>[k,o[k]]));
  const tableKeys=['table_revision_id','material_id','bound_caption_revision_id','bound_caption_revision_sha256',
    'rows','provider_context','content_sha256','mapping_sha256'];
  const captionKeys=['revision_id','segments','operations','canonical_sha256'];

  // Only the ID returned by commitCreate on this very invocation is eligible.
  // Caller must supply the live owner/session and an immutable per-save pin
  // target. This reads no path/bytes, never derives a provider clock, and must
  // not be offered as a generic enroll-an-ID endpoint.
  async function selectFirstSave({firstSave,materialRepo,mediaRepo,isCurrent}={}) {
    const assertCurrent=()=>{if(!isCurrent?.())fail('FRESH_NATIVE_STALE');};
    assertCurrent();
    const {textId,materialId,tableRevisionId,packageId}=firstSave||{};
    if(![textId,materialId,tableRevisionId,packageId].every(id))fail('FRESH_NATIVE_FIRST_SAVE');
    const checkMaterial=m=>m?.text_id===textId&&m.material_id===materialId&&m.package_id===packageId&&
      m.current_table_revision_id===tableRevisionId;
    if(!checkMaterial(await materialRepo.getMaterialByText(textId)))fail('FRESH_NATIVE_MATERIAL');
    const table=await materialRepo.getCurrentRevision(materialId);
    const binding=await mediaRepo.getTextBinding(textId);
    assertCurrent();
    if(table?.table_revision_id!==tableRevisionId||table.material_id!==materialId||table.revision_no!==1||
       table.parent_revision_id!=null||!sha(table.content_sha256)||!sha(table.mapping_sha256)||
       binding?.package_id!==packageId||binding.text_id!==textId||binding.mapping?.provenance_checked!==true||
       !id(binding.track_id)||!id(binding.revision_id)||!sha(binding.revision_sha256)||
       table.bound_caption_revision_id!==binding.revision_id||
       table.bound_caption_revision_sha256!==binding.revision_sha256)fail('FRESH_NATIVE_BINDING');
    const pkg=await mediaRepo.getPackage(packageId);
    const correctedTrack=await mediaRepo.getTrack(binding.track_id);
    if(pkg?.package_id!==packageId||!sha(pkg.media_sha256)||!Number.isSafeInteger(pkg.size_bytes)||pkg.size_bytes<=0||
       !Number.isSafeInteger(pkg.duration_ms)||pkg.duration_ms<=0||
       correctedTrack?.track_id!==binding.track_id||correctedTrack.role!=='user_corrected'||
       correctedTrack.package_id!==packageId||!id(correctedTrack.parent_track_id)||
       correctedTrack.current_revision_id!==binding.revision_id)fail('FRESH_NATIVE_SOURCE');
    const rawTrack=await mediaRepo.getTrack(correctedTrack.parent_track_id);
    if(rawTrack?.track_id!==correctedTrack.parent_track_id||rawTrack.package_id!==packageId||
       rawTrack.role!=='raw_original'||!id(rawTrack.current_revision_id))fail('FRESH_NATIVE_ANCESTRY');
    const raw=await mediaRepo.getRevision(rawTrack.current_revision_id);
    const corrected=await mediaRepo.getRevision(binding.revision_id);
    if(raw?.track_id!==rawTrack.track_id||raw.revision_id!==rawTrack.current_revision_id||
       !sha(raw.canonical_sha256)||raw.parent_revision_id!=null||
       corrected?.track_id!==correctedTrack.track_id||corrected.revision_id!==binding.revision_id||
       corrected.canonical_sha256!==binding.revision_sha256)fail('FRESH_NATIVE_ANCESTRY');
    let anchor=corrected;
    const seen=new Set();
    while(anchor.parent_revision_id!==raw.revision_id){
      assertCurrent();
      if(!id(anchor.parent_revision_id)||seen.size>=128||seen.has(anchor.parent_revision_id))fail('FRESH_NATIVE_ANCESTRY');
      seen.add(anchor.parent_revision_id);
      const next=await mediaRepo.getRevision(anchor.parent_revision_id);
      if(next?.track_id!==correctedTrack.track_id||next.revision_id!==anchor.parent_revision_id||
         !Number.isSafeInteger(next.revision_no)||next.revision_no>=anchor.revision_no)fail('FRESH_NATIVE_ANCESTRY');
      anchor=next;
    }
    // Recheck mutable heads before returning independently selected immutable
    // revisions. Implementation of the pin still has to fence its own commit.
    const current=await materialRepo.getMaterialByText(textId);
    const bound=await mediaRepo.getTextBinding(textId);
    const selectedTrack=await mediaRepo.getTrack(binding.track_id);
    const selectedRaw=await mediaRepo.getTrack(rawTrack.track_id);
    const currentPkg=await mediaRepo.getPackage(packageId);
    assertCurrent();
    if(!checkMaterial(current)||bound?.package_id!==packageId||bound.track_id!==binding.track_id||
       bound.revision_id!==binding.revision_id||bound.revision_sha256!==binding.revision_sha256||
       bound.mapping?.provenance_checked!==true||selectedTrack?.current_revision_id!==corrected.revision_id||
       selectedRaw?.current_revision_id!==raw.revision_id||currentPkg?.media_sha256!==pkg.media_sha256||
       currentPkg.size_bytes!==pkg.size_bytes||currentPkg.duration_ms!==pkg.duration_ms)fail('FRESH_NATIVE_STALE');
    return copy({material_id:materialId,
      source:{sha256:pkg.media_sha256,byte_length:pkg.size_bytes,duration_ms:pkg.duration_ms},
      raw:pick(raw,captionKeys),corrected:pick(corrected,captionKeys),table:pick(table,tableKeys)});
  }
  return Object.freeze({selectFirstSave});
});
