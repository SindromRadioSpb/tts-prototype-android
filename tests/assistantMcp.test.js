'use strict';
// Assistant connector stage A, Task 4: /mcp/assistant — five order tools behind the assistant's bearer.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { installAssistantMcp, TOOL_NAMES } = require('../assistant/mcp');

const PROTOCOL = '2025-11-25';
function fakeWork(calls) {
  const answer = name => async (userId, ...a) => { calls.push([name, userId, ...a]); return name === 'nextOrder' ? { order: { order_id: 'o1', lines: ['שלום'] } } : name === 'createMaterial' ? (a[0].text === 'אין' ? { ok: false, error: 'CLOUD_CONSENT_REQUIRED' } : { ok: true, status: 'READY', order_id: 'ao_1', text_key: 'assistant:ao_1' }) : { ok: true, tool: name }; };
  return { createStudyChapter: async () => ({ok:true,text_key:'assistant:ao_guide'}), searchMaterials: async (uid, query) => { calls.push(['search', uid, query]); return { ok: true, matches: [{ title: 'Test', text_key: 'assistant:ao_test' }], more: false }; }, nextOrder: answer('nextOrder'), submitPart: answer('submitPart'), finishOrder: answer('finishOrder'), declineOrder: answer('declineOrder'), orderStatus: answer('orderStatus'), createMaterial: answer('createMaterial') };
}
async function harness({ studyProfile, receiver, spokenSearch, spokenForms, publicDirectory } = {}) {
  const calls = [], events = [];
  const app = express();
  let base = '';
  installAssistantMcp(app, {
    origin: () => base,
    oauth: { ...(receiver !== undefined ? { connection: async () => (receiver ? { client_name: receiver, assistant_name: receiver } : null) } : {}), verifyBearer: async req => ({ 'Bearer tok-a': { user_id: 'ua', connection_id: 'c1', client_name: 'dot' }, 'Bearer tok-b': { user_id: 'ub', connection_id: 'c2', client_name: 'x' } })[req.get('authorization')] || null },
    work: fakeWork(calls), studyProfile, spokenSearch, spokenForms, publicDirectory,
    videoEdits:Object.fromEntries(['read','preview','apply'].map(name=>[name,async (...args)=>{calls.push(['video:'+name,...args]);return {ok:true};}])),
    event: async (...a) => { events.push(a); },
  });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const post = (body, tok = 'tok-a', extra = {}) => fetch(base + '/mcp/assistant', { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOL, ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body) });
  const read = async r => { const t = await r.text(); if (!t) return null;
    if (t.startsWith('event:')) { const p = t.split(/\r?\n\r?\n/).map(b => b.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('')).filter(Boolean); return JSON.parse(p[p.length - 1]); }
    return JSON.parse(t); };
  const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });
  const call = async (name, args, tok) => { const r = await post(rpc('tools/call', { name, arguments: args }), tok); return { status: r.status, body: await read(r) }; };
  return { base, calls, events, post, read, rpc, call, close: () => new Promise(r => server.close(r)) };
}

test('no token → 401 with resource_metadata', async (t) => {
  const h = await harness(); t.after(h.close);
  const r = await h.post(h.rpc('tools/list', {}), null);
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('www-authenticate'), `Bearer resource_metadata="${h.base}/.well-known/oauth-protected-resource/mcp/assistant"`);
  assert.equal((await h.post(h.rpc('tools/list', {}), 'bad')).status, 401);
});

test('video tools bind ownership to bearer and reject foreign origins before calling storage',async t=>{
  const h=await harness();t.after(h.close);
  const key='assistant:ao_0123456789abcdef01234567',url=h.base+'/library.html?open='+encodeURIComponent(key);
  await h.call('read_video_lesson',{url},'tok-b');
  assert.deepEqual(h.calls.at(-1),['video:read','ub',key,{}]);
  const a={url,expected_revision:1,expected_version:'a'.repeat(64),source:{offset_seconds:0.25}};
  await h.call('preview_video_edit',a);
  assert.deepEqual(h.calls.at(-1),['video:preview','ua',key,{expected_revision:1,expected_version:'a'.repeat(64),source:{offset_seconds:0.25}}]);
  const n=h.calls.length;
  const bad=await h.call('apply_video_edit',{...a,url:url.replace(h.base,'https://elsewhere.invalid'),preview:'b'.repeat(64)});
  assert.equal(bad.body.result.structuredContent.error,'VIDEO_LESSON_NOT_FOUND');assert.equal(h.calls.length,n);
});

test('assistant returns public examples, carries exact link and refuses a stale focus', async t => {
  const id = 'a'.repeat(24);
  const h = await harness({spokenSearch: async opts => {
    assert.equal(opts.query, 'שלום'); assert.equal(opts.limit, 3);
    return {ok:true, query:opts.query, total:1, examples:[{id, he:'שלום', line:2, title:'TV', matches:[], range:[1,2], forbidden:'not in chat'}]};
  }});
  t.after(h.close);
  const a = (await h.call('find_spoken_examples',{query:'שלום'})).body.result.structuredContent;
  assert.equal(a.examples[0].playback,'line');
  assert.equal(new URL(a.examples[0].url).hash.endsWith(id),true);
  assert.ok(!JSON.stringify(a).includes('forbidden'));
  const b = (await h.call('find_spoken_examples',{query:'שלום',example_id:'b'.repeat(24)})).body.result;
  assert.equal(b.structuredContent.error,'EXAMPLE_UNAVAILABLE');
  const turns = ['מה נשמע?', 'מה חדש?', 'מתי ניפגש?'].map(question=>({question,starter:'היום…',private:'DROP'}));
  const c = (await h.call('prepare_spoken_dialogue',{query:'שלום',example_id:id,turns})).body.result.structuredContent;
  const link = new URL(c.url);
  assert.equal(link.search,'');
  const scene = new URLSearchParams(link.hash.slice(1)).get('scene');
  const steps = require('../public/js/speaking-core').decodeScene(scene);
  assert.deepEqual(steps[1],{he:'מה חדש?',help:'היום…'});
  assert.doesNotMatch(Buffer.from(scene,'base64url').toString(),/DROP/);
  turns[0].question='<img src=x>';
  const invalid = (await h.call('prepare_spoken_dialogue',{query:'שלום',example_id:id,turns})).body.result;
  assert.equal(invalid.structuredContent.error,'INVALID_DIALOGUE');
  assert.deepEqual(h.events,[]);
});

test('initialize and tools/list return the personal material tools', async (t) => {
  const h = await harness(); t.after(h.close);
  const init = await h.post(h.rpc('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 't', version: '1' } }));
  assert.equal(init.status, 200);
  const guide = (await h.read(init)).result.instructions;
  assert.match(guide,/search_public_materials/);
  assert.match(guide,/one theme/);
  assert.match(guide,/continue with public materials/);
  assert.match(guide,/only for explicit playlist requests/);
  assert.match(guide,/ask for confirmation/);
  const list = await h.read(await h.post(h.rpc('tools/list', {})));
  const tools = ['read_grammar_topic','start_word_review','save_word_review','undo_word_review','read_study_profile','read_learning_plan','propose_learning_plan','suggest_plan_materials','propose_learning_result','preview_video_order','read_video_lesson','preview_video_edit','apply_video_edit','change_study_guide','create_material','create_study_chapter','decline_order','finish_order','line_correction_status','next_order','open_line_correction',
    'order_status','personal_catalog_status','prepare_study_page_upload','preview_personal_catalog','read_study_guide','read_study_page','search_public_materials','read_public_fragment','start_hebrew_practice','prepare_spoken_dialogue','find_spoken_examples','search_personal_lessons','submit_correction','submit_part','undo_line_correction','start_personal_atlas','prepare_personal_atlas_image_upload','personal_atlas_draft_status','submit_personal_atlas_part','validate_personal_atlas','finish_personal_atlas'].sort();
  assert.deepEqual(list.result.tools.map(x => x.name).sort(),tools);
  assert.deepEqual([...TOOL_NAMES].sort(),tools);
  const part = list.result.tools.find(x => x.name === 'submit_personal_atlas_part');
  assert.deepEqual(part.annotations, { readOnlyHint: false, destructiveHint: true, openWorldHint: false });
  assert.match(part.description, /overwrites.*private draft/);
  for (const tool of list.result.tools) { assert.ok(tool.description.length > 30, tool.name); assert.equal(tool.inputSchema.type, 'object'); }
  assert.match(list.result.tools.find(x => x.name === 'next_order').description, /first/i);
});

test('tools call the order work as the token\'s user, with the right arguments', async (t) => {
  const h = await harness(); t.after(h.close);
  const n = await h.call('next_order', {});
  assert.equal(n.status, 200);
  assert.deepEqual(n.body.result.structuredContent, { order: { order_id: 'o1', lines: ['שלום'] } });
  await h.call('submit_part', { order_id: 'o1', row_from: 0, row_to: 0, rows: [{ he_plain: 'שלום' }] });
  await h.call('finish_order', { order_id: 'o1' });
  await h.call('decline_order', { order_id: 'o1', reason: 'r' });
  await h.call('order_status', { order_id: 'o1' }, 'tok-b');
  assert.deepEqual(h.calls.map(c => [c[0], c[1]]), [['nextOrder', 'ua'], ['submitPart', 'ua'], ['finishOrder', 'ua'], ['declineOrder', 'ua'], ['orderStatus', 'ub']]);
  assert.deepEqual(h.calls[1][3], { row_from: 0, row_to: 0, rows: [{ he_plain: 'שלום' }] });
  assert.equal(h.calls[3][3], 'r');
  assert.ok(h.events.some(e => e[1] === 'ua' && e[2] === 'tool' && e[3].tool === 'submit_part' && e[3].bytes > 0));
});

test('an unknown tool is an error, not a crash', async (t) => {
  const h = await harness(); t.after(h.close);
  const r = await h.call('read_library', {});
  assert.equal(r.status, 200);
  assert.equal(r.body.result.isError, true);
});

test('body over 512 KB → 413', async (t) => {
  const h = await harness(); t.after(h.close);
  const big = JSON.stringify(h.rpc('tools/call', { name: 'submit_part', arguments: { pad: 'x'.repeat(530 * 1024) } }));
  assert.equal((await h.post(big)).status, 413);
});

// 2026-12-11 chat orders: the assistant makes an order from what the person gave it in the chat, and gets a link back.
test('create_material: schema, hints, the work call, and a link to the material', async (t) => {
  const { TOOLS } = require('../assistant/mcp');
  const tool = TOOLS.find(x => x.name === 'create_material');
  assert.deepEqual(tool.inputSchema.required, ['text']);
  assert.deepEqual(tool.inputSchema.properties.source.properties.kind.enum, ['chat', 'image', 'document', 'youtube']);
  assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false });
  const h = await harness(); t.after(h.close);
  const r = await h.call('create_material', { text: 'שלום', title: 'T', source: { kind: 'image', name: 'p.jpg' } });
  assert.deepEqual(h.calls.at(-1), ['createMaterial', 'ua', { text: 'שלום', title: 'T', tags: undefined, options: undefined, source: { kind: 'image', name: 'p.jpg' }, catalog: undefined }]);
  assert.equal(r.body.result.structuredContent.url, h.base + '/library.html?open=assistant%3Aao_1');
  const no = await h.call('create_material', { text: 'אין' });
  assert.equal(no.body.result.structuredContent.url, h.base + '/library.html#cloud');
  assert.match(TOOLS.find(x => x.name === 'finish_order').description, /url/);
});
test('a fresh-chat search uses the bearer identity and returns a usable Room link', async t => {
  const h = await harness(); t.after(h.close);
  const result = await h.call('search_personal_lessons', { query: 'Test', user_id: 'ua' }, 'tok-b');
  assert.deepEqual(h.calls, [['search', 'ub', 'Test']]);
  assert.equal(result.body.result.structuredContent.matches[0].url, h.base + '/library.html?open=assistant%3Aao_test');
});

test('guide delivery opens an up-to-date Room shell even when an older worker owns the device', async t => {
  const h=await harness(); t.after(h.close);
  const chapter={title:'Demo',source_name:'PDF',page:1,source_he:'ספר',translation:'книга',goal:'цель',
    explanation:'разбор',example:'пример',question:'?',choices:['А','Б'],correct:1,feedback:'пояснение'};
  const r=await h.call('create_study_chapter',chapter);
  const url=new URL(r.body.result.structuredContent.url);
  assert.equal(url.searchParams.get('open'),'assistant:ao_guide');
  assert.equal(url.pathname,'/api/study-guide/room');
});

// ── Ф1.2a: orders go to the assistant the person chose (spec 2026-12-16 Д1) ──
test('next_order: only the receiver takes orders; another assistant is told who does', async (t) => {
  const h = await harness({ receiver: 'ChatGPT' }); t.after(h.close);
  const r = await h.call('next_order', {});
  const out = r.body.result.structuredContent;
  assert.equal(out.order, null);
  assert.equal(out.not_receiver, true);
  assert.equal(out.receiver, 'ChatGPT');
  assert.match(out.message, /ChatGPT/);
  assert.match(out.message, /\/assistant\.html/);
  assert.deepEqual(h.calls.filter(c => c[0] === 'nextOrder'), [], 'the queue is not touched');
});

test('next_order: the receiver takes orders as before', async (t) => {
  const h = await harness({ receiver: 'dot' }); t.after(h.close);
  const r = await h.call('next_order', {});
  assert.deepEqual(r.body.result.structuredContent, { order: { order_id: 'o1', lines: ['שלום'] } });
});

test('a non-receiver still finishes the order it took, and chat orders work', async (t) => {
  const h = await harness({ receiver: 'ChatGPT' }); t.after(h.close);
  await h.call('submit_part', { order_id: 'o1', row_from: 0, row_to: 0, rows: [{ he_plain: 'שלום' }] });
  await h.call('finish_order', { order_id: 'o1' });
  await h.call('create_material', { text: 'שלום', title: 't' });
  assert.deepEqual(h.calls.map(c => c[0]).filter(n => ['submitPart', 'finishOrder', 'createMaterial'].includes(n)), ['submitPart', 'finishOrder', 'createMaterial']);
});

test('public discovery, bounded reading and role-play use the real authenticated MCP transport without order or learner activity writes', async t=>{
  const {createPublicDirectory}=require('../assistant/publicDirectory');
  const directory=createPublicDirectory({rights:()=>({assistantCatalogItems:async()=>[]})});
  const h=await harness({publicDirectory:directory});t.after(h.close);
  const out=async (name,args)=>(await h.call(name,args)).body.result.structuredContent;
  // Three connected tasks remain available with no mentor service or shared playlists.
  const cafe=await out('search_public_materials',{kind:'practice',query:'кафе',limit:5});
  for (const id of ['can','without','pay']) {
    const item=cafe.items.find(x=>x.lesson_id===id);
    assert.ok(item?.goal_ru,id);
    assert.ok(item.url.startsWith(h.base+'/practice.html#lesson='+id+'&'));
  }
  const found=await out('search_public_materials',{kind:'practice',query:'перенести встречу'});
  assert.equal(found.scope,'public');
  assert.equal(found.items[0].lesson_id,'postpone');
  const {lesson_id,scene}=found.items[0];
  const talk=await out('start_hebrew_practice',{lesson_id,scene});
  assert.equal(talk.ok,true);assert.match(talk.first_turn.partner_he,/[א-ת]/);
  assert.equal(talk.pair.lead_url,h.base+'/together/'+lesson_id+'/'+(scene+1)+'#lead');
  assert.equal(talk.pair.reply_url,h.base+'/together/'+lesson_id+'/'+(scene+1)+'#reply');
  assert.notEqual(talk.pair.lead_role_ru,talk.pair.reply_role_ru);
  assert.doesNotMatch(JSON.stringify(talk.first_turn),/לִדְחוֹת/);
  const u=new URL(talk.after_conversation.independent_url);
  const task=require('../public/js/practice-language').parseAssignment(require('../public/practice/course.json'),u.hash);
  assert.equal(u.origin,h.base);assert.equal(u.search,'');assert.equal(u.pathname,'/practice.html');
  assert.equal(task.skill,'use');assert.notEqual(task.scene,scene);
  const invalid=await out('start_hebrew_practice',{lesson_id,answer:'unwanted'});
  assert.equal(invalid.error,'BAD_LESSON');
  assert.equal((await out('read_public_fragment',{material_id:'personal-id'})).ok,false);
  assert.equal((await out('search_public_materials',{kind:'personal'})).ok,false);
  assert.deepEqual(h.events,[]);assert.deepEqual(h.calls,[]);
  const unauth=await h.call('search_public_materials',{},'');
  assert.equal(unauth.status,401);
});

test('public video discovery preserves the requested vocalization and never silently mixes the selected reading in a role link', async t=>{
  const id='a'.repeat(24),reading='סֵפֶר',calls=[];
  const h=await harness({
    spokenForms:async key=>{calls.push(key);return {ok:true,readings:[{form:key,reading,lines:1,sources:1}],families:[]};},
    spokenSearch:async a=>{
      calls.push(a);
      return {ok:true,query:'ספר',total:1,examples:[{id,he:reading,ru:'книга',title:'test',line:2,
        matches:[{start:0,end:reading.length,form:'ספר',meaning:'книга',clip:[0,500]}]}]};
    }
  });t.after(h.close);
  const call=async(name,a)=>(await h.call(name,a)).body.result.structuredContent;
  const found=await call('find_spoken_examples',{query:'ספר',reading,show_forms:true});
  assert.equal(calls[0],'ספר');assert.equal(calls[1].reading,reading);
  assert.equal(found.forms.readings[0].reading,reading);
  assert.deepEqual(found.examples[0].words,[{form:'ספר',reading,meaning:'книга'}]);
  const param=href=>new URLSearchParams(new URL(href).hash.slice(1));
  assert.equal(param(found.examples[0].url).get('reading'),reading);
  const turns=['מה קראת?','מה אהבת?','מה תרצה לקרוא מחר?'].map(question=>({question,starter:'אני…'}));
  const scene=await call('prepare_spoken_dialogue',{query:'ספר',reading,example_id:id,turns});
  assert.equal(param(scene.url).get('reading'),reading);
  assert.equal((await call('find_spoken_examples',{query:'ספר',show_forms:'a'})).ok,false);
  assert.deepEqual(h.events,[]);
});

test('the assistant distinguishes an annotated phrase from a word and omits internal offsets and timing',async t=>{
  const h=await harness({spokenSearch:async()=>({
    ok:true,query:'ספר',total:1,examples:[{id:'b'.repeat(24),he:'בית ספר',ru:'школа',line:1,
      matches:[{start:4,end:7,form:'ספר',expression:{he:'בית ספר',meaning:'школа',start:0,clip:[50,800]}}]}]
  })});
  t.after(h.close);
  const r=(await h.call('find_spoken_examples',{query:'ספר'})).body.result.structuredContent;
  assert.deepEqual(r.examples[0].words,[{form:'ספר',reading:'ספר',meaning:null,expression:{hebrew:'בית ספר',meaning:'школа'}}]);
  assert.deepEqual(h.events,[]);assert.deepEqual(h.calls,[]);
});

test('profile tool is read-only, bound to the verified connection and independent of order events',async t=>{
  const h=await harness({studyProfile:{read:async principal=>({ok:true,connection:principal.connection_id})}});
  t.after(h.close);
  const list=(await h.read(await h.post(h.rpc('tools/list',{})))).result.tools;
  assert.deepEqual(list.find(tool=>tool.name==='read_study_profile').annotations,{readOnlyHint:true,openWorldHint:false,destructiveHint:false});
  const result=await h.call('read_study_profile',{section:'summary'},'tok-b');
  assert.deepEqual(result.body.result.structuredContent,{ok:true,connection:'c2'});
  assert.deepEqual(h.events,[]);
});
