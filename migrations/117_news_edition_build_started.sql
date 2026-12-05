-- A scheduled cut-off is not the start of a particular build or retry.
ALTER TABLE news_editions ADD COLUMN build_started_at TEXT;
