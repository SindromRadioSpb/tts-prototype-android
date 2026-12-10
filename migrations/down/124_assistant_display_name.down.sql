-- Down for 124: SQLite 3.35+ drops a plain column in place.
ALTER TABLE assistant_connections DROP COLUMN display_name;
