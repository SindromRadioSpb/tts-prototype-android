'use strict';
// Assistant stage B, Task 4: the Studio offers the assistant as a provider and orders instead of building.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
const html = read('index.html');

test('provider list offers the assistant and remembers the choice', () => {
  assert.match(html, /<option value="assistant" data-i18n="assistantStudio\.provider">/);
  assert.match(html, /\["gemini", "gcp", "madlad", "google-free", "assistant"\]\.includes\(saved\)/);
});

test('the build button orders from the assistant before any table work', () => {
  const run = html.slice(html.indexOf('async function translateTableRun()'));
  const branch = run.indexOf('if (requestedProvider === "assistant")');
  assert.ok(branch > 0);
  assert.ok(branch < run.indexOf('v3ResolveMediaContext()'), 'order branch must come before media/cache/translate work');
  assert.ok(branch > run.indexOf('if (!validate()) return;'));
  assert.match(run.slice(branch, branch + 300), /AssistantStudio\.orderFromStudio\(\{ text: currentText/);
});

test('batch builds refuse the assistant instead of falling through to Gemini', () => {
  const job = html.slice(html.indexOf('async function v3TcbProcessJob(job)'));
  assert.ok(job.indexOf("if (provider === 'assistant') throw") < job.indexOf("const endpoint ="));
});

test('module, styles and chip slot are wired and precached', () => {
  assert.match(html, /<script src="\/js\/assistant-studio\.js\?v=\d+"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\/css\/assistant-studio\.css\?v=\d+">/);
  assert.match(html, /id="assistantChipSlot"/);
  const sw = read('sw.js');
  assert.match(sw, /"\/js\/assistant-studio\.js\?v=\d+"/);
  assert.match(sw, /"\/css\/assistant-studio\.css\?v=\d+"/);
});

test('every assistantStudio key the module uses exists in ru, en and he', () => {
  const src = read('js/assistant-studio.js');
  const keys = [...new Set([...src.matchAll(/'assistantStudio\.([a-zA-Z.]+)'/g)].map(m => m[1]).filter(k => !k.endsWith('.')))];
  keys.push('option.niqqud', 'option.translit', 'option.en', 'option.context', 'provider', 'orderButton', 'batchUnsupported');
  for (const l of ['ru', 'en', 'he']) {
    global.window = { I18N_LOCALES: {} };
    delete require.cache[require.resolve(`../public/i18n/locales/${l}.js`)];
    require(`../public/i18n/locales/${l}.js`);
    const sec = window.I18N_LOCALES[l].assistantStudio;
    for (const k of keys) {
      const v = k.split('.').reduce((o, p) => (o ? o[p] : undefined), sec);
      assert.equal(typeof v, 'string', `${l}.assistantStudio.${k}`);
    }
    assert.doesNotMatch(JSON.stringify(window.I18N_LOCALES[l].assistantPage.schedule), /15/);
  }
  assert.doesNotMatch(JSON.stringify(window.I18N_LOCALES), /библиотек/i);
});

test('row regeneration refuses the assistant before asking to confirm a provider call', () => {
  const src = read('js/studio-material-revision.js');
  const regen = src.slice(src.indexOf('async function regenerate(whole)'));
  const guard = regen.indexOf("if(provider==='assistant')");
  assert.ok(guard > 0 && guard < regen.indexOf('window.confirm('));
  assert.match(regen.slice(guard, guard + 200), /assistantStudio\.rowsUnsupported/);
});

test('the build button says so when the assistant module is missing', () => {
  const run = html.slice(html.indexOf('async function translateTableRun()'));
  const branch = run.slice(run.indexOf('if (requestedProvider === "assistant")'), run.indexOf('const requestedTranslitProfile'));
  assert.match(branch, /showToast\(/);
  assert.match(branch, /assistantStudio\.unavailable/);
});

test('the classic status refresh keeps "Order from the assistant" on the build button', () => {
  const at = html.indexOf('if (!text) btnAiTranslateEl.textContent = t("classic.buildTable");');
  assert.ok(at > 0);
  const block = html.slice(at - 300, at);
  assert.match(block, /getSelectedProvider\(\) === "assistant"\) btnAiTranslateEl\.textContent = t\("assistantStudio\.orderButton"\)/);
});

test('delivery: the Studio and the Room pull a READY order and the Studio library asks on open', () => {
  assert.match(html, /AssistantStudio\.watch\(\{ onDelivered:/);
  assert.match(html, /async function assistantDeliverySyncOnce\(list, flight\)[\s\S]{0,900}CS\.fullSync\([\s\S]{0,3800}v3LibraryRefresh\(\)/);
  assert.match(html, /function v3LibraryOpen\(\) \{[\s\S]{0,390}AssistantStudio\.checkDeliveries\(\)/);
  const room = fs.readFileSync(path.join(__dirname, '..', 'public', 'library.html'), 'utf8');
  assert.ok(room.indexOf('/js/assistant-studio.js?v=') > 0 && room.indexOf('/js/assistant-studio.js?v=') < room.indexOf('/js/library-ui.js?v='));
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'library-ui.js'), 'utf8');
  assert.match(ui, /AssistantStudio\.watch\(\{ onDelivered: async \(\) => \{ const res = await roomCloudMaybeResync\(true\)/);
});

// Assistant corrections, release A, Task 3: every person's device applies the corrections ordered from their assistant.
test('corrections: the Room applies them for every signed-in person, the Studio after its delivery sync', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'library-ui.js'), 'utf8');
  assert.match(ui, /\n  if \(res && res\.ok && res\.artifacts\?\.ok !== false && window\.PersonalCorrections && typeof CS\.jfetch === 'function'\) \{/);
  assert.doesNotMatch(ui, /isOwner && res && res\.ok && res\.artifacts\?\.ok !== false && window\.PersonalCorrections/);
  assert.match(html, /<script src="\/js\/personal-corrections\.js\?v=\d+"><\/script>/);
  const start = html.indexOf('async function assistantDeliverySyncOnce(list, flight)');
  const end = html.indexOf('window.assistantDeliverySync = assistantDeliverySync;', start);
  assert.ok(start >= 0 && end > start, 'read the complete Studio delivery function');
  const src = html.slice(start, end);
  assert.match(src, /PersonalCorrections\.applyPending\(\{ ldb: db, jfetch: CS\.jfetch, repo, ai, device: "studio" \}\)/);
});

test('Studio delivery does not apply corrections or acknowledge delivery after incomplete artifact sync', async () => {
  const start = html.indexOf('async function assistantDeliverySyncOnce(list, flight)');
  const end = html.indexOf('window.assistantDeliverySync = assistantDeliverySync;', start);
  const run = new Function('window', 'localStorage', 'ensureLocalDB', 'document',
    html.slice(start, end) + ';return assistantDeliverySyncOnce');
  let applied = 0, result;
  const db = {};
  const window = {
    CloudSync: { me: async () => ({ user: { id: 'owner' } }), fullSync: async () => result, jfetch() {} },
    PersonalCorrections: { applyPending: async () => { applied++; return { ok: true, applied: 0 }; } },
  };
  const fn = run(window, { getItem: () => 'owner' }, async () => db, { getElementById: () => null });
  result = { ok: true, artifacts: { ok: false } };
  assert.equal(await fn([], {}), false);
  result = { ok: true, artifacts: { ok: true, skipped: 'reconsent_required' } };
  assert.equal(await fn([], {}), false);
  assert.equal(applied, 0);
  result = { ok: true, artifacts: { ok: true } };
  assert.equal(await fn([], {}), true);
  assert.equal(applied, 1);
});

// Owner 2026-12-11: «Попросить ассистента» sits above the table, before «Редактировать», styled like its neighbours.
test('the correct button lives in the table toolbar before the edit toggle', () => {
  assert.match(html, /<div id="tableEditToolbar"[^>]*>\s*<span id="assistantCorrectSlot"><\/span>\s*<button id="tableEditToggleBtn"/);
  assert.equal((html.match(/id="assistantCorrectSlot"/g) || []).length, 1);
  assert.match(html, /mountCorrect\(document\.getElementById\("assistantCorrectSlot"\), [^\n]*\{ className: "tbl-edit-toggle-btn" \}\)/);
});

// Live 3.11.979: the layer of an assistant-built material lives on the device only; the order context reads it.
test('the correction context reads the device layer of the asked rows (all rows when none are marked)', async () => {
  const start = html.indexOf('async function assistantCorrectionContext()');
  const src = html.slice(start, html.indexOf('window.assistantCorrectionContext = assistantCorrectionContext;'));
  const sentences = [{ id: 's1', order_index: 0, he_plain: 'ים', he_niqqud: 'יָם', ru: 'море', meta_json: null, edit_meta_json: null },
    { id: 's2', order_index: 1, he_plain: 'בית', he_niqqud: 'בַּיִת', ru: 'дом', meta_json: null, edit_meta_json: null }];
  const db = { dbQuery: async (sql) => /FROM texts/.test(sql) ? [{ text_key: 'tk-1', title: 't', source_meta_json: null }] : sentences };
  const seen = [];
  const WordGlossAI = { readData: async row => { seen.push(row._v3_sentenceId); return row.ru === 'море' ? { glosses: [{ gloss: 'море', wrong_hint: false }], mwe: [], model: 'x' } : null; } };
  const make = new Function('v3ActiveTextId', 'ensureLocalDB', 'document', 'window', src + '; return assistantCorrectionContext;');
  const ctx = await make('t1', async () => db, { querySelectorAll: () => [] }, { WordGlossAI })();
  assert.deepEqual(await ctx.layer(null), [{ order_index: 0, context_ai: { glosses: [{ gloss: 'море', wrong_hint: false }], mwe: [] } }]);
  assert.deepEqual(seen, ['s1', 's2']);
  seen.length = 0;
  await ctx.layer([1]);
  assert.deepEqual(seen, ['s2'], 'only the marked rows');
});

test('the Room\'s correction context sends the device layer of its rows', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'library-ui.js'), 'utf8');
  const at = ui.indexOf("window.AssistantStudio.mountCorrect($('readerAssistantSlot')");
  assert.ok(at > 0);
  assert.match(ui.slice(at, at + 1200), /layer: rows => window\.AssistantStudio\.layerOf\(window\.WordGlossAI, readerRows, rows,/);
});

// Live 3.11.982: the changes may have been applied by another tab or device — the toast says so instead of «0 places».
test('the delivery toast counts places only when this run applied some', () => {
  const at = html.indexOf('async function assistantDeliverySyncOnce(list, flight)');
  const body = html.slice(at, at + 4000);
  assert.match(body, /fixed && fixed\.applied \? t\("assistantStudio\.correctionDelivered"/);
  assert.match(body, /t\("assistantStudio\.correctionReady"/);
});

// 3.11.985: the Studio applies waiting corrections by itself; the open material is read again whenever a change
// landed in it (an undo too); the toast names the material by its current title.
test('the Studio watches for waiting corrections and refreshes the affected editor without dismissing the catalog', () => {
  assert.match(html, /pending: true/);
  const at = html.indexOf('async function assistantDeliverySyncOnce(list, flight)');
  const body = html.slice(at, at + 5000);
  assert.match(body, /fixed\.texts/);
  assert.match(body, /SELECT title FROM texts WHERE text_key = \?/);
});

test('both pages hand the open material\'s source to the correct button', () => {
  assert.match(html, /return \{ text_key: String\(row\.text_key\), title: row\.title \|\| "", source_meta: meta,/);
  const room = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'library-ui.js'), 'utf8');
  assert.match(room, /source_meta: readerSourceMeta,/);
  assert.match(room, /readerSourceMeta = meta;/);
});
