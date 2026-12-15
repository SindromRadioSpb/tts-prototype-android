-- Ф1.2a (spec 2026-12-16 Д1): the assistant the person chose to receive their orders, by client name
-- (reconnecting makes a new connection row; the name stays).
CREATE TABLE IF NOT EXISTS assistant_receiver (
  user_id     TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  chosen_at   TEXT NOT NULL
);
