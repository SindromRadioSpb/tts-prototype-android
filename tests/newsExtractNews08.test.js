'use strict';

// Synthetic News08 Elementor examples: the publisher appends WhatsApp
// navigation and a legal notice inside the article widget, not in <nav>/<footer>.
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractArticle } = require('../news/harvest/newsExtract');
const { sourceFor, canFetchArchiveImage } = require('../news/harvest/newsHarvestSources');

const URL = 'https://www.news08.net/local-synthetic-article/';
const source = sourceFor('news08');
const HEADLINE = 'הספרייה מרחיבה את שעות הפתיחה';
const INTRO = 'הספרייה השכונתית תישאר פתוחה עד שעות הערב ותציע מקום שקט לקריאה אחרי יום העבודה.';
const SECOND = 'הצוות יסדר את מדפי הספרים מחדש ויפתח שולחן עבודה גדול ליד החלון בחדר הקריאה.';
const END = 'בתום החודש הראשון יבדקו העובדים אילו שעות התאימו למבקרים ומה עדיין דורש שינוי.';
const HERO = 'https://www.news08.net/wp-content/uploads/fixture-library-front.jpg';
const INLINE = 'https://www.news08.net/wp-content/uploads/fixture-library-room.jpg';
const CITIES = ['אשדוד', 'הרצליה', 'חיפה'];
const chrome = '<div class="whatsapp-area"><div class="drop_menu_area"><div class="drop_menu_box btm-space"><ul>'
  + CITIES.map((city, i) => '<li><a href="https://chat.whatsapp.com/synthetic-' + i + '">' + city + '</a></li>').join('')
  + '</ul></div></div></div>';
const notice = '<blockquote class="bq-style"><p>זכויות יוצרים: זהו משפט משפטי סינתטי לצורכי בדיקה בלבד.</p></blockquote>';
const widget = body => '<div id="main-text" class="main-text allow-credit elementor-widget elementor-widget-theme-post-content">'
  + '<div class="elementor-widget-container">' + body + '</div></div>';
const page = body => '<!doctype html><html><head><link rel="canonical" href="' + URL + '">'
  + '<meta property="article:published_time" content="2026-12-12T16:00:00+02:00"><meta property="og:image" content="' + HERO + '">'
  + '</head><body><article><h1>' + HEADLINE + '</h1><figure><img src="' + HERO
  + '"><figcaption>חזית הספרייה (צילום: צוות הבדיקה)</figcaption></figure>' + body + '</article></body></html>';
const read = body => extractArticle(page(body), { url: URL, source });

test('News08: strips a city menu and adjacent legal block, keeps original photo credit', () => {
  const credit = 'צילום: ארכיון הספרייה';
  const res = read(widget('<p>' + INTRO + '</p><h2>חדר הקריאה בערב</h2><p>' + SECOND + '</p>'
    + '<figure><img src="' + INLINE + '"><figcaption>החדר לפני הפתיחה (צילום: צוות הבדיקה)</figcaption></figure>'
    + '<p>' + END + '</p><p>' + credit + '</p>' + chrome + notice));
  assert.equal(res.ok, true);
  assert.equal(res.article.title_he, HEADLINE);
  assert.equal(res.article.canonical_url, URL);
  assert.deepEqual(res.article.paragraphs, [INTRO, 'חדר הקריאה בערב', SECOND, END, credit]);
  assert.deepEqual(res.article.images.map(({ src, role, after_p, credit_he }) => [src, role, after_p, credit_he]),
    [[HERO, 'hero', undefined, 'צילום: צוות הבדיקה'], [INLINE, 'inline', 3, 'צילום: צוות הבדיקה']]);
  assert.equal(canFetchArchiveImage('news08', HERO), true, 'the generic outlet photo policy is preserved');
});

test('News08: preserves real links, lists and styled quotes, without requiring a boilerplate marker', () => {
  const rightsTopic = 'זכויות יוצרים: הספרייה תארח הרצאה פתוחה על השאלת ספרים דיגיטליים.';
  const validList = ['אשדוד תארח את המפגש הראשון', 'הרצליה תארח את המפגש השני'];
  const endingQuote = 'כולם מוזמנים להגיע למפגשים, גם אם עדיין אין להם כרטיס קורא.';
  const res = read(widget('<p>' + INTRO + '</p>'
    + '<blockquote class="bq-style"><p>' + rightsTopic + '</p></blockquote>'
    + '<ul>' + validList.map(item => '<li><a href="/synthetic-meeting/">' + item + '</a></li>').join('') + '</ul>'
    + chrome + '<blockquote class="bq-style"><p>' + endingQuote + '</p></blockquote><p>' + END + '</p>'));
  assert.equal(res.ok, true);
  assert.deepEqual(res.article.paragraphs, [INTRO, rightsTopic, ...validList, endingQuote, END]);
});

test('News08: a redesigned page without the known article widget cannot become a full lesson', () => {
  const res = read('<section class="unknown-body"><p>' + INTRO + '</p><p>' + SECOND + '</p><p>'
    + END + '</p>' + chrome + notice + '</section>');
  assert.deepEqual(res, { ok: false, reason: 'NO_BODY' });
});


test('News08: an uncertain full body does not remove the published short card or block the next article', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { openDb } = require('./helpers/newsDb.cjs');
  const { createNewsIndex } = require('../db/newsIndex');
  const { createNewsList } = require('../db/newsList');
  const { createNewsHarvester } = require('../news/harvest/newsHarvest');
  const { articleKey, canonicalizeUrl } = require('../news/newsPackCore');
  const db = await openDb();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'news08-body-test-'));
  t.after(async () => {
    await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
    fs.rmdirSync(dataDir);
  });
  const day = '2026-12-12', at = day + 'T17:00:00.000Z', now = () => Date.parse(at);
  const uncertain = 'https://www.news08.net/uncertain-synthetic-article/';
  const uncertainKey = articleKey('news08', canonicalizeUrl(uncertain));
  const title = 'פעילות חדשה במרכז השכונתי', translated = 'Новая программа в районном центре';
  const subtitle = 'מפגש פתוח לילדים ולהורים', subtitleRu = 'Открытая встреча для детей и родителей';
  const leadRu = 'Районная библиотека продлит часы работы до вечера и выделит тихое место для чтения.';
  const run = (sql, args) => new Promise((resolve, reject) => db.run(sql, args, error => error ? reject(error) : resolve()));
  const get = (sql, args) => new Promise((resolve, reject) => db.get(sql, args, (error, row) => error ? reject(error) : resolve(row)));
  await run("INSERT INTO news_editions(edition_id,day,slot,trigger,status,overview_published_at) VALUES('fixture-edition',?,'evening','manual','published',?)", [day, at]);
  await run("INSERT INTO news_overview_items(item_key,day,story_key,edition_id,outlet_id,url,title_he,title_ru,subtitle_he,subtitle_ru,lead_he,lead_ru,created_at,updated_at) "
    + "VALUES(?,?,'fixture-story','fixture-edition','news08',?,?,?,?,?,?,?,?,?)",
    [uncertainKey, day, uncertain, title, translated, subtitle, subtitleRu, INTRO, leadRu, at, at]);
  const rssItem = (url, name) => '<item><title>' + name + '</title><link>' + url
    + '</link><pubDate>' + new Date(now() - 3600e3).toUTCString() + '</pubDate></item>';
  const fakeWeb = new Map([
    ['https://www.news08.net/feed/', '<rss><channel>' + rssItem(uncertain, title) + rssItem(URL, HEADLINE) + '</channel></rss>'],
    ['https://www.news08.net/sitemap-news.xml', '<urlset/>'],
    ['https://www.news08.net/robots.txt', 'User-agent: *\nAllow: /'],
    [uncertain, page('<main><p>' + INTRO + '</p><p>' + SECOND + '</p><p>' + END + '</p>' + chrome + notice + '</main>')],
    [URL, page(widget('<p>' + INTRO + '</p><p>' + SECOND + '</p><p>' + END + '</p>' + chrome + notice))],
  ]);
  const index = createNewsIndex({ db, now });
  const harvester = createNewsHarvester({ db, dataDir, index, now, sources: [source], delayMs: 0, limits: { minChars: 50 },
    fetchImpl: async url => new Response(fakeWeb.get(url) || '', { status: fakeWeb.has(url) ? 200 : 404 }) });
  await harvester.poll();
  assert.deepEqual(await get('SELECT status, reason, full_ok FROM news_harvest_items WHERE url_key=?', [uncertainKey]),
    { status: 'ready', reason: 'NO_BODY', full_ok: 0 });
  const list = createNewsList({ db, now });
  const overview = await list.list({ day, edition: 'evening' });
  assert.deepEqual(overview.items.filter(item => item.item_key === uncertainKey)
    .map(item => [item.kind, item.full_ok, item.title_ru, item.subtitle_ru, item.lead_ru]),
  [['slice', 0, translated, subtitleRu, leadRu]]);
  assert.ok((await list.list({ day })).items.some(item => item.title_he === HEADLINE && item.full_ok === 1),
    'a subsequent article with the normal widget is still ready for full treatment');
});
