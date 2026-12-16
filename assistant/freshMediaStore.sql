-- Staged schema, deliberately not in the production migration set.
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
