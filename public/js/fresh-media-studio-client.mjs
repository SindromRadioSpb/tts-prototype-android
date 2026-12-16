import './fresh-media-native-source.js?v=1';
export const SYNTHETIC_SHA='7c2593378fa0f279307d0b5da555c998ef3405e7a2401203a3b1f96b5e1a6c20';

export async function publishFreshSyntheticSave({firstSave,isCurrent,materialRepo,mediaRepo,
  fetchPrivate=(...args)=>fetch(...args),me=()=>globalThis.CloudSync?.me?.()}={}){
  const native=await globalThis.FreshMediaNativeSource.selectFirstSave({firstSave,isCurrent,materialRepo,mediaRepo});
  if(native.source.sha256!==SYNTHETIC_SHA||native.source.byte_length!==544044||!isCurrent())
    throw new Error('FRESH_PILOT_WRONG_SOURCE');
  const common={credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store'};
  const [scope,session]=await Promise.all([
    fetchPrivate('/api/me/fresh-media/v1/studio-synthetic',common).then(r=>r.ok?r.json():null),me(),
  ]);
  if(!isCurrent()||scope?.ok!==true||scope.account_id!==String(session?.user?.id||'')||
     typeof scope.grant_id!=='string'||typeof session.csrf!=='string'||!session.csrf)
    throw new Error('FRESH_PILOT_SCOPE_REQUIRED');

  // This endpoint can only accept the generated synthetic candidate and
  // independently reconstruct its review proof. No audio is uploaded.
  const response=await fetchPrivate('/api/me/fresh-media/v1/studio-synthetic',{
    ...common,method:'POST',
    headers:{'Content-Type':'application/json','X-LP-CSRF':session.csrf,
      'x-lp-fresh-account':scope.account_id,'x-lp-fresh-grant':scope.grant_id},
    body:JSON.stringify(native),
  });
  if((response.status!==200&&response.status!==201)||!isCurrent())throw new Error('FRESH_PILOT_NOT_DELIVERED');
  const item=await response.json();
  if(!isCurrent()||item?.ok!==true||!/^fm-[a-f0-9]{32}$/.test(item.id)||!/^rev:[a-f0-9]{64}$/.test(item.revision))
    throw new Error('FRESH_PILOT_NOT_DELIVERED');
  return {id:item.id,revision:item.revision};
}
