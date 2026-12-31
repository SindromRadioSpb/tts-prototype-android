'use strict';
const fs=require('node:fs');
const path=require('node:path');
const sqlite=require('sqlite3');
const {dbRun,dbGet,dbAll}=require('../../db/newsRepo');
const {createLearningPlans}=require('../../assistant/learningPlans');
const {createStudyProfile}=require('../../assistant/studyProfile');
const {snapshot}=require('../../assistant/planModel');

const mig=f=>fs.readFileSync(path.join(__dirname,'../../migrations',f+'.sql'),'utf8');
const exec=(db,sql)=>new Promise((resolve,reject)=>db.exec(sql,e=>e?reject(e):resolve()));
const migrations=['020_identity','021_cloud_event_log','023_learner_artifacts','050_learner_artifact_meta','122_assistant_orders','153_my_library','123_assistant_oauth',
  '124_assistant_display_name','125_assistant_connection_scope','129_assistant_personal_atlases','130_assistant_receiver','143_assistant_study_access'];
const spec=(changes={})=>({goal:'Fixture goal',level:'alef_plus',target:'bet',minutes:30,weekdays:[1,3,5],start:'2026-12-23',
  topics:['work','reading'],preferences:'short answers',mode:'balanced',lessons:[1,2,3].map(n=>({
    title:'Step '+n,task:'Task '+n,skill:n===2?'reading':'speaking',source:'Material '+n,module:'Unit A',keywords:['Tag '+n]
  })),...changes});
const outcome=(changes={})=>({summary:'Observation',advice:'Recommendation',effort:'fit',outcome:'independent',minutes:21,
  mode:'balanced',revisit:['שלום'],...changes});
async function setup(t,{before=false,graph}={}){
  const db=new sqlite.Database(':memory:');
  t.after(()=>new Promise(r=>db.close(r)));
  await exec(db,'PRAGMA foreign_keys=ON;'+migrations.map(mig).join('\n'));
  await exec(db,"INSERT INTO users(id,role) VALUES ('ua','learner'),('ub','learner')");
  const run=(sql,args)=>dbRun(db,sql,args),get=(sql,args)=>dbGet(db,sql,args),all=(sql,args)=>dbAll(db,sql,args);
  for(const [uid,id,name,scope] of [['ua','a','ChatGPT','orders'],['ua','a2','ChatGPT','orders'],['ua','b','Claude','orders'],['ub','c','ChatGPT','orders'],['ua','e','Editor','editor']]){
    await run('INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,scope,created_at) VALUES(?,?,?,?,?,?)',
      [id,uid,id,name,scope,'2026-12-23T01:00:00Z']);
  }
  if(!before)await exec(db,mig('144_learning_plans')+mig('145_learning_plan_continuity')+mig('147_word_review')+mig('148_learning_journal')+mig('150_result_drafts_outlive_access'));
  let ms=Date.parse('2026-12-23T05:00:00Z'),cloud='cloud1';
  const now=()=>ms;
  const profile=createStudyProfile({db,now,currentGrant:async()=>cloud,graph});
  const access=async(connection='a',plan=true,opts={})=>{
    const user=connection==='c'?'ub':'ua';
    const seen=(await profile.settings(user)).connections.find(c=>c.id===connection);
    return profile.update(user,{connection,expected:seen?.expected,catalog:false,progress:false,words:false,...opts,plan});
  };
  const plans=createLearningPlans({db,now});
  const create=async (p=spec(),current=null,user='ua')=> (await plans.command(user,{action:'create',program:p,current})).plan;
  const load=async (user='ua')=>(await plans.dashboard(user)).plan;
  const finish=(v,r=outcome())=>plans.command('ua',{action:'finish',plan:snapshot(v),lesson_id:v.next.id,result:r});
  return {db,plans,profile,access,create,load,finish,get,run,all,now,advance:n=>ms+=n,cloud:v=>cloud=v,exec:sql=>exec(db,sql)};
}
module.exports={mig,setup,spec,outcome};
