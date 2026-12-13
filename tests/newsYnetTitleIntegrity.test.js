'use strict';
// Minimized fixture of Ynet's live .categoryBreadcrumbs + .mainTitleWrapper
// layout on sport/article/one541467 and sport/article/one541503, 2026-12-13.
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractArticle } = require('../news/harvest/newsExtract');
const { normalizeHebrewPunct } = require('../news/harvest/newsText');
const source = { outlet_id: 'ynet', text: 'div.text_editor_paragraph' };
const body = '<div class="text_editor_paragraph">המשחק נערך לעיני קהל גדול.</div>';
const titleA = 'חגיגה כתומה: ראשל"צ ניצחה 86:87 את הרצליה';
const titleB = 'יצאה מהמשבר: מהפך ו-1:2 לקומו על בולוניה';
const esc = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const ld = headline => '<script type="application/ld+json">' + JSON.stringify({ '@type': 'NewsArticle', headline }) + '</script>';
const og = (headline, type = 'article') => '<meta property="og:type" content="' + type + '"><meta property="og:title" content="' + esc(headline) + '">';
const nav = rubric => '<nav aria-label="Breadcrumb" class="categoryBreadcrumbs"><h1><ul><li><a href="/sport">' + rubric + '</a> <span class="arrow"></span></li></ul></h1></nav>';
const mainTitle = title => '<div class="mainTitleWrapper"><h1 class="mainTitle">' + esc(title) + '</h1></div>';
function read({ id = 'one541467', chrome = '', article = '', meta = '', section = '' } = {}) {
  return extractArticle('<html><head>' + meta + '</head><body>' + chrome + article + body + '</body></html>',
    { url: 'https://www.ynet.co.il/sport/article/' + id, source, feed: { section_he: section } });
}

test('Ynet ONE: browser-visible editorial title wins over the first navigation heading', () => {
  const first = read({ chrome: nav('ספורט'), article: mainTitle(titleA), meta: ld(titleA) + og(titleA) });
  const second = read({ id: 'one541503', chrome: nav('ספורט'), article: mainTitle(titleB), meta: ld(titleB) + og(titleB) });
  assert.equal(first.article.title_he, normalizeHebrewPunct(titleA));
  assert.equal(second.article.title_he, titleB);
  assert.notEqual(first.article.title_he, second.article.title_he);
});

test('Ynet finance breadcrumb including several labels is not an article heading', () => {
  const title = 'החלטת בית המשפט פורסמה הבוקר';
  const article = read({ chrome: nav('כלכלה וצרכנות משפט'), article: mainTitle(title), meta: ld('כלכלה וצרכנות משפט') });
  assert.equal(article.article.title_he, title);
});

test('Ynet uses article JSON-LD if mainTitle is missing and ignores site-header h1', () => {
  const result = read({ chrome: '<header><h1>ידיעות ועדכונים מכל רחבי הארץ</h1></header>' + nav('ספורט'), meta: ld(titleA) + og(titleB) });
  assert.equal(result.article.title_he, normalizeHebrewPunct(titleA));
});

test('Ynet OG fallback keeps an editorial suffix unless it is the site brand', () => {
  const headline = 'מחירי המזון עלו - ובקרוב צפויה התייקרות נוספת';
  assert.equal(read({ chrome: nav('כלכלה'), meta: og(headline + ' | ynet') }).article.title_he, headline);
  assert.equal(read({ chrome: nav('כלכלה'), meta: og(headline) }).article.title_he, headline);
});

test('Ynet fails closed when navigation is the only title evidence', () => {
  assert.deepEqual(read({ chrome: nav('ספורט'), meta: ld('ספורט') + og('ספורט - ynet') }),
    { ok: false, reason: 'NO_TITLE' });
  assert.deepEqual(read({ chrome: '<header><h1>ידיעות ועדכונים מכל רחבי הארץ</h1></header>', meta: og(titleB, 'website') }),
    { ok: false, reason: 'NO_TITLE' });
  assert.deepEqual(read({ chrome: '<header><h1>ספורט</h1></header>', article: mainTitle('כלכלה וצרכנות משפט') }),
    { ok: false, reason: 'NO_TITLE' });
});

test('an article-scoped header and an unambiguous legacy Ynet h1 remain supported', () => {
  assert.equal(read({ article: '<article><header>' + mainTitle(titleA) + '</header></article>' }).article.title_he, normalizeHebrewPunct(titleA));
  assert.equal(read({ article: '<h1>' + esc(titleB) + '</h1>' }).article.title_he, titleB);
});
