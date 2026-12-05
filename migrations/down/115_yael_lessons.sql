-- Destructive; only for disposable local fixtures. Roll back application code with schema intact.
DROP INDEX IF EXISTS ix_yael_lessons_live;
DROP TABLE yael_lessons;
