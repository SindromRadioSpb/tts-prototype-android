-- Explicit correction metadata on a single lease. The raw ZIP stays immutable.
ALTER TABLE news_archive_orders ADD COLUMN source_repair_json TEXT;
