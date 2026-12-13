-- Overview receipts and the independent lesson stream have different release clocks.
ALTER TABLE news_editions ADD COLUMN overview_published_at TEXT;
ALTER TABLE news_editions ADD COLUMN lesson_published_at TEXT;
-- A legacy timestamp alone is not evidence: a lesson-only pack could have set it.
-- Inserted overview rows prove that the slot actually released cards.
UPDATE news_editions
SET overview_published_at = (
  SELECT MIN(i.created_at) FROM news_overview_items i WHERE i.edition_id = news_editions.edition_id
)
WHERE EXISTS (SELECT 1 FROM news_overview_items i WHERE i.edition_id = news_editions.edition_id);
CREATE INDEX ix_news_editions_overview_published ON news_editions(overview_published_at);
