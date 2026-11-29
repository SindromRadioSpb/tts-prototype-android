-- Publication snapshots stored once (docs/superpowers/specs/2026-11-29-publication-snapshot-dedup-design.md).
-- Measured on prod 2026-11-29: 4230 item rows carried 2797 MB of snapshot_json, 405 distinct bodies made 166 MB, because
-- every publish copies all items into a new draft and a new edition. Bodies move into publication_snapshots, keyed by the
-- items' own snapshot_sha256; the item tables become row stores and the old names become views with the same columns,
-- so every reader keeps working. Edition rows stay immutable except the audited purge of 068, and a body is deleted as
-- soon as no unpurged row refers to it (a purge still erases the text).

-- 1. Bodies, one per hash. The bulk insert keeps the first body of a hash; a row whose body differs from the stored one
--    means the hash does not identify the body, and the migration stops instead of keeping one of them silently.
CREATE TABLE publication_snapshots (
  snapshot_sha256  TEXT PRIMARY KEY CHECK(snapshot_sha256 GLOB '[0-9a-f]*' AND length(snapshot_sha256)=64),
  snapshot_json    TEXT NOT NULL CHECK(json_valid(snapshot_json)),
  bytes            INTEGER NOT NULL CHECK(bytes >= 0),
  created_at       TEXT NOT NULL
);
INSERT OR IGNORE INTO publication_snapshots(snapshot_sha256,snapshot_json,bytes,created_at)
  SELECT snapshot_sha256, snapshot_json, length(CAST(snapshot_json AS BLOB)), copied_at
    FROM publication_draft_items WHERE snapshot_json <> '{"purged":true}';
INSERT OR IGNORE INTO publication_snapshots(snapshot_sha256,snapshot_json,bytes,created_at)
  SELECT i.snapshot_sha256, i.snapshot_json, length(CAST(i.snapshot_json AS BLOB)), e.published_at
    FROM published_corpus_edition_items i JOIN published_corpus_editions e ON e.edition_id=i.edition_id
   WHERE i.snapshot_json <> '{"purged":true}';
CREATE TEMP TABLE m104_conflicts(n INTEGER);
CREATE TEMP TRIGGER m104_conflicts_refuse BEFORE INSERT ON m104_conflicts WHEN NEW.n > 0
BEGIN SELECT RAISE(ABORT,'PUBLICATION_SNAPSHOT_HASH_CONFLICT'); END;
INSERT INTO m104_conflicts SELECT
  (SELECT COUNT(*) FROM publication_draft_items i JOIN publication_snapshots s ON s.snapshot_sha256=i.snapshot_sha256
    WHERE i.snapshot_json <> '{"purged":true}' AND i.snapshot_json <> s.snapshot_json)
  + (SELECT COUNT(*) FROM published_corpus_edition_items i JOIN publication_snapshots s ON s.snapshot_sha256=i.snapshot_sha256
    WHERE i.snapshot_json <> '{"purged":true}' AND i.snapshot_json <> s.snapshot_json);
DROP TRIGGER m104_conflicts_refuse;
DROP TABLE m104_conflicts;

-- 2. Rows remember a purge with a flag (the purged literal stays the hash's logical row, not a body).
DROP TRIGGER IF EXISTS trg_published_edition_items_no_update;
ALTER TABLE publication_draft_items ADD COLUMN snapshot_purged INTEGER NOT NULL DEFAULT 0 CHECK(snapshot_purged IN (0,1));
ALTER TABLE published_corpus_edition_items ADD COLUMN snapshot_purged INTEGER NOT NULL DEFAULT 0 CHECK(snapshot_purged IN (0,1));
UPDATE publication_draft_items SET snapshot_purged=1 WHERE snapshot_json='{"purged":true}';
UPDATE published_corpus_edition_items SET snapshot_purged=1 WHERE snapshot_json='{"purged":true}';

-- 3. Bodies leave the rows; the tables take their row-store names (foreign keys of publication_rights_facts,
--    published_corpus_assets, physics_task_resource_revisions and triggers that name them follow the rename).
ALTER TABLE publication_draft_items DROP COLUMN snapshot_json;
ALTER TABLE published_corpus_edition_items DROP COLUMN snapshot_json;
ALTER TABLE publication_draft_items RENAME TO publication_draft_item_rows;
ALTER TABLE published_corpus_edition_items RENAME TO published_corpus_edition_item_rows;
CREATE INDEX ix_publication_draft_item_rows_sha ON publication_draft_item_rows(snapshot_sha256, snapshot_purged);
CREATE INDEX ix_published_corpus_edition_item_rows_sha ON published_corpus_edition_item_rows(snapshot_sha256, snapshot_purged);

-- 4. The old names, same columns in the same order as 063.
CREATE VIEW publication_draft_items AS
  SELECT r.item_id, r.draft_id, r.position_no, r.source_domain, r.source_corpus_id, r.source_work_id, r.source_revision,
         r.source_hash,
         CASE WHEN r.snapshot_purged=1 THEN '{"purged":true}' ELSE s.snapshot_json END AS snapshot_json,
         r.snapshot_sha256, r.title, r.creator, r.expected_audio_count, r.validation_json, r.copied_at, r.validated_at
    FROM publication_draft_item_rows r LEFT JOIN publication_snapshots s ON s.snapshot_sha256=r.snapshot_sha256;
CREATE VIEW published_corpus_edition_items AS
  SELECT r.edition_item_id, r.edition_id, r.source_item_id, r.public_work_id, r.position_no, r.title, r.creator,
         CASE WHEN r.snapshot_purged=1 THEN '{"purged":true}' ELSE s.snapshot_json END AS snapshot_json,
         r.snapshot_sha256, r.public_read_allowed, r.public_stream_allowed, r.package_download_allowed, r.rights_basis,
         r.rights_asserted_at, r.expected_audio_count, r.included_audio_count, r.asset_missing, r.package_complete
    FROM published_corpus_edition_item_rows r LEFT JOIN publication_snapshots s ON s.snapshot_sha256=r.snapshot_sha256;

-- 5. Writes through the views. A body is added unless the row is purged; another body under the same hash is refused.
--    (No INSERT OR IGNORE here: it would also swallow NOT NULL and json_valid failures.)
CREATE TRIGGER trg_pdi_view_insert INSTEAD OF INSERT ON publication_draft_items
BEGIN
  SELECT CASE WHEN NEW.snapshot_json <> '{"purged":true}' AND EXISTS (SELECT 1 FROM publication_snapshots
      WHERE snapshot_sha256=NEW.snapshot_sha256 AND snapshot_json <> NEW.snapshot_json)
    THEN RAISE(ABORT,'PUBLICATION_SNAPSHOT_HASH_CONFLICT') END;
  INSERT INTO publication_snapshots(snapshot_sha256,snapshot_json,bytes,created_at)
    SELECT NEW.snapshot_sha256, NEW.snapshot_json, length(CAST(NEW.snapshot_json AS BLOB)), strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE NEW.snapshot_json IS NOT '{"purged":true}'
       AND NOT EXISTS (SELECT 1 FROM publication_snapshots WHERE snapshot_sha256=NEW.snapshot_sha256);
  INSERT INTO publication_draft_item_rows(item_id,draft_id,position_no,source_domain,source_corpus_id,source_work_id,source_revision,
      source_hash,snapshot_sha256,title,creator,expected_audio_count,validation_json,copied_at,validated_at,snapshot_purged)
    VALUES(NEW.item_id,NEW.draft_id,NEW.position_no,NEW.source_domain,NEW.source_corpus_id,NEW.source_work_id,NEW.source_revision,
      NEW.source_hash,NEW.snapshot_sha256,NEW.title,NEW.creator,COALESCE(NEW.expected_audio_count,0),NEW.validation_json,NEW.copied_at,
      NEW.validated_at,NEW.snapshot_json IS '{"purged":true}');
END;
CREATE TRIGGER trg_pdi_view_update INSTEAD OF UPDATE ON publication_draft_items
BEGIN
  SELECT CASE WHEN NEW.snapshot_json <> '{"purged":true}' AND EXISTS (SELECT 1 FROM publication_snapshots
      WHERE snapshot_sha256=NEW.snapshot_sha256 AND snapshot_json <> NEW.snapshot_json)
    THEN RAISE(ABORT,'PUBLICATION_SNAPSHOT_HASH_CONFLICT') END;
  INSERT INTO publication_snapshots(snapshot_sha256,snapshot_json,bytes,created_at)
    SELECT NEW.snapshot_sha256, NEW.snapshot_json, length(CAST(NEW.snapshot_json AS BLOB)), strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE NEW.snapshot_json IS NOT '{"purged":true}'
       AND NOT EXISTS (SELECT 1 FROM publication_snapshots WHERE snapshot_sha256=NEW.snapshot_sha256);
  UPDATE publication_draft_item_rows SET item_id=NEW.item_id, draft_id=NEW.draft_id, position_no=NEW.position_no,
      source_domain=NEW.source_domain, source_corpus_id=NEW.source_corpus_id, source_work_id=NEW.source_work_id,
      source_revision=NEW.source_revision, source_hash=NEW.source_hash, snapshot_sha256=NEW.snapshot_sha256, title=NEW.title,
      creator=NEW.creator, expected_audio_count=NEW.expected_audio_count, validation_json=NEW.validation_json,
      copied_at=NEW.copied_at, validated_at=NEW.validated_at, snapshot_purged=(NEW.snapshot_json IS '{"purged":true}')
    WHERE item_id=OLD.item_id;
  DELETE FROM publication_snapshots WHERE snapshot_sha256=OLD.snapshot_sha256
    AND NOT EXISTS (SELECT 1 FROM publication_draft_item_rows WHERE snapshot_sha256=OLD.snapshot_sha256 AND snapshot_purged=0)
    AND NOT EXISTS (SELECT 1 FROM published_corpus_edition_item_rows WHERE snapshot_sha256=OLD.snapshot_sha256 AND snapshot_purged=0);
END;
CREATE TRIGGER trg_pdi_view_delete INSTEAD OF DELETE ON publication_draft_items
BEGIN
  DELETE FROM publication_draft_item_rows WHERE item_id=OLD.item_id;
END;
-- Also runs for the cascade from publication_drafts.
CREATE TRIGGER trg_pdi_rows_gc_delete AFTER DELETE ON publication_draft_item_rows
BEGIN
  DELETE FROM publication_snapshots WHERE snapshot_sha256=OLD.snapshot_sha256
    AND NOT EXISTS (SELECT 1 FROM publication_draft_item_rows WHERE snapshot_sha256=OLD.snapshot_sha256 AND snapshot_purged=0)
    AND NOT EXISTS (SELECT 1 FROM published_corpus_edition_item_rows WHERE snapshot_sha256=OLD.snapshot_sha256 AND snapshot_purged=0);
END;

CREATE TRIGGER trg_pcei_view_insert INSTEAD OF INSERT ON published_corpus_edition_items
BEGIN
  SELECT CASE WHEN NEW.snapshot_json <> '{"purged":true}' AND EXISTS (SELECT 1 FROM publication_snapshots
      WHERE snapshot_sha256=NEW.snapshot_sha256 AND snapshot_json <> NEW.snapshot_json)
    THEN RAISE(ABORT,'PUBLICATION_SNAPSHOT_HASH_CONFLICT') END;
  INSERT INTO publication_snapshots(snapshot_sha256,snapshot_json,bytes,created_at)
    SELECT NEW.snapshot_sha256, NEW.snapshot_json, length(CAST(NEW.snapshot_json AS BLOB)), strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE NEW.snapshot_json IS NOT '{"purged":true}'
       AND NOT EXISTS (SELECT 1 FROM publication_snapshots WHERE snapshot_sha256=NEW.snapshot_sha256);
  INSERT INTO published_corpus_edition_item_rows(edition_item_id,edition_id,source_item_id,public_work_id,position_no,title,creator,
      snapshot_sha256,public_read_allowed,public_stream_allowed,package_download_allowed,rights_basis,rights_asserted_at,
      expected_audio_count,included_audio_count,asset_missing,package_complete,snapshot_purged)
    VALUES(NEW.edition_item_id,NEW.edition_id,NEW.source_item_id,NEW.public_work_id,NEW.position_no,NEW.title,NEW.creator,
      NEW.snapshot_sha256,NEW.public_read_allowed,NEW.public_stream_allowed,NEW.package_download_allowed,NEW.rights_basis,
      NEW.rights_asserted_at,NEW.expected_audio_count,NEW.included_audio_count,NEW.asset_missing,NEW.package_complete,
      NEW.snapshot_json IS '{"purged":true}');
END;
CREATE TRIGGER trg_pcei_view_update INSTEAD OF UPDATE ON published_corpus_edition_items
BEGIN
  UPDATE published_corpus_edition_item_rows SET edition_item_id=NEW.edition_item_id, edition_id=NEW.edition_id,
      source_item_id=NEW.source_item_id, public_work_id=NEW.public_work_id, position_no=NEW.position_no, title=NEW.title,
      creator=NEW.creator, snapshot_sha256=NEW.snapshot_sha256, public_read_allowed=NEW.public_read_allowed,
      public_stream_allowed=NEW.public_stream_allowed, package_download_allowed=NEW.package_download_allowed,
      rights_basis=NEW.rights_basis, rights_asserted_at=NEW.rights_asserted_at, expected_audio_count=NEW.expected_audio_count,
      included_audio_count=NEW.included_audio_count, asset_missing=NEW.asset_missing, package_complete=NEW.package_complete,
      snapshot_purged=(NEW.snapshot_json IS '{"purged":true}')
    WHERE edition_item_id=OLD.edition_item_id;
  DELETE FROM publication_snapshots WHERE snapshot_sha256=OLD.snapshot_sha256
    AND NOT EXISTS (SELECT 1 FROM publication_draft_item_rows WHERE snapshot_sha256=OLD.snapshot_sha256 AND snapshot_purged=0)
    AND NOT EXISTS (SELECT 1 FROM published_corpus_edition_item_rows WHERE snapshot_sha256=OLD.snapshot_sha256 AND snapshot_purged=0);
END;
CREATE TRIGGER trg_pcei_view_delete INSTEAD OF DELETE ON published_corpus_edition_items
BEGIN
  DELETE FROM published_corpus_edition_item_rows WHERE edition_item_id=OLD.edition_item_id;
END;

-- 6. Edition rows: the 068 rule over row columns (the only change is the audited purge of one work).
--    trg_published_edition_items_no_delete (063) moved with the rename and still refuses deletes.
CREATE TRIGGER trg_published_edition_items_no_update
BEFORE UPDATE ON published_corpus_edition_item_rows
WHEN NOT (
  NEW.snapshot_purged = 1 AND NEW.title = '[deleted]' AND NEW.creator IS NULL
  AND NEW.public_read_allowed = 0 AND NEW.public_stream_allowed = 0 AND NEW.package_download_allowed = 0
  AND NEW.edition_item_id = OLD.edition_item_id AND NEW.edition_id = OLD.edition_id AND NEW.source_item_id = OLD.source_item_id
  AND NEW.public_work_id = OLD.public_work_id AND NEW.position_no = OLD.position_no AND NEW.snapshot_sha256 = OLD.snapshot_sha256
  AND NEW.rights_basis = OLD.rights_basis AND NEW.rights_asserted_at = OLD.rights_asserted_at
  AND NEW.expected_audio_count = OLD.expected_audio_count AND NEW.included_audio_count = OLD.included_audio_count
  AND NEW.asset_missing = OLD.asset_missing AND NEW.package_complete = OLD.package_complete
  AND EXISTS (SELECT 1 FROM published_corpus_edition_purges p WHERE p.edition_id = OLD.edition_id AND p.public_work_id = OLD.public_work_id)
)
BEGIN SELECT RAISE(ABORT,'PUBLICATION_EDITION_ITEM_IMMUTABLE'); END;
