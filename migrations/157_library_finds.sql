-- 157_library_finds — places saved in the books of «Моя библиотека» (spec 2027-01-01-library-filters-shelves-finds-design §8).
-- The quotation is text of the book: it goes away together with the texts. What names the book is kept beside it, so a
-- find stays readable when the book has left the library. start_at is NULL when a whole page was saved.
CREATE TABLE IF NOT EXISTS library_finds (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha        TEXT NOT NULL,
  n          INTEGER NOT NULL,
  start_at   INTEGER,
  end_at     INTEGER,
  text_sha   TEXT NOT NULL,
  quote      TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  title      TEXT NOT NULL DEFAULT '',
  title_ru   TEXT NOT NULL DEFAULT '',
  author     TEXT NOT NULL DEFAULT '',
  author_ru  TEXT NOT NULL DEFAULT '',
  year       TEXT NOT NULL DEFAULT '',
  printed    TEXT,
  chapter    TEXT,
  format     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_library_finds_user ON library_finds(user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_finds_place ON library_finds(user_id, sha, n, COALESCE(start_at, -1), COALESCE(end_at, -1));
