-- 156_library_order — stars, tags and own shelves of «Моя библиотека» (spec 2027-01-01-library-filters-shelves-finds-design §6, §7).
-- A mark belongs to the person and the book, so the study book carries the same ones; the star is the tag '★'.
-- act: the press «mark everything found» that has set it; a mark set by hand has none, so undoing the press leaves it.
CREATE TABLE IF NOT EXISTS library_tags (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tag        TEXT NOT NULL,
  label      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, tag)
);
CREATE TABLE IF NOT EXISTS library_marks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha     TEXT NOT NULL,
  tag     TEXT NOT NULL,
  act     TEXT,
  at      TEXT NOT NULL,
  PRIMARY KEY (user_id, sha, tag)
);
CREATE INDEX IF NOT EXISTS idx_library_marks_act ON library_marks(user_id, act) WHERE act IS NOT NULL;
-- What «remove from everything found» has taken away, kept for its undo.
CREATE TABLE IF NOT EXISTS library_marks_removed (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  act     TEXT NOT NULL,
  sha     TEXT NOT NULL,
  tag     TEXT NOT NULL,
  label   TEXT NOT NULL,
  at      TEXT NOT NULL,
  PRIMARY KEY (user_id, act, sha, tag)
);
-- A shelf keeps the question, not the books: new books that fit come by themselves.
CREATE TABLE IF NOT EXISTS library_own_shelves (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  name       TEXT NOT NULL,
  query_json TEXT NOT NULL,
  position   INTEGER NOT NULL,
  seen_at    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
