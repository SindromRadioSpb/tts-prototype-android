-- YAEL trainer v2 (docs/planning/YAEL_TRAINER_V2.md): a catalog of exams (diagnostic, section practice, mock exams)
-- authored by dot or provisioned by the operator; attempts gain an exam, a mode (exam | practice), the support the
-- learner used (hints, context, per-item check) and a frozen score summary for the progress dashboard.
CREATE TABLE yael_exams (
  slug             TEXT PRIMARY KEY NOT NULL CHECK (slug GLOB '[a-z0-9]*' AND length(slug) BETWEEN 2 AND 64),
  kind             TEXT NOT NULL CHECK (kind IN ('diagnostic','section','mock')),
  level            INTEGER NOT NULL DEFAULT 2 CHECK (level BETWEEN 1 AND 3),
  ord              INTEGER NOT NULL DEFAULT 100,
  status           TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live','hidden')),
  title_json       TEXT NOT NULL CHECK (json_valid(title_json)),
  description_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(description_json)),
  minutes          INTEGER NOT NULL DEFAULT 0 CHECK (minutes BETWEEN 0 AND 240),
  bank_json        TEXT NOT NULL CHECK (json_valid(bank_json)),
  version          TEXT NOT NULL CHECK (length(version) = 64),
  item_count       INTEGER NOT NULL DEFAULT 0,
  sections_json    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sections_json)),
  created_by       TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX ix_yael_exams_live ON yael_exams(status, kind, ord);
ALTER TABLE yael_attempts ADD COLUMN exam_slug TEXT NOT NULL DEFAULT 'diagnostic';
ALTER TABLE yael_attempts ADD COLUMN mode TEXT NOT NULL DEFAULT 'exam' CHECK (mode IN ('exam','practice'));
ALTER TABLE yael_attempts ADD COLUMN support_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(support_json));
ALTER TABLE yael_attempts ADD COLUMN time_limit_s INTEGER;
ALTER TABLE yael_attempts ADD COLUMN result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json));
