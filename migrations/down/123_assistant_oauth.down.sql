-- Destructive; only for disposable local fixtures. Roll back application code with schema intact.
DROP TABLE IF EXISTS assistant_tokens;
DROP TABLE IF EXISTS assistant_connections;
DROP TABLE IF EXISTS assistant_oauth_codes;
DROP TABLE IF EXISTS assistant_oauth_requests;
DROP TABLE IF EXISTS assistant_oauth_clients;
