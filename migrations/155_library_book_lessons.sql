-- 155_library_book_lessons — a whole book becomes a study book (spec 2026-12-31-library-originals-design §8а).
-- One press orders the book; its portions are cut one by one when dot asks for the next. A finished part stays on the
-- server compressed; the reading place, notes and bookmarks are the same on every device.
-- scope: 'follow' — the older order that goes portion by portion after the reader; 'book' — all of it; 'pages' — only some pages.
ALTER TABLE library_courses ADD COLUMN scope TEXT NOT NULL DEFAULT 'follow' CHECK (scope IN ('follow','book','pages'));
ALTER TABLE library_courses ADD COLUMN ordered_at TEXT;
ALTER TABLE library_courses ADD COLUMN done INTEGER NOT NULL DEFAULT 0;
ALTER TABLE library_courses ADD COLUMN rows_total INTEGER;
ALTER TABLE library_courses ADD COLUMN chars_total INTEGER;
ALTER TABLE library_courses ADD COLUMN terms_json TEXT;

ALTER TABLE library_portions ADD COLUMN scope TEXT NOT NULL DEFAULT 'follow';
ALTER TABLE library_portions ADD COLUMN skipped_json TEXT;
ALTER TABLE library_portions ADD COLUMN rows INTEGER;
ALTER TABLE library_portions ADD COLUMN fixed INTEGER;
ALTER TABLE library_portions ADD COLUMN forced INTEGER NOT NULL DEFAULT 0;
ALTER TABLE library_portions ADD COLUMN finished_at TEXT;
ALTER TABLE library_portions ADD COLUMN place_row INTEGER;
ALTER TABLE library_portions ADD COLUMN place_at TEXT;

-- Pages the person asked for by themselves and that are not cut yet; from_n and to_n are counted from 0, both included.
CREATE TABLE IF NOT EXISTS library_page_requests (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha        TEXT NOT NULL,
  from_n     INTEGER NOT NULL,
  to_n       INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, sha, from_n, to_n)
);

-- payload: gzip of JSON { text, layers }.
CREATE TABLE IF NOT EXISTS library_lessons (
  order_id       TEXT PRIMARY KEY REFERENCES assistant_orders(order_id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha            TEXT NOT NULL,
  payload        BLOB NOT NULL,
  payload_sha256 TEXT NOT NULL,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_library_lessons_book ON library_lessons(user_id, sha);

CREATE TABLE IF NOT EXISTS library_lesson_marks (
  order_id TEXT NOT NULL REFERENCES library_lessons(order_id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  row      INTEGER NOT NULL,
  kind     TEXT NOT NULL CHECK (kind IN ('note','bookmark')),
  body     TEXT NOT NULL DEFAULT '',
  at       TEXT NOT NULL,
  deleted  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (order_id, row, kind)
);

-- The owner's books are now ordered whole: the older order no longer continues by itself.
UPDATE library_courses SET state='STOPPED' WHERE executor='dot';
