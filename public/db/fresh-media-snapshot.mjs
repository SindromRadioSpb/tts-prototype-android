import {validateFreshMediaReceipt} from './fresh-media-receipt.mjs?v=1';

// Kept out of the migrations until release, local identity and revoke wiring
// ship together. Never put these rows in the account-agnostic texts/catalog.
export const FRESH_MEDIA_LOCAL_SCHEMA = `CREATE TABLE IF NOT EXISTS lp_fresh_media_local (
  account_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  release_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  PRIMARY KEY(account_id, grant_id, release_id)
);`;

const identity = v => typeof v === 'string' && /^[A-Za-z0-9._~:-]{1,200}$/.test(v);
const validReleaseId = v => typeof v === 'string' && /^fm-[a-f0-9]{32}$/.test(v);
const cancelled=()=>Object.assign(new Error('Media delivery is no longer current'),{code:'FRESH_MEDIA_CANCELLED'});
const conflict=()=>Object.assign(new Error('Media release already installed with different bytes'),{code:'FRESH_MEDIA_LOCAL_CONFLICT'});

// Owner/grant must be resolved by the current account layer, never the URL or
// receipt. The worker must hold one exclusive operation lease for this entire
// transaction. withWriteTransaction supplies transaction-local SQL operations,
// checks the supplied fence before commit, and rolls back on throw.
export async function stageFreshMediaSnapshot({receipt,id,session,isCurrent,withWriteTransaction}) {
  const {accountId,grantId} = session ?? {};
  if(!identity(accountId)||!identity(grantId)||!isCurrent?.()) throw cancelled();
  const {revision,payloadJson}=await validateFreshMediaReceipt(id,receipt);
  if(!isCurrent()) throw cancelled();
  if(typeof withWriteTransaction!=='function') throw new TypeError('Fresh media write transaction required');
  const assertCurrent=()=>{if(!isCurrent()) throw cancelled();};
  return withWriteTransaction(async({run,query})=>{
    assertCurrent();
    await run(`INSERT INTO lp_fresh_media_local(account_id,grant_id,release_id,revision,payload_json)
      VALUES (?,?,?,?,?) ON CONFLICT(account_id,grant_id,release_id) DO NOTHING`,
      [accountId,grantId,id,revision,payloadJson]);
    assertCurrent();
    const rows=await query(`SELECT revision,payload_json FROM lp_fresh_media_local
      WHERE account_id=? AND grant_id=? AND release_id=?`, [accountId,grantId,id]);
    assertCurrent();
    if(rows.length!==1||rows[0].revision!==revision||rows[0].payload_json!==payloadJson) throw conflict();
    return {id,revision};
  },assertCurrent);
}

// Must be called only by the owner-scoped revocation path after the account
// layer identified exactly which grant was retired. No generic legacy deletion.
export async function removeFreshMediaGrant({accountId,grantId,run}) {
  if(!identity(accountId)||!identity(grantId)) throw cancelled();
  return run('DELETE FROM lp_fresh_media_local WHERE account_id=? AND grant_id=?',[accountId,grantId]);
}

// For the reader adapter only. Navigation/session is checked both before SQL
// and after the await; no cached UI ready marker may outlive a session epoch.
export async function readFreshMediaSnapshot({id,session,isCurrent,query}) {
  const {accountId,grantId}=session??{};
  if(!validReleaseId(id)||!identity(accountId)||!identity(grantId)||!isCurrent?.()) return null;
  const rows=await query(`SELECT revision,payload_json FROM lp_fresh_media_local
    WHERE account_id=? AND grant_id=? AND release_id=?`,[accountId,grantId,id]);
  if(rows.length!==1||!isCurrent()) return null;
  try {
    const {revision,payload_json}=rows[0];
    const payload=JSON.parse(payload_json);
    await validateFreshMediaReceipt(id,{ok:true,id,revision,replay:false,payload});
    return isCurrent()?{id,revision,payload}:null;
  } catch (_) { return null; }
}


// Run only in the worker's exclusive operation queue. Do not reuse an open
// transaction from a normal Studio or Hall write. A cancelled request is
// checked again after giving queued worker cancellation messages a turn.
export async function installFreshMediaInWorker({receipt,id,session,isCurrent,run,query,exec,inTransaction,
  beforeCommit=()=>new Promise(resolve=>setTimeout(resolve,0))}) {
  if(inTransaction())throw Object.assign(new Error('Fresh media requires a committed database'),{code:'FRESH_MEDIA_DB_BUSY'});
  const withWriteTransaction=async(work,fence)=>{
    fence();
    await exec('BEGIN IMMEDIATE;');
    try{
      await exec(FRESH_MEDIA_LOCAL_SCHEMA);
      const result=await work({run,query});
      await beforeCommit();
      fence();
      await exec('COMMIT;');
      return result;
    }catch(error){
      await exec('ROLLBACK;');
      throw error;
    }
  };
  return stageFreshMediaSnapshot({receipt,id,session,isCurrent,withWriteTransaction});
}
