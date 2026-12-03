-- YAEL practice beta: immutable editorial snapshots are shared, never exposed
-- directly. Private learner answers and essays live in user_id-scoped attempts.
CREATE TABLE yael_content_versions (
  version TEXT PRIMARY KEY NOT NULL CHECK (length(version) = 64),
  bank_json TEXT NOT NULL CHECK (json_valid(bank_json))
);
CREATE TABLE yael_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version TEXT NOT NULL REFERENCES yael_content_versions(version),
  with_writing INTEGER NOT NULL CHECK (with_writing IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  answers_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(answers_json)),
  essay TEXT NOT NULL DEFAULT '' CHECK (length(CAST(essay AS BLOB)) <= 16384 AND (with_writing = 1 OR essay = '')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  submitted_at TEXT
);
CREATE INDEX ix_yael_attempts_owner ON yael_attempts(user_id, created_at DESC, id DESC);
