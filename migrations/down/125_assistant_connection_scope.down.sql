-- Down for 125: SQLite 3.35+ drops a plain column in place.
DROP INDEX IF EXISTS idx_assistant_connections_scope;
ALTER TABLE assistant_oauth_requests DROP COLUMN scope;
ALTER TABLE assistant_connections DROP COLUMN scope;
