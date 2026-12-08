-- First successful full news-lesson import, including historical lessons and card upgrades.
CREATE INDEX IF NOT EXISTS ix_news_events_article_import ON news_events(article_id, at)
  WHERE pack_id IS NOT NULL AND type IN ('published','archived','revised');
