-- 122_assistant_orders — a person's orders to their own AI assistant (spec 2026-12-10-personal-dot-studio-design §7.2).
-- Every table carries user_id: identityRepo's export/delete sweep finds it, ON DELETE CASCADE covers it too.
CREATE TABLE IF NOT EXISTS assistant_orders (
  order_id      TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL DEFAULT 'material' CHECK (kind IN ('material','correction')),
  status        TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','TAKEN','READY','RECEIVED','CANCELLED','FAILED','DECLINED')),
  inputs_json   TEXT,
  options_json  TEXT NOT NULL DEFAULT '{}',
  title         TEXT NOT NULL DEFAULT '',
  tags_json     TEXT NOT NULL DEFAULT '[]',
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  result_key    TEXT,
  created_at    TEXT NOT NULL,
  taken_at      TEXT,
  lease_until   TEXT,
  delivered_at  TEXT,
  received_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_assistant_orders_user ON assistant_orders(user_id, status, created_at);

CREATE TABLE IF NOT EXISTS assistant_order_parts (
  order_id     TEXT NOT NULL REFERENCES assistant_orders(order_id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  row_from     INTEGER NOT NULL,
  row_to       INTEGER NOT NULL,
  body_json    TEXT NOT NULL,
  body_sha256  TEXT NOT NULL,
  stored_at    TEXT NOT NULL,
  PRIMARY KEY (order_id, row_from, row_to)
);

CREATE TABLE IF NOT EXISTS assistant_order_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     TEXT,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type         TEXT NOT NULL,
  detail_json  TEXT NOT NULL DEFAULT '{}',
  at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_order_events_user ON assistant_order_events(user_id, order_id, id);
