'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const sqlite3=require('sqlite3'),Zip=require('adm-zip');
const {createPublicationRepo}=require('../db/publicationRepo');
const {createMediaQueue}=require('../mediaqueue/mediaQueueRepo');
const {createDailyPublisher}=require('../mediaqueue/dailyPublisher');
const {createMentorLibrary}=require('../mediaqueue/mentorLibrary');
const {createOrdersRepo}=require('../assistant/ordersRepo');
const {createOrderWork}=require('../assistant/orderWork');
const {buildMediaArchive}=require('../editor/mediaArchive');
const {sha, rank}=require('../mediaqueue/mentorCourse');
const {dbRun,dbGet}=require('../db/newsRepo');
const migrations=[20,56,57,58,63,67,68,69,78,95,99,100,101,102,103,105,112,114,122,123,124,125,130,132,133,134,135,136,137,138,139,153];
const name='sYd4zgR7f6w';
const editor={user_id:'owner',role:'editor',target:'editor:ed'};
const user={role:'user',user_id:'owner'};
const assistant={role:'assistant',user_id:'owner',target:'assistant:acn_test'};
const lesson={he_plain:'שלום עולם',he_niqqud:'שָׁלוֹם עוֹלָם',translit:'shalom olam',translit_ru:'шалом олам',ru:'Привет, мир',glosses:[{gloss:'привет'},{gloss:'мир'}]};
const segments=[{text:lesson.he_plain,start:0,end:3,words:[{word:'שלום',start:0,end:1},{word:'עולם',start:1,end:3}]}];
function sample(video_id=name,position=1,source={schema_version:1,segments},windows={}){
 const z=new Zip(),hash=sha(video_id),files={};
 for(const [name,val] of Object.entries({'raw/segments.json':source,'raw/windows.jsonl':windows,'review.json':{},'qc.json':{}})){
  const buf=Buffer.from(JSON.stringify(val));z.addFile(name,buf);files[name]={bytes:buf.length,sha256:sha(buf)};
 }
 z.addFile('manifest.json',Buffer.from(JSON.stringify({files,completed:true,segments:1,processing_profile:'windowed-review',status:'completed',archive_name:video_id+'_ASR.zip',
 effective_transcribe_options:{language:'he'},audio:{sha256:hash,container_duration_seconds:4,bytes:2000},pcm:{sample_rate:16000,duration_seconds:4,belongs_to_audio_sha256:hash}})));
 const bytes=z.toBuffer();
 return [{video_id,position,playlist_id:'PL1234567890',playlist:'Demo',title:'Test '+position,url:'https://www.youtube.com/watch?v='+video_id,duration_sec:4,sha256:sha(bytes)},bytes];
}
async function setup(t,fixtureVideo=name,clock=null,options={}){
 const db=new sqlite3.Database(':memory:'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-asr-plan-'));
 t.after(async()=>{await new Promise(r=>db.close(r));fs.rmSync(dir,{recursive:true,force:true});});
 const exec=s=>new Promise((resolve,reject)=>db.exec(s,e=>e?reject(e):resolve()));
 await exec('PRAGMA foreign_keys=ON');
 const root=path.join(__dirname,'..','migrations');
 for(const m of migrations) await exec(fs.readFileSync(path.join(root,fs.readdirSync(root).find(f=>f.startsWith(String(m).padStart(3,'0')+'_'))),'utf8'));
 await exec("INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner'),('other','learner','Learner')");
 await exec("INSERT INTO news_editors(editor_id,label,key_sha256,status,created_by,created_at) VALUES('ed','dot',lower(hex(zeroblob(32))),'ACTIVE','owner','2026')");
 await exec("INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,scope,created_at) VALUES('acn_test','owner','a1','Muse','orders','2026')");
 const ownerActor=async()=>({id:'owner',role:'owner'});
 const publication=createPublicationRepo({db,dataDir:dir}),queue=createMediaQueue({db,dataDir:dir,...options.queue});
 let lib, delivered=[];
 const publisher=createDailyPublisher({repo:publication,queue,ownerActor,mentor:()=>lib});
 const work=createOrderWork({repo:createOrdersRepo({db}),artifacts:{hasConsentVersioned:async()=>({ok:true}),put:async(u,via,data)=>{delivered.push({u,via,data});return {ok:true};}}});
 lib=createMentorLibrary({db,dataDir:dir,publication,queue,ownerActor,work,consent:async()=>true,
    ...(clock?{now:()=>clock.value}:{}),
    targetedEnabled:options.queue?.targetedEnabled,modelReviewEnabled:options.queue?.modelReviewEnabled,known:async()=>({manual:{'שלום#noun':'known','עולם#noun':'learning'}}),publish:publisher.publish});
 const token='lppl_'+'a'.repeat(64);
 await lib.link('owner',sha(token));
 const pc=await lib.device(token);
 const demo=options.demo||sample(fixtureVideo);
 const asset=options.noIngest?null:await lib.ingest(pc,...demo);
 return {lib,queue,pc,asset,token,demo,db,dir,delivered,publication,publisher};
}
async function submit(h,id,vid=name){
 const job=await h.queue.takeForDot(id,'ed');
 const {bytes}=await buildMediaArchive({job,segments:[{i:0,start_ms:0,end_ms:3000,text:lesson.he_plain}],
  audio:{sha256:sha(vid),bytes:2000,duration_ms:4000},rows:{0:lesson},title:vid,label:'editor',exportedAt:'2026-01-01T00:00:00Z'});
 return h.publisher.publish(id,'ed',bytes,null,job.editor_asr_binding);
}
test('uploaded ASR is inert, scoped and idempotent, including device revocation',async t=>{
 const {lib,queue,pc,asset,token,demo}=await setup(t);
 assert.equal(await queue.lease('worker'),null);assert.equal(await queue.nextForDot('ed'),null);
 assert.equal((await lib.ingest(pc,...demo)).asset_id,asset.asset_id);
 await assert.rejects(lib.ingest(pc,{...demo[0],sha256:'wrong'},demo[1]),{code:'MENTOR_BAD_ARCHIVE'});
 assert.equal((await lib.catalog(assistant)).length,0);
 assert.equal((await lib.catalog({role:'user',user_id:'other'})).length,0);
 await lib.grant('owner',[asset.asset_id],'assistant:*');
 assert.equal((await lib.catalog(assistant)).length,1);
 await assert.rejects(lib.preview(assistant,{audience:'public'}),{code:'MENTOR_PRIVATE_ONLY'});
 const plan=await lib.preview(assistant,{course:true});
 assert.equal(plan.rows[0].known_percent,50);assert.equal(plan.audience,'private');
 await assert.rejects(lib.start('other',plan.batch_id,true),{code:'MENTOR_NOT_FOUND'});
 await lib.revoke('owner',pc.device_id);
 await assert.rejects(lib.device(token),{code:'MENTOR_PAIR'});
});
test('personal timed lesson uses the learner library and has no public side effects',async t=>{
 const h=await setup(t),l=h.lib;
 const p=await l.preview(user,{target:'assistant:*'});
 assert.equal(p.audience,'private');
 await l.start('owner',p.batch_id);
 assert.equal(await h.queue.nextForDot('ed'),null);
 const {task}=await l.agent(assistant,'mentor_take_private',{});
 const a={task_id:task.task_id,lease_generation:task.lease_generation};
 await assert.rejects(l.agent(editor,'mentor_private_segments',a),{code:'MENTOR_NOT_FOUND'});
 const token=(await l.agent(assistant,'mentor_source',a)).url.split('/').at(-1);
 await assert.rejects(l.redeem(editor,token),{code:'MENTOR_NOT_FOUND'});
 assert.equal((await l.redeem(assistant,token)).video_id,name);
 await assert.rejects(l.redeem(assistant,token),{code:'MENTOR_NOT_FOUND'});
 const seg=await l.agent(assistant,'mentor_private_segments',a);assert.equal(seg.segments.length,1);
 await l.agent(assistant,'mentor_private_rows',{...a,from:0,rows:[lesson]});
 const delivered=await l.agent(assistant,'mentor_deliver_private',a);
 assert.ok(delivered.url,JSON.stringify(delivered));
 assert.equal((await l.agent(assistant,'mentor_deliver_private',a)).already,true);
 assert.equal(h.delivered.length,1);assert.equal(h.delivered[0].u,'owner');
 assert.equal(h.delivered[0].data.payload.texts[0].source_meta.source.audio.video.videoId,name);
 assert.equal((await h.publication.getPublicMediatheque()).items.length,0);
});
test('editor defaults to immediate public release in permanent collection and cannot take another editor assignment',async t=>{
 const h=await setup(t), l=h.lib;
 const p=await l.preview(user,{target:'editor:ed',new_collection:'Постоянная'});
 assert.equal(p.audience,'public');assert.equal(p.review,false);
 await assert.rejects(l.start('owner',p.batch_id,false),{code:'MENTOR_RIGHTS'});
 assert.equal((await l.start('owner',p.batch_id,true)).created,1);
 assert.equal((await l.start('owner',p.batch_id,true)).already,true);
 assert.equal(await h.queue.nextForDot('other'),null);
 const job=await h.queue.nextForDot('ed');
 await assert.rejects(h.queue.takeForDot(job.job_id,'other'),{code:'MEDIA_JOB_NOT_TAKEN'});
 const out=await submit(h,job.job_id);
 assert.equal(out.job.status,'published');
 const s=(await h.publication.getPublicMediatheque()).structure;
 assert.equal(s.collections.find(c=>c.id===p.create.id).items.length,1);
 assert.ok(!s.categories.find(c=>c.id==='m_daily_video')?.items.length);
 assert.ok((await l.receipts(h.pc,h.demo[0].playlist_id)).items[0].url);
});
test('manual approval stages exact bytes privately and never publishes on a stale approval',async t=>{
 const h=await setup(t),l=h.lib;
 const p=await l.preview(user,{review:true});
 await l.start('owner',p.batch_id,true);
 const j=await h.queue.nextForDot('ed');
 const pending=await submit(h,j.job_id);
 assert.equal(pending.pending_review,true);
 assert.equal((await h.publication.getPublicMediatheque()).items.length,0);
 const tid=(await l.detail('owner',p.batch_id)).tasks[0].task_id;
 const review=await l.review('owner',tid,'read');
 assert.equal(review.rows[0].ru,lesson.ru);
 await assert.rejects(l.review('other',tid,'approve',review.sha),{code:'MENTOR_DENIED'});
 await assert.rejects(l.review('owner',tid,'approve','bad'),{code:'MENTOR_STALE'});
 assert.ok((await l.review('owner',tid,'approve',review.sha,review.review_token)).url);
});
test('30-lesson course uses known words, keeps stable scores and filters repeated excerpts',()=>{
 const items=Array.from({length:37},(_,i)=>({asset_id:'a'+i,video_id:'v'+i,position:i,seconds:70,metrics:{words:20,wpm:100+i,unresolved:0},features:{words:[[i===11?'שלום':'חדש',20]],phrases:Array.from({length:8},(_,k)=>String((i===2?1:i)*100+k))}}));
 const out=rank(items,new Set(['שלום']),{course:true,count:30});
 assert.equal(out.rows.length,30);assert.equal(out.rows[0].asset_id,'a11');assert.equal(out.excluded[0].reason,'overlap');
 assert.ok(out.rows.every((x,i)=>!i||x.score>=out.rows[i-1].score));
});

test('reverse completion preserves the order in permanent collections, the daily sweep leaves them alone',async t=>{
 const h=await setup(t),l=h.lib;
 const alt='bbbbbbbbbbb';
 await l.ingest(h.pc,...sample(alt,2));
 const p=await l.preview(user,{new_collection:'Animated'});
 const two=await l.preview(user,{new_collection:'Duplicate'});
 await l.start('owner',p.batch_id,true);
 assert.equal((await l.start('owner',two.batch_id,true)).skipped,2);
 const tasks=(await l.detail('owner',p.batch_id)).tasks;
 const b=await submit(h,tasks[1].job_id,alt);
 const a=await submit(h,tasks[0].job_id);
 await h.publication.sweepMediathequeDaily({id:'owner',role:'owner'},{now:Date.now()+40*86400000});
 const structure=(await h.publication.getPublicMediatheque()).structure;
 const keys=structure.collections.find(c=>c.id===p.create.id).items;
 assert.equal(keys.length,2);assert.ok(keys[0].includes(a.material.workId));assert.ok(keys[1].includes(b.material.workId));
 const more=await l.preview(user,{new_collection:'Other links',reuse_public:true});
 await l.start('owner',more.batch_id,true);
 const all=await h.publication.getPublicMediatheque();
 assert.equal(all.items.length,2);assert.equal(all.structure.collections.length,2);
 assert.deepEqual(all.structure.collections[1].items,keys);
});
test('concurrent private assignments and an editor choosing private cannot acquire one another’s tasks',async t=>{
 const h=await setup(t),l=h.lib;
 await l.ingest(h.pc,...sample('bbbbbbbbbbb',2));
 const p=await l.preview(user,{target:'editor:*',audience:'private'});
 assert.equal(p.audience,'private');
 await l.start('owner',p.batch_id);
 const b={role:'editor',target:'editor:muse',user_id:'owner'};
 const jobs=await Promise.all([editor,b].map(a=>l.agent(a,'mentor_take_private',{})));
 assert.notEqual(jobs[0].task.task_id,jobs[1].task.task_id);
 await assert.rejects(l.agent(b,'mentor_private_segments',{task_id:jobs[0].task.task_id}),{code:'MENTOR_NOT_FOUND'});
 assert.equal(await h.queue.nextForDot('ed'),null);
});
test('browser handoff and device secret have different capabilities, revoked and unassigned reads fail closed',async t=>{
 const h=await setup(t),l=h.lib;
 const express=require('express'),app=express();
 app.use(express.json({limit:'256kb'}));
 const pass=(r,s,n)=>n();
 const {mountMentorRoutes}=require('../mediaqueue/mentorRoutes');
 mountMentorRoutes(app,{service:()=>l,requireUser:async(req,res)=>{if(!req.get('cookie')){res.status(401).json({ok:false});return null;}
 return {user:{id:req.get('cookie')==='o'?'owner':'other'}};},requireCsrf:(req,res)=>{if(req.get('x-lp-csrf')!=='ok'){res.status(403).end();return false;}return true;},
 editorAuth:()=>({resolve:async()=>null}),ownerActor:async()=>({id:'owner'}),limit:pass,uploadLimit:pass});
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url='http://127.0.0.1:'+server.address().port;
 const headers={cookie:'o',origin:url,'content-type':'application/json','x-lp-csrf':'ok'};
 const post=(p,h,data)=>fetch(url+'/api/mentor-archive/'+p,{method:'POST',headers:h,body:JSON.stringify(data)});
 const bearer={authorization:'Bearer '+h.token,'content-type':'application/json'};
 assert.equal((await post('start',bearer,{rights:true})).status,403);
 assert.equal((await post('pair',{...headers,origin:'https://example.org'},{})).status,403);
 assert.equal((await post('pair',{...headers,'x-lp-csrf':''},{})).status,403);
 const zip=await fetch(url+'/api/mentor-archive/zip/'+h.asset.asset_id,{headers:{cookie:'learner'}});
 assert.equal(zip.status,404);
 const newVideo=sample('ER9sX-k8lJo',2);
 const upload=await fetch(url+'/api/mentor-archive/device/archive',{method:'POST',headers:{...bearer,'content-type':'application/zip',
   'x-lp-archive':Buffer.from(JSON.stringify(newVideo[0])).toString('base64url')},body:newVideo[1]});
 assert.equal(upload.status,200);
 const data=await upload.json();
 const stage=await (await post('device/handoff',bearer,{ids:[data.asset_id],playlist_id:h.demo[0].playlist_id})).json();
 assert.ok(stage.batch_id);
 assert.equal((await post('start',headers,{batch_id:stage.batch_id,rights:true})).status,409);
 const account=await (await fetch(url+'/api/mentor-archive/library',{headers})).json();assert.equal(account.items.length,2);
 assert.equal(await h.queue.nextForDot('ed'),null);
});
test('a 100-video library stays inert and 30 selected lessons may be assigned without GPU work',async t=>{
 const h=await setup(t),l=h.lib;
 for(let i=2;i<=100;i++)await l.ingest(h.pc,...sample('v'+String(i).padStart(10,'0'),i));
 const p=await l.preview(user,{count:30,course:true,avoid_repeats:false});
 assert.equal(p.rows.length,30);assert.equal(p.rows[0].known_percent,50);
 assert.equal((await l.start('owner',p.batch_id,true)).created,30);
 assert.equal(await h.queue.lease('home-pc'),null);
 assert.equal((await h.queue.list()).length,30);
});

test('editor plans can be personalized only in the authenticated learner session',async t=>{
 const h=await setup(t),l=h.lib;
 await l.grant('owner',[h.asset.asset_id],'editor:ed');
 const plan=await l.agent(editor,'mentor_plan',{course:true,count:30});
 assert.equal(plan.total,1);assert.equal(plan.personalized,false);
 assert.equal(plan.audience,'public');assert.equal(plan.review,false);assert.equal(plan.candidates,undefined);
 const revised=await l.personalize('owner',plan.batch_id);
 assert.equal(revised.personalized,true);assert.equal(revised.rows[0].known_percent,50);
 assert.equal(revised.count,30);assert.equal(revised.assignee,'editor:ed');
 assert.equal(await h.queue.nextForDot('ed'),null);
});
test('personal and editor connectors expose scoped mentor tools, including personal-only audience enforcement',async t=>{
 const {lib,asset}=await setup(t);
 const app=require('express')(),origin=()=>base;
 const oauth={onRetire(){},async verifyBearer(req,{scope='orders'}={}){
   return req.get('authorization')==='Bearer '+scope?{connection_id:'acn_test',client_name:'dot',user_id:'owner',scope}:null;
 }};
 const mentor=()=>lib;
 require('../assistant/mcp').installAssistantMcp(app,{origin,oauth,mentor});
 require('../editor/routes').installEditorConnector(app,{origin,oauth,mentor,editorAuth:()=>({ensureConnectionEditor:async()=>({editor_id:'ed',label:'dot'})}),services:()=>({})});
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))});
 const base='http://127.0.0.1:'+server.address().port;t.after(()=>new Promise(resolve=>server.close(resolve)));
 async function rpc(target,scope,name,args={}){
   const res=await fetch(base+'/mcp/'+target,{method:'POST',headers:{authorization:'Bearer '+scope,accept:'application/json, text/event-stream','content-type':'application/json','mcp-protocol-version':'2025-11-25'},
     body:JSON.stringify({jsonrpc:'2.0',id:1,method:name?'tools/call':'tools/list',params:name?{name,arguments:args}:{}})});
   if(!res.ok)return res.status;
   const body=await res.text();
   return JSON.parse(body.startsWith('event:')?body.split(/\r?\n/).find(x=>x.startsWith('data:')).slice(5):body).result;
 }
 await lib.grant('owner',[asset.asset_id],'assistant:acn_test');
 assert.equal(await rpc('editor','orders'),401);
 const list=await rpc('assistant','orders');assert.ok(list.tools.some(x=>x.name==='mentor_plan'));
 assert.ok(!list.tools.some(x=>x.name==='media_publish'));
 const ordinary=await rpc('assistant','orders','mentor_plan',{audience:'public'});
 assert.equal(ordinary.structuredContent.error,'MENTOR_PRIVATE_ONLY');
 const personal=await rpc('assistant','orders','mentor_plan',{course:true});
 assert.equal(personal.structuredContent.audience,'private');
 assert.equal((await rpc('editor','editor','mentor_catalog')).structuredContent.total,0);
 await lib.grant('owner',[asset.asset_id],'editor:ed');
 assert.equal((await rpc('editor','editor','mentor_catalog')).structuredContent.total,1);
 assert.equal((await rpc('assistant','orders','mentor_catalog')).structuredContent.total,0);
 const ed=await rpc('editor','editor','mentor_plan');
 assert.equal(ed.structuredContent.audience,'public');
});

test('a nested category and collection are staged once, without changing the catalogue on preview or order',async t=>{
 const h=await setup(t),l=h.lib;
 await l.ingest(h.pc,...sample('bbbbbbbbbbb',2));
 const proposal=await l.preview(user,{new_category:'Мультфильмы',new_collection:'Губка Боб',target:'editor:ed'});
 const before=await h.publication.getPublicMediatheque();
 assert.equal(proposal.create.categoryId,proposal.createCategory.id);
 assert.equal(proposal.review,false);
 await l.start('owner',proposal.batch_id,true);
 assert.deepEqual((await h.publication.getPublicMediatheque()).structure,before.structure);
 const tasks=(await l.detail('owner',proposal.batch_id)).tasks;
 const b=await submit(h,tasks[1].job_id,'bbbbbbbbbbb');
 const a=await submit(h,tasks[0].job_id);
 const s=(await h.publication.getPublicMediatheque()).structure;
 assert.equal(s.categories.length,1);assert.equal(s.categories[0].title,'Мультфильмы');
 assert.equal(s.collections.length,1);assert.equal(s.collections[0].categoryId,s.categories[0].id);
 assert.ok(s.collections[0].items[0].includes(a.material.workId));
 assert.ok(s.collections[0].items[1].includes(b.material.workId));
 const opts=await l.options('owner');assert.equal(opts.collections[0].categoryId,s.categories[0].id);
 await assert.rejects(l.preview(user,{new_category:'  мультфильмы '}),{code:'MENTOR_CATEGORY_EXISTS'});
 await assert.rejects(l.preview(user,{category_id:s.categories[0].id,new_collection:'Губка Боб'}),{code:'MENTOR_COLLECTION_EXISTS'});
 const third='ccccccccccc';
 const asset=await l.ingest(h.pc,...sample(third,3));
 const existing=await l.preview(user,{ids:[asset.asset_id],collections:[s.collections[0].id],category_id:s.categories[0].id});
 assert.equal(existing.categoryTarget,null);
 await l.start('owner',existing.batch_id,true);
 await submit(h,(await l.detail('owner',existing.batch_id)).tasks[0].job_id,third);
 const after=(await h.publication.getPublicMediatheque()).structure;
 assert.equal(after.collections[0].items.length,3);assert.equal(after.categories[0].items.length,0);
 assert.equal(after.categories.length,1);
});
test('direct category placement remains permanent and withdrawal removes only the selected reference',async t=>{
 const h=await setup(t),l=h.lib;
 const p=await l.preview(user,{new_category:'C14',review:true});
 assert.equal(p.categoryTarget,p.createCategory.id);
 await l.start('owner',p.batch_id,true);
 const job=await h.queue.nextForDot('ed');
 await submit(h,job.job_id);
 assert.equal((await h.publication.getPublicMediatheque()).structure.categories.length,0);
 const tid=(await l.detail('owner',p.batch_id)).tasks[0].task_id;
 const check=await l.review('owner',tid,'read');
 await l.review('owner',tid,'approve',check.sha,check.review_token);
 const second='bbbbbbbbbbb', a=await l.ingest(h.pc,...sample(second,2));
 const p2=await l.preview(user,{category_id:p.categoryTarget,ids:[a.asset_id]});
 await l.start('owner',p2.batch_id,true);
 const j2=await h.queue.nextForDot('ed');await submit(h,j2.job_id,second);
 const s=(await h.publication.getPublicMediatheque()).structure;
 assert.equal(s.categories.length,1);assert.equal(s.categories[0].items.length,2);
 await h.publisher.withdraw(j2.job_id);
 assert.deepEqual((await h.publication.getPublicMediatheque()).structure.categories[0].items,[s.categories[0].items[0]]);
 const privatePlan=await l.preview(user,{target:'assistant:*',new_category:'Private',new_collection:'Not public'});
 assert.equal(privatePlan.createCategory,null);assert.equal(privatePlan.create,null);assert.equal(privatePlan.categoryTarget,null);
 await assert.rejects(l.preview(user,{category_id:'m_daily_video'}),{code:'MENTOR_CATEGORY'});
 await assert.rejects(l.preview(user,{parent_category_id:'missing',new_category:'Bad'}),{code:'MENTOR_CATEGORY'});
});

test('ASR reader normalizes both formats and rejects invalid sources explicitly',()=>{
 const {validatedSegments,readSource}=require('../mediaqueue/asrEvidence');
 const {project}=require('../mediaqueue/translationReview');
 for (const val of [segments,{segments}]){
  assert.deepEqual(readSource(sample(name,1,val)[1]).segments,segments);
  assert.deepEqual(validatedSegments(val),segments);
 }
 for (const bad of [null,{},[],{segments:[]},{segments:'bad'},[null],[{start:0,end:2}],[{text:'test',start:1,end:0}],[{text:'test',start:-1,end:1}],[{text:'test',start:'0',end:1}]]){
  assert.throws(()=>readSource(sample(name,1,bad)[1]),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE',status:409});
  assert.throws(()=>project({library:{texts:[{rows:[{}]}]}},bad),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE'});
 }
});
test('a restored line must match text and time in a decoded window of the original archive',async t=>{
 const h=await setup(t), vid='v9999999999';
 const rec={start:3.2,end:3.9,text:lesson.he_plain,words:[{word:'שלום',start:3.2,end:3.5},{word:'עולם',start:3.5,end:3.9}]};
 const win={status:'decoded',window_index:1,selected_by_vad:true,context_start_sample:48000,
  context_end_sample:64000,absolute_offset_seconds:3,model_segments_absolute:[rec],
  model_segments_local:[{...rec,start:.2,end:.9,words:[{word:'שלום',start:.2,end:.5},{word:'עולם',start:.5,end:.9}]}]};
 const [meta,asr]=sample(vid,2,{segments},win), uploaded=await h.lib.ingest(h.pc,meta,asr);
 const p=await h.lib.preview(user,{ids:[uploaded.asset_id],new_category:'Demo',new_collection:'Test'});
 await h.lib.start('owner',p.batch_id,true);
 const j=await h.queue.nextForDot('ed');
 const job=await h.queue.takeForDot(j.job_id,'ed');
 const build=async (start_ms=3200,row=lesson,jobUrl=job.url)=>(await buildMediaArchive({job:{...job,url:jobUrl},segments:[
   {i:0,start_ms:0,end_ms:3000,text:lesson.he_plain},{i:1,start_ms,end_ms:3900,text:rec.text}],
   audio:{sha256:sha(vid),bytes:2000,duration_ms:4000},rows:{0:lesson,1:row},exportedAt:'2026-01-01T00:00:00Z'})).bytes;
 const attempt=buf=>h.publisher.publish(job.job_id,'ed',buf,null,job.editor_asr_binding);
 await assert.rejects(attempt(await build(3199)),{code:'MATERIAL_MENTOR_INCOMPLETE',status:409});
 await assert.rejects(attempt(await build(3200,{...lesson,he_plain:'בוקר טוב',he_niqqud:'בֹּקֶר טוֹב'})),{code:'MATERIAL_MENTOR_INCOMPLETE'});
 await assert.rejects(attempt(await build(3200,lesson,'https://www.youtube.com/watch?v='+name)),{code:'MATERIAL_SOURCE_MISMATCH'});
 assert.equal((await h.queue.get(job.job_id)).upload_count,0);
 const ok=await attempt(await build());
 assert.equal(ok.job.status,'published');
 const snap=(await h.publication.getPublicWork(ok.material.slug,ok.material.workId)).item.snapshot;
 const {project}=require('../mediaqueue/translationReview'),{readSource}=require('../mediaqueue/asrEvidence');
 const restored=project(snap,readSource(asr)).rows[1].raw;
 assert.equal(restored.length,1);assert.equal(restored[0].origin,'raw/windows.jsonl');
 assert.equal(restored[0].window_index,1);assert.equal(restored[0].start,3200);
 for(const invalid of [{...win,status:'skipped_review_pending'},{...win,absolute_offset_seconds:2},
    {...win,model_segments_local:[{...win.model_segments_local[0],start:.5}]},{...win,selected_by_vad:false}]) {
   assert.deepEqual(project(snap,readSource(sample(vid,2,{segments},invalid)[1])).rows[1].raw,[]);
 }
 const layer=snap.library.texts[0].source_meta.word_timing;
 assert.deepEqual(require('../public/js/row-word-timing').wordsFor(layer,1,['שלום','עולם']),[[3200,3500],[3500,3900]]);
});

// Optional operator replay: use only local copies in a disposable DB. No network
// except loopback, no service credentials or personal fixtures in source control.
if(process.env.LP_MENTOR_REPLAY_DIR) test('replay two real Playlists uploads in reverse order and retry each unchanged ZIP',async t=>{
 const root=process.env.LP_MENTOR_REPLAY_DIR,h=await setup(t);
 const pairs=fs.readdirSync(root).filter(x=>/^mj_[a-f0-9]{16}$/.test(x)).map(dir=>{
   const read=f=>fs.readFileSync(path.join(root,dir,f));
   const j=JSON.parse(read('job.json')),asr=read('asr.zip'),lessonBytes=read('lesson.learning.zip');
   assert.equal(j.job_id,dir);assert.equal(sha(asr),j.asr_zip_sha256);
   return {j,asr,lessonBytes};
 }).sort((a,b)=>a.j.mentor.ordinal-b.j.mentor.ordinal);
 assert.equal(pairs.length,2);
 const cfg=pairs[0].j.mentor;
 const {createTranslationReview}=require('../mediaqueue/translationReview');
 const review=createTranslationReview({db:h.db,repo:h.publication,queue:h.queue});
 const express=require('express'), app=express();
 const {mountMediaQueueRoutes}=require('../mediaqueue/mediaQueueRoutes');
 mountMediaQueueRoutes(app,{queue:h.queue,resolveUser:async()=>null,editorAuth:{resolve:async()=>({editor_id:'ed',id:'editor:ed',via:'bearer'})},dailyPublisher:h.publisher});
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const at=new Date().toISOString();
 await dbRun(h.db,"INSERT INTO mentor_batches VALUES(?,'owner','active','{}',?,?)",[cfg.batch_id,at,at]);
 fs.mkdirSync(path.join(h.dir,'media-queue','asr'),{recursive:true});
 for(const {j,asr} of pairs) {
   const c=j.mentor;
   assert.equal(c.batch_id,cfg.batch_id);
   const asset=await h.lib.ingest(h.pc,{playlist_id:'PL1234567890',position:c.position,video_id:j.video_id,title:j.title,url:j.url,sha256:sha(asr),duration_sec:j.duration_sec},asr);
   fs.writeFileSync(path.join(h.dir,'media-queue','asr',sha(asr)+'.zip'),asr);
   await dbRun(h.db,"INSERT INTO media_jobs(job_id,video_id,url,source,priority,status,created_at,updated_at,title,channel_title,duration_sec,asr_zip_sha256,mentor_json,dot_editor_id,dot_lease_until) VALUES(?,?,?,'owner',100,'dot_taken',?,?,?,?,?,?,?,'ed',?)",
       [j.job_id,j.video_id,j.url,at,at,j.title,j.channel_title,j.duration_sec,sha(asr),JSON.stringify({...c,assignee:'editor:ed'}),new Date(Date.now()+600000).toISOString()]);
   await dbRun(h.db,"INSERT INTO mentor_tasks(task_id,user_id,batch_id,asset_id,ordinal,audience,assignee,job_id,status,updated_at) VALUES(?,'owner',?,?,?,'public','editor:ed',?,'waiting',?)",
       [c.task_id,c.batch_id,asset.asset_id,c.ordinal,j.job_id,at]);
 }
 let restored=0,rows=0,glosses=0,mwe=0;
 const order=[];
 for(const {j,lessonBytes} of [...pairs].reverse()){
   const send=async()=>{
     const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/media-queue/editor/jobs/'+j.job_id+'/archive',
       {method:'POST',headers:{'content-type':'application/zip'},body:lessonBytes});
     const out=await response.json();
     assert.equal(response.status,200,JSON.stringify({error:out.error,detail:out.detail}));return out;
   };
   const sent=await send(),again=await send();
   assert.equal(again.material.workId,sent.material.workId);
   assert.equal(again.job.upload_count,1);
   const {slug,workId}=sent.material;
   order.unshift(workId);
   const {item}=await h.publication.getPublicWork(slug,workId);
   const text=item.snapshot.library.texts[0],clock=text.source_meta.source.audio;
   const viewed=await review.inspectPublished(j.job_id);
   const wordLayer=text.source_meta.word_timing;
   assert.equal(clock.video.videoId,j.video_id);
   assert.equal(viewed.rows.length,text.rows.length);
   assert.equal(viewed.rows.filter(r=>!r.raw.length||!(r.end_ms>r.start_ms)).length,0);
   const sources=require('../mediaqueue/asrEvidence').readSource(pairs.find(p=>p.j===j).asr);
   const timed=require('../editor/mediaJob').asrWordsFromZip(pairs.find(p=>p.j===j).asr);
   const timing=require('../public/js/row-word-timing');
   for(const row of viewed.rows) {
     const hit=sources.windowFor(row.start_ms,row.end_ms,row.he);
     if(row.raw.some(x=>x.origin==='raw/windows.jsonl')){restored++;assert.ok(hit);}
     rows++;glosses+=row.glosses.length;mwe+=row.mwe.length;
     const words=require('../publication/materialArchive').rowTimingWords(text.rows[row.order_index]);
     const pairsMs=timing.wordsFor(wordLayer,row.order_index,words);
     if(pairsMs)for(const [s,e] of pairsMs) assert.ok(timed.concat(hit?.words||[]).some(w=>Math.round(w.s/10)*10===s&&Math.round(w.e/10)*10===e),'word lacks real ASR timing');
     else assert.ok(clock.timing.entries.some(e=>e.o===row.order_index),'line timing missing');
   }
   console.log(j.job_id,JSON.stringify({http:200,repeat:200,rows:text.rows.length,wordsOnRows:wordLayer?.rows.length||0,wordRows:wordLayer?.rows.map(r=>r.o),video:j.video_id}));
 }
 const pub=await h.publication.getPublicMediatheque();
 assert.equal(pub.items.length,2);assert.equal(pub.structure.categories.length,1);assert.equal(pub.structure.collections.length,1);
 assert.equal(pub.structure.categories[0].title,cfg.createCategory.title);
 const coll=pub.structure.collections[0];
 assert.equal(coll.title,cfg.create.title);assert.equal(coll.categoryId,cfg.createCategory.id);
 assert.equal(coll.items.length,2);assert.ok(order.every((workId,i)=>coll.items[i].includes(workId)));
 console.log({category:cfg.createCategory.title,collection:cfg.create.title,rows,glosses,mwe,restored});
 assert.deepEqual({rows,glosses,mwe,restored},{rows:21,glosses:115,mwe:32,restored:1});
});

// ASR repair uses the same exact owner/video/audio as the first Playlists archive.
const repairVideo='RprTest0001';
const captionFixtureSha=sha('synthetic ready Hebrew caption file');
function repairedSample(videoId,source){
 const [,raw]=sample(videoId,1,source);
 const z=new Zip(raw),m=JSON.parse(z.readAsText('manifest.json'));
 const audio=sha(videoId);
 const extras={
   'raw/segments.jsonl':source.segments.map(x=>JSON.stringify(x)).join('\n')+'\n',
   'transcript.srt':'1\n00:00:00,000 --> 00:00:03,000\n'+source.segments[0].text+'\n',
   'review.json':JSON.stringify({preflight_v1:{schema_version:1,status:'ready',source_audio_sha256:audio,
     caption_language:'iw-orig',caption_sha256:captionFixtureSha,caption_url:'https://www.youtube.com/watch?v='+videoId,
     human_audio_verified:false,unresolved_issue_indices:[],canonical_rows:source.segments.length}})
 };
 for(const [n,text] of Object.entries(extras)){
   const bytes=Buffer.from(text);
   if(z.getEntry(n))z.updateFile(n,bytes);else z.addFile(n,bytes);
   m.files[n]={bytes:bytes.length,sha256:sha(bytes)};
 }
 z.updateFile('manifest.json',Buffer.from(JSON.stringify(m)));
 return [m,z.toBuffer()];
}
const repairKey=n=>'repair-test-request-'+n;
async function repairSetup(t, opts={}) {
 const h=await setup(t,repairVideo), plan=await h.lib.preview(user,{audience:'public',target:'editor:*',...opts});
 await h.lib.start('owner',plan.batch_id,true);
 const job=await h.queue.nextForDot('ed');
 assert.ok(job?.mentor?.task_id);
 const src=(text,start=0,end=3)=>({schema_version:1,segments:[{text,start,end,words:[]}]});
 return {...h,job,src};
}
const codeError=code=>({code});
const attestation=b=>Buffer.from(JSON.stringify({version:1,status:'ready',video_id:repairVideo,unresolved:0,
 zip_sha256:sha(b),audio_sha256:sha(repairVideo),captions:'iw-orig',captions_sha256:captionFixtureSha})).toString('base64url');
const ownerToken=async(h,key)=>(await h.queue.repair.preview(h.job.job_id,key,'owner')).owner_token;
async function stageRepair(h,key,bytes) {
 const made=await h.queue.repair.create(h.job.job_id,'owner',{request_id:key,expected_asr_sha256:h.job.asr_zip_sha256,reason:'Missing speech'});
 assert.equal(made.status,'requested');
 const claim=await h.queue.repair.claim(h.job.job_id,key,'relay-a');
 assert.equal(claim.status,'requested');
 await assert.rejects(h.queue.repair.stage(h.job.job_id,key,'relay-b',claim.worker_generation,bytes,attestation(bytes)),codeError('MEDIA_ASR_REPAIR_LEASE'));
 await h.queue.repair.stage(h.job.job_id,key,'relay-a',claim.worker_generation,bytes,attestation(bytes));
 return h.queue.repair.preview(h.job.job_id,key,'owner');
}
test('ASR repair is explicit, leaves original immutable, and rejects the stale same-editor workspace/ticket',async t=>{
 const h=await repairSetup(t),jid=h.job.job_id,tid=h.job.mentor.task_id;
 const key=repairKey(1);
 const old=await h.queue.takeForDot(jid,'ed');
 const issued=await h.lib.agent(editor,'mentor_source',{task_id:tid,lease_generation:old.editor_asr_binding.generation});
 const staleToken=issued.url.split('/').at(-1);
 await assert.rejects(h.queue.repair.create(jid,'owner',{request_id:key,expected_asr_sha256:old.asr_zip_sha256,reason:'Missing speech'}),codeError('MEDIA_ASR_REPAIR_STALE'));
 await h.queue.dotFail(jid,'ed',{reason:'repairable',source:old.editor_asr_binding});
 const [,candidate]=repairedSample(repairVideo,h.src('שלום מחדש'));
 const staged=await stageRepair(h,key,candidate);
 assert.equal(staged.new_asr_sha256,sha(candidate));
 assert.equal((await h.queue.get(jid)).asr_zip_sha256,old.asr_zip_sha256);
 await assert.rejects(h.queue.repair.confirm(jid,key,'other',{expected_asr_sha256:old.asr_zip_sha256,candidate_asr_sha256:sha(candidate)}),codeError('MEDIA_ASR_REPAIR_NOT_FOUND'));
 const approval={owner_token:staged.owner_token,expected_asr_sha256:old.asr_zip_sha256,candidate_asr_sha256:sha(candidate)};
 const receipts=await Promise.all([h.queue.repair.confirm(jid,key,'owner',approval),h.queue.repair.confirm(jid,key,'owner',approval)]);
 assert.equal(receipts.filter(r=>!r.repeat).length,1);
 assert.equal((await h.queue.get(jid)).status,'asr_ready');
 assert.deepEqual(await fs.promises.readFile(await h.queue.asrZipPath(jid)),candidate);
 assert.deepEqual(await fs.promises.readFile(path.join(path.dirname(await h.queue.asrZipPath(jid)),old.asr_zip_sha256+'.zip')),h.demo[1]);
 assert.deepEqual((await h.lib.download('owner',h.asset.asset_id)).archive,h.demo[1]);
 const one=await h.queue.takeForDot(jid,'ed');
 await assert.rejects(h.lib.redeem(editor,staleToken),codeError('MENTOR_STALE'));
 const fresh=(await h.lib.agent(editor,'mentor_source',{task_id:tid})).url.split('/').at(-1);
 const result=await h.lib.redeem(editor,fresh);
 assert.deepEqual(result.archive,candidate);
 assert.deepEqual(result.editor_asr_binding,one.editor_asr_binding);
 const two=await h.queue.takeForDot(jid,'ed');
 assert.notEqual(one.editor_asr_binding.generation,two.editor_asr_binding.generation);
 await assert.rejects(h.queue.beginPublish(jid,'ed',sha('learning zip'),one.editor_asr_binding),codeError('MEDIA_ASR_REPAIR_EDITOR_STALE'));
 await assert.rejects(h.queue.beginPublish(jid,'ed',sha('learning zip')),codeError('MEDIA_ASR_REPAIR_EDITOR_STALE'));
 await h.queue.renewForDot(jid,'ed',two.editor_asr_binding);
 await h.queue.beginPublish(jid,'ed',sha('learning zip'),two.editor_asr_binding);
 await h.queue.markPublished(jid,{slug:'media-test',workId:'work-test'},h.db,two.editor_asr_binding);
 assert.equal((await h.queue.get(jid)).status,'published');
 await assert.rejects(h.queue.repair.create(jid,'owner',{request_id:repairKey(2),expected_asr_sha256:sha(candidate),reason:'Missing speech'}),codeError('MEDIA_ASR_REPAIR_STALE'));
 assert.equal((await dbGet(h.db,'SELECT COUNT(*) n FROM media_jobs')).n,1);
 assert.equal((await dbGet(h.db,'SELECT COUNT(*) n FROM mentor_assets')).n,1);
});
test('wrong source, stale candidate, partial publisher and competing take never alter the active ASR',async t=>{
 const h=await repairSetup(t),jid=h.job.job_id, asr=h.job.asr_zip_sha256,key=repairKey(3);
 await assert.rejects(h.queue.repair.create(jid,'other',{request_id:key,expected_asr_sha256:asr,reason:'Missing speech'}),codeError('MEDIA_ASR_REPAIR_NOT_FOUND'));
 await h.queue.repair.create(jid,'owner',{request_id:key,expected_asr_sha256:asr,reason:'Missing speech'});
 await assert.rejects(h.queue.repair.create(jid,'owner',{request_id:repairKey(4),expected_asr_sha256:asr,reason:'Missing speech'}),codeError('MEDIA_ASR_REPAIR_BUSY'));
 const c=await h.queue.repair.claim(jid,key,'relay-a');
 assert.equal((await h.queue.repair.claim(jid,key,'relay-a')).worker_generation,c.worker_generation);
 await assert.rejects(h.queue.repair.claim(jid,key,'relay-b'),codeError('MEDIA_ASR_REPAIR_BUSY'));
 const [,other]=repairedSample('RprTest0002',h.src('שלום חדש'));
 await assert.rejects(h.queue.repair.stage(jid,key,'relay-a',c.worker_generation,other,attestation(other)),codeError('MENTOR_BAD_ARCHIVE'));
 // Valid file structure, requested URL identity, and changed audio hash: reject the stronger audio binding.
 const z=new Zip(other),m=JSON.parse(z.readAsText('manifest.json'));
 m.archive_name=repairVideo+'_ASR.zip';z.updateFile('manifest.json',Buffer.from(JSON.stringify(m)));
 const altered=z.toBuffer();
 await assert.rejects(h.queue.repair.stage(jid,key,'relay-a',c.worker_generation,altered,attestation(altered)),codeError('MEDIA_ASR_REPAIR_SOURCE'));
 const [,candidate]=repairedSample(repairVideo,h.src('שלום חדש'));
 const out=await h.queue.repair.stage(jid,key,'relay-a',c.worker_generation,candidate,attestation(candidate));
 assert.equal(out.status,'staged');
 const input={owner_token:await ownerToken(h,key),expected_asr_sha256:asr,candidate_asr_sha256:sha(candidate)};
 await assert.rejects(h.queue.repair.confirm(jid,key,'owner',{...input,candidate_asr_sha256:sha('wrong')}),codeError('MEDIA_ASR_REPAIR_STALE'));
 // A real already-started editor can win before confirmation; repair never cancels or replaces it.
 const taken=await h.queue.takeForDot(jid,'ed');
 await assert.rejects(h.queue.repair.confirm(jid,key,'owner',input),codeError('MEDIA_ASR_REPAIR_STALE'));
 await h.queue.beginPublish(jid,'ed',sha('different pending learning zip'),taken.editor_asr_binding);
 await h.queue.publishFailed(jid,'MEDIA_PUBLISH_RETRY',null,taken.editor_asr_binding);
 await h.queue.dotFail(jid,'ed',{reason:'returned with prior publication attempt',source:taken.editor_asr_binding});
 await assert.rejects(h.queue.repair.confirm(jid,key,'owner',input),codeError('MEDIA_ASR_REPAIR_STALE'));
 assert.equal((await h.queue.get(jid)).asr_zip_sha256,asr);
 assert.equal((await h.queue.repair.cancel(jid,key,'owner',{owner_token:await ownerToken(h,key)})).status,'cancelled');
});
test('commit/take race never changes the source under a winning editor lease',async t=>{
 const h=await repairSetup(t),jid=h.job.job_id,key=repairKey(5),asr=h.job.asr_zip_sha256;
 const [,candidate]=repairedSample(repairVideo,h.src('שלום מתוקן'));
 await stageRepair(h,key,candidate);
 const [commit,take]=await Promise.allSettled([
   h.queue.repair.confirm(jid,key,'owner',{owner_token:await ownerToken(h,key),expected_asr_sha256:asr,candidate_asr_sha256:sha(candidate)}),
   h.queue.takeForDot(jid,'ed')
 ]);
 const j=await h.queue.get(jid);
 assert.ok(commit.status==='fulfilled'||take.status==='fulfilled');
 if(take.status==='fulfilled') assert.equal(take.value.asr_zip_sha256,j.asr_zip_sha256);
 if(commit.status==='fulfilled') assert.equal(j.asr_zip_sha256,sha(candidate));
 else assert.equal(j.asr_zip_sha256,asr);
});

for (const review of [false,true]) test('repaired publication resumes the exact interrupted archive; review='+review,async t=>{
 const h=await repairSetup(t,{review}),jid=h.job.job_id,key=repairKey(6),oldAsr=h.job.asr_zip_sha256;
 const [,candidate]=repairedSample(repairVideo,h.src('שלום עולם מחדש'));
 await stageRepair(h,key,candidate);
 await h.queue.repair.confirm(jid,key,'owner',{owner_token:await ownerToken(h,key),expected_asr_sha256:oldAsr,candidate_asr_sha256:sha(candidate)});
 const j=await h.queue.takeForDot(jid,'ed'),source=j.editor_asr_binding;
 const archive=(source,headline,rawText='שלום עולם מחדש')=>buildMediaArchive({
   job:{...j,editor_asr_binding:source},segments:[{i:0,start_ms:0,end_ms:3000,text:rawText}],
   audio:{sha256:sha(repairVideo),bytes:2000,duration_ms:4000},rows:{0:lesson},title:headline,label:'editor',exportedAt:'2026-01-01T00:00:00Z'
 });
 const stale=await archive({...source,asrSha:oldAsr},'Old'),valid=await archive(source,'New'),fake=await archive(source,'Untrusted raw','טקסט שונה');
 await assert.rejects(h.publisher.publish(jid,'ed',stale.bytes,null,source),{code:'MATERIAL_ASR_REVISION_MISMATCH'});
 await assert.rejects(h.publisher.publish(jid,'ed',fake.bytes,null,source),{code:'MATERIAL_ASR_REVISION_MISMATCH'});
 let approved;
 if(review) {
   assert.equal((await h.publisher.publish(jid,'ed',valid.bytes,null,source)).pending_review,true);
   approved=await h.lib.review('owner',h.job.mentor.task_id,'read');
   assert.equal(approved.sha,sha(valid.bytes));
   await assert.rejects(h.queue.repair.recovery(jid,'owner',{expected_asr_sha256:source.asrSha,expected_archive_sha256:approved.sha}),{code:'MEDIA_ASR_REPAIR_STALE'});
 }
 const daily=h.publication.publishMediathequeDailyAddition,mentor=h.publication.publishMentorAddition;
 let failOnce=true;
 const wrap=fn=>(...args)=>{if(failOnce){failOnce=false;throw new Error('test interruption after corpus publish');}return fn(...args);};
 h.publication.publishMediathequeDailyAddition=wrap(daily);
 h.publication.publishMentorAddition=wrap(mentor);
 const record=h.queue.publishFailed;
 if(!review) h.queue.publishFailed=async()=>{throw new Error('test interrupted before writing failure status');};
 await assert.rejects(review
   ? h.lib.review('owner',h.job.mentor.task_id,'approve',approved.sha,approved.review_token)
   : h.publisher.publish(jid,'ed',valid.bytes,null,source),{code:'MEDIA_PUBLISH_RETRY'});
 h.queue.publishFailed=record;
 assert.equal((await h.queue.get(jid)).status,'publishing');
 assert.equal(await h.queue.nextForDot('ed'),null);
 await assert.rejects(h.publisher.publish(jid,'ed',valid.bytes,null,{...source,generation:'wrong'}),{code:'MEDIA_ASR_REPAIR_EDITOR_STALE'});
 const different=await archive(source,'Different');
 await assert.rejects(h.publisher.publish(jid,'ed',different.bytes,null,source),{code:review?'MENTOR_STALE':'MEDIA_JOB_STATE'});
 const recoveryInput={expected_asr_sha256:source.asrSha,expected_archive_sha256:sha(valid.bytes)};
 await assert.rejects(h.queue.repair.recovery(jid,'other',recoveryInput),{code:'MEDIA_ASR_REPAIR_NOT_FOUND'});
 await assert.rejects(h.queue.repair.recovery(jid,'owner',{...recoveryInput,expected_archive_sha256:sha(different.bytes)}),{code:'MEDIA_ASR_REPAIR_STALE'});
 const saved=await h.queue.repair.recovery(jid,'owner',recoveryInput);
 assert.deepEqual(saved.bytes,valid.bytes);
 if(review){
   const tid=h.job.mentor.task_id;
   await dbRun(h.db,'UPDATE mentor_tasks SET asr_approved_generation=? WHERE task_id=?',['other-generation',tid]);
   await assert.rejects(h.publisher.publish(jid,saved.editorId,saved.bytes,null,saved.source),{code:'MENTOR_STALE'});
   await dbRun(h.db,'UPDATE mentor_tasks SET asr_approved_generation=? WHERE task_id=?',[saved.source.generation,tid]);
 }
 const complete=await h.publisher.publish(jid,saved.editorId,saved.bytes,null,saved.source);
 assert.equal(complete.job.status,'published');
 if(review){
   const finalized=await dbGet(h.db,'SELECT review_zip,asr_review_token,asr_approved_generation FROM mentor_tasks WHERE task_id=?',[h.job.mentor.task_id]);
   assert.deepEqual(finalized,{review_zip:null,asr_review_token:null,asr_approved_generation:null});
 }
 assert.equal((await h.publication.getPublicMediatheque()).items.length,1);
 const replay=await h.publisher.publish(jid,'ed',valid.bytes,null,source);
 assert.equal(replay.repeat,true);
 assert.equal(replay.material.workId,complete.material.workId);
});

test('repaired owner review requires its exact issuance even when the same learning bytes reappear',async t=>{
 const h=await repairSetup(t,{review:true}),jid=h.job.job_id,tid=h.job.mentor.task_id,key=repairKey(7);
 const [,candidate]=repairedSample(repairVideo,h.src('שלום עולם מחדש'));
 await stageRepair(h,key,candidate);
 await h.queue.repair.confirm(jid,key,'owner',{owner_token:await ownerToken(h,key),expected_asr_sha256:h.job.asr_zip_sha256,candidate_asr_sha256:sha(candidate)});
 const one=await h.queue.takeForDot(jid,'ed');
 const {bytes}=await buildMediaArchive({
   job:one,segments:[{i:0,start_ms:0,end_ms:3000,text:'שלום עולם מחדש'}],
   audio:{sha256:sha(repairVideo),bytes:2000,duration_ms:4000},rows:{0:lesson},title:'Review issuance',label:'editor',exportedAt:'2026-01-01T00:00:00Z'
 });
 assert.ok((await h.publisher.publish(jid,'ed',bytes,null,one.editor_asr_binding)).pending_review);
 const first=await h.lib.review('owner',tid,'read');
 assert.ok(first.review_token);
 assert.ok((await h.lib.review('owner',tid,'return',first.sha,first.review_token)).returned);
 const two=await h.queue.takeForDot(jid,'ed');
 assert.ok((await h.publisher.publish(jid,'ed',bytes,null,two.editor_asr_binding)).pending_review);
 const second=await h.lib.review('owner',tid,'read');
 assert.equal(first.sha,second.sha);
 assert.notEqual(first.review_token,second.review_token);
 for(const action of ['return','approve']){
   await assert.rejects(h.lib.review('owner',tid,action,first.sha),{code:'MENTOR_STALE'});
   await assert.rejects(h.lib.review('owner',tid,action,first.sha,first.review_token),{code:'MENTOR_STALE'});
 }
 assert.ok((await h.lib.review('owner',tid,'approve',second.sha,second.review_token)).url);
 assert.equal((await h.queue.get(jid)).status,'published');
});

test('expired relay generation and tampered staged bytes cannot commit a repair',async t=>{
 const h=await repairSetup(t),jid=h.job.job_id,asr=h.job.asr_zip_sha256,key=repairKey(8);
 const [,candidate]=repairedSample(repairVideo,h.src('שלום נשמר'));
 await h.queue.repair.create(jid,'owner',{request_id:key,expected_asr_sha256:asr,reason:'Missing speech'});
 const first=await h.queue.repair.claim(jid,key,'relay-a');
 await dbRun(h.db,"UPDATE media_asr_repairs SET worker_until='2000-01-01T00:00:00.000Z' WHERE request_id=?",[key]);
 const second=await h.queue.repair.claim(jid,key,'relay-a');
 assert.notEqual(first.worker_generation,second.worker_generation);
 await assert.rejects(h.queue.repair.stage(jid,key,'relay-a',first.worker_generation,candidate,attestation(candidate)),{code:'MEDIA_ASR_REPAIR_LEASE'});
 await h.queue.repair.stage(jid,key,'relay-a',second.worker_generation,candidate,attestation(candidate));
 const pending=path.join(path.dirname(await h.queue.asrZipPath(jid)),sha(candidate)+'.zip');
 await fs.promises.writeFile(pending,Buffer.from('tampered test fixture'));
 await assert.rejects(h.queue.repair.confirm(jid,key,'owner',{owner_token:await ownerToken(h,key),expected_asr_sha256:asr,candidate_asr_sha256:sha(candidate)}),{code:'MEDIA_ASR_REPAIR_STORAGE'});
 assert.equal((await h.queue.get(jid)).asr_zip_sha256,asr);
 assert.deepEqual(await fs.promises.readFile(await h.queue.asrZipPath(jid)),h.demo[1]);
});

test('the owner confirms or cancels only the visible request generation; staged metadata never contains raw bytes',async t=>{
 const h=await repairSetup(t),jid=h.job.job_id,key=repairKey(9),asr=h.job.asr_zip_sha256;
 const screen=await h.queue.repair.describe(jid,'owner');
 assert.equal(screen.current_asr_sha256,asr);assert.equal(screen.can_request,true);assert.equal(screen.repair,null);
 await assert.rejects(h.queue.repair.describe(jid,'other'),{code:'MEDIA_ASR_REPAIR_NOT_FOUND'});
 assert.equal((await h.queue.repair.forQueue('other',[h.job]))[0].owner_asr_repair,undefined);
 assert.ok((await h.queue.repair.forQueue('owner',[h.job]))[0].owner_asr_repair);
 const created=await h.queue.repair.create(jid,'owner',{request_id:key,expected_asr_sha256:asr,reason:'Missing opening line'});
 const [,candidate]=repairedSample(repairVideo,h.src('שלום חדש'));
 const c=await h.queue.repair.claim(jid,key,'relay-a');
 await assert.rejects(h.queue.repair.stage(jid,key,'relay-a',c.worker_generation,candidate,'e30'),{code:'MEDIA_ASR_REPAIR_PROOF'});
 assert.equal(c.owner_token,undefined);
 const [,unchecked]=sample(repairVideo,1,h.src('טקסט ללא בדיקה'));
 await assert.rejects(h.queue.repair.stage(jid,key,'relay-a',c.worker_generation,unchecked,attestation(unchecked)),{code:'MEDIA_ASR_REPAIR_PROOF'});
 const stage=await h.queue.repair.stage(jid,key,'relay-a',c.worker_generation,candidate,attestation(candidate));
 assert.equal(stage.owner_token,undefined);
 const after=await h.queue.repair.describe(jid,'owner');
 assert.equal(after.can_confirm,true);
 assert.equal(after.repair.reason,'Missing opening line');
 assert.equal(after.repair.previous_asr_sha256,asr);
 assert.notEqual(after.repair.owner_token,created.owner_token);
 assert.equal(after.repair.archive,undefined);assert.equal(after.repair.bytes,undefined);
 const input={expected_asr_sha256:asr,candidate_asr_sha256:sha(candidate),owner_token:created.owner_token};
 await assert.rejects(h.queue.repair.confirm(jid,key,'owner',input),{code:'MEDIA_ASR_REPAIR_STALE'});
 await assert.rejects(h.queue.repair.cancel(jid,key,'owner',input),{code:'MEDIA_ASR_REPAIR_STALE'});
 await h.queue.repair.confirm(jid,key,'owner',{...input,owner_token:after.repair.owner_token});
 assert.equal((await h.queue.get(jid)).asr_zip_sha256,sha(candidate));
});

test('owner-requested repair accepts exact audio-only proof but not changed inventory',async t=>{
 const {audioOnlyZip}=require('./helpers/mediaAudioOnlyFixture.cjs');
 const h=await repairSetup(t),jid=h.job.job_id,key=repairKey(22),oldAsr=h.job.asr_zip_sha256;
 await dbRun(h.db,'UPDATE media_jobs SET duration_sec=NULL WHERE job_id=?',[jid]);
 const {bytes,encode,proof}=audioOnlyZip(repairVideo,{audio:sha(repairVideo)});
 await h.queue.repair.create(jid,'owner',{request_id:key,expected_asr_sha256:oldAsr,reason:'Missing speech'});
 const claim=await h.queue.repair.claim(jid,key,'relay-a');
 const stage=attestation=>h.queue.repair.stage(jid,key,'relay-a',claim.worker_generation,bytes,attestation);
 await assert.rejects(stage(encode({inventory_sha256:'d'.repeat(64)})),{code:'MEDIA_ASR_REPAIR_PROOF'});
 const staged=await stage(encode());
 assert.deepEqual(staged.evidence.preflight,{version:1,mode:'audio_only',caption_state:'confirmed_absent',
   inventory_sha256:proof.inventory_sha256,unresolved:0});
 assert.equal((await h.queue.get(jid)).asr_zip_sha256,oldAsr);
 await h.queue.repair.confirm(jid,key,'owner',{owner_token:await ownerToken(h,key),expected_asr_sha256:oldAsr,candidate_asr_sha256:proof.zip_sha256});
 assert.equal((await h.queue.get(jid)).asr_zip_sha256,proof.zip_sha256);
});

const HANDOFF_TEST_NOW=Date.parse('2026-12-21T02:00:00.000Z');
const handoffOp=(clock, digit='a')=>'h1_'+clock.value+'_'+digit.repeat(32);
const handoffBody=h=>({ids:[h.asset.asset_id],playlist_id:h.demo[0].playlist_id,course:false});
const handoffCount=async h=>(await dbGet(h.db,"SELECT count(*) n FROM mentor_batches WHERE kind='handoff'")).n;
const operationCount=async h=>(await dbGet(h.db,"SELECT count(*) n FROM mentor_handoff_operations")).n;
function postHandoffInProcess(h, token, body, method="handoff-v1", oldRouter=false){
 const {mountMentorRoutes}=require('../mediaqueue/mentorRoutes');
 let stack;
 const app={get(){},put(){},post(route,...handlers){if(route==='/api/mentor-archive/device/'+method&&!(oldRouter&&method==='handoff-v1'))stack=handlers;}};
 const pass=(r,s,n)=>n();
 mountMentorRoutes(app,{service:()=>h.lib,limit:pass,uploadLimit:pass});
 if(!stack)return Promise.resolve({status:404,data:{error:"NOT_FOUND"}});
 assert.equal(stack.length,4);
 // Use the real authentication and route response adapters without opening a network socket.
 const [rate,authenticate,_alreadyParsedJson,route]=stack;
 return new Promise((resolve,reject)=>{
  const req={body,get:k=>k.toLowerCase()==='authorization'&&token?'Bearer '+token:null};
  const res={statusCode:200,headersSent:false,headers:{},set(k,v){this.headers[k]=v;return this;},
   status(n){this.statusCode=n;return this;},json(data){this.headersSent=true;resolve({status:this.statusCode,data,headers:this.headers});}};
  const call=(fn,next)=>{try{Promise.resolve(fn(req,res,next)).catch(reject);}catch(e){reject(e);}};
  call(rate,()=>call(authenticate,()=>call(route)));
 });
}
test('device handoff idempotency: concurrent and lost-response replay returns one inert draft',async t=>{
 const clock={value:HANDOFF_TEST_NOW},h=await setup(t,name,clock);
 const cap=await postHandoffInProcess(h,h.token,{playlist_id:h.demo[0].playlist_id},"status");
 assert.deepEqual(cap.data.capabilities,{handoff_operation_v1:true,best_available_v1:true});
 assert.equal(await handoffCount(h),0);assert.equal(await operationCount(h),0);
 const body={...handoffBody(h),operation_id:handoffOp(clock),course:true};
 const downgrade=await postHandoffInProcess(h,h.token,body,"handoff-v1",true);
 assert.equal(downgrade.status,404);assert.equal(await handoffCount(h),0);
 const missingKey=await postHandoffInProcess(h,h.token,handoffBody(h));
 assert.equal(missingKey.status,400);assert.equal(missingKey.data.error,'MENTOR_HANDOFF_OPERATION');
 assert.equal(await handoffCount(h),0);
 const out=await Promise.all(Array.from({length:8},()=>postHandoffInProcess(h,h.token,body)));
 assert.ok(out.every(x=>x.status===200&&x.headers['Cache-Control']==='private, no-store'&&x.data.ok));
 assert.equal(new Set(out.map(x=>x.data.batch_id)).size,1);
 assert.equal(out.filter(x=>x.data.replayed===false).length,1);
 assert.equal(out.filter(x=>x.data.replayed===true).length,7);
 // Discard the first response to model a client reissuing after a transport failure.
 const retry=await postHandoffInProcess(h,h.token,body);
 assert.equal(retry.data.batch_id,out[0].data.batch_id);
 assert.equal(retry.data.url,out[0].data.url);
 assert.equal(retry.data.replayed,true);
 assert.equal(await handoffCount(h),1);
 assert.equal(await operationCount(h),1);
 assert.equal(await h.queue.nextForDot('ed'),null);
 const draft=await h.lib.batch('owner',retry.data.batch_id);
 assert.equal(draft.kind,'handoff');assert.deepEqual(draft.ids,body.ids);assert.equal(draft.course,true);
});
test('device handoff idempotency: immutable order, mode and playlist conflict for same key',async t=>{
 const clock={value:HANDOFF_TEST_NOW},h=await setup(t,name,clock),other=await h.lib.ingest(h.pc,...sample('ER9sX-k8lJo',2));
 const body={...handoffBody(h),ids:[h.asset.asset_id,other.asset_id],operation_id:handoffOp(clock)};
 await h.lib.handoff(h.pc,body);
 for(const change of [{course:true},{playlist_id:'PL0987654321'},{ids:[...body.ids].reverse()},{ids:[h.asset.asset_id]}]){
  const out=await postHandoffInProcess(h,h.token,{...body,...change});
  assert.equal(out.status,409);assert.equal(out.data.error,'MENTOR_HANDOFF_CONFLICT');assert.equal(out.data.batch_id,undefined);
 }
 assert.equal(await handoffCount(h),1);assert.equal(await operationCount(h),1);
 const future={value:clock.value+6*60*1000};
 for(const change of [{operation_id:'unsafe'},{operation_id:handoffOp(future)},{course:'true'},
                      {ids:[body.ids[0],body.ids[0]]},{new_field:'not protocol v1'}]){
  const out=await postHandoffInProcess(h,h.token,{...body,...change});
  assert.equal(out.status,400);assert.equal(out.data.error,'MENTOR_HANDOFF_OPERATION');
 }
});
test('device handoff idempotency: receipts are scoped to exact owner and device and recheck auth',async t=>{
 const clock={value:HANDOFF_TEST_NOW},h=await setup(t,name,clock);
 const body={...handoffBody(h),operation_id:handoffOp(clock)};
 const old=await h.lib.handoff(h.pc,body);
 const secondToken='lppl_'+'b'.repeat(64),otherToken='lppl_'+'c'.repeat(64);
 await h.lib.link('owner',sha(secondToken));await h.lib.link('other',sha(otherToken));
 const second=await h.lib.device(secondToken),other=await h.lib.device(otherToken);
 for(const key of [secondToken,otherToken]){
  const out=await postHandoffInProcess(h,key,body);
  assert.equal(out.status,400);assert.equal(out.data.error,'MENTOR_SELECTION');assert.equal(out.data.batch_id,undefined);
 }
 await assert.rejects(h.lib.handoff({user_id:'other',device_id:h.pc.device_id},body),{code:'MENTOR_PAIR'});
 const newOwnerAsset=await h.lib.ingest(other,...h.demo);
 const distinct=await h.lib.handoff(other,{...body,ids:[newOwnerAsset.asset_id]});
 assert.notEqual(distinct.batch_id,old.batch_id);
 await assert.rejects(h.lib.batch('other',old.batch_id),{code:'MENTOR_NOT_FOUND'});
 const allowedSecond=await h.lib.ingest(second,...sample('ER9sX-k8lJo',2));
 const deviceDraft=await h.lib.handoff(second,{...body,ids:[allowedSecond.asset_id]});
 assert.notEqual(deviceDraft.batch_id,old.batch_id);
 await h.lib.revoke('owner',h.pc.device_id);
 await assert.rejects(h.lib.handoff(h.pc,body),{code:'MENTOR_PAIR'});
 const revoked=await postHandoffInProcess(h,h.token,body);
 assert.equal(revoked.status,401);assert.equal(revoked.data.error,'MENTOR_PAIR');
 const cap=await postHandoffInProcess(h,h.token,{playlist_id:body.playlist_id},"status");
 assert.equal(cap.status,401);assert.equal(cap.data.capabilities,undefined);
 assert.equal(await handoffCount(h),3);
});
test('device handoff idempotency: deleted/expired draft never recreated with the same operation ID',async t=>{
 const clock={value:HANDOFF_TEST_NOW},h=await setup(t,name,clock);
 const body={...handoffBody(h),operation_id:handoffOp(clock)};
 const first=await h.lib.handoff(h.pc,body);
 await dbRun(h.db,'DELETE FROM mentor_batches WHERE batch_id=?',[first.batch_id]);
 assert.equal(await operationCount(h),1);
 await assert.rejects(h.lib.handoff(h.pc,body),{code:'MENTOR_HANDOFF_EXPIRED'});
 assert.equal(await handoffCount(h),0);
 clock.value+=86400000;
 const fresh=await h.lib.handoff(h.pc,{...body,operation_id:handoffOp(clock,'e')});
 assert.notEqual(fresh.batch_id,first.batch_id);assert.equal(await operationCount(h),1);
 const expired=await postHandoffInProcess(h,h.token,body);
 assert.equal(expired.status,409);assert.equal(expired.data.error,'MENTOR_HANDOFF_EXPIRED');
 assert.equal(await handoffCount(h),1);assert.equal(await operationCount(h),1);
});
test('device handoff idempotency migration rollback preserves old archives and omitted-key behavior',async t=>{
 const h=await setup(t);
 const withKey=await h.lib.handoff(h.pc,{...handoffBody(h),operation_id:handoffOp({value:Date.now()})});
 await dbRun(h.db,fs.readFileSync(path.join(__dirname,'../migrations/down/134_mentor_handoff_idempotency.sql'),'utf8'));
 assert.equal((await h.lib.batch('owner',withKey.batch_id)).kind,'handoff');
 const first=await h.lib.handoff(h.pc,handoffBody(h)),second=await h.lib.handoff(h.pc,handoffBody(h));
 assert.notEqual(first.batch_id,second.batch_id);assert.equal(first.replayed,undefined);
 assert.equal((await h.lib.receipts(h.pc,h.demo[0].playlist_id)).items[0].asset_id,h.asset.asset_id);
 assert.equal(await h.queue.nextForDot('ed'),null);
});
test('device handoff idempotency: transaction rollback never leaves an untracked draft',async t=>{
 const clock={value:HANDOFF_TEST_NOW},h=await setup(t,name,clock);
 await dbRun(h.db,"CREATE TRIGGER fixture_reject_receipt BEFORE INSERT ON mentor_handoff_operations BEGIN SELECT RAISE(ABORT,'fixture'); END;");
 const body={...handoffBody(h),operation_id:handoffOp(clock)};
 const failed=await postHandoffInProcess(h,h.token,body);
 assert.equal(failed.status,500);assert.equal(failed.data.error,'MENTOR_INTERNAL');assert.equal(failed.data.batch_id,undefined);
 assert.equal(await handoffCount(h),0);assert.equal(await operationCount(h),0);
 await dbRun(h.db,'DROP TRIGGER fixture_reject_receipt');
 const fresh=await h.lib.handoff(h.pc,body);
 assert.equal(fresh.replayed,false);assert.equal(await handoffCount(h),1);assert.equal(await operationCount(h),1);
});

test('device handoff idempotency: failed keyed statement leaves acknowledged legacy draft and unrelated writer intact',async t=>{
 const clock={value:HANDOFF_TEST_NOW},h=await setup(t,name,clock);
 await dbRun(h.db,"CREATE TABLE fixture_unrelated_writer(id TEXT PRIMARY KEY)");
 await dbRun(h.db,"CREATE TRIGGER fixture_reject_keyed BEFORE INSERT ON mentor_handoff_operations BEGIN SELECT RAISE(ABORT,'fixture'); END;");
 let stopped,go;
 const atInsert=new Promise(r=>{stopped=r;}),release=new Promise(r=>{go=r;});
 const run0=h.db.run;
 h.db.run=function(sql,...args){
  if(!/INSERT INTO mentor_handoff_(?:create|operations)\b/.test(sql))return run0.call(this,sql,...args);
  h.db.run=run0;
  stopped();
  release.then(()=>run0.call(this,sql,...args));
  return this;
 };
 t.after(()=>{h.db.run=run0;go();});
 const keyed=postHandoffInProcess(h,h.token,{...handoffBody(h),operation_id:handoffOp(clock)});
 await Promise.race([atInsert,keyed.then(()=>{throw new Error('keyed insert was not intercepted');})]);
 try{
  const legacy=await postHandoffInProcess(h,h.token,handoffBody(h),"handoff");
  assert.equal(legacy.status,200);
  await dbRun(h.db,"INSERT INTO fixture_unrelated_writer(id) VALUES('already-acknowledged')");
  go();
  const failure=await keyed;
  assert.equal(failure.status,500);assert.equal(failure.data.error,'MENTOR_INTERNAL');
  assert.equal(await operationCount(h),0);
  assert.equal(await handoffCount(h),1);
  assert.equal((await h.lib.batch('owner',legacy.data.batch_id)).kind,'handoff');
  assert.equal((await dbGet(h.db,"SELECT id FROM fixture_unrelated_writer")).id,'already-acknowledged');
 }finally{go();}
});

// Targeted mode fixture is synthetic, never represented as actual audio evidence.
function targetedFixture({native=false,left='שלום',middle='עולם'}={}){
 const video='Target00001',audio=sha(video),rows=[{start:0,end:1,text:left,words:[{word:left,start:0,end:1}]},{start:1.2,end:2.2,text:middle,words:[{word:middle,start:1.2,end:2.2}]},{start:3,end:4,text:'תודה',words:[{word:'תודה',start:3,end:4}]}];
 const z=new Zip(),files={};for(const [n,b] of Object.entries({'raw/segments.json':JSON.stringify({schema_version:1,segments:rows}),'raw/segments.jsonl':rows.map(JSON.stringify).join('\n')+'\n','raw/windows.jsonl':native?JSON.stringify({window_index:0,status:'decoded',selected_by_vad:true,core_start:0,core_end:5,context_start_sample:0,context_end_sample:80000,model_segments_absolute:rows,model_segments_local:rows})+'\n':'','qc.json':'{}','review.json':'{}'})){const v=Buffer.from(b);z.addFile(n,v);files[n]={bytes:v.length,sha256:sha(v)};}
 z.addFile('manifest.json',Buffer.from(JSON.stringify({files,completed:true,segments:3,processing_profile:'windowed-review',status:'completed',archive_name:video+'_ASR.zip',effective_transcribe_options:{language:'he'},audio:{sha256:audio,container_duration_seconds:5,bytes:2000},pcm:{sample_rate:16000,duration_seconds:5,belongs_to_audio_sha256:audio,sha256:sha('synthetic PCM'),samples:80000,bytes:320000,channels:1,sample_format:'float32_le'}})));
 const bytes=z.toBuffer(),T=require('../mediaqueue/asrTargetedRevision'),parent=T.readParent(bytes,video,audio),scope=[{parent_row_index:1,before_row_sha256:T.digest(rows[1]),issue_code:'lexical'}];
 const raw=JSON.stringify({segments:[{start:.2,end:1.2,text:'חבר',words:[{word:'חבר',start:.2,end:1.2}]}]});
 const e={schema:'lp-targeted-asr-evidence-v1',video_id:video,...parent.pins,observations:[{id:'span1',method:'full-v3',model:{id:'ivrit-ai/whisper-large-v3-ct2',commit:'e9ed4a4a98d761b0f617d668303de2c514236c66',compute:'float16'},asset_sha256:{'model.bin':'765965efd777190f76e8b337520056f00d68e48bb99b2f95d28670b2364a02ce','config.json':'806f7e8837f03fca9aedfefc226a2bf5a3eff974402962776a5b1ef574aa8afc','tokenizer.json':'6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca','vocabulary.json':'c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1'},clip_sha256:sha('synthetic clip'),window_start_sample:16000,window_end_sample:40000,raw_payload_json:raw,raw_sha256:sha(raw)}],operations:[{operation_id:'replace1',kind:'replace',source_rows:[1],replacement:[{observation_id:'span1',segment_index:0}],evidence_refs:['span1']}]};
 return {video,bytes,rows,scope,e,meta:{video_id:video,position:1,playlist_id:'PL1234567890',playlist:'Demo',title:'Synthetic',url:'https://www.youtube.com/watch?v='+video,duration_sec:5,sha256:sha(bytes)}};
}
test('targeted source revision: immutable source, scoped worker claim, human gate, exact confirm and rollback',async t=>{
 const x=targetedFixture(),h=await setup(t,x.video,null,{queue:{targetedEnabled:true},demo:[x.meta,x.bytes]});
 const {queue:q}=h;const plan=await h.lib.preview(user,{audience:'public',target:'editor:*'});await h.lib.start('owner',plan.batch_id,true);const j=await q.nextForDot('ed'),jid=j.job_id;
 const {createRelayAuth}=require('../news/newsRelayAuth'),auth=createRelayAuth({db:h.db});const worker=(await auth.issue('targeted fixture','owner')).key_id,other=(await auth.issue('wrong owner','other')).key_id;
 const key='targeted-test-repair-1',request={request_id:key,mode:'targeted_v1',reason:'Synthetic lexical defect',expected_asr_sha256:x.meta.sha256,expected_revision:1,source_rows:x.scope};
 const describe=await q.repair.describe(jid,'owner');assert.equal(describe.source_rows.length,3);assert.equal(describe.current_revision,1);
 const created=await q.repair.create(jid,'owner',request);assert.equal(created.mode,'targeted_v1');assert.equal(await q.nextForDot('ed'),null);await assert.rejects(q.takeForDot(jid,'ed'),{code:'MEDIA_JOB_NOT_TAKEN'});
 assert.deepEqual(await q.repair.create(jid,'owner',request),created);
 await assert.rejects(q.repair.claim(jid,key,other),{code:'MEDIA_ASR_REPAIR_NOT_FOUND'});
 const claim=await q.repair.claim(jid,key,worker);assert.equal(claim.parent.pcm_sha256,x.e.pcm_sha256);
 const bad=structuredClone(x.e);bad.pcm_sha256='0'.repeat(64);await assert.rejects(q.repair.stageTargeted(jid,key,worker,claim.worker_generation,bad),{code:'MEDIA_ASR_TARGETED_INVALID'});
 const staged=await q.repair.stageTargeted(jid,key,worker,claim.worker_generation,x.e);assert.equal(staged.review_status,'pending');assert.equal((await q.get(jid)).asr_zip_sha256,x.meta.sha256);
 assert.equal((await q.repair.stageTargeted(jid,key,worker,claim.worker_generation,x.e)).new_asr_sha256,staged.new_asr_sha256);
 const p=await q.repair.preview(jid,key,'owner'),confirm={expected_asr_sha256:x.meta.sha256,candidate_asr_sha256:p.new_asr_sha256,owner_token:p.owner_token,expected_revision:1,evidence_sha256:p.evidence_sha256,review_sha256:null};
 await assert.rejects(q.repair.confirm(jid,key,'owner',confirm),{code:'MEDIA_ASR_REPAIR_REVIEW_REQUIRED'});
 const review={request_id:'fixture-review-request-1',expected_asr_sha256:x.meta.sha256,candidate_asr_sha256:p.new_asr_sha256,evidence_sha256:p.evidence_sha256,checked_change_ids:['replace1'],verdict:'pass',evidence_type:'human_audio',findings:'Synthetic test of owner review, not an actual listening claim'};
 await assert.rejects(q.repair.reviewTargeted(jid,key,'other',review),{code:'MEDIA_ASR_REPAIR_NOT_FOUND'});
 await assert.rejects(q.repair.reviewTargeted(jid,key,'owner',{...review,checked_change_ids:[]}),{code:'MEDIA_ASR_REPAIR_REVIEW_COVERAGE'});
 const reviewed=await q.repair.reviewTargeted(jid,key,'owner',review);assert.equal(reviewed.review_status,'pass');assert.equal((await q.repair.reviewTargeted(jid,key,'owner',review)).review_sha256,reviewed.review_sha256);
 const applied=await q.repair.confirm(jid,key,'owner',{...confirm,review_sha256:reviewed.review_sha256});assert.equal(applied.status,'applied');assert.equal((await q.get(jid)).asr_zip_sha256,p.new_asr_sha256);
 assert.equal((await q.repair.confirm(jid,key,'owner',{...confirm,review_sha256:reviewed.review_sha256})).repeat,true);
 const candidate=fs.readFileSync(path.join(h.dir,'media-queue','asr',p.new_asr_sha256+'.zip')),source=require('../mediaqueue/asrEvidence').readSource(candidate);assert.equal(source.segments[1].text,'חבר');assert.deepEqual(source.segments[0],x.rows[0]);assert.deepEqual(source.segments[2],x.rows[2]);assert.equal(source.windowFor(1200,2200,'עולם'),null);
 await assert.rejects(h.lib.ingest(h.pc,{...x.meta,sha256:sha(candidate)},candidate),{code:'MENTOR_BAD_ARCHIVE'});
 const rb={rollback_request_id:'targeted-rollback-1',expected_current_sha256:p.new_asr_sha256,expected_revision:2,previous_asr_sha256:x.meta.sha256,owner_token:p.owner_token};
 const undo=await q.repair.rollbackTargeted(jid,key,'owner',rb);assert.equal(undo.new_revision,3);assert.equal((await q.get(jid)).asr_zip_sha256,x.meta.sha256);assert.equal((await q.repair.rollbackTargeted(jid,key,'owner',rb)).repeat,true);
 assert.equal((await q.repair.describe(jid,'owner')).can_rollback,false);assert.equal(sha(fs.readFileSync(path.join(h.dir,'media-queue','asr',x.meta.sha256+'.zip'))),x.meta.sha256);
});
test('targeted projector scope, raw hash and unreliable word timing fail closed',()=>{
 const x=targetedFixture(),T=require('../mediaqueue/asrTargetedRevision'),parent=T.readParent(x.bytes,x.video,x.e.source_audio_sha256);
 const result=T.project(parent,x.video,x.scope,x.e);assert.equal(result.review_gate,'human_audio');assert.equal(result.rows[1].text,'חבר');
 assert.throws(()=>T.project(parent,x.video,[{...x.scope[0],issue_code:'non_speech'}],x.e),{code:'MEDIA_ASR_TARGETED_INVALID'});
 const broken=structuredClone(x.e);broken.observations[0].raw_sha256='a'.repeat(64);assert.throws(()=>T.project(parent,x.video,x.scope,broken),{code:'MEDIA_ASR_TARGETED_INVALID'});
 const noWord=structuredClone(x.e);let raw=JSON.parse(noWord.observations[0].raw_payload_json);raw.segments[0].words[0].end=raw.segments[0].words[0].start;noWord.observations[0].raw_payload_json=JSON.stringify(raw);noWord.observations[0].raw_sha256=sha(noWord.observations[0].raw_payload_json);assert.deepEqual(T.project(parent,x.video,x.scope,noWord).rows[1].words,[]);
 const overlap=structuredClone(x.e);raw=JSON.parse(overlap.observations[0].raw_payload_json);raw.segments[0].start=-.1;overlap.observations[0].raw_payload_json=JSON.stringify(raw);overlap.observations[0].raw_sha256=sha(overlap.observations[0].raw_payload_json);assert.throws(()=>T.project(parent,x.video,x.scope,overlap),{code:'MEDIA_ASR_TARGETED_INVALID'});
});

test('first-ingress keeps held archive evidence-only until full-source review, then creates one inert asset and handoff',async t=>{
 const x=targetedFixture(),h=await setup(t,x.video,null,{queue:{targetedEnabled:true},demo:[x.meta,x.bytes],noIngest:true}),i=h.lib.targetedIngress;
 const key='targeted-ingress-01',body={request_id:key,device_id:h.pc.device_id,meta:{...x.meta,channel:'Synthetic'},source_rows:x.scope,reason:'Synthetic evidence-only'};
 const r=await i.request('owner',body);assert.equal(r.status,'requested');assert.equal((await i.request('owner',body)).request_id,key);
 assert.equal((await h.lib.catalog(user)).length,0);assert.equal(await h.queue.nextForDot('ed'),null);
 await assert.rejects(i.request('owner',{...body,request_id:'targeted-ingress-02'}),{code:'MENTOR_TARGETED_CONFLICT'});
 assert.equal((await i.deviceList(h.pc,x.meta.playlist_id)).length,1);assert.equal((await i.deviceList(h.pc,'OTHER123456')).length,0);
 await assert.rejects(i.deviceStatus({...h.pc,device_id:'other-device'},key),{code:'MENTOR_PAIR'});
 await assert.rejects(i.uploadSource(h.pc,key,Buffer.from('invalid')),{code:'MENTOR_TARGETED_SOURCE'});
 let p=await i.uploadSource(h.pc,key,x.bytes);assert.equal(p.status,'source_stored');assert.equal(p.standard_ready,false);assert.equal((await i.uploadSource(h.pc,key,x.bytes)).status,'source_stored');
 p=await i.uploadEvidence(h.pc,key,x.e);assert.equal(p.status,'staged');assert.equal(p.review_status,'pending');assert.equal((await i.uploadEvidence(h.pc,key,x.e)).candidate_sha256,p.candidate_sha256);
 const view=await i.status('owner',key),confirm={candidate_sha256:view.candidate_sha256,evidence_sha256:view.evidence_sha256,review_sha256:null,owner_token:view.owner_token};
 await assert.rejects(i.confirm('owner',key,confirm),{code:'MENTOR_TARGETED_STALE'});assert.equal((await h.lib.catalog(user)).length,0);assert.equal(await h.queue.nextForDot('ed'),null);
 const review={request_id:'ingress-review-001',candidate_sha256:p.candidate_sha256,evidence_sha256:p.evidence_sha256,checked_change_ids:['replace1'],verdict:'pass',evidence_type:'human_audio',findings:'Synthetic full-source review test only',full_source_audio_reviewed:false};
 await assert.rejects(i.review('owner',key,review),{code:'MENTOR_TARGETED_REVIEW'});p=await i.review('owner',key,{...review,full_source_audio_reviewed:true});assert.equal(p.review_status,'pass');
 const admitted=await i.confirm('owner',key,{...confirm,review_sha256:p.review_sha256});assert.equal(admitted.status,'admitted');assert.ok(admitted.asset_id);assert.match(admitted.url,/mentor_request=/);
 const repeated=await i.confirm('owner',key,{...confirm,review_sha256:p.review_sha256});assert.equal(repeated.asset_id,admitted.asset_id);assert.equal(repeated.batch_id,admitted.batch_id);assert.equal((await h.lib.catalog(user)).length,1);assert.equal(await h.queue.nextForDot('ed'),null);
 // Existing owner destination+rights transaction is the sole job creation step.
 const plan=await h.lib.preview(user,{ids:[admitted.asset_id],audience:'public',target:'editor:*',new_collection:'Targeted synthetic'});await h.lib.start('owner',plan.batch_id,true);
 const j=await h.queue.nextForDot('ed');assert.equal(j.asr_zip_sha256,p.candidate_sha256);assert.equal(j.mentor.position,x.meta.position);assert.equal(j.asr_repair_count,1);assert.equal((await h.lib.start('owner',plan.batch_id,true)).already,true);

});

function ctcFixture(id,text,clip){const raw=JSON.stringify({text});return {id,method:'gigaam-he-ctc',model:{id:'krut42/voice-gigaam-he-ctc-int8',engine:'sherpa_onnx',version:'2.0.4',compute:'int8'},asset_sha256:{'model.int8.onnx':'ddca78a9cac8eb80e0dd30fa9f099d45050d5e915f535dbc2b29b2245d83e200','tokens.txt':'9d0174ecf30074cf5fe7e05da1c4402e09f50beec816b94e4e4369e146b4c728'},clip_sha256:clip,window_start_sample:0,window_end_sample:80000,raw_payload_json:raw,raw_sha256:sha(raw)};}
function independentFixture({spelling=false,editorial=false}={}){
 const x=targetedFixture({native:true,left:spelling?'תוכנית':'שלום',middle:editorial?'בוב ספוג':'עולם'}),o=x.e.observations[0],projected=[x.rows[0],{...x.rows[1],text:editorial?'בוב ספוג':'חבר',words:[{word:editorial?'בוב ספוג':'חבר',start:1.2,end:2.2}]},x.rows[2]];
 o.window_start_sample=0;o.window_end_sample=80000;o.raw_payload_json=JSON.stringify({segments:projected});o.raw_sha256=sha(o.raw_payload_json);
 const c=ctcFixture('ctc1',(spelling?'תכנית':'שלום')+' '+(editorial?'בובספוג':'חבר')+' תודה',o.clip_sha256);x.e.observations.push(c);
 x.e.operations[0].evidence_refs.push('ctc1');x.e.operations[0].replacement[0].segment_index=1;
 if(editorial)x.e.operations[0]={operation_id:'edit1',kind:'editorial',source_rows:[1],replacement:[],evidence_refs:['span1','ctc1'],display_text:'בובספוג',classification:'spacing'};
 x.e.full_source_coverage=[{...c,id:'coverage1'}];return x;
}
test('independent model scoped replacement and full-source coverage verify exact/approved spelling only, never claim human audio',()=>{
 const T=require('../mediaqueue/asrTargetedRevision');for(const spelling of [false,true]){const x=independentFixture({spelling}),parent=T.readParent(x.bytes,x.video,x.e.source_audio_sha256),res=T.project(parent,x.video,x.scope,x.e);assert.equal(res.review_gate,'independent_ctc');assert.equal(res.full_source_coverage.verified,true);assert.equal(res.full_source_coverage.gate,spelling?'full_source_model_review':'full_source_independent_ctc');}
 const x=independentFixture(),p=T.readParent(x.bytes,x.video,x.e.source_audio_sha256),bad=structuredClone(x.e);bad.full_source_coverage[0].raw_payload_json=JSON.stringify({text:'שלום חבר תודה תודה'});bad.full_source_coverage[0].raw_sha256=sha(bad.full_source_coverage[0].raw_payload_json);let r=T.project(p,x.video,x.scope,bad);assert.equal(r.full_source_coverage.verified,false);assert.equal(r.review_gate,'human_audio');
 const wrong=structuredClone(x.e);wrong.observations[1].clip_sha256='f'.repeat(64);r=T.project(p,x.video,x.scope,wrong);assert.equal(r.review_gate,'human_audio');
 const partial=structuredClone(x.e);partial.full_source_coverage[0].window_end_sample=79999;assert.throws(()=>T.project(p,x.video,x.scope,partial),{code:'MEDIA_ASR_TARGETED_INVALID'});
 assert.throws(()=>T.project(p,x.video,[{...x.scope[0],issue_code:'other'}],x.e),{code:'MEDIA_ASR_TARGETED_INVALID'});
});
test('editorial name spacing retains immutable canonical source and emits exact row-only display proposal',()=>{
 const x=independentFixture({editorial:true}),T=require('../mediaqueue/asrTargetedRevision'),p=T.readParent(x.bytes,x.video,x.e.source_audio_sha256),r=T.project(p,x.video,x.scope,x.e);
 assert.equal(r.review_gate,'independent_ctc');assert.equal(r.full_source_coverage.verified,true);assert.deepEqual(r.rows,x.rows);assert.equal(r.editorial_proposals[0].display_text,'בובספוג');assert.equal(r.editorial_proposals[0].row_only,true);
 const candidate=T.createCandidate(p,x.e,r),src=require('../mediaqueue/asrEvidence').readSource(candidate);assert.deepEqual(src.segments,x.rows);assert.equal(src.editorial[0].display_text,'בובספוג');
 const bad=structuredClone(x.e);bad.operations[0].display_text='בובספוגים';assert.throws(()=>T.project(p,x.video,x.scope,bad),{code:'MEDIA_ASR_TARGETED_INVALID'});
});

test('independent first ingress and editorial display publish end-to-end without human claim or false karaoke',async t=>{
 const x=independentFixture({editorial:true}),h=await setup(t,x.video,null,{queue:{targetedEnabled:true},demo:[x.meta,x.bytes],noIngest:true}),i=h.lib.targetedIngress,key='targeted-ingress-auto';
 await i.request('owner',{request_id:key,device_id:h.pc.device_id,meta:{...x.meta,channel:'Synthetic'},source_rows:x.scope,reason:'Synthetic spelling/spacing'});await i.uploadSource(h.pc,key,x.bytes);
 await i.uploadEvidence(h.pc,key,x.e);let p=await i.status('owner',key);assert.equal(p.review_status,'pass');assert.equal(p.review.human_audio_verified,false);assert.equal(p.review.full_source_independent_verified,true);
 const asset=await i.confirm('owner',key,{candidate_sha256:p.candidate_sha256,evidence_sha256:p.evidence_sha256,review_sha256:p.review_sha256,owner_token:p.owner_token});
 const plan=await h.lib.preview(user,{ids:[asset.asset_id],audience:'public',target:'editor:*',new_collection:'Targeted editorial test'});await h.lib.start('owner',plan.batch_id,true);
 let job=await h.queue.nextForDot('ed');job=await h.queue.takeForDot(job.job_id,'ed');assert.ok(job.editor_asr_binding);
 const source=job.editor_asr_binding,asr=fs.readFileSync(await h.queue.asrZipPath(job.job_id,job.asr_zip_sha256)),data=require('../editor/mediaJob').segmentsFromAsrZip(asr);
 const row=(he,glosses)=>({he_plain:he,he_niqqud:he,translit:'fixture',translit_ru:'fixture',ru:'Synthetic test',glosses:glosses.map(gloss=>({gloss}))});
 const original={0:row('שלום',['hello']),1:row('בוב ספוג',['name','sponge']),2:row('תודה',['thanks'])};
 const make=rows=>buildMediaArchive({job,segments:data.segments,audio:data.audio,rows,title:'Synthetic targeted display',exportedAt:'2026-01-01T00:00:00Z'});
 const wrong=await make(original);await assert.rejects(h.publisher.publish(job.job_id,'ed',wrong.bytes,null,source),{code:'MENTOR_TARGETED_EDITORIAL_MISSING'});assert.equal((await h.queue.get(job.job_id)).status,'dot_taken');
 const good=await make({...original,1:row('בובספוג',['name'])}),published=await h.publisher.publish(job.job_id,'ed',good.bytes,null,source);assert.equal(published.job.status,'published');
 const task=await dbGet(h.db,'SELECT quality_json FROM mentor_tasks WHERE job_id=?',[job.job_id]);const quality=JSON.parse(task.quality_json);assert.equal(quality.rows,3);assert.equal(quality.word_timing,2);
});

test('contextual editorial exception needs exact same-clip independent text; prefixed negation and arbitrary spacing stay held',()=>{
 const T=require('../mediaqueue/asrTargetedRevision'),x=targetedFixture({native:true,middle:'אשור לי לאכול'}),o=x.e.observations[0];o.window_start_sample=0;o.window_end_sample=80000;o.raw_payload_json=JSON.stringify({segments:x.rows});o.raw_sha256=sha(o.raw_payload_json);
 const c=ctcFixture('ctc-context','שלום אסור לי לאכול תודה',o.clip_sha256);x.e.observations.push(c);x.e.operations[0]={operation_id:'edit-context',kind:'editorial',source_rows:[1],replacement:[],evidence_refs:['span1','ctc-context'],display_text:'אסור לי לאכול',classification:'lexical_observed'};
 const p=T.readParent(x.bytes,x.video,x.e.source_audio_sha256),good=T.project(p,x.video,x.scope,x.e);assert.equal(good.review_gate,'independent_ctc');assert.deepEqual(good.rows,x.rows);assert.equal(good.editorial_proposals[0].row_only,true);
 const bad=structuredClone(x.e);bad.observations[1].raw_payload_json=JSON.stringify({text:'שלום אשור לי לאכול תודה'});bad.observations[1].raw_sha256=sha(bad.observations[1].raw_payload_json);assert.equal(T.project(p,x.video,x.scope,bad).review_gate,'human_audio');
 const neg=independentFixture(),raw=JSON.parse(neg.e.observations[0].raw_payload_json);raw.segments[1].text='ולא';raw.segments[1].words[0].word='ולא';neg.e.observations[0].raw_payload_json=JSON.stringify(raw);neg.e.observations[0].raw_sha256=sha(neg.e.observations[0].raw_payload_json);neg.e.observations[1]=ctcFixture('ctc1','שלום ולא תודה',neg.e.observations[0].clip_sha256);delete neg.e.full_source_coverage;
 assert.equal(T.project(T.readParent(neg.bytes,neg.video,neg.e.source_audio_sha256),neg.video,neg.scope,neg.e).review_gate,'human_audio');
 const spacing=targetedFixture({native:true,middle:'כלבים'});spacing.e.operations[0]={operation_id:'ambiguous-spacing',kind:'editorial',source_rows:[1],replacement:[],evidence_refs:['span1'],display_text:'כל בים',classification:'spacing'};assert.throws(()=>T.project(T.readParent(spacing.bytes,spacing.video,spacing.e.source_audio_sha256),spacing.video,spacing.scope,spacing.e),{code:'MEDIA_ASR_TARGETED_INVALID'});
});

test('independent evidence cannot cherry-pick agreement when another referenced CTC or primary disagrees',()=>{
 const T=require('../mediaqueue/asrTargetedRevision');
 for(const editorial of [false,true])for(const conflict of ['ctc','primary']){
  const x=independentFixture({editorial}),src=structuredClone(x.e.observations[conflict==='ctc'?1:0]);src.id='conflicting-'+conflict;
  if(conflict==='ctc')src.raw_payload_json=JSON.stringify({text:'שלום מילה אחרת תודה'});
  else {const raw=JSON.parse(src.raw_payload_json);raw.segments[1].text='מילה אחרת';raw.segments[1].words=[{word:'מילה אחרת',start:1.2,end:2.2}];src.raw_payload_json=JSON.stringify(raw);}
  src.raw_sha256=sha(src.raw_payload_json);x.e.observations.push(src);x.e.operations[0].evidence_refs.push(src.id);delete x.e.full_source_coverage;
  assert.equal(T.project(T.readParent(x.bytes,x.video,x.e.source_audio_sha256),x.video,x.scope,x.e).review_gate,'human_audio',`${editorial?'editorial':'replace'} conflicting ${conflict}`);
 }
 // Same shared sensitive-token predicate for source replacement and editor-only
 // display corrections, including conjunctions and prefixed negative forms.
 for(const word of ['אל','ואל','אף','מעולם','ומעולם','שלא','ולא']){
  const x=independentFixture(),o=x.e.observations[0],raw=JSON.parse(o.raw_payload_json);raw.segments[1].text=word;raw.segments[1].words[0].word=word;o.raw_payload_json=JSON.stringify(raw);o.raw_sha256=sha(o.raw_payload_json);
  x.e.observations[1]=ctcFixture('ctc1',`שלום ${word} תודה`,o.clip_sha256);x.e.operations[0]={operation_id:'sensitive-editorial',kind:'editorial',source_rows:[1],replacement:[],evidence_refs:['span1','ctc1'],display_text:word,classification:'lexical_observed'};delete x.e.full_source_coverage;
  assert.equal(T.project(T.readParent(x.bytes,x.video,x.e.source_audio_sha256),x.video,x.scope,x.e).review_gate,'human_audio',word);
 }
});

function modelReviewFixture(){
 const x=targetedFixture({native:true,middle:'מר קרב'}),o=x.e.observations[0];o.window_start_sample=0;o.window_end_sample=80000;o.raw_payload_json=JSON.stringify({segments:x.rows});o.raw_sha256=sha(o.raw_payload_json);
 const c=ctcFixture('ctc-model','שלום מר קראב טודה',o.clip_sha256);x.e.observations.push(c);x.e.full_source_coverage=[{...c,id:'coverage-model'}];x.e.operations[0]={operation_id:'edit-model',kind:'editorial',source_rows:[1],replacement:[],evidence_refs:['span1','ctc-model'],display_text:'מר קראב',classification:'editorial_model_review',editorial_kind:'name_representation'};return x;
}
function reviewerDecision(data,verdict='pass'){const L=data.ledger;return {request_id:'test-model-review-verdict-1',parent_sha256:data.parent_sha256,candidate_sha256:data.candidate_sha256,evidence_sha256:data.evidence_sha256,ledger_sha256:data.ledger_sha256,verdict,decisions:[...L.rows,...L.gaps,...L.mismatches,...L.operations].map(q=>({id:q.id,item_sha256:q.item_sha256,classification:q.allowed_classifications.find(k=>k!=='unresolved')||'unresolved',reason:'Synthetic fixture; explicit nonmaterial model-review test, no human audio claim',reference_ids:q.reference_ids}))};}
test('separate bound editorial model reviewer verifies every exact ledger item, admits first ingress and never claims human listening',async t=>{
 const x=modelReviewFixture(),h=await setup(t,x.video,null,{queue:{targetedEnabled:true,modelReviewEnabled:true},demo:[x.meta,x.bytes],noIngest:true}),i=h.lib.targetedIngress,key='first-model-review-01';
 const req={request_id:key,device_id:h.pc.device_id,meta:{...x.meta,channel:'Synthetic'},source_rows:x.scope,reason:'Synthetic editorial review',review_mode:'editorial_model_review',reviewer_id:'editor:ed'};
 await assert.rejects(i.request('owner',{...req,reviewer_id:'editor:*'}),{code:'MENTOR_MODEL_REVIEWER'});await i.request('owner',req);await i.uploadSource(h.pc,key,x.bytes);await i.uploadEvidence(h.pc,key,x.e);
 const pending=await i.status('owner',key);assert.equal(pending.model_review_status,'pending');assert.equal(pending.review_status,'pending');
 await assert.rejects(i.getModelReview(key,'owner','editor:other'),{code:'MENTOR_NOT_FOUND'});
 const data=await i.getModelReview(key,'owner','editor:ed');assert.equal(data.ledger.blockers.length,0);assert.equal(data.ledger.counts.rows,3);assert.ok(data.ledger.counts.gaps>0);assert.ok(data.ledger.counts.mismatches>0);assert.ok(Object.keys(data.ledger.references).length>0);
 const receipt=reviewerDecision(data);const incomplete=structuredClone(receipt);incomplete.decisions.pop();await assert.rejects(i.submitModelReview(key,'owner','editor:ed',incomplete),{code:'MENTOR_MODEL_REVIEW_INVALID'});
 const fake=structuredClone(receipt);fake.decisions[0].reference_ids=['fake'];await assert.rejects(i.submitModelReview(key,'owner','editor:ed',fake),{code:'MENTOR_MODEL_REVIEW_INVALID'});
 const human=structuredClone(receipt);human.human_audio_verified=true;await assert.rejects(i.submitModelReview(key,'owner','editor:ed',human),{code:'MENTOR_MODEL_REVIEW_INVALID'});
 const reviewed=await i.submitModelReview(key,'owner','editor:ed',receipt);assert.equal(reviewed.model_review_status,'pass');assert.equal(reviewed.review.human_audio_verified,false);assert.equal(reviewed.review.full_source_model_reviewed,true);assert.equal(reviewed.review.reviewer,'editor:ed');assert.equal((await i.submitModelReview(key,'owner','editor:ed',receipt)).repeat,true);
 const divergent=structuredClone(receipt);divergent.decisions[0].reason='Changed';await assert.rejects(i.submitModelReview(key,'owner','editor:ed',divergent),{code:'MENTOR_TARGETED_STALE'});
 const admitted=await i.confirm('owner',key,{candidate_sha256:pending.candidate_sha256,evidence_sha256:pending.evidence_sha256,review_sha256:reviewed.review_sha256,owner_token:pending.owner_token});assert.equal(admitted.status,'admitted');assert.equal(await h.queue.nextForDot('ed'),null);
});
test('model-only review cannot invent unobserved lexical display or pass unresolved substantive gap/negation',()=>{
 const T=require('../mediaqueue/asrTargetedRevision'),M=require('../mediaqueue/asrModelReview'),x=modelReviewFixture(),p=T.readParent(x.bytes,x.video,x.e.source_audio_sha256),project=T.project(p,x.video,x.scope,x.e,{modelReview:true});assert.equal(project.changes[0].model_review_eligible,true);
 const fake=structuredClone(x.e);fake.operations[0].display_text='מר קרוב';assert.throws(()=>T.project(p,x.video,x.scope,fake,{modelReview:true}),{code:'MEDIA_ASR_TARGETED_INVALID'});
 assert.throws(()=>T.project(p,x.video,x.scope,x.e),{code:'MEDIA_ASR_TARGETED_INVALID'});
 const bad=structuredClone(x.e);bad.full_source_coverage[0].raw_payload_json=JSON.stringify({text:'שלום מר קראב ולא תודה'});bad.full_source_coverage[0].raw_sha256=sha(bad.full_source_coverage[0].raw_payload_json);const q=T.project(p,x.video,x.scope,bad,{modelReview:true}),ledger=M.makeLedger(p,q,bad,sha('fixture candidate'));
 assert.ok(ledger.blockers.some(b=>b.code==='SUBSTANTIVE_MISMATCH'));const data={ledger,parent_sha256:ledger.parent_sha256,candidate_sha256:ledger.candidate_sha256,evidence_sha256:ledger.evidence_sha256,ledger_sha256:T.digest(ledger)};assert.throws(()=>M.validateReview(ledger,'editor:ed',reviewerDecision(data)),{code:'MEDIA_ASR_MODEL_REVIEW_INVALID'});const held=M.validateReview(ledger,'editor:ed',reviewerDecision(data,'hold'));assert.equal(held.verdict,'hold');assert.equal(held.human_audio_verified,false);
});

test('existing job model reviewer is exact editor bearer only, with scoped review receipt and CAS',async t=>{
 const x=modelReviewFixture(),h=await setup(t,x.video,null,{queue:{targetedEnabled:true,modelReviewEnabled:true},demo:[x.meta,x.bytes]}),q=h.queue,plan=await h.lib.preview(user,{audience:'public',target:'editor:*'});await h.lib.start('owner',plan.batch_id,true);const job=await q.nextForDot('ed');
 const {createRelayAuth}=require('../news/newsRelayAuth'),worker=(await createRelayAuth({db:h.db}).issue('synthetic','owner')).key_id;
 const {createNewsEditorAuth}=require('../news/newsEditorAuth'),auth=createNewsEditorAuth({db:h.db}),reviewer=await auth.createEditor('owner','independent synthetic fixture'),other=await auth.createEditor('owner','wrong fixture');
 const key='existing-model-review-1',request={request_id:key,mode:'targeted_v1',review_mode:'editorial_model_review',reviewer_id:'editor:'+reviewer.editor_id,expected_asr_sha256:x.meta.sha256,expected_revision:1,source_rows:x.scope,reason:'Synthetic independent editorial'};
 await q.repair.create(job.job_id,'owner',request);const claim=await q.repair.claim(job.job_id,key,worker);const staged=await q.repair.stageTargeted(job.job_id,key,worker,claim.worker_generation,x.e);assert.equal(staged.model_review_status,'pending');
 const express=require('express'),app=express(),{mountMentorRoutes}=require('../mediaqueue/mentorRoutes'),pass=(req,res,next)=>next();mountMentorRoutes(app,{service:()=>h.lib,requireUser:async()=>null,requireCsrf:()=>false,editorAuth:()=>auth,ownerActor:async()=>({id:'owner'}),limit:pass,uploadLimit:pass});
 const server=await new Promise(resolve=>{const s=app.listen(0,()=>resolve(s));});t.after(()=>new Promise(r=>server.close(r)));const url='http://127.0.0.1:'+server.address().port+'/api/mentor-archive/editor/targeted-review/repair/'+key;
 const call=async(method,token,body)=>{const r=await fetch(url,{method,headers:{...(token?{authorization:'Bearer '+token}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()};};
 assert.equal((await call('GET',null)).status,403);assert.equal((await call('GET',h.token)).status,403);assert.equal((await call('GET',other.key)).status,404);
 const preview=await call('GET',reviewer.key);assert.equal(preview.status,200);const data=preview.data.review;assert.equal(data.ledger.blockers.length,0);
 const mt=require('../mediaqueue/mentorTools'),actor={role:'editor',user_id:'owner',target:'editor:'+reviewer.editor_id};assert.equal(mt.tools(false).some(x=>x.name.startsWith('mentor_model_review_')),false);assert.equal(mt.tools(true).filter(x=>x.name.startsWith('mentor_model_review_')).length,3);
 assert.equal((await mt.call(h.lib,{role:'assistant',user_id:'owner',target:'assistant:fixture'},'mentor_model_review_assignments',{})).ok,false);
 const assignments=await mt.call(h.lib,actor,'mentor_model_review_assignments',{});assert.equal(assignments.items.length,1);assert.equal(assignments.items[0].request_id,key);
 const page=await mt.call(h.lib,actor,'mentor_model_review_get',{kind:'repair',request_id:key,section:'rows',offset:1,limit:1});assert.equal(page.review.items.length,1);assert.equal(page.review.items[0].id,'r:1');assert.equal(page.review.ledger_sha256,data.ledger_sha256);assert.ok(Object.keys(page.review.references).length>0);

 const receipt=reviewerDecision(data),bad=structuredClone(receipt);bad.ledger_sha256='a'.repeat(64);assert.equal((await call('POST',reviewer.key,bad)).status,422);assert.equal((await call('POST',other.key,receipt)).status,404);
 const result=await call('POST',reviewer.key,receipt);assert.equal(result.status,200);assert.equal(result.data.review.review.human_audio_verified,false);assert.equal(result.data.review.review.reviewer,'editor:'+reviewer.editor_id);
 const p=await q.repair.preview(job.job_id,key,'owner'),confirm={expected_asr_sha256:x.meta.sha256,candidate_asr_sha256:p.new_asr_sha256,evidence_sha256:p.evidence_sha256,review_sha256:p.review_sha256,expected_revision:1,owner_token:p.owner_token};
 await q.repair.confirm(job.job_id,key,'owner',confirm);assert.equal((await q.get(job.job_id)).asr_zip_sha256,p.new_asr_sha256);assert.equal((await call('POST',reviewer.key,receipt)).data.review.repeat,true);
});

test('extra native lexical speech inside a revised row is not exempted by scope; local/absolute mismatch blocks model review',()=>{
 const x=independentFixture(),T=require('../mediaqueue/asrTargetedRevision'),M=require('../mediaqueue/asrModelReview');
 const make=(brokenLocal=false)=>{const z=new Zip(x.bytes),manifest=JSON.parse(z.readAsText('manifest.json')),w=JSON.parse(z.readAsText('raw/windows.jsonl'));
  const extra={start:1.4,end:1.6,text:'לא',words:[{word:'לא',start:1.4,end:1.6}]};w.model_segments_absolute.splice(2,0,extra);w.model_segments_local.splice(2,0,brokenLocal?{...extra,words:[{word:'לא',start:1.45,end:1.6}]}:extra);
  const data=Buffer.from(JSON.stringify(w)+'\n');z.updateFile('raw/windows.jsonl',data);manifest.files['raw/windows.jsonl']={bytes:data.length,sha256:sha(data)};z.updateFile('manifest.json',Buffer.from(JSON.stringify(manifest)));const bytes=z.toBuffer(),parent=T.readParent(bytes,x.video,x.e.source_audio_sha256),e={...structuredClone(x.e),...parent.pins};
  return {parent,e};};
 for(const broken of [false,true]){const {parent,e}=make(broken),q=T.project(parent,x.video,x.scope,e,{modelReview:true});assert.equal(q.full_source_coverage.verified,false);assert.equal(q.review_gate,'human_audio');const ledger=M.makeLedger(parent,q,e,sha('synthetic'));assert.ok(ledger.blockers.some(b=>b.code=== (broken?'NATIVE_WORD_INTERVAL':'SUBSTANTIVE_MISMATCH')));}
});


test('owner best available original stays immutable, requires explicit rights and separate quality confirmation',async t=>{
 const x=targetedFixture(),h=await setup(t,x.video,null,{demo:[x.meta,x.bytes],noIngest:true});
 const admission={mode:'best_available_v1',source_review_status:'review_required',source_zip_sha256:x.meta.sha256,hold_sha256:'a'.repeat(64),reason:'Residual ASR uncertainty'};
 const meta={...x.meta,admission};
 await assert.rejects(h.lib.ingest({user_id:'other'},meta,x.bytes),{code:'MENTOR_BEST_AVAILABLE_OWNER'});
 await assert.rejects(h.lib.ingest(h.pc,{...meta,admission:{...admission,source_zip_sha256:'b'.repeat(64)}},x.bytes),{code:'MENTOR_BEST_AVAILABLE_INVALID'});
 await assert.rejects(h.lib.ingest(h.pc,{...meta,admission:{...admission,source_review_status:'ready'}},x.bytes),{code:'MENTOR_BEST_AVAILABLE_INVALID'});
 const [m,b]=sample('tRc41Zd8sQG');await assert.rejects(h.lib.ingest(h.pc,{...m,admission:{...admission,source_zip_sha256:m.sha256}},b),{code:'MENTOR_BAD_ARCHIVE'});
 const a=await h.lib.ingest(h.pc,meta,x.bytes);
 assert.equal(a.admission.human_audio_verified,false);assert.equal(a.admission.source_review_status,'review_required');assert.equal(await h.queue.nextForDot('ed'),null);
 assert.equal((await h.lib.ingest(h.pc,meta,x.bytes)).asset_id,a.asset_id);
 assert.equal((await h.lib.receipts(h.pc,meta.playlist_id)).items[0].admission.hold_sha256,admission.hold_sha256);
 await assert.rejects(h.lib.ingest(h.pc,{...meta,admission:{...admission,hold_sha256:'b'.repeat(64)}},x.bytes),{code:'MENTOR_BEST_AVAILABLE_CONFLICT'});
 const p=await h.lib.preview(user,{ids:[a.asset_id],audience:'public',target:'editor:*',new_collection:'Best available synthetic'});
 assert.equal(p.rows[0].metrics.admission.source_review_status,'review_required');
 await assert.rejects(h.lib.start('owner',p.batch_id,false,true),{code:'MENTOR_RIGHTS'});
 await assert.rejects(h.lib.start('owner',p.batch_id,true),{code:'MENTOR_BEST_AVAILABLE_CONFIRM'});
 await h.lib.start('owner',p.batch_id,true,true);
 const job=await h.queue.nextForDot('ed');assert.equal(job.asr_zip_sha256,x.meta.sha256);assert.equal(job.asr_repair_count,0);
 assert.equal(job.mentor.source_admission.source_review_status,'review_required');assert.equal(job.mentor.source_admission.human_audio_verified,false);assert.equal(job.mentor.source_admission.owner_confirmed_by,'owner');
 assert.deepEqual(fs.readFileSync(path.join(h.dir,'media-queue','asr',x.meta.sha256+'.zip')),x.bytes);
 assert.equal((await h.lib.start('owner',p.batch_id,true,true)).already,true);
});

test('paired best-available device admits verified decoder whitespace once without changing original archive',async t=>{
 const x=targetedFixture({native:true}),z=new Zip(x.bytes),m=JSON.parse(z.readAsText('manifest.json'));
 const data=JSON.parse(z.readAsText('raw/segments.json')),w=JSON.parse(z.readAsText('raw/windows.jsonl'));
 const word={start:1.02,end:1.16,word:'\n',probability:.67};
 const blank={start:word.start,end:word.end,text:'\n',words:[word],source_window_index:0,source_model_segment_index:3,
   word_provenance:[{window_index:0,model_segment_index:3,model_word_index:0,raw_word:word}]};
 data.segments.splice(1,0,blank);
 const observation={start:word.start,end:word.end,text:'\n',words:[word]};
 w.model_segments_absolute.push(observation);w.model_segments_local.push(observation);w.absolute_offset_seconds=0;
 for(const [name,body] of Object.entries({'raw/segments.json':JSON.stringify(data),'raw/segments.jsonl':data.segments.map(JSON.stringify).join('\n')+'\n','raw/windows.jsonl':JSON.stringify(w)+'\n'})){
  const b=Buffer.from(body);z.updateFile(name,b);m.files[name]={bytes:b.length,sha256:sha(b)};
 }
 m.segments=data.segments.length;z.updateFile('manifest.json',Buffer.from(JSON.stringify(m)));
 const bytes=z.toBuffer(),base={...x.meta,sha256:sha(bytes)},h=await setup(t,x.video,null,{demo:[base,bytes],noIngest:true});
 const meta={...base,admission:{mode:'best_available_v1',source_review_status:'review_required',source_zip_sha256:base.sha256,hold_sha256:'a'.repeat(64),reason:'Synthetic held source'}};
 await assert.rejects(h.lib.ingest(h.pc,base,bytes),{code:'MENTOR_BAD_ARCHIVE'});
 await assert.rejects(h.lib.ingest({user_id:'other'},meta,bytes),{code:'MENTOR_BEST_AVAILABLE_OWNER'});
 const a=await h.lib.ingest(h.pc,meta,bytes);
 assert.equal(a.admission.human_audio_verified,false);
 assert.equal((await h.lib.ingest(h.pc,meta,bytes)).asset_id,a.asset_id);
 assert.equal(await h.queue.nextForDot('ed'),null);
 const p=await h.lib.preview(user,{ids:[a.asset_id],audience:'public',target:'editor:*',new_collection:'Synthetic held decoder whitespace'});
 assert.equal(p.rows[0].metrics.segments,3);
 assert.equal(p.rows[0].metrics.decoder_whitespace_rows,1);
 await assert.rejects(h.lib.start('owner',p.batch_id,true),{code:'MENTOR_BEST_AVAILABLE_CONFIRM'});
 await h.lib.start('owner',p.batch_id,true,true);
 assert.deepEqual(fs.readFileSync(path.join(h.dir,'media-queue','asr',base.sha256+'.zip')),bytes);
 assert.equal((await h.queue.nextForDot('ed')).asr_zip_sha256,base.sha256);
});

test('learner plugin sees only granted clips and cannot issue or publish tasks by previewing', async t => {
  const h = await setup(t);
  const { call } = require('../mediaqueue/mentorTools');
  const run = (name, args = {}) => call(h.lib, assistant, name, args);
  assert.equal((await run('mentor_catalog')).total, 0);
  await h.lib.grant('owner', [h.asset.asset_id], 'assistant:*');
  assert.equal((await run('mentor_catalog')).total, 1);
  const plan = await run('mentor_plan', { course: true });
  assert.equal(plan.audience, 'private');
  const filter = { batch_id: plan.batch_id };
  assert.equal((await run('mentor_tasks', filter)).total, 0);
  await h.lib.start('owner', plan.batch_id);
  assert.equal((await run('mentor_tasks', filter)).total, 1);
  const { task } = await run('mentor_take_private', filter);
  const req = { task_id: task.task_id, lease_generation: task.lease_generation };
  const decline = await run('mentor_decline_private', { ...req, reason: 'Unusable test recording' });
  assert.equal(decline.declined, true);
  assert.equal((await run('mentor_tasks', filter)).tasks[0].status, 'declined');
  assert.equal((await run('mentor_deliver_private', req)).ok, false);
  assert.equal(h.delivered.length, 0);
  assert.equal((await h.publication.getPublicMediatheque()).items.length, 0);
});
