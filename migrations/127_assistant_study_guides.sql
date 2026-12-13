CREATE TABLE assistant_chapter_edits (
  user_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text_bundle' CHECK(kind='text_bundle'),
  artifact_key TEXT NOT NULL, revision INTEGER NOT NULL, field TEXT NOT NULL,
  before_value TEXT NOT NULL, after_value TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id,artifact_key,revision),
  FOREIGN KEY(user_id,kind,artifact_key) REFERENCES learner_artifacts(user_id,kind,artifact_key) ON DELETE CASCADE
);
CREATE TABLE assistant_chapter_attempts (
  user_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text_bundle' CHECK(kind='text_bundle'),
  artifact_key TEXT NOT NULL, exercise_hash TEXT NOT NULL,
  choice INTEGER NOT NULL, solved INTEGER NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id,artifact_key,exercise_hash),
  FOREIGN KEY(user_id,kind,artifact_key) REFERENCES learner_artifacts(user_id,kind,artifact_key) ON DELETE CASCADE
);
CREATE TABLE assistant_guide_contents (
  user_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text_bundle' CHECK(kind='text_bundle'),
  root_key TEXT NOT NULL, chapter_key TEXT NOT NULL, position INTEGER NOT NULL,
  PRIMARY KEY(user_id,chapter_key), UNIQUE(user_id,root_key,position),
  FOREIGN KEY(user_id,kind,root_key) REFERENCES learner_artifacts(user_id,kind,artifact_key) ON DELETE CASCADE,
  FOREIGN KEY(user_id,kind,chapter_key) REFERENCES learner_artifacts(user_id,kind,artifact_key) ON DELETE CASCADE
);
