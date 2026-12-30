'use strict';
// The only persisted remote-access state is owner-bound public device grants.
// The relay keeps ciphertext, ephemeral pairing and request/session state in RAM.
const crypto=require('node:crypto');
const {withTxnLock:defaultLock}=require('./txnLock');
const binding=id=>crypto.createHash('sha256').update('LinguistPro library/'+id).digest('hex');
const key=(x,y)=>({kty:'EC',crv:'P-256',x,y});
const activeRole="u.role IN ('owner','learner','member')";
const select=`SELECT p.*,f.phone_id,f.key_x AS phone_x,f.key_y AS phone_y
 FROM knowledge_remote_pcs p JOIN users u ON u.id=p.user_id
 LEFT JOIN knowledge_remote_phones f ON f.pc_id=p.pc_id AND f.user_id=p.user_id
 WHERE p.revoked_at IS NULL AND ${activeRole}`;
function createRegistry({getDb,withTxnLock=defaultLock,clock=()=>Date.now()}){
  function db(){const d=getDb();if(!d)throw Error('KR_DB_UNAVAILABLE');return d;}
  const run=(d,sql,params=[])=>new Promise((resolve,reject)=>d.run(sql,params,function(e){e?reject(e):resolve(this.changes);}));
  const all=(d,sql,params=[])=>new Promise((resolve,reject)=>d.all(sql,params,(e,rows)=>e?reject(e):resolve(rows||[])));
  function group(rows){
    const map=new Map();
    for(const r of rows){
      let p=map.get(r.pc_id);
      if(!p){p={pcId:r.pc_id,profileId:r.profile_id,accountId:r.user_id,accountBinding:binding(r.user_id),
        publicKey:key(r.key_x,r.key_y),generation:r.generation,phones:[]};map.set(r.pc_id,p);}
      if(r.phone_id)p.phones.push({phoneId:r.phone_id,phoneSigningKey:key(r.phone_x,r.phone_y)});
    }
    return [...map.values()];
  }
  async function ready(){await all(db(),select+' LIMIT 0');return true;}
  async function get(pcId){return group(await all(db(),select+' AND p.pc_id=? ORDER BY f.phone_id',[pcId]))[0]||null;}
  // Only explicit full-device revocation is positive evidence. An unknown
  // record, account removal, or disabled account is deliberately ambiguous.
  // The caller must verify a fresh signed request against this retained key.
  async function getRevoked(pcId){
    const rows=await all(db(),`SELECT p.pc_id,p.user_id,p.profile_id,p.key_x,p.key_y,p.generation
      FROM knowledge_remote_pcs p JOIN users u ON u.id=p.user_id
      WHERE p.pc_id=? AND p.revoked_at IS NOT NULL AND ${activeRole}`,[pcId]);
    const r=rows[0];return r?{pcId:r.pc_id,accountId:r.user_id,profileId:r.profile_id,
      accountBinding:binding(r.user_id),publicKey:key(r.key_x,r.key_y),generation:r.generation}:null;
  }
  async function list(accountId){return group(await all(db(),select+' AND p.user_id=? ORDER BY p.pc_id,f.phone_id',[accountId]));}
  async function grantPc(pc){
    const d=db();
    const n=await run(d,`INSERT OR IGNORE INTO knowledge_remote_pcs(pc_id,user_id,profile_id,key_x,key_y,generation,created_at)
       SELECT ?,?,?,?,?,1,? WHERE EXISTS(SELECT 1 FROM users u WHERE u.id=? AND ${activeRole})
       AND (SELECT count(*) FROM knowledge_remote_pcs WHERE user_id=? AND revoked_at IS NULL)<3`,
      [pc.id,pc.accountId,pc.profileId,pc.publicKey.x,pc.publicKey.y,clock(),pc.accountId,pc.accountId]);
    return n===1;
  }
  // Replace only the identified active grant, atomically with the new PC grant.
  // The relay must first establish current owner consent and offline liveness.
  async function replacePc(pc,old){
    return withTxnLock(async()=>{
      const d=db();await run(d,'BEGIN IMMEDIATE');
      try{
        const revoked=await run(d,`UPDATE knowledge_remote_pcs SET revoked_at=?,generation=generation+1
          WHERE pc_id=? AND user_id=? AND profile_id=? AND generation=? AND revoked_at IS NULL
          AND EXISTS(SELECT 1 FROM users u WHERE u.id=? AND ${activeRole})`,
          [clock(),old.pcId,pc.accountId,pc.profileId,old.generation,pc.accountId]);
        if(revoked!==1){await run(d,'ROLLBACK');return false;}
        const inserted=await run(d,`INSERT OR IGNORE INTO knowledge_remote_pcs(pc_id,user_id,profile_id,key_x,key_y,generation,created_at)
          SELECT ?,?,?,?,?,1,? WHERE EXISTS(SELECT 1 FROM users u WHERE u.id=? AND ${activeRole})
          AND (SELECT count(*) FROM knowledge_remote_pcs WHERE user_id=? AND revoked_at IS NULL)<3`,
          [pc.id,pc.accountId,pc.profileId,pc.publicKey.x,pc.publicKey.y,clock(),pc.accountId,pc.accountId]);
        if(inserted!==1){await run(d,'ROLLBACK');return false;}
        await run(d,'COMMIT');return true;
      }catch(e){try{await run(d,'ROLLBACK');}catch{}throw e;}
    });
  }
  async function grantPhone(pc,phone){
    const d=db();
    const n=await run(d,`INSERT OR IGNORE INTO knowledge_remote_phones(pc_id,user_id,phone_id,key_x,key_y,created_at)
        SELECT ?,?,?,?,?,? FROM knowledge_remote_pcs p JOIN users u ON u.id=p.user_id
        WHERE p.pc_id=? AND p.user_id=? AND p.generation=? AND p.revoked_at IS NULL AND ${activeRole}
        AND (SELECT count(*) FROM knowledge_remote_phones WHERE pc_id=p.pc_id)<3`,
      [pc.id,pc.accountId,phone.id,phone.key.x,phone.key.y,clock(),pc.id,pc.accountId,pc.generation]);
    return n===1;
  }
  async function revoke(pcId,accountId,generation,phoneId){
    return withTxnLock(async()=>{
      const d=db();await run(d,'BEGIN IMMEDIATE');
      try{
        let changed;
        if(phoneId){
          changed=await run(d,`UPDATE knowledge_remote_pcs SET generation=generation+1
           WHERE pc_id=? AND user_id=? AND generation=? AND revoked_at IS NULL
           AND EXISTS(SELECT 1 FROM knowledge_remote_phones f WHERE f.pc_id=? AND f.user_id=? AND f.phone_id=?)`,
           [pcId,accountId,generation,pcId,accountId,phoneId]);
          if(changed!==1){await run(d,'ROLLBACK');return false;}
          if(await run(d,'DELETE FROM knowledge_remote_phones WHERE pc_id=? AND user_id=? AND phone_id=?',[pcId,accountId,phoneId])!==1)throw Error('KR_REVOCATION_CONFLICT');
        }else{
          changed=await run(d,'UPDATE knowledge_remote_pcs SET revoked_at=?,generation=generation+1 WHERE pc_id=? AND user_id=? AND generation=? AND revoked_at IS NULL',[clock(),pcId,accountId,generation]);
          if(changed!==1){await run(d,'ROLLBACK');return false;}
        }
        await run(d,'COMMIT');return true;
      }catch(e){try{await run(d,'ROLLBACK');}catch{}throw e;}
    });
  }
  return {ready,get,getRevoked,list,grantPc,replacePc,grantPhone,revoke};
}
module.exports={createRegistry};
