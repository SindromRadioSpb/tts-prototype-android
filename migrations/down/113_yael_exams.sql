-- Destructive; only for disposable local fixtures. Roll back application code with schema intact.
DROP INDEX IF EXISTS ix_yael_exams_live;
DROP TABLE yael_exams;
ALTER TABLE yael_attempts DROP COLUMN result_json;
ALTER TABLE yael_attempts DROP COLUMN time_limit_s;
ALTER TABLE yael_attempts DROP COLUMN support_json;
ALTER TABLE yael_attempts DROP COLUMN mode;
ALTER TABLE yael_attempts DROP COLUMN exam_slug;
