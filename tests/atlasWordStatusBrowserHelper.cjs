'use strict';
const assert = require('node:assert/strict');

// Only call on the fresh localhost test origin with a disposable browser profile.
async function seedWordStatus(word) {
  return word.evaluate(async el => {
    if (location.hostname !== '127.0.0.1') throw Error('Never seed a real account');
    await window.__localDB.initLocalDB();
    await window.PealimFunctionLinks?.ensureReady?.();
    const card = await window.ReaderMorph.resolveWordLight(el.dataset.surface, el.dataset.niqqud || '');
    if (!card?.lemmaKey) throw Error('Missing canonical word-status key');
    await window.__localDB.setWordStatus(card.lemmaKey, 'known');
    if ((await window.__localDB.getKnownWordStates())[card.lemmaKey] !== 'known') throw Error('Fixture status not saved');
    return { key: card.lemmaKey, offset: el.dataset.wOffset };
  });
}
async function assertStatusPaint(word, visible, expectedGloss) {
  await word.page().waitForFunction(({sel, offset, visible}) => {
    const row = Array.from(document.querySelectorAll('[data-ref],[data-region]')).find(node => node.getAttribute('data-ref') === sel || node.getAttribute('data-region') === sel);
    return Array.from(row?.querySelectorAll('.rm-w') || []).some(el => {
      const bg = getComputedStyle(el).backgroundColor;
      return el.dataset.wOffset === offset && el.getClientRects().length &&
        el.classList.contains('rm-w-known') === visible && (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') === visible;
    });
  }, await word.evaluate((el, visible) => ({
    sel: el.closest('[data-ref],[data-region]').getAttribute('data-ref') || el.closest('[data-region]').getAttribute('data-region'),
    offset: el.dataset.wOffset, visible,
  }), visible), {timeout:20000});
  const actual = await word.evaluate(el => ({
    text: el.dataset.atlasReadingGloss, before: getComputedStyle(el, '::before').content,
    known: el.classList.contains('rm-w-known'), background: getComputedStyle(el).backgroundColor,
  }));
  assert.equal(actual.known, visible);
  assert.equal(!['rgba(0, 0, 0, 0)', 'transparent'].includes(actual.background), visible);
  if (expectedGloss) {
    assert.equal(actual.text, expectedGloss);
    assert.ok(actual.before.includes(expectedGloss));
  }
}
module.exports = { seedWordStatus, assertStatusPaint };
