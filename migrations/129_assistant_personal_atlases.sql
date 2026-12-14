CREATE TABLE assistant_personal_atlases (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  content_digest TEXT NOT NULL,
  title_ru TEXT NOT NULL,
  title_he TEXT NOT NULL,
  counts_json TEXT NOT NULL,
  document_json TEXT NOT NULL,
  asset_json TEXT NOT NULL,
  stored_bytes INTEGER NOT NULL CHECK(stored_bytes >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id,id),
  UNIQUE (user_id,content_digest)
);
CREATE INDEX assistant_personal_atlases_owner_created
  ON assistant_personal_atlases(user_id,created_at DESC,id);

CREATE TABLE assistant_personal_atlas_images (
  user_id TEXT NOT NULL,
  atlas_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  jpeg_base64 TEXT NOT NULL,
  PRIMARY KEY (user_id,atlas_id,sha256),
  FOREIGN KEY (user_id,atlas_id) REFERENCES assistant_personal_atlases(user_id,id) ON DELETE CASCADE
);
-- Single INSERT publishes the atlas and its reference-resolved assets together.
-- Store JPEGs separately so one plate never loads the whole book of scans.
CREATE TRIGGER assistant_personal_atlases_install_images
  AFTER INSERT ON assistant_personal_atlases
BEGIN
  INSERT INTO assistant_personal_atlas_images(user_id,atlas_id,sha256,jpeg_base64)
    SELECT NEW.user_id,NEW.id,key,value FROM json_each(NEW.asset_json);
  UPDATE assistant_personal_atlases SET asset_json='{}' WHERE user_id=NEW.user_id AND id=NEW.id;
END;
CREATE TRIGGER assistant_personal_atlases_cloud_revoke
  AFTER INSERT ON consent_records
  WHEN NEW.consent_key='cloud_texts' AND coalesce(NEW.granted,0)=0
BEGIN
  DELETE FROM assistant_personal_atlases WHERE user_id=NEW.user_id;
END;
