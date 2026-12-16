-- Owner-private pilot snapshots; route mounting remains separately gated.
CREATE TABLE assistant_fresh_media (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(length(digest)=64),
  payload_json TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes>0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id,id),
  UNIQUE (user_id,grant_id,digest)
);

-- This holds the allowlisted release projection of an independently staged
-- native save. Raw/local evidence never becomes part of the durable pin.
CREATE TABLE assistant_fresh_media_pins (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL,
  material_id TEXT NOT NULL,
  table_revision_id TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(length(digest)=64),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  bytes INTEGER NOT NULL CHECK(bytes>0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id,grant_id,material_id,table_revision_id)
);

-- Adopt the existing private-atlas consent trigger pattern. The record that
-- retires cloud consent and the matching fresh-payload deletion are a single
-- SQLite write. No fresh data can survive a crash between revoke and sweep.
-- No other personal artifacts or consent families are touched.
CREATE TRIGGER assistant_fresh_media_cloud_revoke
  AFTER INSERT ON consent_records
  WHEN NEW.consent_key='cloud_texts' AND NEW.granted=0
BEGIN
  DELETE FROM assistant_fresh_media_pins
  WHERE user_id=NEW.user_id AND EXISTS (
    SELECT 1 FROM consent_records g
    WHERE g.user_id=NEW.user_id AND g.consent_key=NEW.consent_key
      AND g.granted=1 AND CAST(g.id AS TEXT)=assistant_fresh_media_pins.grant_id
      AND (g.created_at<NEW.created_at OR (g.created_at=NEW.created_at AND g.rowid<NEW.rowid))
  );
  DELETE FROM assistant_fresh_media
  WHERE user_id=NEW.user_id AND EXISTS (
    SELECT 1 FROM consent_records g
    WHERE g.user_id=NEW.user_id AND g.consent_key=NEW.consent_key
      AND g.granted=1 AND CAST(g.id AS TEXT)=assistant_fresh_media.grant_id
      AND (g.created_at<NEW.created_at OR (g.created_at=NEW.created_at AND g.rowid<NEW.rowid))
  );
END;
