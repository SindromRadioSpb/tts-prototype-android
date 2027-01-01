-- 158_library_lesson_fixes — «Исправить урок» (spec 2027-01-01-library-lesson-correction-design).
-- work: gzip of JSON { source, parts, src } — the source lines and everything dot handed in, so that the same order can be
-- opened again and only the changed lines are sent; src names the source lines of each row of the lesson.
ALTER TABLE library_lessons ADD COLUMN work BLOB;
ALTER TABLE library_lessons ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- Editions that are not the current one.
CREATE TABLE IF NOT EXISTS library_lesson_versions (
  order_id       TEXT NOT NULL REFERENCES library_lessons(order_id) ON DELETE CASCADE,
  version        INTEGER NOT NULL,
  payload        BLOB NOT NULL,
  payload_sha256 TEXT NOT NULL,
  work           BLOB NOT NULL,
  rows           INTEGER NOT NULL,
  fixed          INTEGER,
  skipped_json   TEXT,
  created_at     TEXT NOT NULL,
  PRIMARY KEY (order_id, version)
);

-- The last correction of a lesson: what the person asked for and what dot answered. back: the edition the button returns to.
CREATE TABLE IF NOT EXISTS library_lesson_fixes (
  order_id    TEXT PRIMARY KEY REFERENCES library_lessons(order_id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wish        TEXT NOT NULL DEFAULT '',
  row         INTEGER,
  asked_at    TEXT NOT NULL,
  answer      TEXT,
  changed     INTEGER,
  answered_at TEXT,
  back        INTEGER,
  undone      INTEGER NOT NULL DEFAULT 0
);
