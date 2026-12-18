'use strict';
// Explicit local acceptance harness. Never loads production .env or credentials.
// LP_VIDEO_ACCEPTANCE_DIR contains private inputs (pilot.json, long-source-rows.json,
// long-timing.json). All mutations target its isolated test DB through MCP.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {randomBytes,createHash}=require('node:crypto'),{spawn}=require('node:child_process');
const sqlite3=require('sqlite3'),assert=require('node:assert/strict');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../smoke-server-env');
const {REQUIRED_CONSENT_VERSION}=require('../../db/learnerArtifactsRepo');
const dir=process.env.LP_VIDEO_ACCEPTANCE_DIR;if(!dir||!path.isAbsolute(dir))throw Error('Private absolute acceptance directory required');
const data=path.join(dir,'isolated-server-'+Date.now());fs.mkdirSync(data,{recursive:true});
if(fs.existsSync(path.join(data,'app.db')))throw Error('Use a fresh isolated-server directory; preserve the prior evidence');
const root=path.resolve(__dirname,'../..'),secret=randomBytes(24).toString('hex'),ticket=randomBytes(24).toString('hex');
const child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:root,env:{...smokeServerEnv(data,0),AUTH_BOOTSTRAP_SECRET:secret,TTS_ENABLED:'false'},stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
let base,db,proxy,log='',links={};child.stderr.on('data',b=>{log=(log+b).slice(-3000)});
const run=(sql,a)=>new Promise((res,rej)=>db.run(sql,a,e=>e?rej(e):res()));
async function login(){const r=await fetch(base+'/api/auth/bootstrap-login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({secret})});assert.equal(r.status,200);return {cookies:r.headers.getSetCookie(),body:await r.json()};}
const probe=`(()=>{const send=x=>fetch('/__accept/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ua:navigator.userAgent,at:new Date().toISOString(),path:location.pathname,...x})}).catch(()=>{});
let seen=false;const ready=setInterval(()=>{let rows=document.querySelectorAll('#proTable tbody tr').length,buttons=document.querySelectorAll('.smk-row-replay').length;if(rows&&buttons&&!seen){seen=true;clearInterval(ready);send({kind:'ready',rows,buttons,context:document.body.innerText.match(/Контекстный перевод[^\\n]*/)?.[0]||''});}},500);
document.addEventListener('click',e=>{const b=e.target.closest('.smk-row-replay');if(!b)return;const row=Number(b.closest('tr')?.dataset.rowIdx),start=performance.now(),frames=[];function frame(now){const a=window.StudioMediaKaraoke?.getAudioEl();frames.push({ms:Math.round(now-start),t:a?.currentTime,paused:a?.paused,active:[...document.querySelectorAll('#proTable tr[data-row-idx="'+row+'"] .smk-word-active')].map(x=>x.dataset.wOffset)});if(now-start<5000)requestAnimationFrame(frame);else send({kind:'play',row,frames});}requestAnimationFrame(frame);},true);
window.addEventListener('error',e=>send({kind:'error',message:String(e.message)}));window.addEventListener('unhandledrejection',e=>send({kind:'rejection',message:String(e.reason?.message||e.reason)}));})();`;
async function start(){
  base='http://127.0.0.1:'+await waitForSmokeServer(child,45000);await waitForSmokeHealth(base,{timeoutMs:65000});
  const owner=await login(),cookie=owner.cookies.map(x=>x.split(';')[0]).join('; ');
  const consent=await fetch(base+'/api/auth/consent',{method:'POST',headers:{cookie,'content-type':'application/json','X-LP-CSRF':owner.body.csrf},body:JSON.stringify({key:'cloud_texts',granted:true,version:REQUIRED_CONSENT_VERSION})});assert.equal(consent.status,200);
  db=new sqlite3.Database(path.join(data,'app.db'));await run('PRAGMA busy_timeout=5000',[]);
  const token=randomBytes(24).toString('hex'),at=new Date().toISOString();
  await run('INSERT INTO assistant_oauth_clients(client_id,client_name,redirect_uris_json,created_at) VALUES(?,?,?,?)',['video-preview','Video acceptance','[]',at]);
  await run('INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at,scope) VALUES(?,?,?,?,?,?)',['video-preview',owner.body.user.id,'video-preview','Video acceptance',at,'orders']);
  await run('INSERT INTO assistant_tokens(token_sha256,connection_id,user_id,kind,expires_at) VALUES(?,?,?,?,?)',[createHash('sha256').update(token).digest('hex'),'video-preview',owner.body.user.id,'access',new Date(Date.now()+86400000).toISOString()]);
  async function rpc(name,args){const r=await fetch(base+'/mcp/assistant',{method:'POST',headers:{authorization:'Bearer '+token,accept:'application/json, text/event-stream','content-type':'application/json','mcp-protocol-version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});assert.equal(r.status,200);const b=await r.text(),json=JSON.parse(b.startsWith('event:')?b.split(/\r?\n/).filter(x=>x.startsWith('data:')).at(-1).slice(5):b);assert.ok(json.result,JSON.stringify(json));return json.result.structuredContent;}
  const pilot=JSON.parse(fs.readFileSync(path.join(dir,'pilot.json'),'utf8'));
  const long=JSON.parse(fs.readFileSync(path.join(dir,'long-source-rows.json'),'utf8'));
  const timing=JSON.parse(fs.readFileSync(path.join(dir,'long-timing.json'),'utf8'));
  const report={started:at,mode:'isolated private acceptance, no production mutation',lessons:{}};
  for(const [name,create,rows] of [
    ['short',{...pilot.create,title:'Приёмка: 2 строки, отдельная копия'},pilot.part.rows],
    ['long',{text:long.map(r=>r.he_plain).join('\n'),title:'Приёмка: 1000 строк, отдельная копия',source:{kind:'youtube',url:timing.source,offset_seconds:timing.offset_seconds},options:{en:false}},long.map((r,i)=>({...r,timing:{start:timing.lines[i].start,end:timing.lines[i].end},words:timing.lines[i].words}))]
  ]){
    const made=await rpc('create_material',create);assert.ok(made.order,JSON.stringify(made));const id=made.order.order_id;
    assert.equal((await rpc('create_material',create)).order.order_id,id);
    const source_rejections=[];
    for(let from=0;from<rows.length;from+=100){
      const part={order_id:id,row_from:from,row_to:Math.min(from+99,rows.length-1),rows:rows.slice(from,from+100)};
      let r=await rpc('submit_part',part);
      while(!r.ok&&r.error==='ORDER_VIDEO_WORDS_INVALID'&&Array.isArray(part.rows[r.detail.row-from]?.words)){
        source_rejections.push({order_index:r.detail.row,reason:r.error,action:'preserve row interval; omit untrusted word layer; source evidence retained unchanged'});
        delete part.rows[r.detail.row-from].words;r=await rpc('submit_part',part);
      }
      assert.equal(r.ok,true,JSON.stringify(r));if(from===0)assert.equal((await rpc('submit_part',part)).ok,true);
    }
    const quality=await rpc('preview_video_order',{order_id:id});assert.equal(quality.ready,true,JSON.stringify(quality));
    const done=await rpc('finish_order',{order_id:id});assert.equal(done.status,'READY',JSON.stringify(done));
    assert.equal((await rpc('finish_order',{order_id:id})).text_key,done.text_key);
    links[name]='/library.html?open='+encodeURIComponent(done.text_key);
    const delivered=await fetch(base+'/api/learner/artifacts/get?key='+encodeURIComponent(done.text_key),{headers:{cookie}}).then(r=>r.json());
    const saved=delivered.payload.texts[0];assert.equal(saved.rows.length,rows.length);
    assert.deepEqual(saved.rows.map(r=>r.order_index),rows.map((_,i)=>i));
    report.lessons[name]={order_id:id,url:done.url,rows:rows.length,quality:done.video_quality,source_rejections,
      text_sha256:createHash('sha256').update(saved.rows.map(r=>r.hebrew_plain).join('\n')).digest('hex'),retries:'create, first part, finish: same ID'};
  }
  fs.writeFileSync(path.join(dir,'acceptance-report.json'),JSON.stringify(report,null,2));
  proxy=http.createServer(async(req,res)=>{
    try{
      const u=new URL(req.url,'http://preview');
      if(u.pathname==='/__accept/start'&&u.searchParams.get('ticket')===ticket){
        const signed=await login();res.writeHead(302,{'set-cookie':[...signed.cookies,'lp_video_preview='+ticket+'; Path=/; HttpOnly; SameSite=Lax'],location:'/__accept/','cache-control':'no-store'});res.end();return;
      }
      if(!(req.headers.cookie||'').split(';').some(x=>x.trim()==='lp_video_preview='+ticket)){res.writeHead(403,{'content-type':'text/plain'});res.end('Private preview. Use the invitation link.');return;}
      if(u.pathname==='/__accept/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});res.end('<meta name="viewport" content="width=device-width"><h1>Приватная приёмка видеоуроков</h1><p>Отдельная тестовая база. Оригинальные уроки не меняются.</p><p><a href="'+links.short+'">Короткий урок — 2 строки</a></p><p><a href="'+links.long+'">Длинный урок — 1000 строк</a></p><p>В коротком: три повтора первой строки, затем второй; обновить страницу и повторить. В длинном: начало, середина и конец. Подтвердите в чате устройство, звук и наблюдения.</p>');return;}
      if(u.pathname==='/__accept/probe.js'){res.writeHead(200,{'content-type':'application/javascript','cache-control':'no-store'});res.end(probe);return;}
      if(u.pathname==='/__accept/result'&&req.method==='POST'){let raw='';for await(const b of req){raw+=b;if(raw.length>250000)throw Error('Result too large');}const value=JSON.parse(raw);fs.appendFileSync(path.join(dir,'device-evidence.jsonl'),JSON.stringify(value)+'\n');res.writeHead(204);res.end();return;}
      if(u.pathname.startsWith('/api/auth/bootstrap')){res.writeHead(403);res.end();return;}
      const headers={...req.headers,host:new URL(base).host,'accept-encoding':'identity'};
      if(headers.origin)headers.origin=base;if(headers.referer)headers.referer=base+'/';
      const upstream=http.request(base+req.url,{method:req.method,headers},r=>{
        if(String(r.headers['content-type']).includes('text/html')){const chunks=[];r.on('data',b=>chunks.push(b));r.on('end',()=>{let html=Buffer.concat(chunks).toString().replace('</body>','<script src="/__accept/probe.js"></script></body>');const h={...r.headers};delete h['content-length'];delete h['content-encoding'];h['cache-control']='no-store';res.writeHead(r.statusCode,h);res.end(html);});}
        else {res.writeHead(r.statusCode,r.headers);r.pipe(res);}
      });upstream.on('error',()=>{res.writeHead(502);res.end();});req.pipe(upstream);
    }catch(e){res.writeHead(500);res.end('Preview error');}
  });
  await new Promise(r=>proxy.listen(0,'127.0.0.1',r));
  const port=proxy.address().port;
  fs.writeFileSync(path.join(dir,'access.json'),JSON.stringify({proxy_port:port,local_start:'http://127.0.0.1:'+port+'/__accept/start?ticket='+ticket,links,pid:process.pid,data_dir:data},null,2));
  console.log(JSON.stringify({ready:true,proxy_port:port,short_rows:2,long_rows:1000,evidence_dir:dir}));
}
start().catch(e=>{console.error(e.message,log);child.kill();process.exitCode=1;});
process.on('SIGINT',()=>{proxy?.close();db?.close();child.kill();process.exit();});
