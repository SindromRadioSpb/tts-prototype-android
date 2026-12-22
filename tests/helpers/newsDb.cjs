'use strict';
// An in-memory database with the news migrations (078–083).
const fs = require('node:fs'), path = require('node:path');
const sqlite3 = require('sqlite3');
const MIGRATIONS = ['078_news.sql', '079_news_manage.sql', '080_news_images.sql', '081_news_harvest.sql', '082_news_harvest_items.sql', '083_news_editions.sql', '089_news_refused_count.sql', '090_news_archive_orders.sql', '091_news_index.sql', '092_news_body_gz.sql', '093_news_marks.sql', '094_news_owner_orders.sql', '095_news_outlet_state.sql', '096_news_outlets_wave4.sql', '097_news_reader_prefs.sql', '098_news_outlets_home_pc.sql', '099_media_queue.sql', '100_media_queue_publish.sql', '101_media_channels.sql', '102_media_worker_seen.sql', '103_media_daily_seen.sql', '112_media_candidate_previews.sql', '117_news_edition_build_started.sql', '128_news_overview_publication.sql', '132_mentor_archive.sql', '133_media_asr_repairs.sql','135_media_targeted_asr.sql','136_media_targeted_ingress.sql','137_editorial_model_review.sql','138_mentor_private_delivery.sql'];
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));
async function openDb(extra = []) {
  const db = new sqlite3.Database(':memory:');
  for (const m of [...MIGRATIONS, ...extra]) await exec(db, fs.readFileSync(path.join(__dirname, '..', '..', 'migrations', m), 'utf8'));
  return db;
}
module.exports = { openDb, MIGRATIONS };
