'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { clusterStories, selectStories, selectEdition } = require('../news/harvest/newsStories');
const { createStoryStore } = require('../news/harvest/newsStoryStore');

const at = Date.parse('2026-12-13T08:00:00Z');
const article = (id, title, text, offset = 0, outlet_id = 'news08') => ({ id, title, text, at: at + offset, outlet_id });
// Local-road reports in the News08 production audit shared one story key.
const ashkelon = article('ashkelon', 'אשקלון: שני צעירים נפצעו קל בתאונה עצמית ברחוב אברהם עופר',
  'שני צעירים כבני 20 נפצעו באורח קל בתאונת דרכים עצמית במעורבות רכב פרטי ברחוב אברהם עופר באשקלון.');
const ashdod = article('ashdod', 'אשדוד: שתי הולכות רגל נפצעו מפגיעת רכב ברחוב רמב״ם',
  'שתי הולכות רגל, בנות 35 ו-37, נפצעו באורח קל לאחר שנפגעו מרכב ברחוב רמב״ם באשדוד.');
const modiin = article('modiin', 'מודיעין: רוכב אופנוע כבן 20 נפצע בינוני בתאונה, שניים נוספים נפצעו קל',
  'שלושה בני אדם נפצעו בתאונת דרכים בין רכב לאופנוע ברחוב צה״ל במודיעין.');
const update = article('update', 'עדכון: שני צעירים נפצעו בתאונת דרכים עצמית באשקלון',
  'צוותי הרפואה עדכנו על מצבם של שני הצעירים שנפצעו ברחוב אברהם עופר באשקלון.', 120000, 'other');

test('real audited Ashkelon, Ashdod and Modiin crashes do not share a story', () => {
  for (const items of [[ashkelon, ashdod, modiin], [modiin, ashdod, ashkelon]]) {
    const profile = clusterStories(items);
    assert.equal(new Set(profile.values()).size, 3);
  }
});

test('similar same-city road incidents split on two explicit, distinct streets', () => {
  const another = { ...ashkelon, id: 'another', title: ashkelon.title.replace('אברהם עופר', 'יצחק רבין'), text: ashkelon.text.replace('אברהם עופר', 'יצחק רבין') };
  assert.notEqual(clusterStories([ashkelon, another]).get('another'), 'ashkelon');
});

test('same crash update and different-city hospital reference still join', () => {
  const hospital = { ...update, id: 'hospital', title: 'בתאונה עצמית ברחוב אברהם עופר נפצעו שני צעירים; הועברו לבית חולים באשדוד',
    text: 'שני צעירים נפצעו באורח קל בתאונת דרכים עצמית ברחוב אברהם עופר באשקלון. הפצועים הועברו לבית חולים באשדוד.' };
  for (const followup of [update, hospital]) {
    const groups = clusterStories([ashkelon, followup]);
    assert.equal(groups.get('ashkelon'), groups.get(followup.id));
  }
});

test('developments in one protest are not affected by road location rules', () => {
  const a = article('protest', 'אשקלון: מחאת תושבים נגד סגירת הספרייה העירונית', 'המפגינים ביקשו לקיים דיון עם ראש העיר על סגירת הספרייה העירונית.');
  const b = article('protest-followup', 'אשדוד: הצטרפו למחאת התושבים נגד סגירת הספרייה העירונית', 'המפגינים הצטרפו למחאת תושבי אשקלון וביקשו דיון על סגירת הספרייה העירונית.', 120000);
  const groups = clusterStories([a, b]);
  assert.equal(groups.get(a.id), groups.get(b.id));
});

test('new store instances preserve location protection and same-event keys', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE news_stories (story_key TEXT PRIMARY KEY, first_day TEXT, created_at TEXT, last_at TEXT, words_json TEXT, mass REAL, outlets_json TEXT)');
  const db = {
    all: (sql, params, cb) => cb(null, sqlite.prepare(sql).all(...params)),
    get: (sql, params, cb) => cb(null, sqlite.prepare(sql).get(...params)),
    run: (sql, params, cb) => cb.call(sqlite.prepare(sql).run(...params), null),
  };
  try {
    const first = createStoryStore({ db, now: () => at });
    const original = (await first.assign([ashkelon], { day: '2026-12-13' })).get('ashkelon');
    const later = createStoryStore({ db, now: () => at + 3600000 });
    const different = (await later.assign([ashdod], { day: '2026-12-13' })).get('ashdod');
    const development = (await later.assign([update], { day: '2026-12-13' })).get('update');
    assert.notEqual(different, original);
    assert.equal(development, original);
    assert.ok(Object.keys(JSON.parse((await later.get(original)).words_json)).length <= 200);
  } finally {
    sqlite.close();
  }
});

test('Haaretz aliases count as one proven article in both morning and later ranking', () => {
  const member = (url, at) => ({ row: { outlet_id: 'haaretz', url }, outlet_id: 'haaretz',
    section: 'news', full_ok: true, paywalled: 0, images: 0, chars: 600, at });
  const root = 'https://www.haaretz.co.il/news/2026-12-13/ty-article/';
  const aid = '000001a1-839d-d54a-a3f7-a79df4ed0000';
  const alias = { id: 'aliases', members: [member(root + aid, at), member(root + '.premium/' + aid, at)] };
  const rival = { id: 'rival', members: [member(root + '000001a1-839d-d54a-a3f7-a79df4ed0001', at + 3600000)] };
  assert.equal(selectStories([alias, rival], { total: 1 })[0].story.id, rival.id);
  assert.equal(selectEdition([alias, rival], { slot: 'midday', main: 2 })[0].story.id, rival.id);
  assert.equal(alias.members.length, 2, 'ranking leaves archive records intact');
  const distinct = { ...alias, members: [alias.members[0], member(root + '.premium/000001a1-839d-d54a-a3f7-a79df4ed0002', at)] };
  assert.equal(selectStories([distinct, rival], { total: 1 })[0].story.id, distinct.id);
});
