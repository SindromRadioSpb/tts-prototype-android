-- Storage, explicit owner intent, and private lesson drafts. Public work stays in media_jobs.
ALTER TABLE media_jobs ADD COLUMN mentor_json TEXT;
CREATE TABLE mentor_devices (
 device_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 secret_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
);
CREATE TABLE mentor_assets (
 asset_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 video_id TEXT NOT NULL, audio_sha TEXT NOT NULL, zip_sha TEXT NOT NULL, bytes INTEGER NOT NULL,
 profile TEXT NOT NULL, seconds INTEGER NOT NULL, metrics_json TEXT NOT NULL, features_json TEXT NOT NULL,
 archive BLOB NOT NULL, grant_to TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, UNIQUE(user_id,video_id,audio_sha), UNIQUE(user_id,zip_sha)
);
CREATE TABLE mentor_origins (
 user_id TEXT NOT NULL, asset_id TEXT NOT NULL REFERENCES mentor_assets(asset_id) ON DELETE CASCADE,
 playlist_id TEXT NOT NULL, position INTEGER NOT NULL, playlist TEXT NOT NULL, channel TEXT NOT NULL,
 title TEXT NOT NULL, device_id TEXT, PRIMARY KEY(user_id,asset_id,playlist_id)
);
CREATE INDEX mentor_by_playlist ON mentor_origins(user_id,playlist_id,position);
CREATE TABLE mentor_batches (
 batch_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX mentor_by_user ON mentor_batches(user_id,kind,updated_at);
CREATE TABLE mentor_tasks (
 task_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 batch_id TEXT NOT NULL REFERENCES mentor_batches(batch_id) ON DELETE CASCADE,
 asset_id TEXT NOT NULL REFERENCES mentor_assets(asset_id) ON DELETE CASCADE, ordinal INTEGER NOT NULL,
 audience TEXT NOT NULL CHECK(audience IN ('public','private')), assignee TEXT NOT NULL,
 job_id TEXT, status TEXT NOT NULL, editor TEXT, lease_until TEXT, artifact TEXT,
 rows_json TEXT, review_zip BLOB, review_sha TEXT, quality_json TEXT, error TEXT, updated_at TEXT NOT NULL,
 UNIQUE(batch_id,asset_id)
);
CREATE INDEX mentor_per_asset ON mentor_tasks(user_id,asset_id,audience);
CREATE INDEX mentor_by_job ON mentor_tasks(job_id);
CREATE INDEX mentor_by_recipient ON mentor_tasks(user_id,assignee,status);
CREATE TABLE mentor_events (
 id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, batch_id TEXT NOT NULL REFERENCES mentor_batches(batch_id) ON DELETE CASCADE,
 task_id TEXT, event TEXT NOT NULL, at TEXT NOT NULL
);
