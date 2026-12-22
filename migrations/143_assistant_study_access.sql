-- One optional grant per OAuth connection. No copy of the learner's data.
CREATE TABLE assistant_study_access (
  connection_id TEXT PRIMARY KEY REFERENCES assistant_connections(connection_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  cloud_grant TEXT,
  catalog INTEGER NOT NULL CHECK(catalog IN (0,1)),
  words INTEGER NOT NULL CHECK(words IN (0,1)),
  progress INTEGER NOT NULL CHECK(progress IN (0,1)),
  expires_ms INTEGER NOT NULL
);
CREATE INDEX assistant_study_access_user ON assistant_study_access(user_id);
