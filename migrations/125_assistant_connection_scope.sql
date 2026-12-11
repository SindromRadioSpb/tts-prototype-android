-- Editor connector (plan 2026-12-11-editor-connector, Task 1): a connection is for one scope — "orders"
-- (/mcp/assistant, the person's own orders) or "editor" (/mcp/editor, the owner's editorial work).
ALTER TABLE assistant_connections ADD COLUMN scope TEXT NOT NULL DEFAULT 'orders';
ALTER TABLE assistant_oauth_requests ADD COLUMN scope TEXT NOT NULL DEFAULT 'orders';
CREATE INDEX IF NOT EXISTS idx_assistant_connections_scope ON assistant_connections(user_id, scope, revoked_at);
