-- Destructive; only for disposable local fixtures. Roll back application code with schema intact.
ALTER TABLE yael_attempts DROP COLUMN parts_json;
