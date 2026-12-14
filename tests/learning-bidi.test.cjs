const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const bidi = require('../public/js/learning-bidi.js');
const morph = require('../public/js/reader-morph.js');
const found = (s) => bidi.spans(s).map(x => x.text);
test('atomic quantities, dates and short relations keep their original bytes', () => {
  for (const [s, atom] of [
    ['של 0.4 m/sec² ואחר כך','0.4 m/sec²'], ['של 72 km/h.','72 km/h'],
    ['היא −0.4 m/s^2 .','−0.4 m/s^2'], ['равно 0,4 м/с², затем','0,4 м/с²'],
    ['Маршрут 2026-12-14 в 09:30','2026-12-14|09:30'], ['בדיקה מ־14/12/2026','14/12/2026'],
    ['מהירות: v = 15 m/s', 'v = 15 m/s'], ['если Δv ≥ −2.5','Δv ≥ −2.5'],
    ['границы: A < B','A < B'], ['20 км/ч','20 км/ч']
  ]) assert.equal(found(s).join('|'), atom, s);
});
test('ordinary words and ambiguous text are left alone; escape all markup', () => {
  for (const s of ['Hello world', 'שלום עולם', 'abc-14', 'google.com', 'p20kg', '15 kilogram', '0.4 m/sec²suffix', 'שלום <script>alert(1)</script>'])
    assert.deepEqual(found(s), [], s);
  assert.equal(bidi.html('שלום <x> A < B &').replace(/<bdi[^>]*>|<\/bdi>/g, ''),
    'שלום &lt;x&gt; A &lt; B &amp;');
  assert.equal(bidi.html(''), '');
});
test('Hebrew word-card offsets and the letters they address are unchanged', () => {
  const s = 'הוּא נָסַע בְּמְהִירוּת שֶׁל 72 km/h ואחר כך הֵאֵט.';
  const before = morph.wrapCellHtml(s);
  globalThis.LearningBidi = bidi;
  try {
    const after = morph.wrapCellHtml(s);
    assert.match(after, /<bdi[^>]*dir="ltr"[^>]*>72 km\/h<\/bdi>/);
    assert.equal(after.replace(/<bdi[^>]*>|<\/bdi>/g,''), before);
  } finally { delete globalThis.LearningBidi; }
});
test('both reading surfaces load the same helper; offline assets and integrity agree', () => {
  const root = path.resolve(__dirname, '..');
  const read = f => fs.readFileSync(path.join(root, f), 'utf8');
  const names = ['learning-bidi','reader-core','reader-morph','atlas-reader','library-ui'];
  const room = read('public/library.html') + read('public/js/library-ui.js');
  const paths = new Map(names.map(name => {
    const match = room.match(new RegExp('/js/' + name + '\\.js\\?v=\\d+'));
    assert.ok(match, 'versioned Room asset: ' + name);
    return [name, match[0]];
  }));
  for (const f of ['public/index.html','public/library.html']) {
    const html = read(f), bidi = html.indexOf(paths.get('learning-bidi')), morph = html.indexOf(paths.get('reader-morph'));
    assert.ok(bidi >= 0 && morph >= 0 && bidi < morph, f + ' Bidi must precede morphology');
  }
  for (const f of ['public/sw.js','server.js']) for (const [name, url] of paths)
    assert.ok(read(f).includes(url), f + ' ' + name + ' must match the Room version');
});

