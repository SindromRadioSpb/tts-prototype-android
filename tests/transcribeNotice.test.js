const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const N = require('../public/js/transcribe-notice');

function loadLocales() {
  const win = {};
  for (const name of ['ru', 'he', 'en']) {
    const code = fs.readFileSync(path.join(__dirname, '../public/i18n/locales', `${name}.js`), 'utf8');
    new Function('window', code)(win); // eslint-disable-line no-new-func
  }
  return win.I18N_LOCALES;
}
const get = (obj, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

function memoryStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

test('notice shows once per device', () => {
  const s = memoryStorage();
  assert.equal(N.needsNotice(s), true);
  N.markShown(s);
  assert.equal(N.needsNotice(s), false);
  assert.equal(N.STORAGE_KEY, 'linguistpro.transcribe.notice.v1');
});

test('error and live end reasons map to locale keys present in ru/he/en', () => {
  assert.equal(N.errorMessageKey('QUOTA'), 'transcribe.error.QUOTA');
  assert.equal(N.errorMessageKey('overloaded'), 'transcribe.live.overloaded');
  const L = loadLocales();
  const keys = ['transcribe.notice.title', 'transcribe.notice.body', 'transcribe.notice.ok']
    .concat(['AUDIO_NOT_INGESTED', 'NO_SPEECH', 'KEY', 'QUOTA', 'OVERLOADED', 'FORMAT', 'TRUNCATED', 'OTHER'].map(N.errorMessageKey))
    .concat(['overloaded', 'time_limit', 'network', 'key'].map(N.errorMessageKey));
  for (const lang of ['ru', 'he', 'en']) for (const k of keys) {
    const v = get(L[lang], k);
    assert.ok(typeof v === 'string' && v.trim(), `${lang}: ${k}`);
  }
  assert.match(get(L.ru, 'transcribe.notice.body'), /бесплатном тарифе Google может использовать записи/);
});

test('ensureNoticeShown mounts a non-blocking card and marks it on OK', async () => {
  const s = memoryStorage();
  let mounted = null;
  const mount = card => { mounted = card; };
  await N.ensureNoticeShown({ storage: s, t: k => k, mount });
  assert.equal(mounted.title, 'transcribe.notice.title');
  assert.equal(N.needsNotice(s), true, 'not marked until OK');
  mounted.onOk();
  assert.equal(N.needsNotice(s), false);
  mounted = null;
  await N.ensureNoticeShown({ storage: s, t: k => k, mount });
  assert.equal(mounted, null, 'second time nothing is shown');
});
