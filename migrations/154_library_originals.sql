-- 154_library_originals — the files themselves of the person's own books (spec 2026-12-31-library-originals-design).
-- The files lie in the Storage Box under names made of hashes; here is only what has arrived.
-- PART: still coming in; READY: the whole file, its SHA-256 checked; LOST: the box no longer has it, it is asked for again.
CREATE TABLE IF NOT EXISTS library_originals (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha         TEXT NOT NULL,
  format      TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  received    INTEGER NOT NULL DEFAULT 0,
  state       TEXT NOT NULL CHECK (state IN ('PART','READY','LOST')),
  seen_at     TEXT NOT NULL,
  gone_at     TEXT,
  verified_at TEXT,
  PRIMARY KEY (user_id, sha)
);
-- How many book-like files the computer has seen beside its catalogue: they are only counted, never sent.
ALTER TABLE library_devices ADD COLUMN unlisted INTEGER;
