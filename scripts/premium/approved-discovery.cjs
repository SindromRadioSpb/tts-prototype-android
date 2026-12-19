'use strict';
// One owner-approved cohort on 2026-12-20 (Asia/Jerusalem). Any change to
// membership, live edition, manifest or body digest invalidates this plan.
// Usage from repository root: node scripts/premium/approved-discovery.cjs /absolute/app.db
// Writing also requires --apply=<exact hash>. This is never run at startup.
const path=require('node:path');
const sqlite=require('sqlite3');
const crypto=require('node:crypto');
const {createPublicationAgentRightsRepo}=require(path.resolve('db/publicationAgentRightsRepo.js'));
const APPROVED='ae30b0f68ed30a8649b333ba5d6fd7e3022f1b1aef7e05efe150e7a072f0c78a';
const BASIS='OWNER_PUBLIC_CARDS_MEDIA_YAEL_287_2026_12_20';
const query=`SELECT c.slug,e.edition_id,e.manifest_sha256,i.edition_item_id,i.public_work_id,i.snapshot_sha256,
    (SELECT f.allowed FROM published_corpus_agent_rights_facts f WHERE f.edition_id=e.edition_id AND f.target_kind='EDITION_ITEM' AND f.target_id=i.edition_item_id AND f.use_class='DISCOVER' ORDER BY f.fact_seq DESC LIMIT 1) allowed
  FROM published_corpora c JOIN published_corpus_editions e ON e.edition_id=c.current_edition_id
  JOIN published_corpus_edition_items i ON i.edition_id=e.edition_id
  WHERE c.status='PUBLISHED' AND i.public_read_allowed=1 AND
  (c.slug GLOB 'media-*' OR (c.slug='dot-0c0237ae62ac-v1' AND EXISTS (
      SELECT 1 FROM dot_corpus_volumes v JOIN dot_corpora dc ON dc.corpus_id=v.corpus_id
      JOIN dot_corpus_materials dm ON dm.corpus_id=dc.corpus_id AND dm.volume_no=v.volume_no
      WHERE v.pub_slug=c.slug AND dc.status='live' AND dm.status='live' AND dm.public_work_id=i.public_work_id)))
  ORDER BY c.slug,i.edition_item_id`;
const all=(db,sql)=>new Promise((ok,no)=>db.all(sql,[],(e,r)=>e?no(e):ok(r)));
const exec=(db,sql)=>new Promise((ok,no)=>db.exec(sql,e=>e?no(e):ok()));
const requireState=(v,code)=>{if(!v)throw Error(code);};
function plan(rows) {
  const identity=rows.map(r=>[r.slug,r.edition_id,r.manifest_sha256,r.edition_item_id,r.public_work_id,r.snapshot_sha256]);
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  const grouped=new Map();
  for (const row of rows) {
    requireState(row.allowed===null||row.allowed===1,'PERMISSION_ALREADY_DENIED');
    requireState(/^media-[0-9a-f]{20}$/.test(row.slug)||row.slug==='dot-0c0237ae62ac-v1','UNEXPECTED_COLLECTION');
    if(!grouped.has(row.edition_id))grouped.set(row.edition_id,[]);
    grouped.get(row.edition_id).push(row);
  }
  const batches=[];
  for (const [editionId,items] of grouped) for(let i=0;i<items.length;i+=50) {
    const group=items.slice(i,i+50);
    requireState(group.every(row=>row.allowed===group[0].allowed),'PARTIAL_PRIOR_GRANT');
    if(group[0].allowed===1)continue;
    const facts=group.map(r=>({targetKind:'EDITION_ITEM',targetId:r.edition_item_id,useClass:'DISCOVER',
      allowed:true,basis:BASIS,assertedAt:'2026-12-20'}));
    batches.push({editionId,facts,part:i/50});
  }
  return {fingerprint,batches,summary:{editions:grouped.size,media:rows.filter(x=>x.slug.startsWith('media-')).length,
    yael:rows.filter(x=>x.slug==='dot-0c0237ae62ac-v1').length,existing:rows.filter(x=>x.allowed===1).length}};
}
function check(plan) {
  requireState(plan.fingerprint===APPROVED && plan.summary.editions===20 && plan.summary.media===278 &&
    plan.summary.yael===9,'PLAN_MOVED');
}
async function run(args=process.argv.slice(2)) {
  const [file,confirm]=args;
  requireState(file && path.isAbsolute(file) && args.length<=2 && (!confirm||confirm==='--apply='+APPROVED),'ARGUMENTS_REQUIRED');
  const db=await new Promise((ok,no)=>{
    const value=new sqlite.Database(file,confirm?sqlite.OPEN_READWRITE:sqlite.OPEN_READONLY,e=>e?no(e):ok(value));
  });
  try {
    const owners=await all(db,"SELECT id,role FROM users WHERE lower(role)='owner'");
    requireState(owners.length===1,'UNIQUE_OWNER_REQUIRED');
    const before=plan(await all(db,query));check(before);
    const report={mode:confirm?'apply':'dry-run',...before.summary,fingerprint:before.fingerprint,batches:before.batches.length,added:0};
    if (confirm) {
      // Connection-local protection also covers a simultaneous withdrawal
      // between the last SELECT and the canonical writer's BEGIN IMMEDIATE.
      await exec(db,`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
        CREATE TEMP TRIGGER guard_current_discovery BEFORE INSERT ON main.published_corpus_agent_rights_facts
        WHEN NEW.target_kind!='EDITION_ITEM' OR NEW.use_class!='DISCOVER' OR NEW.allowed!=1
          OR NOT EXISTS(SELECT 1 FROM (${query}) eligible WHERE eligible.edition_id=NEW.edition_id
            AND eligible.edition_item_id=NEW.target_id AND eligible.allowed IS NULL)
        BEGIN SELECT RAISE(ABORT,'NO_LONGER_ELIGIBLE'); END;`);
      const rights=createPublicationAgentRightsRepo({db});
      for (const {editionId,facts,part} of before.batches) {
        const current=plan(await all(db,query));check(current);
        const result=await rights.applyFacts(owners[0],{editionId,facts},{
          idempotencyKey:'public-card-20261220.'+crypto.createHash('sha256').update(editionId).digest('hex')+'.'+part});
        requireState(result.applied===facts.length,'INCOMPLETE_RECEIPT');
        report.added+=result.applied;
      }
      const after=plan(await all(db,query));check(after);
      requireState(after.summary.existing===287 && after.batches.length===0,'READBACK_FAILED');
      report.after=after.summary.existing;
    }
    console.log(JSON.stringify(report));
  } finally {await new Promise((ok,no)=>db.close(e=>e?no(e):ok()));}
}
module.exports={plan,check,run};
if(require.main===module) run().catch(e=>{
  console.error(/^[A-Z_]+$/.test(e.message)?e.message:'APPLY_FAILED');process.exitCode=1;
});
