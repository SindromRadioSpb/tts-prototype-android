import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { terms, plan, rank, prepareSearch, metadataText } from '../public/js/knowledge/search.mjs';

// Frozen before building the ranker. All content is invented. Each expected result
// competes with the others, its own near misses and the unrelated distractors.
const queries = [
  ['бумажная промышленность Израиля', 'בתי החרושת של תעשיית הנייר בישראל עברו למיחזור.', 'הנייר הגיע לישראל מצרפת.'],
  ['подшипник', 'הטכנאי בדק את מֵסַב הגלגל.', 'הטכנאי בדק את ציר הגלגל.'],
  ['מֵסַב גלגל', 'Слесарь заменил подшипник колеса.', 'На заводе сменили подшипники мотора.'],
  ['рассказы для детей', 'באוסף סיפורים קצרים לילדים.', 'הילדים חזרו מהגן.'],
  ['היסטוריה של ירושלים', 'История Иерусалима в письмах горожан.', 'Путеводитель по Иерусалиму.'],
  ['"בקרת איכות"', 'הנהלים כוללים בקרת־איכות שנתית.', 'בקרת תהליך לשיפור איכות המוצר.'],
  ['סֵפֶר', 'קניתי סֵפֶר חדש.', 'הוא סָפַר עד עשר.'],
  ['סַפָּר', 'בחנות עבד סַפָּר מנוסה.', 'ליד הבית יש ספר.'],
  ['история железных дорог', 'תולדות מסילות הברזל במאה הקודמת.', 'תולדות ענף הברזל.'],
  ['מיחזור מים', 'Переработка воды в пустыне.', 'Переработка пластика.'],
];
const pages = queries.flatMap(([, yes, no]) => [yes, no])
  .concat(Array.from({ length: 100 }, (_, i) => [
    'История города и дорожные работы', 'הילדים ליד הגלגל', 'обработка бумаги',
    'מפעל בישראל', 'ספירת המלאי', 'עלייה באיכות המים', 'לוח מסעות',
  ][i % 7] + ' ' + i)).map(text => ({ text, keys: terms(text) }));

function retrieve(query) {
  const q = plan(query);
  return pages.filter(p => q.groups.every(group => group.some(k => p.keys.includes(k))))
    .map(p => ({ page:p, hit:rank(q,p,{}) })).filter(r => r.hit)
    .sort((a,b) => b.hit.score - a.hit.score);
}

test('10 bilingual queries against 120 synthetic passages, no network', (t) => {
  // Q2 and Q3 both describe wheel bearings. Report strict cross-language ID
  // separately: a literal match in the language of the query can outrank it.
  let passed = 0, relevant = 0;
  const start = performance.now();
  for (const [query, expected] of queries) {
    const hits = retrieve(query);
    const top = hits[0];
    const i = queries.findIndex(q => q[0] === query);
    const other = i === 1 ? queries[2] : i === 2 ? queries[1] : null;
    if (top?.page.text === expected || (other && top?.page.text === other[1])) relevant++;
    const script = /[א-ת]/.test(expected) ? /[א-ת]/ : /[а-я]/i;
    assert.equal(hits.find(h => script.test(h.page.text))?.page.text, expected, query);
    if (top?.page.text === expected) passed++;
    else t.diagnostic(JSON.stringify({ query, expected, actual:top?.page.text }));
  }
  t.diagnostic(`${passed}/10 top-1, ${(performance.now()-start).toFixed(1)} ms for ten in-memory retrievals`);
  t.diagnostic(`${relevant}/10 relevant top-1`);
  assert.ok(relevant >= 9);
});

test('original UTF-16 offsets, maqaf, RTL, Unicode compatibility and exact phrases', () => {
  const text = '📚 \u200fחדש — בַּקָּרַת־אֵיכוּת עכשיו';
  const q = plan('«בקרת איכות»', 'he');
  const hit = rank(q,{text});
  assert.equal(text.slice(hit.start,hit.end),'בַּקָּרַת־אֵיכוּת');
  assert.equal(hit.reason,'ביטוי מדויק');
  assert.ok(plan('״בקרת איכות״','he').exact);
  assert.deepEqual(terms('בקרת־איכות'),terms('בקרת איכות'));
  assert.ok(!terms(text).includes('בקרתאיכות'));
  assert.equal(rank(q,{text:'בקרת תהליך איכות'}),null);
  assert.equal(rank(q,{text:'בקרתאיכות'}),null);
  assert.ok(rank(plan('"a a a"'), {text:'a a a'}));
  assert.ok(rank(plan('שלום'),{text:'שָׁלוֹם'}));
  assert.ok(rank(plan('סֵפֶר'),{text:'הַסֵּפֶר'}));
});

test('omit contradictions, loose substring hits and distant coincidences', () => {
  for (const [query,text] of [
    ['סֵפֶר','סַפָּר'],['סַפָּר','סֵפֶר'],['ספר','מספר'], ['ספר','ספרייה'],
    ['מֵסַב','מֵסֵב'], ['подшипник','механика'], ['птица','теплица'],
    ['промышленность Израиля', 'תעשייה ' + 'דבר '.repeat(40) + 'ישראל'],
    ['"история города"','историей города'], ['','anything'],
  ]) assert.equal(rank(plan(query),{text}),null,query);
  assert.equal(rank(plan('סֵפֶר','en'),{text:'ספר'}).reason,'Possible reading');
  assert.ok(rank(plan('ספר'),{text:'סַפָּר'}));
  assert.ok(rank(plan('ספר'),{text:'סֵפֶר'}));
});

test('metadata-only matches never invent a page span', () => {
  const metadata = {title:'A book',author:'Миронова',topic:'תעשיית הנייר'};
  assert.ok(terms(metadataText(metadata)).includes('נייר'));
  const m = rank(plan('бумажная промышленность'),null,metadata);
  assert.equal(m.field,'topic');
  assert.equal(m.start,0);
  assert.equal(m.end,0);
  assert.equal(rank(plan('миронова'),null,metadata).field,'author');
});

test('shipped paradigms extend queries without changing the index or disclosing a query', async t => {
  const seen = [];
  const source = '/data/inflection/pealim-infl-v12.json.gz';
  t.mock.method(globalThis,'fetch',async (...args) => {
    seen.push(args);
    return new Response(await readFile(new URL('../public'+source,import.meta.url)));
  });
  const before = terms('הנערה ראתה כלבים');
  assert.deepEqual(await Promise.all([prepareSearch(),prepareSearch()]),[true,true]);
  assert.deepEqual(seen.map(args => args[0]),[source]);
  assert.deepEqual(Object.keys(seen[0][1]),['signal']);
  assert.deepEqual(terms('הנערה ראתה כלבים'),before);
  for (const [query,text] of [['собака','כְּלָבִים'],['כלבים','собака'],['חלונות','окно'],
    ['звезда','כּוֹכָבִים'], ['לכתוב','כּוֹתְבִים'], ['לשיר','петь']]) {
    assert.ok(plan(query).keys.some(k => terms(text).includes(k)), query);
    assert.ok(rank(plan(query),{text}), query);
  }
});

test('a word of the query is found with its attached prefixes, below the same word on its own', () => {
  for (const [query, text, found] of [['קונה','חיכה לקונה הראשון','לקונה'],['רחוב','ראיתי אותו ברחוב','ברחוב'],['בית','הלך לבית הישן','לבית'],
    ['רחוב','ושברחוב השקט','ושברחוב'],['שָׁלוֹם','בְּשָׁלוֹם','בְּשָׁלוֹם']]) {
    const hit = rank(plan(query), { text });
    assert.ok(hit, query + ' ' + text);
    assert.equal(text.slice(hit.start, hit.end), found);
    assert.ok(rank(plan(query), { text: query }).score > hit.score);
  }
  for (const [query, text] of [['שיר','לשיר'],['ספר','לספר'],['שָׁלוֹם','בְּשִׁלּוּם'],['חם','לחם'],['"קונה"','לקונה']]) assert.equal(rank(plan(query), { text }), null, query + ' ' + text);
});
