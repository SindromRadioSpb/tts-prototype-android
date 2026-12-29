// A device proves possession to the local program. No pairing credential
// goes to the website, and no bearer is saved between page loads.
const DB='lp-knowledge-trust-v1';
const VALID=/^[0-9a-f]{32}$/;
const encoder=new TextEncoder();
const encode=buffer=>btoa(String.fromCharCode(...new Uint8Array(buffer)))
  .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
function validRecord(record){
  return record && VALID.test(record.profileId) && VALID.test(record.deviceId) &&
    record.privateKey?.type==='private' && record.privateKey.extractable===false &&
    record.privateKey.algorithm?.name==='ECDSA' && record.privateKey.algorithm?.namedCurve==='P-256';
}
async function transact(mode,fn){
  const db=await new Promise((resolve,reject)=>{
    const r=indexedDB.open(DB,1);
    r.onupgradeneeded=()=>r.result.createObjectStore('devices');
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(r.error);
    r.onblocked=()=>reject(Error('storage'));
  });
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('devices',mode);
      const request=fn(tx.objectStore('devices'));
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error||Error('storage'));
    });
  }finally{db.close();}
}
export async function devices(owner){
  const scope=encode(await crypto.subtle.digest('SHA-256',encoder.encode('knowledge-device-v1/'+owner)));
  const identity=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode('LinguistPro library/'+owner))),
    byte=>byte.toString(16).padStart(2,'0')).join('');
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('lp-library-'+scope):null;
  const read=async()=>{
    const row=await transact('readonly',s=>s.get(scope));
    return validRecord(row)?row:null;
  };
  const remove=async row=>{
    if(!row)return;
    await transact('readwrite',s=>{
      const prior=s.get(scope);
      prior.onsuccess=()=>{
        if(prior.result?.deviceId===row.deviceId && prior.result.profileId===row.profileId)s.delete(scope);
      };
      return prior;
    });
    channel?.postMessage({revoked:row.deviceId});
  };
  const prepare=async()=>{
    const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    // Ask the storage engine to clone the non-exportable key before consuming
    // a one-time code. No durable record exists until the PC accepts pairing.
    await transact('readwrite',s=>{
      const probe='probe-'+scope;
      s.put(keys.privateKey,probe);
      return s.delete(probe);
    });
    const publicKey=encode(await crypto.subtle.exportKey('spki',keys.publicKey));
    return {publicKey,async save({profileId,deviceId}){
      if(!VALID.test(profileId)||!VALID.test(deviceId))return null; // legacy program
      const record={profileId,deviceId,privateKey:keys.privateKey};
      await transact('readwrite',s=>s.put(record,scope));
      channel?.postMessage({changed:true});
      return record;
    }};
  };
  const prove=async (row,post)=>{
    const {deviceId,profileId}=row;
    const {challenge}=await post('challenge',{deviceId,profileId});
    // Sign only the narrowly scoped protocol. Never arbitrary helper input.
    const prefix=['LinguistPro-Knowledge-v1',profileId,deviceId,identity,''].join(':');
    if(typeof challenge!=='string'||!challenge.startsWith(prefix)||
       !/^[A-Za-z0-9_-]{43}$/.test(challenge.slice(prefix.length)))throw Error('challenge');
    const signature=encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},
      row.privateKey,encoder.encode(challenge)));
    return post('reconnect',{deviceId,profileId,challenge,signature});
  };
  return {read,remove,prepare,prove,subscribe(fn){if(channel)channel.onmessage=e=>fn(e.data);},
    close(){channel?.close();}};
}
