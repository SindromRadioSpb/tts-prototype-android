'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const { publisherArticleIdentity, strictUpdatePair, projectOverviewUpdates } = require('../news/newsArticleIdentity');
const NewsUi = require('../public/js/news-ui');
const ListUi = require('../public/js/news-list-ui');

const UUID = '0000019b-1786-d4cc-a9fb-3fc6cac00000';
const OTHER_UUID = '0000019b-1787-d4cc-a9fb-3fc6cac00000';
const URL = 'https://www.haaretz.co.il/news/local/2026-12-13/ty-article/';
const DAY = '2026-12-13';
const LEAD = 'עיריית רחובות אישרה אתמול פתיחת ספרייה שכונתית חדשה במתחם בית הספר הישן בשכונת המדע';
const item = (item_key, extra = {}) => ({
  item_key, outlet_id: 'haaretz', day: DAY, kind: 'slice', work_id: null, story_key: 'broad-story',
  url: URL + OTHER_UUID, title_he: 'עיריית רחובות אישרה פתיחת ספרייה שכונתית', title_ru: 'В Реховоте откроют библиотеку',
  lead_he: LEAD, lead_ru: 'Мэрия одобрила открытие библиотеки в бывшем здании школы.', ...extra,
});
const ids = xs => xs.map(x => x.item_key);
const option = { exactStoryKey: r => r.story_key };
const distinctItem = (key, over) => item(key, {url: 'https://www.haaretz.co.il/news/local/another/' + key, ...over});

test('publisher identity: ordinary and .premium Haaretz article forms share one UUID; URL/key remain untouched', () => {
  const a = item('ordinary', { url: URL + UUID + '?utm_medium=feed#reader' });
  const b = item('premium', { url: URL.replace('www.', '') + '.premium/' + UUID.toUpperCase() + '/' });
  assert.equal(publisherArticleIdentity(a), 'haaretz:' + UUID);
  assert.equal(publisherArticleIdentity(a), publisherArticleIdentity(b));
  assert.equal(a.item_key, 'ordinary');
  assert.match(b.url, /\.premium\//);
});
test('publisher identity rejects unknown outlets or routes, fake host suffixes, credentials and invalid UUIDs', () => {
  for (const url of [
    'https://mirror.example/news/ty-article/' + UUID,
    URL.replace('haaretz.co.il', 'haaretz.co.il.example') + UUID,
    URL.replace('https://', 'http://') + UUID,
    URL.replace('haaretz.co.il', 'haaretz.co.il:8443') + UUID,
    URL.replace('https://', 'https://user@') + UUID,
    URL.replace('/ty-article/', '/author/') + UUID,
    URL + 'article-' + UUID,
    URL + UUID + '/comments',
    URL + '00000000-0000-0000-0000-000000000000',
    URL + UUID.slice(1),
  ]) assert.equal(publisherArticleIdentity(item('x', { url })), null, url);
  assert.equal(publisherArticleIdentity(item('x', { outlet_id: 'ynet', url: URL + UUID })), null);
  assert.notEqual(publisherArticleIdentity(item('a', { url: URL + UUID })), publisherArticleIdentity(item('b')));
});
test('the publisher alias projection keeps both source addresses, same Hebrew/Russian words need not be shown twice', () => {
  const a = Object.freeze(item('a', { url: URL + UUID }));
  const b = Object.freeze(item('b', { url: URL + '.premium/' + UUID, paywalled: true }));
  const projected = projectOverviewUpdates([a, b]);
  assert.deepEqual(ids(projected), ['a']);
  assert.equal(projected[0].overview_updates[0].overview_link_only, true);
  assert.equal(projected[0].overview_updates[0].url, b.url);
  assert.equal(projected[0].overview_updates[0].paywalled, true);
  assert.equal(projected[0].url, a.url);
  assert.equal(a.overview_updates, undefined);
  const changed = { ...b, subtitle_he: 'נוסף אולם לימוד', subtitle_ru: 'Появился учебный зал' };
  assert.equal(projectOverviewUpdates([a, changed])[0].overview_updates[0].overview_link_only, false);
});
test('a known issuer alias attaches to a study item without swallowing a different lesson or changing any item keys', () => {
  const base = { url: URL + UUID };
  const study = item('learn-1', { ...base, kind: 'learn', work_id: 'learn-work-1' });
  const study2 = item('learn-2', { ...base, kind: 'learn', work_id: 'learn-work-2' });
  const alias = item('slice', { url: URL + '.premium/' + UUID });
  const result = projectOverviewUpdates([study, study2, alias]);
  assert.deepEqual(ids(result), ['learn-1', 'learn-2']);
  assert.deepEqual(result.map(r => r.work_id), ['learn-work-1', 'learn-work-2']);
  assert.deepEqual(ids(result[0].overview_updates), ['slice']);
  assert.equal(result[1].overview_updates, undefined);
  assert.deepEqual(ids(projectOverviewUpdates([alias])), ['slice'], 'a slice-only request stands alone');
});
test('one factual same-outlet story keeps meaningful updates, old fuzzy story_key alone does not fold', () => {
  const a = distinctItem('primary');
  const b = distinctItem('update', { title_he: 'הספרייה השכונתית: עיריית רחובות אישרה את שעות הפתיחה',
    lead_he: LEAD + ' והודיעה שתפעל שלוש פעמים בשבוע', lead_ru: 'Библиотека будет работать три раза в неделю.' });
  const c = distinctItem('separate', { title_he: 'עיריית רחובות אישרה פתיחת בריכה שכונתית', lead_he: 'עיריית רחובות הודיעה על פתיחת בריכת השחייה בשכונה לאחר עבודות שיפוץ ממושכות' });
  assert.equal(strictUpdatePair(a, b), true);
  assert.equal(strictUpdatePair(a, c), false);
  assert.deepEqual(ids(projectOverviewUpdates([a, b])), ['primary', 'update'], 'no certified/candidate story scope without explicit option');
  const projected = projectOverviewUpdates([a, b, c], option);
  assert.deepEqual(ids(projected), ['primary', 'separate']);
  assert.deepEqual(ids(projected[0].overview_updates), ['update']);
  assert.equal(projected[0].overview_updates[0].overview_link_only, false, 'new facts retain a full card');
});
test('a long common preamble with different event facts in the lead does not hide either news item', () => {
  const a = distinctItem('a', { lead_he: LEAD + ' שתיפתח בשכונת המדע' });
  const b = distinctItem('b', { lead_he: LEAD + ' שתיפתח ברחוב הרצל' });
  assert.equal(strictUpdatePair(a, b), false);
  assert.deepEqual(ids(projectOverviewUpdates([a, b], option)), ['a','b']);
});
test('different outlets, calendar days, uncertified story peers and conflicting alias keys cannot bridge', () => {
  const a = item('a', { url: URL + UUID, exact_story_key: 'X' });
  const b = item('b', { url: URL + '.premium/' + UUID, exact_story_key: 'Y' });
  const left = distinctItem('left', { exact_story_key: 'X' });
  const right = distinctItem('right', { exact_story_key: 'Y' });
  const otherDay = item('next', { url: URL + UUID, exact_story_key: 'X', day: '2026-12-14' });
  const otherOutlet = item('ynet', { url: URL + UUID, exact_story_key: 'X', outlet_id: 'ynet' });
  const x = projectOverviewUpdates([a, b, left, right, otherDay, otherOutlet]);
  assert.deepEqual(ids(x), ['a', 'left', 'right', 'next', 'ynet']);
  assert.deepEqual(ids(x[0].overview_updates), ['b']);
});
test('all original row identities remain reachable even when updates span the pagination boundary', () => {
  const a = item('a', { url: URL + UUID }), b = item('b', { url: URL + '.premium/' + UUID });
  const intervening = Array.from({ length: 59 }, (_, i) => distinctItem('x' + i));
  const withBoundary = [a, ...intervening, b];
  const projected = projectOverviewUpdates(withBoundary);
  assert.equal(projected.length, 60);
  assert.deepEqual(ids(projected[0].overview_updates), ['b']);
  assert.deepEqual(ids(projected.flatMap(p => [p, ...(p.overview_updates || [])])).sort(), ids(withBoundary).sort());
});
test('daily overview opts in for all/selected editions and translations, but not other entry points', () => {
  const param = s => new URLSearchParams(ListUi.listUrl(s).split('?')[1]).get('group_updates');
  const s = { view: 'overview', day: DAY };
  assert.equal(param(s), '1');
  assert.equal(param({ ...s, translatedOnly: true, ed: 'midday' }), '1');
  for (const p of [{view:'outlet', outlet:'haaretz'},{q:'ספרייה'},{tag:'read-later'},{star:true},{from:DAY},{to:DAY},{story:'candidate'}])
    assert.equal(param({ ...s, ...p }), null, JSON.stringify(p));
});
test('the main list renders an expandable update with all RU fields and keeps each action bound to its own item', async () => {
  const { document } = parseHTML('<html><body><main id="n"></main></body></html>');
  const root = document.getElementById('n'), made = [];
  const { readSet, orders } = { readSet: [], orders: [] };
  const primary = item('a', { url: URL + UUID });
  const alias = item('b', { url: URL + '.premium/' + UUID, paywalled: true });
  const update = distinctItem('c', { subtitle_he: 'פרטים ומידע', subtitle_ru: 'Подробности', lead_ru: 'Скоро откроют новый читальный зал.' });
  const combined = { ...projectOverviewUpdates([primary, alias])[0] };
  combined.overview_updates.push(update);
  const api = ListUi.render(root, { view:'overview', day: DAY }, {
    t: (k,f) => f, locale:'ru', heading: document.createElement('header'), getJson: url => {
      made.push(url); return Promise.resolve({ day: DAY, items: [combined], counts: { learn: 0, slice: 1 } });
    }, isCurrent: () => true, go: () => {}, replaceUrl: () => {},
    renderItem: row => NewsUi.renderOverviewItem(document, row, { liveCard: true }),
    renderUpdate: row => NewsUi.renderOverviewUpdateItem(document, row, { liveCard: true }),
    marks: { signedIn:true, ok:true, marksOf:() => [], isRead:() => false, tags:async () => [],
      toggle:async (r,k) => (readSet.push([r.item_key,k]), ['★']), read:async()=>{} },
    orders: { order:async row => (orders.push(row.item_key), { created:[{ order_id:'order' }] }) },
  });
  await api.ready;
  assert.match(made[0], /group_updates=1/);
  const disclosure = root.querySelector('.nw-publisher-updates');
  assert.ok(disclosure);
  assert.equal(disclosure.hasAttribute('open'), false);
  assert.equal(disclosure.querySelector('summary').textContent, 'Обновления и ссылки · 2');
  assert.equal(disclosure.querySelector('.nw-ov-url-alias .nw-ov-title'), null, 'URL-only alias does not repeat its title');
  assert.equal(disclosure.querySelector('.nw-ov-url-alias .nw-ov-original').href, alias.url);
  assert.match(disclosure.textContent, /Подробности.*Скоро откроют новый/);
  assert.ok(!disclosure.querySelector('.nw-story-link'), 'no redundant nested whole-story button');
  [...disclosure.querySelectorAll('.nw-star')].at(-1).click();
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(readSet, [['c','★']]);
  assert.deepEqual(orders, []);
});
test('identical alias link retains the raw reader action while the cached source is available', () => {
  const { document } = parseHTML('<html><body></body></html>');
  const row = item('alias', { overview_link_only: true, full_ok: true, body_until: '2026-12-14T10:00:00Z' });
  const opts = { rawLink: true, now: Date.parse(DAY+'T10:00:00Z'), returnTo: '/news.html?view=overview' };
  const card = NewsUi.renderOverviewUpdateItem(document, row, opts);
  assert.equal(card.querySelector('.nw-ov-raw').getAttribute('href'), '/library.html?news=alias.rw&from=news&return_to=%2Fnews.html%3Fview%3Doverview');
  assert.equal(NewsUi.renderOverviewUpdateItem(document, { ...row, paywalled:true }, opts).querySelector('.nw-ov-raw'), null);
});
test('hide-heavy hides a known heavy lesson and exact publisher aliases, not independent slice cards', async () => {
  const { document } = parseHTML('<html><body><main id="n"></main></body></html>');
  const root = document.getElementById('n');
  const half = { url: URL + UUID, kind: 'learn', work_id: 'learn-work' };
  const study = item('learn', { ...half, card: { heavy: true } });
  const results = projectOverviewUpdates([study,
    item('alias', { url: URL + '.premium/' + UUID, title_ru: 'Скрытый дубль' }),
    distinctItem('other', { title_ru: 'Независимая статья' }),
  ]);
  await ListUi.render(root, { view:'overview', day: DAY }, {
    t: (k,f) => f, locale:'ru', heading: document.createElement('header'),
    getJson: () => Promise.resolve({ day: DAY, items: results, counts: { learn: 1, slice: 2 } }),
    isCurrent: () => true, go: () => {}, replaceUrl: () => {}, noHeavy: () => true,
    renderItem: row => NewsUi.renderOverviewItem(document, row), renderCard: () => { throw new Error('heavy study shown'); },
  }).ready;
  assert.doesNotMatch(root.textContent, /Скрытый дубль/);
  assert.match(root.textContent, /Независимая статья/);
});
test('a zero-add edition status says only that existing cards were updated', () => {
  const { document } = parseHTML('<html><body></body></html>');
  const last_ready = { slot:'morning', published_at:DAY+'T08:00:00+02:00' };
  const text = n => NewsUi.renderStatusLine(document, { last_ready: { ...last_ready, overview_result: n } }).textContent;
  assert.match(text({ inserted:0, updated:2, items:2 }), /Новых карточек нет; обновлено ранее опубликованных: 2/);
  assert.doesNotMatch(text({ inserted:1, updated:2, items:3 }), /Новых карточек нет/);
  assert.doesNotMatch(text({ inserted:0, updated:0, items:0 }), /Новых карточек нет/);
  assert.doesNotMatch(text(null), /Новых карточек нет/);
});