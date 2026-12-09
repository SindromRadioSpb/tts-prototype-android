-- Invalidates the active corrected lease before clearing its metadata; the raw ZIP is unchanged.
UPDATE news_archive_orders SET expires_at=created_at WHERE source_repair_json IS NOT NULL;
ALTER TABLE news_archive_orders DROP COLUMN source_repair_json;
