-- 123_assistant_oauth — OAuth 2.1 (PKCE, dynamic client registration) for a person's own AI assistant
-- (spec 2026-12-10-personal-dot-studio-design §7.2). Only sha256 of codes and tokens is stored.
-- A token reaches only its own user's orders and never becomes an app session.
CREATE TABLE IF NOT EXISTS assistant_oauth_clients (
  client_id          TEXT PRIMARY KEY,
  client_name        TEXT NOT NULL DEFAULT '',
  redirect_uris_json TEXT NOT NULL,
  created_at         TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_oauth_requests (
  id              TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL REFERENCES assistant_oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri    TEXT NOT NULL,
  state           TEXT,
  code_challenge  TEXT NOT NULL,
  resource        TEXT,
  expires_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_oauth_codes (
  code_sha256     TEXT PRIMARY KEY,
  request_id      TEXT NOT NULL,
  client_id       TEXT NOT NULL,
  redirect_uri    TEXT NOT NULL,
  code_challenge  TEXT NOT NULL,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id   TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  used_at         TEXT
);
CREATE TABLE IF NOT EXISTS assistant_connections (
  connection_id  TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id      TEXT NOT NULL,
  client_name    TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL,
  last_seen_at   TEXT,
  revoked_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_assistant_connections_user ON assistant_connections(user_id, revoked_at);
CREATE TABLE IF NOT EXISTS assistant_tokens (
  token_sha256   TEXT PRIMARY KEY,
  connection_id  TEXT NOT NULL REFERENCES assistant_connections(connection_id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('access','refresh')),
  expires_at     TEXT NOT NULL,
  used_at        TEXT
);
