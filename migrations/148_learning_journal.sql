-- Sessions confirmed by the learner outside a plan step. They need no plan and survive its removal.
-- Assistants with plan access read them. Words and materials are saved only when the learner keeps them.
CREATE TABLE learning_journal (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  completed_at TEXT NOT NULL,
  approved_from TEXT NOT NULL,
  entry_json TEXT NOT NULL CHECK(json_valid(entry_json))
);
CREATE INDEX learning_journal_owner ON learning_journal(user_id,completed_at DESC);
