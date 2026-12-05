-- YAEL lessons v2.1 (docs/planning/YAEL_LESSONS_V2.md §5–§6): an author's edit is a draft until an independent
-- review approves it — the live lesson stays as it is meanwhile. A lesson that has never been published is a row
-- with published = 0 (its data_json mirrors the draft). An account keeps lesson progress across devices.
ALTER TABLE yael_lessons ADD COLUMN published INTEGER NOT NULL DEFAULT 1 CHECK (published IN (0,1));
ALTER TABLE yael_lessons ADD COLUMN draft_json TEXT CHECK (draft_json IS NULL OR json_valid(draft_json));
ALTER TABLE yael_lessons ADD COLUMN draft_version TEXT CHECK (draft_version IS NULL OR length(draft_version) = 64);
ALTER TABLE yael_lessons ADD COLUMN draft_by TEXT;
ALTER TABLE yael_lessons ADD COLUMN draft_at TEXT;
ALTER TABLE yael_lessons ADD COLUMN review_json TEXT CHECK (review_json IS NULL OR json_valid(review_json));
CREATE TABLE yael_lesson_progress (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug       TEXT NOT NULL CHECK (length(slug) BETWEEN 2 AND 64),
  data_json  TEXT NOT NULL CHECK (json_valid(data_json) AND length(data_json) <= 64000),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, slug)
);
