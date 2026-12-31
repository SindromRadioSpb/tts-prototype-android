-- 153_my_library — the person's own books in the account (spec 2026-12-30-my-library-cloud-design).
-- Texts live in data/library/<user>.sqlite; here are only places, orders in work and connected computers.
-- Every table carries user_id: identityRepo's export/delete sweep finds it.
-- executor: who does the order. The personal assistant and dot never see each other's orders.
ALTER TABLE assistant_orders ADD COLUMN executor TEXT NOT NULL DEFAULT 'assistant' CHECK (executor IN ('assistant','dot'));

CREATE TABLE IF NOT EXISTS library_devices (
  device_id    TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label        TEXT NOT NULL,
  key_sha256   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_library_devices_user ON library_devices(user_id);

CREATE TABLE IF NOT EXISTS library_connects (
  challenge  TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT
);

CREATE TABLE IF NOT EXISTS library_positions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha     TEXT NOT NULL,
  n       INTEGER NOT NULL,
  off     INTEGER NOT NULL DEFAULT 0,
  at      TEXT NOT NULL,
  PRIMARY KEY (user_id, sha)
);
CREATE INDEX IF NOT EXISTS idx_library_positions_recent ON library_positions(user_id, at);

CREATE TABLE IF NOT EXISTS library_courses (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha        TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('ACTIVE','STOPPED')),
  executor   TEXT NOT NULL CHECK (executor IN ('assistant','dot')),
  title      TEXT NOT NULL,
  author     TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, sha)
);

CREATE TABLE IF NOT EXISTS library_portions (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha        TEXT NOT NULL,
  ordinal    INTEGER NOT NULL,
  order_id   TEXT NOT NULL UNIQUE REFERENCES assistant_orders(order_id) ON DELETE CASCADE,
  text_sha   TEXT NOT NULL,
  from_n     INTEGER NOT NULL,
  from_off   INTEGER NOT NULL,
  to_n       INTEGER NOT NULL,
  to_off     INTEGER NOT NULL,
  chars      INTEGER NOT NULL,
  last       INTEGER NOT NULL DEFAULT 0,
  progress   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, sha, ordinal)
);
