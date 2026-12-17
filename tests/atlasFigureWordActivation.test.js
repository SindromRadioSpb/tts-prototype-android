'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {parseHTML} = require('linkedom');
const Atlas = require('../public/js/atlas-reader');
const RM = require('../public/js/reader-morph');
const fs = require('node:fs');
const vm = require('node:vm');

test('a figure legend selects exact regions before the common word card opens', () => {
  const {document} = parseHTML(`<main>
    <figure class="atlas-fig">
      <div class="atlas-figbox"><button id="a" class="atlas-rg" data-region="r"></button><button id="b" class="atlas-rg" data-region="r"></button><button id="c" class="atlas-rg" data-region="s"></button></div>
      <ol class="atlas-regions"><li data-region="r"><span id="term"></span></li></ol>
    </figure>
    <figure class="atlas-fig"><button id="unrelated" class="atlas-rg" data-region="r"></button></figure>
    <p id="ordinary"></p>
  </main>`);
  const section = document.querySelector('main'), term = section.querySelector('#term');
  assert.equal(Atlas.beforeFigureWordActivate(section, term), false);
  assert.deepEqual([...section.querySelectorAll('button.atlas-hl')].map(a => a.id), ['a','b']);
  assert.equal(Atlas.beforeFigureWordActivate(section, term), true);
  assert.equal(Atlas.beforeFigureWordActivate(section, section.querySelector('#ordinary')), true);
  assert.equal(Atlas.beforeFigureWordActivate(section, term), false);
});

test('authored reverse links win over the containing figure; a caption without regions outlines its image', () => {
  const {document} = parseHTML(`<main>
    <figure class="atlas-fig"><div class="atlas-figbox" id="box"><img></div>
      <button id="pin" class="atlas-rg" data-region="r" data-links="old"></button>
      <button id="other" class="atlas-rg" data-region="q" data-links="elsewhere"></button>
      <figcaption><div class="atlas-learning-row" data-ref="new"><span id="explicit"></span></div></figcaption>
    </figure>
    <figure class="atlas-fig"><div class="atlas-figbox" id="full"><img></div><figcaption><bdi id="whole"></bdi></figcaption></figure>
    <div data-ref="old" data-group-members="new"></div>
  </main>`);
  const section = document.querySelector('main'), tap = id => Atlas.beforeFigureWordActivate(section, section.querySelector(id));
  assert.equal(tap('#explicit'), false);
  assert.deepEqual([...section.querySelectorAll('button.atlas-hl')].map(a => a.id), ['pin']);
  assert.equal(section.querySelector('#box').classList.contains('atlas-hl'), false);
  assert.equal(tap('#explicit'), true);
  assert.equal(tap('#whole'), false);
  assert.equal(section.querySelector('#full').classList.contains('atlas-hl'), true);
  assert.equal(section.querySelector('#pin').classList.contains('atlas-hl'), false);
  assert.equal(tap('#whole'), true);
});

test('shared Atlas/Studio heading renders learner Latin before the pointed form, with no invented reading', () => {
  const src = fs.readFileSync(require.resolve('../public/js/reader-morph'), 'utf8');
  const start = src.indexOf('    var head =', src.indexOf('function renderCardHtml'));
  const end = src.indexOf('    // Presence of vowel marks', start);
  const translit = vm.runInNewContext(fs.readFileSync(require.resolve('../public/js/local-translit-bundle'), 'utf8') + '; LocalTranslit;', {});
  const original = globalThis.window;
  globalThis.window = {...original, LocalTranslit: translit};
  try {
    const render = (niqqud, word) => vm.runInNewContext(src.slice(start,end) + '\nhead;', {
      card:{niqqud,word,label:'exact'}, speakBtn:'', escapeHtml:String, _activeOcc:null, tt:(_id,text) => text, label:['id','exact'], headTranslitHtml:RM.headTranslitHtml,
    });
    const pointed = render('לְצַלֵּם','לצלם');
    assert.match(pointed, /letsalem/);
    assert.match(pointed, /לְצַלֵּם/);
    assert.ok(pointed.indexOf('letsalem') < pointed.indexOf('לְצַלֵּם'));
    assert.doesNotMatch(render('', 'לצלם'), /rm-head-translit/);
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
});
