-- Personal catalog proposals and immutable commits. No lesson content in these tables.
CREATE TABLE assistant_catalog_plans (
  id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  entry_count INTEGER NOT NULL CHECK (entry_count BETWEEN 1 AND 50),
  PRIMARY KEY (id,user_id)
);
CREATE INDEX assistant_catalog_expiry ON assistant_catalog_plans(user_id,expires_at);

CREATE TABLE assistant_catalog_entries (
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text_bundle' CHECK (kind='text_bundle'),
  artifact_key TEXT NOT NULL,
  title TEXT NOT NULL,
  expected_meta TEXT NOT NULL,
  expected_title TEXT NOT NULL,
  expected_topic TEXT NOT NULL,
  expected_seq INTEGER NOT NULL,
  changes_json TEXT NOT NULL CHECK (json_valid(changes_json)),
  PRIMARY KEY (user_id,plan_id,artifact_key),
  FOREIGN KEY (plan_id,user_id) REFERENCES assistant_catalog_plans(id,user_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,kind,artifact_key) REFERENCES learner_artifacts(user_id,kind,artifact_key) ON DELETE CASCADE
);
CREATE INDEX assistant_catalog_artifact ON assistant_catalog_entries(user_id,kind,artifact_key);

CREATE TABLE assistant_catalog_commits (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  committed_at TEXT NOT NULL,
  UNIQUE (user_id,plan_id),
  FOREIGN KEY (plan_id,user_id) REFERENCES assistant_catalog_plans(id,user_id) ON DELETE CASCADE
);
CREATE INDEX assistant_catalog_feed ON assistant_catalog_commits(user_id,seq);
