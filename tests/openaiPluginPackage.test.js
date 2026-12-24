'use strict';
// The ChatGPT plugin package (spec 2026-12-11-openai-catalog-prep §9) against the submission rules read 2026-12-11.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const { build, PLACEHOLDER } = require('../scripts/build-openai-plugin-zip');
const { TOOLS } = require('../assistant/mcp');

const dir = path.join(__dirname, '..', 'catalog', 'openai');
const plugin = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
const mcp = JSON.parse(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8'));
const oa = plugin.extensions['com.openai'];
const HOST = 'https://linguistpro.kolosei.com';

test('learner guide tracks exactly the public tool set and the reviewed listing in all three languages', () => {
  const context = {window:{}};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(dir,'../../public/chatgpt/directory.js'),'utf8'),context);
  const directory = context.window.LinguistProDirectory;
  assert.equal(directory.version,plugin.version);
  const expected = [...TOOLS,...require('../mediaqueue/mentorTools').tools(false)].map(t=>t.name).sort();
  const inventory = [];
  const translated = row => {
    assert.equal(row.length,3);
    for(const title of row)assert.ok(typeof title==='string' && title.trim());
  };
  for(const group of directory.groups){
    translated(group.title); translated(group.note);
    for(const [name,...translations] of group.tools){inventory.push(name); translated(translations);}
  }
  assert.deepEqual(inventory.sort(),expected);
  const publicDir=path.join(dir,'../../public');
  const url='https://chatgpt.com/plugins/plugin_asdk_app_6b1c03877ff0819196088765f24a56bc';
  for(const file of ['chatgpt/index.html','assistant.html','support.html','js/assistant-studio.js']){
    const html=fs.readFileSync(path.join(publicDir,file),'utf8');
    assert.ok(html.includes(url),file);
    if(file.endsWith('.html'))assert.ok(html.includes(oa.interface.displayName),file);
  }
  assert.deepEqual(fs.readFileSync(path.join(publicDir,'chatgpt/aleph.png')),fs.readFileSync(path.join(dir,oa.interface.logo)));
});

test('listing fields within the limits, no MCP/Plugin in the name', () => {
  const i = oa.interface;
  assert.ok(i.displayName.length <= 30 && i.shortDescription.length <= 30 && i.longDescription.length <= 4000 && i.developerName.length <= 80);
  assert.doesNotMatch(i.displayName, /mcp|plugin/i);
  assert.doesNotMatch(i.longDescription, /\\[nr]/, 'Use real paragraph breaks in the listing');
  assert.match(plugin.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(plugin.name.length <= 64);
  assert.ok(i.defaultPrompt.length <= 3 && i.defaultPrompt.every(p => p.length <= 128 && !p.includes('@')));
  assert.equal(new Set(i.defaultPrompt).size, i.defaultPrompt.length);
  for (const k of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']) assert.ok(i[k].startsWith(HOST), k);
  for (const k of ['logo', 'composerIcon']) assert.ok(fs.existsSync(path.join(dir, i[k])), k);
});

test('exactly 5 positive and 3 negative cases with the required fields; tools named exist', () => {
  const { positive, negative } = oa.review.test_cases;
  assert.equal(positive.length, 5);
  assert.equal(negative.length, 3);
  const mentor = require('../mediaqueue/mentorTools').tools(false);
  const names = new Set([...TOOLS, ...mentor].map(t => t.name));
  assert.equal(names.size, 50);
  assert.equal(plugin.name, 'linguistpro');
  assert.ok(plugin.keywords.length <= 25);
  assert.ok(oa.review.prompts.length>0&&oa.review.prompts.length<=20);
  assert.ok(oa.review.prompts.every(p=>p.trim().length>0&&p.length<=4000));
  assert.ok(oa.publication.release_notes.trim());
  assert.equal(oa.interface.websiteURL,HOST+'/chatgpt/');
  const program=positive.find(c=>c.tools_triggered.includes('read_learning_plan'));
  assert.match(program.expected_behavior,/before approving|after website confirmation/i);
  for(const tool of ['read_learning_plan','propose_learning_plan','suggest_plan_materials','propose_learning_result'])
    assert.ok(program.tools_triggered.includes(tool));
  for (const lang of ['ru-RU', 'he-IL']) {
    const tr = JSON.parse(fs.readFileSync(path.join(dir, 'translations.json'), 'utf8'))[lang];
    assert.ok(tr.subtitle.length <= 30 && tr.description.length <= 4000);
  }
  for (const c of positive) {
    for (const k of ['description', 'prompt', 'tools_triggered', 'expected_behavior']) assert.ok(String(c[k] || '').trim(), k);
    for (const n of c.tools_triggered.split(',').map(s => s.trim())) assert.ok(names.has(n), n);
    for (const u of c.file_attachment_urls || []) assert.ok(u.startsWith(HOST + '/'), u);
  }
  for (const c of negative) for (const k of ['description', 'prompt']) assert.ok(String(c[k] || '').trim(), k);
  const used = new Set(positive.flatMap(c => c.tools_triggered.split(',').map(s => s.trim())));
  assert.deepEqual(used, names);
});

test('attachments the cases point to exist in public/', () => {
  for (const c of oa.review.test_cases.positive) for (const u of c.file_attachment_urls || [])
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', new URL(u).pathname)), u);
});

test('one remote server with OAuth by dynamic registration on our host, no secrets', () => {
  const servers = Object.values(mcp.mcpServers);
  assert.equal(servers.length, 1);
  const s = servers[0];
  assert.equal(s.url, HOST + '/mcp/assistant');
  const auth = s.extensions['com.openai'].auth;
  assert.equal(auth.type, 'oauth');
  assert.deepEqual(auth.client, { mode: 'dcr' });
  for (const k of ['authorizationUrl', 'tokenUrl', 'registrationUrl']) assert.ok(auth[k].startsWith(HOST + '/assistant-oauth/'), k);
  const all = JSON.stringify(plugin) + JSON.stringify(mcp);
  assert.doesNotMatch(all, /test_credentials|reviewer_instructions|password|secret|DEMO_REVIEW/i);
});

test('the build refuses the placeholder and fills the video URL into the ZIP', async () => {
  await assert.rejects(build(''), /--video/);
  await assert.rejects(build(PLACEHOLDER), /--video/);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lp-zip-')), 'p.zip');
  await build('https://example.org/demo.mp4', out);
  const zip = await JSZip.loadAsync(fs.readFileSync(out));
  assert.deepEqual(Object.keys(zip.files).filter(n => !zip.files[n].dir).sort(), ['assets/logo.png', 'mcp.json', 'plugin.json']);
  const p = JSON.parse(await zip.file('plugin.json').async('string'));
  assert.equal(p.extensions['com.openai'].review.demo_recording_url, 'https://example.org/demo.mp4');
});

test('a draft build leaves the video out instead of shipping the placeholder', async () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lp-zip-')), 'd.zip');
  await build('', out, { draft: true });
  const zip = await JSZip.loadAsync(fs.readFileSync(out));
  const p = JSON.parse(await zip.file('plugin.json').async('string'));
  assert.equal('demo_recording_url' in p.extensions['com.openai'].review, false);
  assert.equal('translations' in p.extensions['com.openai'].publication, false);
  assert.deepEqual(p.extensions['com.openai'].interface, oa.interface);
  assert.deepEqual(Object.keys(zip.files).sort(), ['assets/logo.png', 'mcp.json', 'plugin.json']);
  assert.ok((await zip.file('plugin.json').async('nodebuffer')).every(byte => byte < 128));
  assert.equal(p.extensions['com.openai'].review.test_cases.positive.length, 5);
});

// Dashboard findings 2026-12-11: category from the dashboard list; no pricing words in the listing.
test('category is one the dashboard accepts and the listing carries no pricing words', () => {
  const OK = ['Productivity', 'Creativity', 'Developer Tools', 'Business & Operations', 'Data & Analytics', 'Communication',
    'Education & Research', 'Security', 'Finance', 'Healthcare', 'Travel', 'Entertainment', 'Other'];
  assert.ok(OK.includes(oa.interface.category), oa.interface.category);
  const listing = [plugin.description, oa.interface.shortDescription, oa.interface.longDescription, ...oa.interface.defaultPrompt].join(' ');
  assert.doesNotMatch(listing, /\b(free|price|pricing|subscription|discount|trial|\$\d)/i);
});
