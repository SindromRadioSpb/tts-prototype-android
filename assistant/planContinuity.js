'use strict';
// These functions are deliberately used only by first-party commands. None
// of the draft/version/receipt tables are joined into readForAssistant.
const {createHash,randomUUID}=require('node:crypto');
const M=require('./planModel');
const {Core,fail,object,integer,one}=M;
const draftPattern=/^ld_[a-f0-9]{32}$/;
const maxDrafts=12,maxVersions=12,day=86400000;
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const ref=x=>({id:x.id,revision:x.revision});
const sampleKey=(user,plan,link,id)=>digest([user,plan.id,plan.revision,link,id]);

function partial(s,size){
  // Drafts preserve the author's whitespace, line breaks and unfinished fields.
  if(typeof s!=='string'||s.length>size||/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s))fail('BAD_DRAFT');
  return s;
}
function incompleteNumber(n){
  if(n==='')return '';
  if(typeof n==='string'&&/^-?\d{1,5}$/.test(n))return n;
  return integer(n,-99999,99999,'minutes');
}
function labels(value,count,size){
  return Array.isArray(value)?M.values(value,count,size,'tags'):partial(value,(size+3)*count+100);
}
function cleanDraft(p){
  object(p,[...M.goalKeys,'lessons','paste','restore_from']);
  if(!Array.isArray(p.lessons)||p.lessons.length>M.limit.lessons)fail('BAD_DRAFT');
  object(p.targets,Core.modes);
  if(!Array.isArray(p.weekdays)||p.weekdays.length>7)fail('BAD_DRAFT');
  const zone=M.text(p.zone,64,'zone',true);
  try{Core.today(zone);}catch{fail('BAD_DRAFT');}
  const parsed={
    goal:partial(p.goal,240),profession:partial(p.profession??'',150),
    priority_skills:M.values(p.priority_skills,6,24,'priority_skills').map(k=>one(k,Core.skills,'priority_skills')),
    targets:Object.fromEntries(Core.modes.map(k=>[k,incompleteNumber(p.targets[k])])),
    level:one(p.level,Core.levels,'level'),target:one(p.target,Core.levels,'target'),mode:one(p.mode,Core.modes,'mode'),
    topics:labels(p.topics,10,60),preferences:partial(p.preferences,360),minutes:incompleteNumber(p.minutes),
    locale:one(p.locale,Core.langs,'locale'),zone,weekdays:p.weekdays.length?M.daysOfWeek(p.weekdays):[],
    ...(p.long_days?.length?{long_days:M.daysOfWeek(p.long_days),long_minutes:incompleteNumber(p.long_minutes??'')}:{}),
    start:p.start===''?'':M.day(p.start),deadline:p.deadline===''?'':M.day(p.deadline),
    paste:partial(p.paste??'',120000),
    ...(p.restore_from!==undefined?{restore_from:integer(p.restore_from,1,Number.MAX_SAFE_INTEGER,'restore_from')}:{}),
    lessons:p.lessons.map(x=>{
      object(x,[...M.lessonKeys,'step_uid']);
      if(x.step_uid!=null&&(typeof x.step_uid!=='string'||!/^step_[a-f0-9]{24}$/.test(x.step_uid)))fail('BAD_DRAFT');
      return {step_uid:x.step_uid??null,title:partial(x.title,130),task:partial(x.task,700),skill:one(x.skill,Core.skills,'skill'),
        module:partial(x.module??'',90),keywords:labels(x.keywords??[],8,50),minutes:incompleteNumber(x.minutes??''),
        source:partial(x.source??'',160),link:M.materialLink(x.link)};
    })
  };
  if(Buffer.byteLength(JSON.stringify(parsed))>160000)fail('PLAN_TOO_LARGE',413);
  return parsed;
}
function draftBinding(x){
  object(x,['id','revision']);
  if(typeof x.id!=='string'||!draftPattern.test(x.id))fail('BAD_DRAFT');
  return {id:x.id,revision:integer(x.revision,1,Number.MAX_SAFE_INTEGER,'revision')};
}
function createContinuity({get,run,all,now}){
  const draftBase=r=>r.plan_id?{id:r.plan_id,revision:r.base_revision}:null;
  const missingHistory=`(json_type(d.draft_json,'$.restore_from')='integer' AND NOT EXISTS(
    SELECT 1 FROM learning_plan_versions v WHERE v.user_id=d.user_id AND v.plan_id=d.plan_id
      AND v.revision=json_extract(d.draft_json,'$.restore_from'))) AS missing_history`;
  const stale=(r,active)=>!!r.plan_id&&(!!r.missing_history||!M.same(draftBase(r),M.snapshot(active)));
  const draftInfo=(r,active)=>({...ref(r),updated:r.updated_at,base:draftBase(r),stale:stale(r,active)});
  async function drafts(user,active){
    const list=await all(`SELECT id,revision,updated_at,plan_id,base_revision,json_extract(draft_json,'$.goal') goal,
      json_array_length(draft_json,'$.lessons') total,${missingHistory} FROM learning_plan_drafts d
      WHERE user_id=? ORDER BY updated_at DESC,id`,[user]);
    return list.map(r=>({...draftInfo(r,active),goal:r.goal,total:r.total}));
  }
  async function draftRow(user,id){
    if(typeof id!=='string'||!draftPattern.test(id))fail('DRAFT_MISSING',404);
    const row=await get(`SELECT d.*,${missingHistory} FROM learning_plan_drafts d WHERE d.user_id=? AND d.id=?`,[user,id]);
    if(!row)fail('DRAFT_MISSING',404);
    return row;
  }
  async function draft(user,id,active){
    const row=await draftRow(user,id);
    return {...draftInfo(row,active),fields:JSON.parse(row.draft_json)};
  }
  async function requireDraft(user,binding){
    const pointer=draftBinding(binding);
    const row=await draftRow(user,pointer.id);
    if(row.revision!==pointer.revision)fail('DRAFT_STALE',409);
    return row;
  }
  async function saveDraft(user,data){
    const payload=JSON.stringify(cleanDraft(data.fields));
    const base=M.binding(data.plan),at=new Date(now()).toISOString();
    if(base){
      const plan=await get('SELECT revision FROM learning_plans WHERE user_id=? AND id=?',[user,base.id]);
      if(!plan||base.revision>plan.revision)fail('PLAN_STALE',409);
    }
    if(data.draft!==undefined){
      const row=await requireDraft(user,data.draft);
      if(!M.same(draftBase(row),base))fail('DRAFT_STALE',409);
      const result=await run(`UPDATE learning_plan_drafts SET updated_at=?,revision=revision+1,draft_json=?
        WHERE user_id=? AND id=? AND revision=?`,[at,payload,user,row.id,row.revision]);
      if(!result.changes)fail('DRAFT_STALE',409);
      return {ok:true,draft:{id:row.id,revision:row.revision+1}};
    }
    const count=await get('SELECT COUNT(*) AS n FROM learning_plan_drafts WHERE user_id=?',[user]);
    if(count.n>=maxDrafts)fail('DRAFT_LIMIT',409);
    const id='ld_'+randomUUID().replaceAll('-','');
    await run(`INSERT INTO learning_plan_drafts (id,user_id,plan_id,base_revision,revision,created_at,updated_at,draft_json)
      VALUES (?,?,?,?,1,?,?,?)`,[id,user,base?.id||null,base?.revision||null,at,at,payload]);
    return {ok:true,draft:{id,revision:1}};
  }
  async function removeDraft(user,binding){
    const r=await requireDraft(user,binding);
    await run('DELETE FROM learning_plan_drafts WHERE user_id=? AND id=? AND revision=?',[user,r.id,r.revision]);
  }
  async function checkActivation(user,data,active){
    if(data.draft===undefined)return;
    if(data.offer!==undefined||!['create','edit'].includes(data.action))fail('BAD_PLAN_INPUT');
    const row=await requireDraft(user,data.draft);
    if(data.action==='edit'){
      if(!row.plan_id||stale(row,active)||!M.same(draftBase(row),M.binding(data.plan)))fail('DRAFT_STALE',409);
    }else if(row.plan_id&&!stale(row,active))fail('DRAFT_STALE',409);
  }
  async function keepVersion(row,kind,count){
    await run(`INSERT INTO learning_plan_versions
      (user_id,plan_id,revision,saved_at,approved_from,change_kind,completed_count,program_json)
      VALUES(?,?,?,?,?,?,?,?)`,[row.user_id,row.id,row.revision,row.updated_at,row.approved_from,kind,count,row.program_json]);
    await run(`DELETE FROM learning_plan_versions WHERE user_id=? AND plan_id=? AND revision IN (
      SELECT revision FROM learning_plan_versions WHERE user_id=? AND plan_id=? ORDER BY revision DESC LIMIT -1 OFFSET ?
    )`,[row.user_id,row.id,row.user_id,row.id,maxVersions]);
  }
  async function versions(user,plan){
    return all(`SELECT revision,saved_at,approved_from,change_kind,completed_count,
      json_extract(program_json,'$.goal') goal,json_array_length(program_json,'$.lessons') total
      FROM learning_plan_versions WHERE user_id=? AND plan_id=? ORDER BY revision DESC`,[user,plan.id]);
  }
  async function version(user,plan,revision){
    if(typeof revision!=='string'||!/^\d{1,12}$/.test(revision))fail('VERSION_MISSING',404);
    const row=await get('SELECT * FROM learning_plan_versions WHERE user_id=? AND plan_id=? AND revision=?',[user,plan.id,+revision]);
    if(!row)fail('VERSION_MISSING',404);
    const p=JSON.parse(row.program_json);
    const ids=p._identity||M.identities(plan.id,0,p);
    delete p._identity;
    p.lessons.forEach((x,i)=>{x.step_uid=ids[i].step_uid;});
    const completed=plan.identities.slice(0,plan.log.length);
    const remaining=p.lessons.filter((x,i)=>!completed.some(c=>c.step_uid===ids[i].step_uid));
    return {revision:row.revision,saved:row.saved_at,from:row.approved_from,program:p,identities:ids,
      remaining,completed_count:row.completed_count};
  }
  async function clearVersions(user,id){
    await run('DELETE FROM learning_plan_versions WHERE user_id=? AND plan_id=?',[user,id]);
  }
  async function purge(){
    await run('DELETE FROM learning_plan_receipts WHERE expires_ms<=?',[now()]);
    await run('DELETE FROM learning_plan_samples WHERE measured_ms<=?',[now()-day]);
  }
  async function idempotent(user,operation,data,execute){
    if(operation===undefined)return execute();
    if(typeof operation!=='string'||!/^op_[a-f0-9]{32}$/.test(operation))fail('BAD_PLAN_INPUT');
    const fingerprint=digest(data);
    const seen=await get('SELECT * FROM learning_plan_receipts WHERE user_id=? AND op_id=?',[user,operation]);
    if(seen){
      if(fingerprint!==seen.request_fingerprint)fail('OPERATION_CONFLICT',409);
      return {...JSON.parse(seen.reply_json),replayed:true};
    }
    const reply=await execute();
    // Replies only contain an operation status and revision pointers. Never retain
    // removed content or an identifier for the removed plan or removed draft.
    await run(`INSERT INTO learning_plan_receipts
      (user_id,op_id,request_fingerprint,plan_id,draft_id,expires_ms,reply_json) VALUES(?,?,?,?,?,?,?)`,
      [user,operation,fingerprint,reply.plan?.id||null,reply.draft?.id||null,now()+day,JSON.stringify(reply)]);
    await run(`DELETE FROM learning_plan_receipts WHERE user_id=? AND op_id IN
      (SELECT op_id FROM learning_plan_receipts WHERE user_id=? ORDER BY expires_ms DESC,rowid DESC LIMIT -1 OFFSET 96)`,[user,user]);
    return reply;
  }
  async function remember(user,plan,measures){
    for(const {link,sample,id} of measures){
      if(!link||!sample)continue;
      const hash=sampleKey(user,plan,link,id);
      await run(`INSERT INTO learning_plan_samples (user_id,plan_id,revision,material_hash,measured_ms,sample_json)
        VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,plan_id,revision,material_hash) DO UPDATE SET
        measured_ms=excluded.measured_ms,sample_json=excluded.sample_json`,
        [user,plan.id,plan.revision,hash,now(),JSON.stringify(sample)]);
    }
    await run(`DELETE FROM learning_plan_samples WHERE user_id=? AND rowid IN
      (SELECT rowid FROM learning_plan_samples WHERE user_id=? ORDER BY measured_ms DESC,rowid DESC LIMIT -1 OFFSET 48)`,[user,user]);
  }
  async function evidence(user,plan,link,id){
    if(!link||typeof id!=='string'||!/^lm_[a-f0-9]{32}$/.test(id))return null;
    const row=await get(`SELECT sample_json FROM learning_plan_samples WHERE user_id=? AND plan_id=?
      AND revision=? AND material_hash=? AND measured_ms>?`,[user,plan.id,plan.revision,sampleKey(user,plan,link,id),now()-day]);
    return row?JSON.parse(row.sample_json):null;
  }
  return {draft,drafts,requireDraft,saveDraft,removeDraft,checkActivation,keepVersion,versions,version,clearVersions,
    purge,idempotent,remember,evidence};
}
module.exports={createContinuity,cleanDraft,draftBinding};
