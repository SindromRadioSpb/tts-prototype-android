'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {createHash, randomBytes} = require('node:crypto');
const { registerYael, validateBank, MAX_BANK_BYTES } = require('./backend.cjs');

const root = __dirname;
const html = path.join(root,'client/index.html');
const scriptFiles = {'client.js':'client.js','return.js':'return.js'};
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
    res.set('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; script-src ${scripts}; connect-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'`);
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
  registerYael(app,{getDb,requireUser:needIdentity,requireCsrf,loadBank});
  app.get('/api/yael/availability',async (_req,res)=>{
    const diagnosticsReady=await loadBank().then(()=>require('../db/migrate').getMigrationsHealth().ok,()=>false);
    res.json({available:true,diagnosticsReady});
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
    const rendered=lessons[req.params.id].replaceAll('YAEL_SCRIPT_NONCE',nonce).replaceAll('YAEL_LEARNER_SCOPE','lp-yael:'+scope);
    return res.type('html').send(rendered);
  });
  return selected;
}

module.exports={register,betaMode,configuredMode};
