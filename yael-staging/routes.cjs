'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {createHash, randomBytes} = require('node:crypto');
const { registerYael, validateBank, MAX_BANK_BYTES } = require('./backend.cjs');
const { createCatalog } = require('./catalog.cjs');
const ex = require('./exams.cjs');

const root = __dirname;
const html = path.join(root,'client/index.html');
const scriptFiles = {'client.js':'client.js','app.css':'app.css','theme.js':'theme.js'};
const lessonsV2 = require('./lessons.cjs');
let sharedCatalog = null, sharedLessons = null;
const getCatalog = () => sharedCatalog;
const getLessons = () => sharedLessons;

function betaMode(raw) {
  // An invalid flag fails closed. The release explicitly opts in only on deployment.
  return ['preview','enabled'].includes(String(raw||'').trim()) ? String(raw).trim() : 'off';
}

function configuredMode(envValue, dataDir) {
  if (envValue !== undefined) return betaMode(envValue);
  // Operator-controlled volume file, never writable through the YAEL HTTP routes.
  const file = path.resolve(dataDir,'yael','beta.mode');
  try {
    const stat=fs.lstatSync(file);
    if (stat.isFile() && stat.size<=16) return betaMode(fs.readFileSync(file,'utf8'));
  } catch {}
  return 'off';
}

function register(app, {getDb,getIdentity,requireCsrf,jsonParser,mode,previewIds,dataDir}) {
  const selected = configuredMode(mode,dataDir);
  const allow = new Set(String(previewIds||'').split(',').map(x=>x.trim()).filter(Boolean));

  const unavailable = res => res.status(404).json({ok:false,error:'YAEL_UNAVAILABLE'});
  function noStore(res) {
    res.set('Cache-Control','private, no-store');
    res.set('Referrer-Policy','no-referrer');
    res.set('X-Robots-Tag','noindex, nofollow');
    res.vary('Cookie');
  }
  async function identity(req) {
    if (!Object.hasOwn(req,'yaelIdentity')) req.yaelIdentity=await getIdentity(req);
    return req.yaelIdentity;
  }
  app.use(['/yael','/api/yael'],async (req,res,next)=>{
    noStore(res);
    if (selected==='off')return unavailable(res);
    if (selected==='preview'){
      const auth=await identity(req);
      if(!auth || (auth.user.role!=='owner'&&!allow.has(auth.user.id)))return unavailable(res);
    }
    return next();
  });
  if (selected==='off')return selected;

  function htmlPolicy(res,nonce) {
    const scripts = nonce ? `'self' 'nonce-${nonce}'` : "'self'";
    res.set('Content-Security-Policy', `default-src 'none'; style-src 'self' 'unsafe-inline'; script-src ${scripts}; connect-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'`);
  }
  // Cookie-based write requests are gated before even the small JSON parser. The
  // real API handlers retain their own authorization via the request-scoped identity.
  app.use('/api/yael/attempts', async (req,res,next)=>{
    if (!['POST','PATCH'].includes(req.method))return next();
    const auth=await identity(req);
    if(!auth)return res.status(401).json({ok:false,error:'UNAUTHENTICATED'});
    if(!requireCsrf(req,res,auth))return;
    return jsonParser(req,res,(err)=>{
      if(err)return res.status(err.type==='entity.too.large'?413:400).json({ok:false,error:err.type==='entity.too.large'?'YAEL_REQUEST_TOO_LARGE':'YAEL_INVALID_JSON'});
      return next();
    });
  });
  const needIdentity=async(req,res)=>{
    const auth=await identity(req);
    if(auth)return auth;
    if(!res.headersSent)res.status(401).json({ok:false,error:'UNAUTHENTICATED'});
    return null;
  };
  const bankPath = path.resolve(dataDir,'yael','bank.r1.json');
  let cachedBank=null;
  const loadBank = async () => {
    try {
      const stat=await fs.promises.lstat(bankPath);
      if(!stat.isFile()||stat.size>MAX_BANK_BYTES)throw new Error();
      const signature=[stat.ino,stat.mtimeMs,stat.ctimeMs,stat.size].join(':');
      if(cachedBank?.signature===signature)return cachedBank.bank;
      const buffer=await fs.promises.readFile(bankPath);
      if(buffer.length>MAX_BANK_BYTES)throw new Error();
      const bank=JSON.parse(buffer);
      validateBank(bank);
      cachedBank={signature,bank};
      return bank;
    } catch {
      cachedBank=null;
      throw Object.assign(new Error('YAEL_BANK_UNAVAILABLE'),{status:503,code:'YAEL_BANK_UNAVAILABLE'});
    }
  };
  const catalog = createCatalog({getDb,loadDiagnostic:()=>loadBank()});
  sharedCatalog = catalog;
  registerYael(app,{getDb,requireUser:needIdentity,requireCsrf,loadBank,catalog});
  // Operator provisioning: DATA_DIR/yael/exams/*.json are upserted at start (unchanged files are no-ops).
  const dbReady=()=>{try{return Boolean(require('../db/migrate').getMigrationsHealth().ok&&getDb());}catch{return false;}};
  let importTries=0;
  // The database is busy while the rest of the server starts: both imports are idempotent, so a busy file is retried.
  const busy=r=>r.failed.some(f=>f.code==='SQLITE_BUSY');
  const importTick=()=>{
    if(!dbReady()){if(++importTries<60){const t=setTimeout(importTick,2000);t.unref?.();}return;}
    catalog.importDir(path.resolve(dataDir,'yael','exams'))
      .then(r=>{if(r.imported||r.failed.length)console.log('[yael] exams import',JSON.stringify(r));if(busy(r)&&++importTries<60){const t=setTimeout(importTick,3000);t.unref?.();}}).catch(()=>{});
  };
  {const t=setTimeout(importTick,1500);t.unref?.();}
  // Lessons v2 (docs/planning/YAEL_LESSONS_V2.md): repo seeds at start; a lesson dot edited is kept.
  // Lint context: every exam item stem, so a lesson check item is never a copy of an exam question.
  const examStems=async()=>{
    const out=new Map();
    for(const m of await catalog.list({includeHidden:true})){
      try{const {bank}=await catalog.get(m.slug,{includeHidden:true});
        for(const b of bank.blocks)for(const q of b.items)out.set(lessonsV2.normStem(q.stem),'экзамене «'+(m.title?.ru||m.slug)+'»');}catch{}
    }
    return out;
  };
  const lessonStore = lessonsV2.createLessons({getDb,examStems});
  sharedLessons = lessonStore;
  let seedTries=0;
  const seedTick=()=>{
    if(!dbReady()){if(++seedTries<60){const t=setTimeout(seedTick,2000);t.unref?.();}return;}
    lessonStore.seedDir(path.join(root,'lessons','v2'))
      .then(r=>{if(r.seeded||r.failed.length)console.log('[yael] lessons seed',JSON.stringify(r));if(busy(r)&&++seedTries<60){const t=setTimeout(seedTick,3000);t.unref?.();}}).catch(()=>{});
  };
  {const t=setTimeout(seedTick,1600);t.unref?.();}
  app.get('/api/yael/availability',async (_req,res)=>{
    const ready=dbReady();
    const diagnosticsReady=await loadBank().then(()=>ready,()=>false);
    const exams=ready?await catalog.list().then(l=>l.length,()=>0):0;
    res.json({available:true,diagnosticsReady,examsReady:exams>0});
  });
  // ---- catalog + guest practice (stateless: nothing is stored; an account keeps history) ----
  const sendErr=(res,e)=>{const known=/^YAEL_/.test(e?.code||'')&&Number.isInteger(e.status);res.status(known?e.status:500).json({ok:false,error:known?e.code:'YAEL_SERVICE_ERROR',detail:known?e.detail||null:null});};
  const parsed=(req,res,next)=>jsonParser(req,res,err=>err?res.status(400).json({ok:false,error:'YAEL_INVALID_JSON'}):next());
  app.get('/api/yael/exams',async(_req,res)=>{try{res.json({ok:true,exams:await catalog.list()});}catch(e){sendErr(res,e);}});
  app.get('/api/yael/exams/:slug',async(req,res)=>{
    try{const {meta,bank}=await catalog.get(req.params.slug);res.json({ok:true,exam:meta,bank:ex.draftBank(bank,true),kinds:ex.blockKinds(bank)});}catch(e){sendErr(res,e);}
  });
  const item=req=>typeof req.body?.item==='string'?req.body.item:'';
  app.post('/api/yael/exams/:slug/hint',parsed,async(req,res)=>{
    try{const {bank}=await catalog.get(req.params.slug);const level=Number(req.body?.level);
      if(![1,2,3].includes(level))return res.status(400).json({ok:false,error:'YAEL_INVALID_INPUT'});
      res.json({ok:true,hint:ex.hint(bank,item(req),level)});}catch(e){sendErr(res,e);}
  });
  app.post('/api/yael/exams/:slug/context',parsed,async(req,res)=>{
    try{const {bank}=await catalog.get(req.params.slug);res.json({ok:true,context:ex.context(bank,item(req))});}catch(e){sendErr(res,e);}
  });
  app.post('/api/yael/exams/:slug/check',parsed,async(req,res)=>{
    try{const {bank}=await catalog.get(req.params.slug);const answer=req.body?.answer;
      if(!Number.isInteger(answer)||answer<0||answer>3)return res.status(400).json({ok:false,error:'YAEL_INVALID_ANSWER'});
      res.json({ok:true,review:{...ex.itemReview(bank,item(req)),selected:answer}});}catch(e){sendErr(res,e);}
  });
  app.post('/api/yael/exams/:slug/grade',parsed,async(req,res)=>{
    try{const {bank}=await catalog.get(req.params.slug);const raw=req.body?.answers;
      if(raw===null||typeof raw!=='object'||Array.isArray(raw))return res.status(400).json({ok:false,error:'YAEL_INVALID_INPUT'});
      const ids=new Set(bank.blocks.flatMap(b=>b.items.map(q=>q.id)));const answers={};
      for(const [k,v] of Object.entries(raw))if(ids.has(k)&&Number.isInteger(v)&&v>=0&&v<=3)answers[k]=v;
      res.json({ok:true,bank,result:ex.score(bank,answers),kinds:ex.blockKinds(bank)});}catch(e){sendErr(res,e);}
  });

  // ---- lessons v2: the course map, a lesson without keys, and its checks (stateless) ----
  // ?draft=1 serves a lesson's pending draft — only to the owner, who reviews and publishes it from the trainer.
  const isOwner=async req=>{const auth=await identity(req);return auth&&auth.user.role==='owner'?auth:null;};
  const lessonFor=async req=>{
    if(req.query.draft!=='1')return lessonStore.get(req.params.slug);
    if(!await isOwner(req))throw Object.assign(new Error('YAEL_LESSON_NOT_FOUND'),{status:404,code:'YAEL_LESSON_NOT_FOUND'});
    return lessonStore.get(req.params.slug,{draft:true});
  };
  app.get('/api/yael/lessons',async(req,res)=>{
    try{
      const owner=req.query.drafts==='1'&&await isOwner(req);
      const drafts=owner?(await lessonStore.list({editor:true})).filter(l=>l.draft):[];
      res.json({ok:true,lessons:await lessonStore.list(),parts:lessonsV2.PARTS,skills:lessonsV2.publicSkills(),...(owner?{drafts}:{})});
    }catch(e){sendErr(res,e);}
  });
  app.get('/api/yael/lessons/:slug',async(req,res)=>{
    try{const L=await lessonFor(req);const out={ok:true,lesson:lessonsV2.draftLesson(L)};
      if(L.draftInfo){const raw=await lessonStore.get(req.params.slug,{draft:true,raw:true});const lint=await lessonStore.validate(raw.data).then(v=>v.lint);
        out.draft={...L.draftInfo,published:raw.published,lint};}
      res.json(out);}catch(e){sendErr(res,e);}
  });
  const answerOf=req=>{const a=req.body?.answer;return Number.isInteger(a)&&a>=0&&a<=3?a:null;};
  app.post('/api/yael/lessons/:slug/hint',parsed,async(req,res)=>{
    try{const L=await lessonFor(req);const level=Number(req.body?.level);
      if(![1,2,3].includes(level))return res.status(400).json({ok:false,error:'YAEL_INVALID_INPUT'});
      res.json({ok:true,hint:lessonsV2.lessonHint(L,item(req),level)});}catch(e){sendErr(res,e);}
  });
  app.post('/api/yael/lessons/:slug/context',parsed,async(req,res)=>{
    try{res.json({ok:true,context:lessonsV2.lessonContext(await lessonFor(req),item(req))});}catch(e){sendErr(res,e);}
  });
  app.post('/api/yael/lessons/:slug/check',parsed,async(req,res)=>{
    try{const a=answerOf(req);if(a===null)return res.status(400).json({ok:false,error:'YAEL_INVALID_ANSWER'});
      res.json({ok:true,...lessonsV2.lessonCheck(await lessonFor(req),item(req),a)});}catch(e){sendErr(res,e);}
  });
  app.post('/api/yael/lessons/:slug/worked',parsed,async(req,res)=>{
    try{res.json({ok:true,...lessonsV2.lessonWorked(await lessonFor(req))});}catch(e){sendErr(res,e);}
  });
  app.post('/api/yael/lessons/:slug/grade',parsed,async(req,res)=>{
    try{const raw=req.body?.answers;if(raw===null||typeof raw!=='object'||Array.isArray(raw))return res.status(400).json({ok:false,error:'YAEL_INVALID_INPUT'});
      res.json({ok:true,...lessonsV2.lessonGrade(await lessonFor(req),raw)});}catch(e){sendErr(res,e);}
  });
  // Owner: review and publish a draft from the trainer (the independent check of an author's lesson).
  const ownerWrite=async(req,res)=>{const auth=await isOwner(req);if(!auth){res.status(403).json({ok:false,error:'YAEL_FORBIDDEN'});return null;}
    if(!requireCsrf(req,res,auth))return null;return auth;};
  app.post('/api/yael/lessons/:slug/review',parsed,async(req,res)=>{
    const auth=await ownerWrite(req,res);if(!auth)return;
    try{res.json({ok:true,review:await lessonStore.review('owner:'+auth.user.id,req.params.slug,req.body||{},{owner:true})});}catch(e){sendErr(res,e);}
  });
  app.post('/api/yael/lessons/:slug/publish',parsed,async(req,res)=>{
    const auth=await ownerWrite(req,res);if(!auth)return;
    try{res.json({ok:true,lesson:await lessonStore.publish('owner:'+auth.user.id,req.params.slug,{owner:true})});}catch(e){sendErr(res,e);}
  });
  // An account's lesson progress, so a lesson started on the phone continues on the computer.
  app.get('/api/yael/lesson-progress',async(req,res)=>{
    const auth=await needIdentity(req,res);if(!auth)return;
    try{res.json({ok:true,progress:await lessonStore.progress(auth.user.id)});}catch(e){sendErr(res,e);}
  });
  app.put('/api/yael/lesson-progress/:slug',async(req,res,next)=>{
    const auth=await needIdentity(req,res);if(!auth)return;
    if(!requireCsrf(req,res,auth))return;
    req.yaelAuth=auth;next();
  },parsed,async(req,res)=>{
    try{res.json({ok:true,...await lessonStore.saveProgress(req.yaelAuth.user.id,req.params.slug,req.body?.data)});}catch(e){sendErr(res,e);}
  });

  function file(res,filePath){
    res.sendFile(filePath,{cacheControl:false,lastModified:false,etag:false});
  }
  app.get('/yael',(_req,res)=>{htmlPolicy(res);file(res,html);});
  app.get('/yael/attempt/:attemptId',async(req,res)=>{
    htmlPolicy(res);
    if(!await identity(req))res.status(401);
    return file(res,html);
  });
  app.get('/yael/:script',(req,res)=>Object.hasOwn(scriptFiles,req.params.script)?file(res,path.join(root,'client',scriptFiles[req.params.script])):res.sendStatus(404));
  // r1 lesson pages are gone: their links (history, bookmarks) land on the same place in the v2 course.
  app.get('/yael/lesson/:id',(req,res)=>{
    const slug=Object.hasOwn(lessonsV2.LEGACY,req.params.id)?lessonsV2.LEGACY[req.params.id]:'';
    res.redirect(302,slug?'/yael#lesson='+slug:'/yael#lessons');
  });
  return selected;
}

module.exports={register,betaMode,configuredMode,getCatalog,getLessons};
