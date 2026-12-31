'use strict';
// Assistant connector stage A, Task 5: the person's routes, the probe page and the server wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const sqlite3 = require('sqlite3');
const { parseHTML } = require('linkedom');
const { install } = require('../assistant/routes');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));

async function harness({ consent = true } = {}) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql') + mig('123_assistant_oauth.sql') + mig('124_assistant_display_name.sql') + mig('125_assistant_connection_scope.sql') + mig('130_assistant_receiver.sql') + mig('143_assistant_study_access.sql') + mig('144_learning_plans.sql') + mig('145_learning_plan_continuity.sql') + mig('147_word_review.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('ub','learner')");
  const app = express();
  let base = '';
  const wired = install(app, {
    db, origin: () => base,
    requireUser: async (req, res) => { const id = req.get('x-test-user'); if (!id) { res.status(401).json({ ok: false, error: 'AUTH_REQUIRED' }); return null; } return { user: { id, role: 'learner' }, session: { csrf: 'c-' + id } }; },
    requireCsrf: (req, res, auth) => (req.get('X-LP-CSRF') === auth.session.csrf ? true : (res.status(403).json({ ok: false, error: 'BAD_CSRF' }), false)),
    artifacts: { hasConsentVersioned: async () => (consent === 'old' ? { ok: false, reconsent: true } : { ok: !!consent, reconsent: false }), put: async () => ({ ok: true, stored: true }) },
  });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const as = (user, method, p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(user ? { 'x-test-user': user, 'X-LP-CSRF': 'c-' + user } : {}) }, body: body ? JSON.stringify(body) : undefined })
    .then(async r => ({ status: r.status, body: await r.json() }));
  return { base, db, wired, as, close: () => new Promise(r => server.close(r)) };
}

test('guest gets 401; a learner can create, list and cancel own orders, not another\'s', async (t) => {
  const h = await harness(); t.after(h.close);
  assert.equal((await h.as(null, 'GET', '/api/me/assistant')).status, 401);
  const c = await h.as('ua', 'POST', '/api/me/assistant/orders', { text: 'שלום\nתודה', title: 'Проба' });
  assert.equal(c.status, 201); assert.equal(c.body.order.status, 'QUEUED');
  const me = await h.as('ua', 'GET', '/api/me/assistant');
  assert.equal(me.body.mcp_url, h.base + '/mcp/assistant');
  assert.equal(me.body.connection, null);
  assert.equal(me.body.open_orders, 1);
  assert.equal(me.body.orders[0].lines, 2); assert.equal(me.body.orders[0].inputs, undefined);
  assert.ok(Array.isArray(me.body.orders[0].events));
  assert.equal((await h.as('ub', 'GET', '/api/me/assistant')).body.orders.length, 0);
  assert.equal((await h.as('ub', 'POST', `/api/me/assistant/orders/${c.body.order.order_id}/cancel`)).status, 404);
  assert.equal((await h.as('ua', 'POST', `/api/me/assistant/orders/${c.body.order.order_id}/cancel`)).status, 200);
  assert.equal((await h.as('ua', 'POST', '/api/me/assistant/orders', { text: '' })).body.error, 'ORDER_EMPTY');
});

test('mutations need CSRF', async (t) => {
  const h = await harness(); t.after(h.close);
  const r = await fetch(h.base + '/api/me/assistant/orders', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-user': 'ua' }, body: '{"text":"שלום"}' });
  assert.equal(r.status, 403);
});

test('order without cloud consent → 409 CLOUD_CONSENT_REQUIRED', async (t) => {
  const h = await harness({ consent: false }); t.after(h.close);
  const r = await h.as('ua', 'POST', '/api/me/assistant/orders', { text: 'שלום' });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'CLOUD_CONSENT_REQUIRED');
});

test('disconnect revokes at once', async (t) => {
  const h = await harness(); t.after(h.close);
  await exec(h.db, "INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at) VALUES('cn1','ua','ac1','dot','2026-12-10T00:00:00Z')");
  assert.equal((await h.as('ua', 'GET', '/api/me/assistant')).body.connection.client_name, 'dot');
  assert.equal((await h.as('ua', 'DELETE', '/api/me/assistant/connection')).status, 200);
  assert.equal((await h.as('ua', 'GET', '/api/me/assistant')).body.connection, null);
});

test('install mounts the connector: discovery, MCP challenge and registration', async (t) => {
  const h = await harness(); t.after(h.close);
  assert.equal((await fetch(h.base + '/.well-known/oauth-protected-resource/mcp/assistant')).status, 200);
  assert.equal((await fetch(h.base + '/mcp/assistant', { method: 'POST', body: '{}' })).status, 401);
  const reg = await fetch(h.base + '/assistant-oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://chatgpt.com/cb'] }) });
  assert.equal(reg.status, 201);
});

test('server installs the assistant routes', () => {
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(srv, /require\("\.\/assistant\/routes"\)\.install\(app,/);
});

async function page(state) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'assistant.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const { window, document } = parseHTML(html);
  const ctx = { window, document, console, URLSearchParams, setTimeout, clearTimeout, setInterval: () => 0, Date,
    location: { href: 'https://lp.test/assistant.html', pathname: '/assistant.html', search: '' },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async (u) => { if (u === '/api/auth/me') return { ok: true, status: 200, json: async () => ({ ok: true, user: { id: 'ua' }, csrf: 'c' }) };
      return { ok: true, status: 200, json: async () => state }; } };
  window.t = (k, p) => k + (p ? ' ' + JSON.stringify(p) : '');
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'assistant-page.js'), 'utf8'), ctx);
  await window.AssistantPage.ready;
  return document;
}

test('page renders connection and order statuses from the API', async () => {
  const now = Date.now();
  const doc = await page({ ok: true, mcp_url: 'https://lp.test/mcp/assistant', open_orders: 1,
    connection: { client_name: 'dot', last_seen_at: new Date(now - 3 * 3600 * 1000).toISOString() },
    orders: [
      { order_id: 'o1', status: 'TAKEN', title: 'Первый', lines: 3, taken_at: new Date(now - 5 * 60000).toISOString(), events: [] },
      { order_id: 'o2', status: 'FAILED', title: 'Второй', lines: 3, attempts: 3, last_error: 'ORDER_ROWS_MISSING', events: [] },
      { order_id: 'o3', status: 'DECLINED', title: 'Третий', lines: 1, last_error: 'не иврит', events: [] },
      { order_id: 'o4', status: 'READY', title: 'Четвёртый', lines: 1, events: [] },
    ] });
  assert.equal(doc.getElementById('apMcpUrl').textContent, 'https://lp.test/mcp/assistant');
  assert.match(doc.getElementById('apConn').textContent, /assistantPage\.connected/);
  assert.equal(doc.getElementById('apHint').hidden, false);
  const rows = [...doc.querySelectorAll('#apOrders li')].map(li => li.textContent);
  assert.match(rows[0], /assistantPage\.status\.TAKEN/); assert.match(rows[0], /"min":5/);
  assert.match(rows[1], /assistantPage\.status\.FAILED/); assert.match(rows[1], /ORDER_ROWS_MISSING/);
  assert.match(rows[2], /не иврит/);
  assert.match(rows[3], /assistantPage\.status\.READY/);
  assert.equal(doc.querySelectorAll('#apOrders li button[data-cancel]').length, 1);
});

test('page without a connection waits for the first call and hides the hint', async () => {
  const doc = await page({ ok: true, mcp_url: 'u', open_orders: 0, connection: null, orders: [] });
  assert.match(doc.getElementById('apConn').textContent, /assistantPage\.waiting/);
  assert.equal(doc.getElementById('apHint').hidden, true);
  assert.equal(doc.getElementById('apDisconnect').hidden, true);
});

// ── final review fixes ──
test('review: an old-version cloud grant → 409 CLOUD_RECONSENT_REQUIRED', async (t) => {
  const h = await harness({ consent: 'old' }); t.after(h.close);
  const r = await h.as('ua', 'POST', '/api/me/assistant/orders', { text: 'שלום' });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'CLOUD_RECONSENT_REQUIRED');
  assert.equal((await h.as('ua', 'GET', '/api/me/assistant')).body.cloud, 'reconsent');
});

test('review: a database failure answers 500 on every surface and the process keeps serving', async (t) => {
  const app = express();
  let base = '';
  const broken = { run: (s, p, cb) => cb(new Error('SQLITE_BUSY')), get: (s, p, cb) => cb(new Error('SQLITE_BUSY')), all: (s, p, cb) => cb(new Error('SQLITE_BUSY')) };
  install(app, { db: broken, origin: () => base,
    requireUser: async () => ({ user: { id: 'ua', role: 'learner' }, session: { csrf: 'c' } }), requireCsrf: () => true,
    artifacts: { hasConsentVersioned: async () => { throw new Error('DB_NOT_AVAILABLE'); }, put: async () => ({ ok: true }) } });
  app.get('/alive', (req, res) => res.json({ ok: true }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); }); t.after(() => new Promise(r => server.close(r)));
  base = 'http://127.0.0.1:' + server.address().port;
  const j = { 'content-type': 'application/json' };
  const hits = [
    fetch(base + '/api/me/assistant'),
    fetch(base + '/api/me/assistant/orders', { method: 'POST', headers: j, body: '{"text":"שלום"}' }),
    fetch(base + '/assistant-oauth/register', { method: 'POST', headers: j, body: JSON.stringify({ redirect_uris: ['https://chatgpt.com/cb'] }) }),
    fetch(base + '/assistant-oauth/authorize?client_id=x', { redirect: 'manual' }),
    fetch(base + '/assistant-oauth/token', { method: 'POST', headers: j, body: '{"grant_type":"refresh_token","refresh_token":"x"}' }),
    fetch(base + '/mcp/assistant', { method: 'POST', headers: { ...j, authorization: 'Bearer abc' }, body: '{}' }),
  ];
  for (const r of await Promise.all(hits)) assert.equal(r.status, 500, r.url);
  assert.equal((await fetch(base + '/alive')).status, 200);
});

// ── Ф1.2a: the person chooses which assistant receives orders (spec 2026-12-16 Д1) ──
const twoAssistants = h => exec(h.db, `INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at,last_seen_at) VALUES
  ('cg','ua','acg','ChatGPT','2026-12-11T00:00:00Z','2026-12-15T21:55:00Z'),
  ('cl','ua','acl','Claude','2026-12-13T00:00:00Z','2026-12-15T19:00:00Z')`);

test('GET lists both assistants and marks the receiver', async (t) => {
  const h = await harness(); t.after(h.close); await twoAssistants(h);
  const me = (await h.as('ua', 'GET', '/api/me/assistant')).body;
  assert.equal(me.connection.client_name, 'ChatGPT', 'the most recently active one, until the person chooses');
  assert.deepEqual(me.connections.map(c => [c.client_name, c.receiver]), [['ChatGPT', true], ['Claude', false]]);
});

test('POST receiver switches the assistant the Studio names', async (t) => {
  const h = await harness(); t.after(h.close); await twoAssistants(h);
  const r = await h.as('ua', 'POST', '/api/me/assistant/receiver', { client_name: 'Claude' });
  assert.equal(r.status, 200); assert.equal(r.body.connection.client_name, 'Claude');
  assert.equal((await h.as('ua', 'GET', '/api/me/assistant')).body.connection.client_name, 'Claude');
});

test('POST receiver refuses an unknown name with 409 and needs CSRF', async (t) => {
  const h = await harness(); t.after(h.close); await twoAssistants(h);
  const r = await h.as('ua', 'POST', '/api/me/assistant/receiver', { client_name: 'Gemini' });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'UNKNOWN_ASSISTANT');
  const noCsrf = await fetch(h.base + '/api/me/assistant/receiver', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-user': 'ua' }, body: '{"client_name":"Claude"}' });
  assert.equal(noCsrf.status, 403);
});

test('DELETE with a name disconnects only that assistant', async (t) => {
  const h = await harness(); t.after(h.close); await twoAssistants(h);
  assert.equal((await h.as('ua', 'DELETE', '/api/me/assistant/connection', { client_name: 'ChatGPT' })).status, 200);
  const me = (await h.as('ua', 'GET', '/api/me/assistant')).body;
  assert.deepEqual(me.connections.map(c => c.client_name), ['Claude']);
  assert.equal(me.connection.client_name, 'Claude');
});

test('page lists the connected assistants: the receiver is marked, another can be made main', async () => {
  const doc = await page({ ok: true, mcp_url: 'u', open_orders: 0, orders: [],
    connection: { client_name: 'ChatGPT', assistant_name: 'ChatGPT', last_seen_at: new Date().toISOString() },
    connections: [{ client_name: 'ChatGPT', assistant_name: 'ChatGPT', receiver: true }, { client_name: 'Claude', assistant_name: 'Claude', receiver: false }] });
  const rows = [...doc.querySelectorAll('#apAssistants li')];
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /assistantPage\.receiver\.receives/);
  assert.equal(rows[0].querySelector('button[data-main]'), null);
  assert.equal(rows[1].querySelector('button[data-main]').getAttribute('data-main'), 'Claude');
  assert.equal(rows[1].querySelector('button[data-off]').getAttribute('data-off'), 'Claude');
  assert.equal(doc.getElementById('apAssistantsBox').hidden, false);
});

test('page with one assistant shows no choice', async () => {
  const doc = await page({ ok: true, mcp_url: 'u', open_orders: 0, orders: [],
    connection: { client_name: 'Claude', assistant_name: 'Claude' }, connections: [{ client_name: 'Claude', assistant_name: 'Claude', receiver: true }] });
  assert.equal(doc.getElementById('apAssistantsBox').hidden, true);
});

test('study access is per connection, first party only, independently revocable and has no end date',async t=>{
  const h=await harness(); t.after(h.close);
  const path='/api/me/assistant/study-access';
  await exec(h.db, "INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at,scope) VALUES ('one','ua','a','ChatGPT','2026-12-10','orders'),('two','ua','b','ChatGPT','2026-12-11','orders'),('editor','ua','c','Editor','2026-12-11','editor')");
  const options={connection:'one',catalog:false,words:true,progress:false};
  const change=async body=>{
    const row=(await h.as('ua','GET',path)).body.connections.find(x=>x.id===body.connection);
    return h.as('ua','POST',path,{...body,expected:row?.expected});
  };
  assert.equal((await h.as(null,'GET',path)).status,401);
  assert.equal((await h.as('ua','GET',path)).body.connections.length,2);
  assert.equal((await h.as('ub','POST',path,options)).status,400);
  assert.equal((await change({...options,connection:'editor'})).status,400);
  assert.equal((await change({...options,catalog:true})).status,400);
  const csrf=await fetch(h.base+path,{method:'POST',headers:{'x-test-user':'ua','content-type':'application/json'},body:JSON.stringify(options)});
  assert.equal(csrf.status,403);
  const p={user_id:'ua',connection_id:'one'};
  let clock=Date.now();
  const graph={manualStatusMap:async()=>({'שלום#noun':'known','לילה':'ignore','at1:private':'known','private-secret':'known'}),
    getAgentAccessReviewAggregates:async()=>({scheduled_total:9,due_total:4,urgent_total:2,extra:'secret'})};
  const api=require('../assistant/studyProfile').createStudyProfile({db:h.db,currentGrant:async()=>null,graph,now:()=>clock,display:async key=>key.split('#')[0]});
  const read=(section='summary',principal=p)=>api.read(principal,{section},h.base);
  assert.equal((await read()).error,'STUDY_ACCESS_REQUIRED');
  assert.equal((await change(options)).status,200);
  assert.deepEqual((await read('words')).words,['שלום']);
  assert.equal((await read()).review,undefined);
  assert.equal((await read('catalog')).ok,false);
  assert.equal((await read('words',{...p,connection_id:'two'})).ok,false);
  assert.equal((await read('words',{...p,user_id:'ub'})).ok,false);
  assert.equal((await api.read(p,{user_id:'ub'},h.base)).error,'BAD_PROFILE_REQUEST');
  assert.equal((await change({...options,words:false,progress:true})).status,200);
  assert.deepEqual((await read()).review,{scheduled:9,due:4,overdue_by_day:2});
  assert.equal((await read('words')).ok,false);
  clock+=400*86400000;
  assert.equal((await read()).ok,true);
  assert.equal((await h.as('ua','GET',path)).body.connections.find(x=>x.id==='one').expires,null);
  // A grant given for 30 days before keeps its own end.
  await exec(h.db,'UPDATE assistant_study_access SET expires_ms='+(clock-1));
  assert.equal((await read()).ok,false);
  clock=Date.now();
  await change({...options,words:false});
  assert.equal((await read()).ok,false);
  await change(options);
  graph.manualStatusMap=async()=>{await change({...options,words:false});return {'סוד':'known'};};
  assert.equal((await read('words')).ok,false);
  await change(options);
  await h.as('ua','DELETE','/api/me/assistant/connection');
  assert.equal((await read()).ok,false);
});

test('study catalog pages include media and atlases without bodies, IDs, notes or foreign artifacts',async t=>{
  const h=await harness();t.after(h.close);
  await exec(h.db, "INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at) VALUES('one','ua','a','ChatGPT','2026-12-10');"+mig('023_learner_artifacts.sql')+mig('129_assistant_personal_atlases.sql'));
  const {dbRun}=require('../db/newsRepo');
  await dbRun(h.db,"INSERT INTO assistant_personal_atlases VALUES('ua','pa-1','hash','Atlas','', '{}','{}','{}',0,'2026-12-11')");
  for(let i=0;i<16;i++){
    const source=i===0?{audio:{video:{videoId:'abcdefghijk'}}}:i===1?{audio:{media:{mime:'audio/mpeg'}}}:{};
    const text={title:'Lesson '+i,topic:i===0?'Кофе':'Природа',rows:[{he_plain:'secret'}],notes:'secret',progress:{last_row_idx:0},source_meta:{source,bibliography:{author:i===0?'Бялик':'Рахель'}}};
    await dbRun(h.db,"INSERT INTO learner_artifacts(user_id,kind,artifact_key,updated_at,payload_json) VALUES (?,'text_bundle',?,'2026-12-11',?)",[i===15?'ub':'ua','secret-key-'+String(i).padStart(2,'0'),JSON.stringify({texts:[text]})]);
  }
  await exec(h.db,mig('050_learner_artifact_meta.sql'));
  let grant='v1';
  const api=require('../assistant/studyProfile').createStudyProfile({db:h.db,currentGrant:async()=>grant});
  const options={connection:'one',catalog:true,words:false,progress:false};
  const updatePermissions=async opts=>api.update('ua',{...opts,expected:(await api.settings('ua')).connections[0].expected});
  const read=offset=>api.read({user_id:'ua',connection_id:'one'},{section:'catalog',offset},h.base);
  await updatePermissions(options);
  const page=await read(0);
  assert.equal(page.items.length,12);
  assert.deepEqual(page.items.slice(0,4).map(i=>i.kind),['video','audio','text','text']);
  // These payloads carry no text_key, so a link could not be opened and none is offered.
  assert.ok(page.items.every(i=>i.url===undefined));
  assert.doesNotMatch(JSON.stringify(page),/secret|last_line|finished|abcdefghijk/);
  const last=await read(page.next_offset);
  assert.equal(last.items.length,4);
  assert.equal(last.next_offset,null);
  assert.doesNotMatch(JSON.stringify(last),/Lesson 15/);
  assert.equal(last.items.at(-1).kind,'atlas');
  await updatePermissions({...options,progress:true});
  assert.equal((await read(0)).items[0].last_line,1);
  assert.doesNotMatch(JSON.stringify(await read(0)),/Бялик|Природа/);
  assert.equal((await updatePermissions({...options,selection:true,catalog:false})).ok,false);
  const principal={user_id:'ua',connection_id:'one'};
  const lookup=opts=>api.read(principal,{section:'catalog',...opts},h.base);
  assert.equal((await lookup({query:'Бялик'})).items.length,0);
  assert.equal((await lookup({medium:'public'})).ok,false);
  assert.equal((await lookup({familiarity:'yes'})).ok,false);
  assert.equal((await lookup({medium:'text'})).items.some(x=>x.kind==='video'),false);
  await updatePermissions({...options,selection:true});
  const byAuthor=await lookup({medium:'video',query:'бялик',familiarity:true});
  assert.equal(byAuthor.items.length,1);
  assert.equal(byAuthor.items[0].topic,'Кофе');
  assert.equal(byAuthor.comparison_enabled,false);
  const textOnly=await lookup({medium:'text',query:'природа'});
  assert.ok(textOnly.items.some(x=>x.kind==='audio'));
  assert.ok(textOnly.items.every(x=>x.kind!=='video'&&x.author==='Рахель'));
  const emptyPage=await lookup({query:'Lesson 14'});
  assert.equal(emptyPage.items.length,0);
  assert.equal((await lookup({query:'Lesson 14',offset:emptyPage.next_offset})).items.length,1);
  const profile=require('../assistant/studyProfile').createStudyProfile({
    db:h.db,currentGrant:async()=>grant,
    graph:{getCoverageProjection:async()=>({manual:{'שלום':'known'},scheduled:[]})},
    coverageText:async()=>({ok:true,rows:[{he:'secret'}]}),
    calculate:async()=>({status:'AVAILABLE',rank_eligible:true,recorded_familiar_pct_lower_bound:83.8,top_unknown:['secret']})
  });
  await updatePermissions({...options,selection:true,progress:true,words:true});
  const pageWithScore=await profile.read(principal,{section:'catalog',medium:'video',familiarity:true},h.base);
  assert.equal(pageWithScore.items[0].familiar_min_pct,83);
  assert.doesNotMatch(JSON.stringify(pageWithScore),/secret|top_unknown/);
  await updatePermissions({...options,progress:true,words:true});
  assert.equal((await lookup({familiarity:true})).comparison_enabled,false);
  grant='new-consent';
  assert.equal((await read(0)).ok,false);
  await exec(h.db,mig('down/147_word_review.sql') + mig('down/145_learning_plan_continuity.sql') + mig('down/144_learning_plans.sql') + mig('down/143_assistant_study_access.sql'));
});
