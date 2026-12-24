-- Words asked in the learner's own assistant chat. The separate permission starts off.
ALTER TABLE assistant_study_access ADD COLUMN review INTEGER NOT NULL DEFAULT 0 CHECK(review IN (0,1));
-- Tasks issued by the server and the outcome of each first attempt. Learner answers are not stored.
CREATE TABLE assistant_word_reviews (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES assistant_connections(connection_id) ON DELETE CASCADE,
  created_ms INTEGER NOT NULL,
  tasks_json TEXT NOT NULL CHECK(json_valid(tasks_json)),
  results_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(results_json))
);
CREATE INDEX assistant_word_reviews_owner ON assistant_word_reviews(user_id,created_ms DESC);
CREATE INDEX assistant_word_reviews_age ON assistant_word_reviews(created_ms);
