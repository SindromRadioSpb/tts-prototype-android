'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {createHash, randomBytes} = require('node:crypto');
const { registerYael, validateBank, MAX_BANK_BYTES } = require('./backend.cjs');
const { createCatalog } = require('./catalog.cjs');
const ex = require('./exams.cjs');

const root = __dirname;
const html = path.join(root,'client/index.html');
const scriptFiles = {'client.js':'client.js','return.js':'return.js','app.css':'app.css','theme.js':'theme.js','lesson-shell.js':'lesson-shell.js','lesson.css':'lesson.css'};
// Lesson → the trainer skill it prepares for (the sets offered at its end).
const lessonKind = {'01':'C','02':'R','03':'G','04':'W'};
const attr = v => String(v).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
// The trainer's device scope (client.js): the same 31-hash of the account id, so lesson progress shows on its home.
const clientScope = id => { let h = 0; for (const c of String(id || 'acct')) h = (h * 31 + c.charCodeAt(0)) >>> 0; return 'u' + h.toString(36); };
let sharedCatalog = null;
const getCatalog = () => sharedCatalog;
const lessonIds = ['01','02','03','04'];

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
  const lessons = selected === 'off' ? null : Object.fromEntries(lessonIds.map(id=>
    [id,fs.readFileSync(path.join(root,'lessons',id+'.html'),'utf8')]));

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
  const importTick=()=>{
    if(!dbReady()){if(++importTries<60){const t=setTimeout(importTick,2000);t.unref?.();}return;}
    catalog.importDir(path.resolve(dataDir,'yael','exams'))
      .then(r=>{if(r.imported||r.failed.length)console.log('[yael] exams import',JSON.stringify(r));}).catch(()=>{});
  };
  {const t=setTimeout(importTick,1500);t.unref?.();}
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
  app.get('/yael/lesson/:id',async (req,res)=>{
    if(!Object.hasOwn(lessons,req.params.id))return res.sendStatus(404);
    const nonce=randomBytes(18).toString('base64');
    htmlPolicy(res,nonce);
    const auth=await identity(req);
    const scope=auth?createHash('sha256').update('lp-yael:v1:'+auth.user.id).digest('hex').slice(0,24):'guest';
    let sets=[];
    try {
      const kind=lessonKind[req.params.id], list=sharedCatalog?await sharedCatalog.list():[];
      sets=list.filter(e=>kind==='W'?e.kind==='mock':e.kind==='section'&&(e.sections||[]).some(x=>x.kind===kind)).slice(0,3)
        .map(e=>({slug:e.slug,title:String((e.title&&e.title.ru)||e.slug)}));
    } catch { sets=[]; }
    // The trainer's shell around the lesson: one top bar, its theme and look, the step counter and the way back.
    const shell='<link rel="stylesheet" href="/yael/app.css?v=4"><link rel="stylesheet" href="/yael/lesson.css?v=4"><script src="/yael/theme.js?v=4"></script>'
      +'<div class="topbar"><div class="wrap"><a class="brand" href="/yael"><span class="brand-mark" aria-hidden="true">י</span><span>Подготовка к YAEL</span></a><span class="spacer"></span>'
      +'<button class="icon-btn" id="theme-btn" type="button" hidden>🌗</button><a class="btn small ghost" id="yael-back" href="/yael#lessons">← Все уроки</a></div></div>'
      +'<script src="/yael/lesson-shell.js?v=4" defer data-lesson="'+attr(req.params.id)+'" data-scope="'+attr(auth?clientScope(auth.user.id):'guest')+'" data-sets="'+attr(JSON.stringify(sets))+'"></script>';
    const rendered=lessons[req.params.id].replace(/<nav class="yael-course-bar"[\s\S]*?<\/nav><script src="\/yael\/return\.js" defer><\/script>/,()=>shell)
      .replaceAll('YAEL_SCRIPT_NONCE',nonce).replaceAll('YAEL_LEARNER_SCOPE','lp-yael:'+scope);
    return res.type('html').send(rendered);
  });
  return selected;
}

module.exports={register,betaMode,configuredMode,getCatalog};
