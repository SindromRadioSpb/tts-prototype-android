-- Destructive; only for disposable local fixtures. Roll back application code with schema intact.
DROP TABLE yael_lesson_progress;
ALTER TABLE yael_lessons DROP COLUMN review_json;
ALTER TABLE yael_lessons DROP COLUMN draft_at;
ALTER TABLE yael_lessons DROP COLUMN draft_by;
ALTER TABLE yael_lessons DROP COLUMN draft_version;
ALTER TABLE yael_lessons DROP COLUMN draft_json;
ALTER TABLE yael_lessons DROP COLUMN published;
