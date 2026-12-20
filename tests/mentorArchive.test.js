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
const migrations=[20,56,57,58,63,67,68,69,78,99,100,101,102,103,105,112,114,122,123,124,125,130,132];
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
async function setup(t){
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
 const publication=createPublicationRepo({db,dataDir:dir}),queue=createMediaQueue({db,dataDir:dir});
 let lib, delivered=[];
 const publisher=createDailyPublisher({repo:publication,queue,ownerActor,mentor:()=>lib});
 const work=createOrderWork({repo:createOrdersRepo({db}),artifacts:{hasConsentVersioned:async()=>({ok:true}),put:async(u,via,data)=>{delivered.push({u,via,data});return {ok:true};}}});
 lib=createMentorLibrary({db,dataDir:dir,publication,queue,ownerActor,work,consent:async()=>true,
    known:async()=>({manual:{'שלום#noun':'known','עולם#noun':'learning'}}),publish:publisher.publish});
 const token='lppl_'+'a'.repeat(64);
 await lib.link('owner',sha(token));
 const pc=await lib.device(token);
 const demo=sample();
 const asset=await lib.ingest(pc,...demo);
 return {lib,queue,pc,asset,token,demo,db,dir,delivered,publication,publisher};
}
async function submit(h,id,vid=name){
 const job=await h.queue.takeForDot(id,'ed');
 const {bytes}=await buildMediaArchive({job,segments:[{i:0,start_ms:0,end_ms:3000,text:lesson.he_plain}],
  audio:{sha256:sha(vid),bytes:2000,duration_ms:4000},rows:{0:lesson},title:vid,label:'editor',exportedAt:'2026-01-01T00:00:00Z'});
 return h.publisher.publish(id,'ed',bytes);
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
 const a={task_id:task.task_id};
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
 assert.ok((await l.review('owner',tid,'approve',review.sha)).url);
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
 await l.review('owner',tid,'approve',check.sha);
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
 const attempt=buf=>h.publisher.publish(job.job_id,'ed',buf);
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
