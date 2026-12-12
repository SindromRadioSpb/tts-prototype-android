'use strict';

// Use the served application, its normal HTTP cache and service worker.
// Inject clocks only in these disposable guest documents, without routing network requests.
const { chromium, webkit, devices } = require('playwright');
const assert = require('node:assert/strict');
const base = 'https://linguistpro.kolosei.com';
const works = [
  ['short', 'media-193d1830a8f567dcf21e', 'work-02fc15f70eeb40d82858dde6', '0c3af5f87dc77404aec9663c70a7a1142e167fd3f1892b731acca3c6bfc63c5a', 147],
  ['long', 'media-c107c94742cbe8d2fbf0', 'work-0af7d3f6647c805f98be4a65', 'a1c6c14343360462cbcd9ba30accb1c1ebeb44357227a0cf224a46411535eba1', 1460],
];

function instrument() {
  if (self !== top) return;
  performance.setResourceTimingBufferSize(2000);
  const marks = window.studyPhaseTimes = {};
  const stamp = name => { marks[name] ??= performance.now(); };
  function onModule(name, install) {
    Object.defineProperty(window, name, {configurable: true, set(api) {
      Object.defineProperty(window, name, {value: api, configurable: true, writable: true});
      install(api);
    }});
  }
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function(message, ...options) {
    if (message?.type === 'init' && typeof message.id === 'number' && 'sql' in message && !marks.dbInitStart) {
      stamp('dbInitStart');
      const onReply = ({data}) => {
        if (data?.id !== message.id || !data.ok) return;
        stamp('dbInitEnd');
        this.removeEventListener('message', onReply);
      };
      this.addEventListener('message', onReply);
    }
    return post.call(this, message, ...options);
  };
  const json = Response.prototype.json;
  Response.prototype.json = async function(...args) {
    if (!this.url.includes('/works/') || !this.url.includes('evidence=1')) return json.apply(this, args);
    stamp('jsonStart');
    try { return await json.apply(this, args); }
    finally { stamp('jsonEnd'); }
  };
  onModule('TranslitDisplay', api => {
    const create = api.createStore;
    api.createStore = function(...args) {
      const store = create.apply(this, args);
      const begin = store.beginRender;
      store.beginRender = function(...options) {
        if (marks.readEnd && !marks.domStart) stamp('buildStart');
        return begin.apply(this, options);
      };
      return store;
    };
  });
  onModule('CorpusMaterialize', api => {
    const ensure = api.ensurePublicWork;
    const wrappers = new WeakMap();
    api.ensurePublicWork = async function(slug, card, deps, opts) {
      stamp('materializeStart');
      let db = wrappers.get(deps.db);
      if (!db) {
        db = Object.create(deps.db);
        Object.defineProperty(db, 'importBundle', {value: async (...args) => {
          stamp('importStart');
          try { return await deps.db.importBundle(...args); }
          finally { stamp('importEnd'); }
        }});
        wrappers.set(deps.db, db);
      }
      const adapter = Object.create(deps.Adapter);
      Object.defineProperty(adapter, 'prepareImportBundle', {value: (...args) => {
        stamp('bundleStart');
        try { return deps.Adapter.prepareImportBundle(...args); }
        finally { stamp('bundleEnd'); }
      }});
      return ensure.call(this, slug, card, {...deps, db, Adapter: adapter}, opts);
    };
  });
  onModule('WordGlossAI', api => {
    const remember = api.remember;
    api.remember = async function(...args) {
      if (!marks.importStart || marks.importEnd) return remember.apply(this, args);
      const t = performance.now();
      try { return await remember.apply(this, args); }
      finally { marks.glossMs = (marks.glossMs || 0) + performance.now() - t; }
    };
  });
  onModule('MaterialOpen', api => {
    const load = api.load;
    api.load = async function(...args) {
      stamp('readStart');
      try { return await load.apply(this, args); }
      finally { stamp('readEnd'); }
    };
  });
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  Object.defineProperty(Element.prototype, 'innerHTML', {...descriptor, set(html) {
    if (this.id !== 'roomReaderTable' || !marks.readEnd || marks.domStart ||
        typeof html !== 'string' || !html.includes('data-row-idx')) return descriptor.set.call(this, html);
    stamp('domStart');
    descriptor.set.call(this, html);
    stamp('domEnd');
    const row = this.querySelector('tr[data-row-idx]');
    // Second animation frame allows a paint opportunity between callbacks.
    // This is a display proxy, independent of Playwright polling.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!row?.isConnected || !row.getBoundingClientRect().height) return;
      stamp('frame');
    }));
  }});
}

async function run() {
  const version = async () => (await (await fetch(base + '/api/client-config?phase=' + Date.now())).json()).version;
  const release = await version();
  const samples = Number(process.argv[2] || 5);
  for (const [tag, engine, device] of [['PC', chromium, 'Desktop Chrome'], ['WebKit', webkit, 'iPhone 13']]) {
    if (process.argv[3] && process.argv[3] !== tag) continue;
    const browser = await engine.launch();
    try {
      for (let sample = 1; sample <= samples; sample++) {
        for (const [material, slug, work, hash, count] of works) {
          if (process.argv[4] && process.argv[4] !== material) continue;
          const context = await browser.newContext({...devices[device], locale: 'ru-RU'});
          try {
            await context.addInitScript(instrument);
            const page = await context.newPage();
            const url = new URL(tag === 'WebKit' ? '/study-library.html' : '/library.html', base);
            url.search = new URLSearchParams({public_corpus:slug, public_work:work, public_snapshot:hash, from:'mediatheque'});
            for (const visit of ['first','repeat']) {
              await page.goto(url.href, {waitUntil:'commit', timeout:60000});
              await page.waitForFunction(() => !!window.studyPhaseTimes?.frame, null, {timeout:120000});
              const result = await page.evaluate(work => {
                const requests = performance.getEntriesByType('resource').filter(e =>
                  new URL(e.name).pathname.endsWith('/works/' + work) && new URL(e.name).searchParams.get('evidence') === '1');
                return {...window.studyPhaseTimes, rows:document.querySelectorAll('#roomReaderTable tr[data-row-idx]').length,
                  requests:requests.length, bodyEnd:requests[0]?.responseEnd, requestStart:requests[0]?.startTime,
                  controlled:!!navigator.serviceWorker.controller};
              }, work);
              assert.equal(result.rows, count);
              assert.equal(result.requests, 1);
              for (const phase of ['bodyEnd','dbInitEnd','materializeStart','jsonStart','jsonEnd','buildStart','bundleStart','bundleEnd','importStart','importEnd','readStart','readEnd','domStart','domEnd','frame']) assert.ok(result[phase] > 0, phase);
              assert.ok(result.frame >= result.bodyEnd && result.importStart >= result.bodyEnd - 5);
              console.log(JSON.stringify({release,tag,material,sample,visit,...result}));
            }
          } finally { await context.close(); }
        }
      }
    } finally { await browser.close(); }
  }
  assert.equal(await version(), release, 'served release changed during measurement');
}
run().catch(error => {console.error(error); process.exitCode = 1;});
