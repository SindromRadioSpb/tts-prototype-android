DROP INDEX IF EXISTS ix_news_editions_overview_published;
ALTER TABLE news_editions DROP COLUMN lesson_published_at;
ALTER TABLE news_editions DROP COLUMN overview_published_at;
