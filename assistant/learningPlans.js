'use strict';

const {randomUUID,createHash}=require('node:crypto');
const {dbGet,dbAll,dbRun}=require('../db/newsRepo');
const {withTxnLock}=require('../db/txnLock');
const {createContinuity}=require('./planContinuity');
const Journal=require('./studyJournal');
const {endDate}=require('./studyProfile');
const M=require('./planModel');
const {Core,fail,object,guard,snapshot,limit}=M;

const id=prefix=>prefix+'_'+randomUUID().replaceAll('-','');
const stamp=ms=>new Date(ms).toISOString();
const fp=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const offerLifetime=7*86400000;
// A session summary waits longer: the learner may return to it in a few weeks.
const resultLifetime=30*86400000;
// A new summary soon after the previous one corrects it. Later it is another session.
const sameSession=3*3600000;
const safeName=s=>String(s||'Assistant').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,96)||'Assistant';
const accessSql=`FROM assistant_connections c JOIN assistant_study_access a
  ON a.user_id=c.user_id AND a.connection_id=c.connection_id
  WHERE c.user_id=? AND c.scope='orders' AND c.revoked_at IS NULL
    AND a.plan=1 AND a.expires_ms>?`;

function createLearningPlans({db, now=Date.now,exercise=async()=>null,sourceDetails=null,currentPublic=null,sessionFacts=async()=>null}) {
  const d=()=>typeof db==='function'?db():db;
  const get=(sql,args)=>dbGet(d(),sql,args);
  const all=(sql,args)=>dbAll(d(),sql,args);
  const run=(sql,args)=>dbRun(d(),sql,args);
  const continuity=createContinuity({get,all,run,now});
  const materialDetails=sourceDetails||((user,link)=>require('./planMaterial').details(d(),user,link));
  const current=user=>get("SELECT * FROM learning_plans WHERE user_id=? AND state='active'",[user]);
  async function byId(user,key){
    if(typeof key!=='string'||!M.planPattern.test(key))fail('PLAN_NOT_FOUND',404);
    const row=await get('SELECT * FROM learning_plans WHERE user_id=? AND id=?',[user,key]);
    if(!row)fail('PLAN_NOT_FOUND',404);
    return row;
  }
  async function view(row){
    if(!row)return null;
    const results=await all('SELECT * FROM learning_plan_results WHERE user_id=? AND plan_id=? ORDER BY ordinal',[row.user_id,row.id]);
    return M.makeView(row,results,now());
  }
  // Sessions without a plan step, newest first.
  async function journal(user,count=60){
    const rows=await all('SELECT * FROM learning_journal WHERE user_id=? ORDER BY completed_at DESC,id LIMIT ?',[user,count]);
    return rows.map(r=>({...JSON.parse(r.entry_json),id:r.id,at:r.completed_at,from:r.approved_from}));
  }
  // Confirmed sessions of every plan and of the journal: what the learner has already passed in the grammar course.
  async function passed(user){
    const rows=await all(`SELECT r.result_json,json_extract(p.program_json,'$.lessons['||r.ordinal||'].link') AS step
      FROM learning_plan_results r JOIN learning_plans p ON p.user_id=r.user_id AND p.id=r.plan_id WHERE r.user_id=?`,[user]);
    const pick=({link,topics,ready_lesson})=>({link,topics,ready_lesson});
    return [...rows.map(r=>({...pick(JSON.parse(r.result_json)),step:r.step})),...(await journal(user,2000)).map(pick)];
  }
  async function grant(user,connection){
    if(!user||!connection)fail('PLAN_ACCESS_REQUIRED',403);
    const row=await get('SELECT a.revision,a.expires_ms,c.client_name '+accessSql+' AND c.connection_id=?',[user,now(),connection]);
    if(!row)fail('PLAN_ACCESS_REQUIRED',403);
    return row;
  }
  async function purgeExpired(){
    await continuity.purge();
    return run('DELETE FROM learning_plan_offers WHERE expires_ms<=?',[now()]);
  }
  async function write(fn) {
    return withTxnLock(async()=>{
      await run('BEGIN IMMEDIATE');
      try {
        await purgeExpired();
        const result=await fn();
        await run('COMMIT');
        return result;
      } catch(e) {
        await run('ROLLBACK').catch(()=>{});
        throw e;
      }
    });
  }
  function target(o){return o.plan_id?{id:o.plan_id,revision:o.base_revision}:null;}
  // A program draft fits one version of the plan. A result fits its step: a bookmark or a moved date does not spoil it.
  function isStale(o,step,active,plan){
    if(o.kind==='result'&&step)return !active||active.id!==o.plan_id||!plan?.next||plan.identities[plan.log.length].step_uid!==step;
    return !M.same(target(o),snapshot(active));
  }
  function detail(o,active,plan){
    const {step_uid,...payload}=JSON.parse(o.payload_json);
    return {id:o.id,kind:o.kind,client:o.client,created:o.created_at,expires:o.expires_ms,
      expected:target(o),stale:!payload.journal&&isStale(o,step_uid,active,plan),payload};
  }
  // A session summary is the learner's own and needs no live connection any more.
  const validOffer=` FROM learning_plan_offers o WHERE o.user_id=?1 AND o.expires_ms>?2 AND (o.kind='result' OR EXISTS(
    SELECT 1 FROM assistant_connections c JOIN assistant_study_access a ON a.user_id=c.user_id AND a.connection_id=c.connection_id
    WHERE c.user_id=o.user_id AND c.connection_id=o.connection_id AND c.scope='orders' AND c.revoked_at IS NULL AND a.plan=1
    AND a.revision=o.grant_revision AND a.expires_ms>?2))`;
  async function offerRow(user,offerId) {
    if(typeof offerId!=='string'||!M.proposalPattern.test(offerId))fail('OFFER_UNAVAILABLE',404);
    const o=await get('SELECT o.*'+validOffer+' AND o.id=?3',[user,now(),offerId]);
    if(!o)fail('OFFER_UNAVAILABLE',404);
    return o;
  }
  async function audience(user){
    const rows=await all('SELECT c.client_name,c.connection_id,a.revision,a.expires_ms '+accessSql+
      ' ORDER BY c.created_at DESC,c.connection_id',[user,now()]);
    return {access:rows.map(x=>({name:safeName(x.client_name),expires:endDate(x.expires_ms)})),
      audience:fp([user,rows.map(x=>[x.connection_id,x.revision,x.expires_ms,x.client_name])])};
  }
  function recipients(user){return withTxnLock(async()=>({ok:true,...await audience(user)}));}
  function linkOfferedSteps(existing,program){
    const count=existing.log.length;
    if(program.lessons.length<count)fail('HISTORY_PROTECTED',409);
    existing.program.lessons.slice(0,count).forEach((step,i)=>{program.lessons[i]=step;});
    const known=new Set(existing.identities.map(x=>x.step_uid));
    const ids=M.identities(existing.id,existing.revision+1,program,existing);
    program.lessons.forEach((step,i)=>{
      const uid=ids[i].step_uid;
      step.step_uid=known.has(uid)?uid:null;
    });
  }
  async function dashboard(user,{inspect,offer,draft,version}={}) {
    if([offer,draft,version].filter(x=>x!==undefined).length>1||inspect&&(offer||draft))fail('BAD_PLAN_INPUT');
    return withTxnLock(async()=>{
      const active=await current(user);
      const selected=inspect?await byId(user,inspect):active;
      const items=await all(`SELECT id,revision,state,updated_at,json_extract(program_json,'$.goal') AS goal,
          json_array_length(program_json,'$.lessons') AS total,
          (SELECT count(*) FROM learning_plan_results r WHERE r.user_id=p.user_id AND r.plan_id=p.id) AS done
        FROM learning_plans p WHERE user_id=? ORDER BY state ASC,updated_at DESC,id`,[user]);
      const proposals=await all(`SELECT o.id,o.kind,o.client,o.created_at,o.expires_ms,o.plan_id,o.base_revision,
        json_extract(o.payload_json,'$.journal') AS journal,json_extract(o.payload_json,'$.step_uid') AS step_uid,coalesce(json_extract(o.payload_json,'$.program.goal'),json_extract(o.payload_json,'$.result.summary')) AS title`+
        validOffer+' ORDER BY o.created_at DESC,o.id',[user,now()]);
      const sharing=await audience(user);
      const plan=await view(selected),running=inspect?await view(active):plan;
      if(version!==undefined&&!plan)fail('VERSION_MISSING',404);
      const pending=offer?detail(await offerRow(user,offer),active,running):null;
      if(pending?.kind==='program'&&pending.payload.revision&&!pending.stale&&plan){
        linkOfferedSteps(plan,pending.payload.program);
        pending.payload.completed_count=plan.log.length;
      }
      return {ok:true,active:snapshot(active),plan,items,
        drafts:await continuity.drafts(user,active),draft:draft?await continuity.draft(user,draft,active):null,
        versions:plan?await continuity.versions(user,plan):[],version:version?await continuity.version(user,plan,version):null,
        ...sharing,journal:await journal(user),
        offers:proposals.map(x=>({id:x.id,kind:x.kind,client:x.client,title:x.title,created:x.created_at,
          expires:x.expires_ms,stale:!x.journal&&isStale(x,x.step_uid,active,running)})),
        offer:pending};
    });
  }
  async function ownerState(user){
    return withTxnLock(async()=>({plan:await view(await current(user)),journal:await journal(user),
      waiting:await get('SELECT o.id'+validOffer+" AND o.kind='result' ORDER BY o.created_at DESC,o.id LIMIT 1",[user,now()])||null}));
  }
  // What the server saw since the previous confirmed session.
  async function facts(user){
    const {plan,journal:own}=await ownerState(user);
    const past=Journal.history(plan,own);
    return Journal.withStart(await sessionFacts(user,{after:past[0]?.at}).catch(()=>null),past);
  }
  async function offer(user,connection,kind,input) {
    // Rechecking the authenticated connection under the write lock prevents a late
    // proposal from being accepted after the learner has revoked the grant.
    // Facts are read before the lock. They only reach the learner's own review page.
    let seen=null;
    if(kind==='result'){
      await grant(user,connection);
      seen=await facts(user);
    }
    return write(async()=>{
      const access=await grant(user,connection);
      const active=await current(user);
      let payload;
      if(kind==='program'){
        object(input,['program','replace_remaining','expected']);
        if(input.replace_remaining!==undefined&&typeof input.replace_remaining!=='boolean')fail('BAD_PLAN_INPUT');
        const revision=input.replace_remaining===true;
        if(revision||input.expected!==undefined)guard(M.binding(input.expected),snapshot(active));
        if(revision&&!active)fail('PLAN_NOT_FOUND',404);
        const existing=revision?await view(active):null;
        const program=M.program(input.program,now(),existing?.program.deadline);
        if(revision) {
          M.keepLongDays(program,input.program,existing.program);
          for(const field of ['profession','priority_skills','targets']){
            if(input.program[field]===undefined)program[field]=existing.program[field];
          }
          const prefix=M.spec(existing.program).lessons.slice(0,existing.log.length);
          if(prefix.length+program.lessons.length>limit.lessons)fail('PLAN_TOO_LARGE',413);
          const combined={...M.spec(program),lessons:[...prefix,...M.spec(program).lessons]};
          const proposed=M.program(combined,now(),existing.program.deadline);
          preserveCompleted(existing,proposed,program.start);
          linkOfferedSteps(existing,proposed);
          payload={program:proposed,revision:true,completed_count:existing.log.length};
        }else{
          if(program.lessons.some(x=>x.step_uid!=null))fail('BAD_STEP_ID');
          payload={program,revision:false};
        }
      }else if(kind==='result'){
        object(input,['expected','lesson_id','result']);
        if(input.expected==null&&input.lesson_id===undefined)payload={journal:true,result:M.entry(input.result)};
        else{
        guard(M.binding(input.expected),snapshot(active));
        const plan=await view(active);
        if(!plan?.next||plan.next.id!==input.lesson_id)fail('WRONG_LESSON',409);
        payload={lesson_id:plan.next.id,step_uid:plan.identities[plan.log.length].step_uid,result:M.result({...input.result,mode:input.result?.mode??plan.program.mode})};
        }
      }else fail('BAD_PLAN_INPUT');
      const base=payload.journal?null:snapshot(active);
      const fingerprint=fp([kind,base,payload]);
      if(seen)payload.facts=seen;
      const prior=await get('SELECT id,expires_ms FROM learning_plan_offers WHERE user_id=? AND connection_id=? AND grant_revision=? AND fingerprint=?',
        [user,connection,access.revision,fingerprint]);
      if(prior&&seen)await run('UPDATE learning_plan_offers SET payload_json=? WHERE id=?',[JSON.stringify(payload),prior.id]);
      if(prior)return {id:prior.id,expires:prior.expires_ms,reused:true};
      if(kind==='result'){
        // A corrected summary replaces the draft of the same step or of the same recent session.
        if(payload.journal)await run("DELETE FROM learning_plan_offers WHERE user_id=? AND connection_id=? AND json_extract(payload_json,'$.journal')=1 AND created_at>?",
          [user,connection,stamp(now()-sameSession)]);
        else await run("DELETE FROM learning_plan_offers WHERE user_id=? AND kind='result' AND json_extract(payload_json,'$.step_uid')=?",[user,payload.step_uid]);
        // The oldest unconfirmed summary gives way, so that today's session can always be saved.
        await run("DELETE FROM learning_plan_offers WHERE id IN (SELECT id FROM learning_plan_offers WHERE user_id=? AND kind='result' ORDER BY created_at DESC,id LIMIT -1 OFFSET ?)",
          [user,limit.pending-1]);
      }else{
        const {n}=await get("SELECT count(*) n FROM learning_plan_offers WHERE user_id=? AND kind='program'",[user]);
        if(n>=limit.pending)fail('TOO_MANY_PROPOSALS',429);
      }
      const key=id('lo'),expires=kind==='result'?now()+resultLifetime:Math.min(now()+offerLifetime,access.expires_ms);
      await run(`INSERT INTO learning_plan_offers
        (id,user_id,connection_id,grant_revision,kind,client,plan_id,base_revision,fingerprint,payload_json,created_at,expires_ms)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,[key,user,connection,access.revision,kind,safeName(access.client_name),
        base?.id??null,base?.revision??null,fingerprint,JSON.stringify(payload),stamp(now()),expires]);
      return {id:key,expires,reused:false};
    });
  }
  function preserveCompleted(plan,p,nextStart){
    const n=plan.log.length;
    if(n>p.lessons.length)fail('HISTORY_PROTECTED',409);
    for(let i=0;i<n;i++){
      const a=plan.program.lessons[i],b=p.lessons[i];
      if(b.step_uid!=null&&b.step_uid!==a.step_uid)fail('HISTORY_PROTECTED',409);
      if(M.lessonKeys.some(k=>!(k==='minutes'&&b[k]===undefined)&&JSON.stringify(a[k])!==JSON.stringify(b[k])))fail('HISTORY_PROTECTED',409);
      p.lessons[i]=a;
    }
    if(n)p.start=plan.program.start;
    if(nextStart&&p.lessons.length>n){
      const start=M.day(nextStart);
      if(n&&start<plan.program.lessons[n-1].date)fail('BAD_SCHEDULE',400,'start');
      Object.assign(p,Core.shift(p,n,start));
      if(p.lessons.at(-1).date>'2099-12-31')fail('BAD_SCHEDULE',400,'start');
    }
  }
  async function command(user,data,operation,shownAudience) {
    const fields={
      create:['current','program','offer','draft'],edit:['plan','program','next_start','offer','draft','restore_from'],
      save_draft:['plan','draft','fields'],discard_draft:['draft'],clear_versions:['plan','confirm'],
      pause:['plan'],resume:['plan','current'],remove:['plan','confirm'],
      schedule:['plan','start','weekdays'],checkpoint:['plan','lesson_id','checkpoint','sample_ref'],
      finish:['plan','lesson_id','result','offer','exercise_stamp','sample_ref','facts'],undo:['plan','lesson_id'],reject:['offer'],
      record:['entry','offer','facts'],forget:['entry'],
      reset_adaptation:['plan'],clear_checkpoint:['plan']
    };
    if(!data||typeof data.action!=='string'||!Object.hasOwn(fields,data.action))fail('BAD_PLAN_INPUT');
    const action=data.action;
    object(data,['action',...fields[action]]);
    // A session without a chat has no draft, so its facts are read here, before the lock.
    const seen=['record','finish'].includes(action)&&data.offer===undefined&&data.facts===true?await facts(user):null;
    return write(()=>continuity.idempotent(user,operation,data,async()=>{
      const at=stamp(now());
      if(action==='save_draft')return continuity.saveDraft(user,data);
      if(action==='discard_draft'){
        await continuity.removeDraft(user,data.draft);return {ok:true};
      }
      if(shownAudience!==undefined&&['create','edit','schedule','resume','finish','checkpoint','undo','record'].includes(action)&&
         (await audience(user)).audience!==shownAudience)fail('PLAN_AUDIENCE_CHANGED',409);
      const active=await current(user);
      await continuity.checkActivation(user,data,active);
      const staged=data.offer!==undefined?await offerRow(user,data.offer):null;
      const from=staged?.client||'';
      const stale=async()=>detail(staged,active,await view(active)).stale;
      if(action==='reject'){
        if(!staged)fail('OFFER_UNAVAILABLE',404);
        await run('DELETE FROM learning_plan_offers WHERE user_id=? AND id=?',[user,staged.id]);
        return {ok:true};
      }
      const factsOf=()=>data.facts===true&&staged?JSON.parse(staged.payload_json).facts:undefined;
      if(action==='forget'){
        if(typeof data.entry!=='string'||!M.entryPattern.test(data.entry))fail('BAD_PLAN_INPUT');
        const removed=await run('DELETE FROM learning_journal WHERE user_id=? AND id=?',[user,data.entry]);
        if(!removed.changes)fail('ENTRY_NOT_FOUND',404);
        return {ok:true};
      }
      if(action==='record'){
        // The step of the plan has moved on: the session itself can still be kept in the journal.
        if(staged&&!JSON.parse(staged.payload_json).journal&&(staged.kind!=='result'||!await stale()))fail('OFFER_MISMATCH',409);
        const entry=M.entry(data.entry),facts=staged?factsOf():seen;
        await run('INSERT INTO learning_journal(id,user_id,completed_at,approved_from,entry_json) VALUES(?,?,?,?,?)',
          [id('lj'),user,at,from,JSON.stringify({...entry,...(facts?{facts}:{})})]);
        if(staged)await run('DELETE FROM learning_plan_offers WHERE user_id=? AND id=?',[user,staged.id]);
        await run(`DELETE FROM learning_journal WHERE user_id=? AND id IN
          (SELECT id FROM learning_journal WHERE user_id=? ORDER BY completed_at DESC,id LIMIT -1 OFFSET ?)`,[user,user,limit.journal]);
        return {ok:true};
      }
      if(staged){
        if(JSON.parse(staged.payload_json).journal)fail('OFFER_MISMATCH',409);
        if(await stale())fail('PLAN_STALE',409);
        const payload=JSON.parse(staged.payload_json);
        const required=staged.kind==='program'?(payload.revision?'edit':'create'):'finish';
        if(action!==required)fail('OFFER_MISMATCH',409);
        if(required!=='create')guard(M.binding(data.plan),snapshot(active));
        if(required==='finish'&&payload.lesson_id!==data.lesson_id)fail('WRONG_LESSON',409);
      }
      if(action==='create'||action==='resume')guard(M.binding(data.current),snapshot(active));
      const change=async (row,clause,values=[])=>{
        const r=await run('UPDATE learning_plans SET revision=revision+1,updated_at=?,'+clause+' WHERE id=? AND user_id=? AND revision=?',
          [at,...values,row.id,user,row.revision]);
        if(!r.changes)fail('PLAN_STALE',409);
      };
      let key,unchanged=false;
      if(action==='create'){
        const p=M.program(data.program,now());
        const {n}=await get('SELECT count(*) AS n FROM learning_plans WHERE user_id=?',[user]);
        if(n>=limit.goals)fail('PLAN_LIMIT',409);
        if(active)await change(active,"state='paused'");
        key=id('lp');
        await run("INSERT INTO learning_plans(id,user_id,state,revision,program_json,created_at,updated_at,approved_from) VALUES(?,?,'active',1,?,?,?,?)",
          [key,user,JSON.stringify({...p,_identity:M.identities(key,1,p)}),at,at,from]);
      }else{
        const ref=M.binding(data.plan);
        if(!ref)fail('PLAN_NOT_FOUND',404);
        const row=await byId(user,ref.id);
        guard(ref,snapshot(row));
        const v=await view(row);
        key=row.id;
        if(action==='clear_versions'){
          if(data.confirm!==key)fail('CONFIRM_REMOVE');
          await continuity.clearVersions(user,key);
          return {ok:true,plan:snapshot(row)};
        }
        if(action==='remove'){
          if(data.confirm!==key)fail('CONFIRM_REMOVE');
          await run('DELETE FROM learning_plan_offers WHERE user_id=? AND plan_id=?',[user,key]);
          await continuity.clearVersions(user,key);
          await run('DELETE FROM learning_plan_drafts WHERE user_id=? AND plan_id=?',[user,key]);
          await run('DELETE FROM learning_plan_samples WHERE user_id=? AND plan_id=?',[user,key]);
          await run('DELETE FROM learning_plan_results WHERE user_id=? AND plan_id=?',[user,key]);
          await run('DELETE FROM learning_plans WHERE user_id=? AND id=?',[user,key]);
          return {ok:true};
        }
        if(action==='resume'){
          if(row.state!=='paused')fail('PLAN_STALE',409);
          if(active)await change(active,"state='paused'");
          await change(row,"state='active'");
        }else{
          if(row.state!=='active')fail('PLAN_PAUSED',409);
          if(action==='pause')await change(row,"state='paused'");
          if(action==='reset_adaptation')await change(row,'calibration_from=?',[v.log.length]);
          if(action==='clear_checkpoint')await change(row,'checkpoint_json=NULL');
          if(action==='edit'){
            const p=M.program(data.program,now(),v.program.deadline);
            M.keepLongDays(p,data.program,v.program);
            for(const field of ['profession','priority_skills','targets']){
              if(data.program[field]===undefined)p[field]=v.program[field];
            }
            const nextStart=data.next_start??v.next?.date??(v.log.at(-1)?v.program.lessons[v.log.length-1].date:p.start);
            preserveCompleted(v,p,nextStart);
            const history=data.restore_from===undefined?null:await continuity.version(user,v,String(M.integer(data.restore_from,1,Number.MAX_SAFE_INTEGER,'restore_from')));
            const ids=M.identities(v.id,v.revision+1,p,v,history);
            unchanged=M.unchanged(v,p,ids);
            if(!unchanged){
              const i=v.log.length;
              const retain=v.identities[i]?.step_uid===ids[i]?.step_uid&&Core.sameActivity(v.next,p.lessons[i]);
              await continuity.keepVersion(row,action,v.log.length);
              await change(row,'program_json=?,checkpoint_json=?,approved_from=?',[JSON.stringify({...p,_identity:ids}),retain?row.checkpoint_json:null,from]);
            }
          }
          if(action==='schedule'){
            if(!v.next)fail('WRONG_LESSON',409);
            const start=M.day(data.start);
            if(v.log.length&&start<v.program.lessons[v.log.length-1].date)fail('BAD_SCHEDULE',400,'start');
            const shifted=Core.shift(v.program,v.log.length,start,M.daysOfWeek(data.weekdays??v.program.weekdays));
            if(shifted.lessons.at(-1).date>'2099-12-31')fail('BAD_SCHEDULE',400,'start');
            unchanged=M.unchanged(v,shifted,v.identities);
            if(!unchanged){
              await continuity.keepVersion(row,action,v.log.length);
              await change(row,'program_json=?',[JSON.stringify({...shifted,_identity:v.identities})]);
            }
          }
          if(action==='checkpoint'||action==='finish'){
            if(!v.next||v.next.id!==data.lesson_id)fail('WRONG_LESSON',409);
            const withSample=async item=>{
              const sample=data.sample_ref!==undefined?await continuity.evidence(user,row,item.link,data.sample_ref):
                (item.link&&item.link===v.checkpoint?.link?v.checkpoint.sample:null);
              if(sample?.source==='personal'||item.line){
                const observed=await materialDetails(user,item.link);
                if(item.line&&Number.isSafeInteger(observed?.total)&&item.line>observed.total)fail('BAD_POSITION');
                if(sample?.source==='personal'&&(sample.edition!==observed?.edition||
                    sample.adaptive_edition&&sample.adaptive_edition!==observed?.adaptiveEdition))
                  return {...item,measurement:'changed_source'};
              }
              if(sample?.source==='public'&&sample.public_ref&&currentPublic){
                const valid=await currentPublic(sample.public_ref,item.link).catch(()=>false);
                if(!valid)return {...item,measurement:'changed_source'};
              }
              if(data.sample_ref!==undefined&&!sample)return {...item,measurement:'missing_sample'};
              if(sample?.policy_version===4&&(item.mode!==sample.mode||action==='checkpoint'&&item.minutes!==sample.minutes)){
                // Changing today's budget invalidates the recommendation, not
                // the verified source duration or the original observation.
                const {portion,adjustment,...facts}=sample;
                return {...item,sample:facts,measurement:'settings_changed'};
              }
              return sample?{...item,sample}:item;
            };
            if(action==='checkpoint'){
              const ck=await withSample(M.checkpoint(data.checkpoint));
              await change(row,'checkpoint_json=?',[JSON.stringify({...ck,at})]);
            }else{
              const result=await withSample(M.result(data.result));
              if(data.exercise_stamp!==undefined){
                if(typeof data.exercise_stamp!=='string'||!/^[0-9a-f]{32}$/.test(data.exercise_stamp))fail('BAD_PLAN_INPUT');
                const verified=await exercise(user,result.link);
                if(!verified||verified.stamp!==data.exercise_stamp||v.log.some(x=>x.exercise?.stamp===verified.stamp))
                  fail('EXERCISE_CHANGED',409);
                result.exercise=verified;
              }
              const facts=staged?factsOf():seen;
              if(facts)result.facts=facts;
              const channel=Core.channel(v.next.skill,result.sample?.kind);
              const targetPct=Core.calibration(result.mode,Core.inChannel(v.log.slice(v.calibration_from),channel),v.program.targets).target;
              const sessionMinutes=v.checkpoint?.minutes||result.sample?.minutes||v.next.minutes||v.program.minutes;
              await run(`INSERT INTO learning_plan_results
                (user_id,plan_id,lesson_id,ordinal,completed_at,approved_from,result_json) VALUES(?,?,?,?,?,?,?)`,
                [user,key,v.next.id,v.log.length,at,from,JSON.stringify({...result,...v.identities[v.log.length],planned_minutes:v.next.minutes||v.program.minutes,
                  _checkpoint_before:v.checkpoint,target_pct:targetPct,channel,session_minutes:sessionMinutes,policy_version:4})]);
              await change(row,'checkpoint_json=NULL');
            }
          }
          if(action==='undo'){
            const last=v.log.at(-1);
            if(!last||last.lesson_id!==data.lesson_id||v.checkpoint)fail('WRONG_LESSON',409);
            const saved=await get('SELECT result_json FROM learning_plan_results WHERE user_id=? AND plan_id=? AND lesson_id=?',[user,key,last.lesson_id]);
            const prior=JSON.parse(saved.result_json)._checkpoint_before;
            await run('DELETE FROM learning_plan_results WHERE user_id=? AND plan_id=? AND lesson_id=?',[user,key,last.lesson_id]);
            await change(row,'checkpoint_json=?,calibration_from=min(calibration_from,?)',[prior?JSON.stringify(prior):null,v.log.length-1]);
          }
        }
      }
      if(staged)await run('DELETE FROM learning_plan_offers WHERE user_id=? AND id=?',[user,staged.id]);
      if(data.draft)await continuity.removeDraft(user,data.draft);
      return {ok:true,plan:snapshot(await byId(user,key)),...(unchanged?{unchanged:true}:{})};
    }));
  }
  // The caller passes samples computed by the server, never a client-supplied
  // score. Only store them while the active plan still matches the search.
  async function recordSamples(user,expected,samples){
    return write(async()=>{
      const active=await current(user);
      guard(M.binding(expected),snapshot(active));
      if(!active)fail('PLAN_NOT_FOUND',404);
      const verified=[];
      for(const entry of samples){
        if(entry.sample?.source!=='personal'){verified.push(entry);continue;}
        const source=await materialDetails(user,entry.link);
        if(!source||(source.ingested||source.edition)!==entry.sample.edition)continue;
        verified.push({...entry,sample:{...entry.sample,edition:source.edition,
          ...(entry.sample.policy_version===4&&source.adaptiveEdition?{adaptive_edition:source.adaptiveEdition}:{})}});
      }
      await continuity.remember(user,active,verified);
    });
  }
  async function readForAssistant(user,connection) {
    return withTxnLock(async()=>{
      const permission=await grant(user,connection);
      const plan=await view(await current(user));
      if((await grant(user,connection)).revision!==permission.revision)fail('PLAN_ACCESS_REQUIRED',403);
      const waiting=await all('SELECT o.id,o.created_at'+validOffer+" AND o.kind='result' ORDER BY o.created_at DESC,o.id LIMIT 1",[user,now()]);
      return {plan,permission,journal:await journal(user),waiting:waiting[0]||null};
    });
  }
  async function ownerActive(user,expected){
    return withTxnLock(async()=>{
      const row=await current(user);
      guard(M.binding(expected),snapshot(row));
      if(!row)fail('PLAN_NOT_FOUND',404);
      return view(row);
    });
  }
  return {dashboard,ownerState,passed,facts,recipients,command,offer,readForAssistant,ownerActive,purgeExpired,recordSamples};
}

module.exports={createLearningPlans};
