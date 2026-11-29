-- Down for 104_publication_snapshot_store.sql: bodies go back into the item rows, the tables take their 063 names again.
-- snapshot_json comes back as the LAST column (a parent table with live foreign keys cannot be rebuilt inside the runner's
-- transaction); readers use column names, never positions.
DROP TRIGGER IF EXISTS trg_pdi_view_insert;
DROP TRIGGER IF EXISTS trg_pdi_view_update;
DROP TRIGGER IF EXISTS trg_pdi_view_delete;
DROP TRIGGER IF EXISTS trg_pcei_view_insert;
DROP TRIGGER IF EXISTS trg_pcei_view_update;
DROP TRIGGER IF EXISTS trg_pcei_view_delete;
DROP TRIGGER IF EXISTS trg_pdi_rows_gc_delete;
DROP TRIGGER IF EXISTS trg_published_edition_items_no_update;
DROP VIEW IF EXISTS publication_draft_items;
DROP VIEW IF EXISTS published_corpus_edition_items;
DROP INDEX IF EXISTS ix_publication_draft_item_rows_sha;
DROP INDEX IF EXISTS ix_published_corpus_edition_item_rows_sha;

ALTER TABLE publication_draft_item_rows RENAME TO publication_draft_items;
ALTER TABLE published_corpus_edition_item_rows RENAME TO published_corpus_edition_items;
ALTER TABLE publication_draft_items ADD COLUMN snapshot_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(snapshot_json));
ALTER TABLE published_corpus_edition_items ADD COLUMN snapshot_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(snapshot_json));
UPDATE publication_draft_items SET snapshot_json = CASE WHEN snapshot_purged=1 THEN '{"purged":true}'
  ELSE (SELECT s.snapshot_json FROM publication_snapshots s WHERE s.snapshot_sha256=publication_draft_items.snapshot_sha256) END;
UPDATE published_corpus_edition_items SET snapshot_json = CASE WHEN snapshot_purged=1 THEN '{"purged":true}'
  ELSE (SELECT s.snapshot_json FROM publication_snapshots s WHERE s.snapshot_sha256=published_corpus_edition_items.snapshot_sha256) END;
ALTER TABLE publication_draft_items DROP COLUMN snapshot_purged;
ALTER TABLE published_corpus_edition_items DROP COLUMN snapshot_purged;
DROP TABLE publication_snapshots;

-- The 068 rule, as 068 wrote it.
CREATE TRIGGER trg_published_edition_items_no_update
BEFORE UPDATE ON published_corpus_edition_items
WHEN NOT (
  NEW.snapshot_json = '{"purged":true}' AND NEW.title = '[deleted]' AND NEW.creator IS NULL
  AND NEW.public_read_allowed = 0 AND NEW.public_stream_allowed = 0 AND NEW.package_download_allowed = 0
  AND NEW.edition_item_id = OLD.edition_item_id AND NEW.edition_id = OLD.edition_id AND NEW.source_item_id = OLD.source_item_id
  AND NEW.public_work_id = OLD.public_work_id AND NEW.position_no = OLD.position_no AND NEW.snapshot_sha256 = OLD.snapshot_sha256
  AND NEW.rights_basis = OLD.rights_basis AND NEW.rights_asserted_at = OLD.rights_asserted_at
  AND NEW.expected_audio_count = OLD.expected_audio_count AND NEW.included_audio_count = OLD.included_audio_count
  AND NEW.asset_missing = OLD.asset_missing AND NEW.package_complete = OLD.package_complete
  AND EXISTS (SELECT 1 FROM published_corpus_edition_purges p WHERE p.edition_id = OLD.edition_id AND p.public_work_id = OLD.public_work_id)
)
BEGIN SELECT RAISE(ABORT,'PUBLICATION_EDITION_ITEM_IMMUTABLE'); END;
